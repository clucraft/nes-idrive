'use strict';

// NES app: the emulator (app/nes.wasm through nes-core.js) on a small test program made here,
// the controller -> pad mapping (controls.js), the tabs of the game's screen (tabs.js: the shelf of games, the
// settings, and what steers them), the games' covers (png.js, covers.js, cards.js), the page "Add games" (addpage.js), the picture's place and size on the screen (picture.js), the games / saves on disk (library.js) and the two
// games that come with the app (app/games/), played in the emulator. Games inside .zip files (zip.js): the app's
// own unpacking against zlib's packing, archives that are wrong, and such files in the games' places. "Add games from a phone": the QR
// code (qr.js) and the NES game loader (loader/) from the app's request to a game sent over HTTP, with a
// stand-in for the head unit's firewall program. A USB gamepad: what its packets mean (loader/pad.js), and
// its buttons from a stand-in for the program that reads it (test/fake-usbpipe.js) through the loader to the app.
// A game's sound: out of the emulator, through the loader to a stand-in for the program that plays it
// (test/fake-sound.js), that program itself where it runs (Linux), and the request for the car's speakers.
// Then the MGU Store's view of this repository: mgu-repo.json and the committed package in store/.
// No SDK, head unit or game needed; runs on Node 8 (the head unit's) as on a current one:
//   node test/run.js        (npm test; npm run test:node8 for Node 8)

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.join(__dirname, '..');
const { Nes, BTN, isRom } = require(path.join(ROOT, 'app/nes-core'));
const { Controls, TAP, GAP, SEEN } = require(path.join(ROOT, 'app/controls'));
const { Library, titleOf, openPack, usbFolders } = require(path.join(ROOT, 'app/library'));
const zip = require(path.join(ROOT, 'app/zip'));
const { unpack } = require(path.join(ROOT, 'tools/tar'));
const { spawnSync } = require('child_process');
const http = require('http');
const net = require('net');
const { qr } = require(path.join(ROOT, 'app/qr'));
const { Phone } = require(path.join(ROOT, 'app/phone'));
const { Pad, PAD, toNes } = require(path.join(ROOT, 'app/pad'));
const { Tabs } = require(path.join(ROOT, 'app/tabs'));
const png = require(path.join(ROOT, 'app/png'));
const { Covers, fit, well, SIDE, SLOTS, FIRST } = require(path.join(ROOT, 'app/covers'));
const { cards } = require(path.join(ROOT, 'app/cards'));
const addpage = require(path.join(ROOT, 'app/addpage'));
const picture = require(path.join(ROOT, 'app/picture'));
const { Sound } = require(path.join(ROOT, 'app/sound'));
const { createCarAudio } = require(path.join(ROOT, 'app/caraudio'));
const loader = { games: require(path.join(ROOT, 'loader/games')), covers: require(path.join(ROOT, 'loader/covers')), nft: require(path.join(ROOT, 'loader/nft')), service: require(path.join(ROOT, 'loader/service')), pad: require(path.join(ROOT, 'loader/pad')), page: require(path.join(ROOT, 'loader/page')), sound: require(path.join(ROOT, 'loader/sound')) };

let failed = 0;
const check = async (name, fn) => {
    // (FULL=1 node test/run.js: the whole of what went wrong, and where)
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (process.env.FULL ? e.stack : e.message.split('\n')[0])); }
};
const log = { info() {}, debug() {}, warn() {}, error(s, e) { console.log('     ' + s + ' ' + ((e && e.message) || '')); } };

/**
 * A cartridge of our own (mapper 0, 16 KB program, 8 KB of empty tiles): each frame it reads pad 1 and
 * makes the whole screen light blue ($21), or red ($16) while A is held.
 */
function testRom() {
    const prg = Buffer.alloc(16384, 0xea), code = [
        0x78, 0xd8, 0xa2, 0xff, 0x9a,                         // C000 SEI, CLD, LDX #$FF, TXS
        0xa9, 0x00, 0x8d, 0x00, 0x20, 0x8d, 0x01, 0x20,       // C005 LDA #0, STA $2000, STA $2001 (no NMI, no rendering)
        0x2c, 0x02, 0x20,                                     // C00D BIT $2002
        0x2c, 0x02, 0x20, 0x10, 0xfb,                         // C010 BIT $2002, BPL C010 (vertical blank)
        0x2c, 0x02, 0x20, 0x10, 0xfb,                         // C015 BIT $2002, BPL C015 (the next: the PPU is up)
        0xa9, 0x01, 0x8d, 0x16, 0x40, 0xa9, 0x00, 0x8d, 0x16, 0x40,   // C01A latch the pad
        0xad, 0x16, 0x40, 0x29, 0x01, 0xaa,                   // C024 LDA $4016, AND #1, TAX (A held: 1)
        0x2c, 0x02, 0x20, 0x10, 0xfb,                         // C02A BIT $2002, BPL C02A
        0xa9, 0x3f, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20,   // C02F PPU address $3F00 (the backdrop colour)
        0xbd, 0x4a, 0xc0, 0x8d, 0x07, 0x20,                   // C039 LDA colours,X, STA $2007
        0xa9, 0x00, 0x8d, 0x06, 0x20, 0x8d, 0x06, 0x20,       // C03F PPU address back to $0000
        0x4c, 0x1a, 0xc0,                                     // C047 JMP C01A
        0x21, 0x16,                                           // C04A colours
        0x40,                                                 // C04C RTI
    ];
    Buffer.from(code).copy(prg, 0);
    [0x4c, 0xc0, 0x00, 0xc0, 0x4c, 0xc0].forEach((b, i) => { prg[0x3ffa + i] = b; });       // NMI, reset, IRQ
    const head = Buffer.alloc(16);
    Buffer.from([0x4e, 0x45, 0x53, 0x1a, 1, 1]).copy(head, 0);
    return Buffer.concat([head, prg, Buffer.alloc(8192)]);
}
/** A cartridge that plays one note for ever: the first square wave at 440 Hz (period 253), as loud as it goes. */
function toneRom() {
    const prg = Buffer.alloc(16384, 0xea), code = [
        0x78, 0xd8, 0xa2, 0xff, 0x9a,                         // C000 SEI, CLD, LDX #$FF, TXS
        0xa9, 0x01, 0x8d, 0x15, 0x40,                         // C005 LDA #1, STA $4015 (the first square wave on)
        0xa9, 0xbf, 0x8d, 0x00, 0x40,                         // C00A half duty, volume 15, not counted down
        0xa9, 0x08, 0x8d, 0x01, 0x40,                         // C00F no sweep
        0xa9, 0xfd, 0x8d, 0x02, 0x40,                         // C014 period 253: 1789773 / (16 * 254) = 440.4 Hz
        0xa9, 0x00, 0x8d, 0x03, 0x40,                         // C019
        0x4c, 0x1e, 0xc0,                                     // C01E JMP C01E
        0x40,                                                 // C021 RTI
    ];
    Buffer.from(code).copy(prg, 0);
    [0x21, 0xc0, 0x00, 0xc0, 0x21, 0xc0].forEach((b, i) => { prg[0x3ffa + i] = b; });       // NMI, reset, IRQ
    const head = Buffer.alloc(16);
    Buffer.from([0x4e, 0x45, 0x53, 0x1a, 1, 1]).copy(head, 0);
    return Buffer.concat([head, prg, Buffer.alloc(8192)]);
}
/** of sound as signed 16-bit left and right: { frames, peak, cycles: times the left goes from below its middle to above } */
function heard(bytes) {
    const b = Buffer.from(bytes), n = b.length >> 2;
    let lo = 0, hi = 0;
    for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 4); if (v < lo) lo = v; if (v > hi) hi = v; }
    const mid = (lo + hi) / 2;
    let cycles = 0, below = true;
    for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 4); if (below && v > mid + (hi - mid) / 4) { cycles++; below = false; } else if (v < mid - (mid - lo) / 4) below = true; }
    return { frames: n, peak: Math.max(-lo, hi), swing: hi - lo, cycles };
}
/** the picture's one colour as [r, g, b], or null when it has more than one */
function colour(f) {
    for (let i = 4; i < f.px.length; i += 4) if (f.px[i] !== f.px[0] || f.px[i + 1] !== f.px[1] || f.px[i + 2] !== f.px[2]) return null;
    return [f.px[0], f.px[1], f.px[2]];
}
const frames = (nes, n, pad) => { for (let i = 0; i < n; i++) { nes.setPad(0, pad || 0); nes.run(); } return nes.frame(); };
/** the picture after n more frames, as a copy (the core's own is only good until it runs again) */
const shot = (nes, n, pad) => { const f = frames(nes, n, pad); return { w: f.w, h: f.h, px: new Uint8Array(f.px) }; };
/** a copy of the tiles from column x, row y of the picture (8 x 8 pixels each), n of them in a row */
const tiles = (f, x, y, n) => { const out = []; for (let r = y * 8; r < y * 8 + 8; r++) out.push(Buffer.from(f.px.buffer, f.px.byteOffset + (r * f.w + x * 8) * 4, n * 32)); return Buffer.concat(out); };
/** the colour in the middle of the tile at column x, row y */
const middle = (f, x, y) => { const i = ((y * 8 + 4) * f.w + x * 8 + 4) * 4; return [f.px[i], f.px[i + 1], f.px[i + 2]]; };
/** n bytes of noise, the same each time */
function noise(n, seed) {
    const b = Buffer.alloc(n);
    let s = seed || 7;
    for (let i = 0; i < n; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; b[i] = s >>> 16; }
    return b;
}
/**
 * A .zip archive of files: [{ name, data, stored (not packed) }], with a comment at its end when one is given.
 * To make one that is wrong, a file can say other things of itself than are so: locked (a password), method, size, crc.
 */
function zipOf(files, comment) {
    const parts = [], listed = [];
    let at = 0;
    files.forEach((f) => {
        const name = Buffer.from(f.name, 'utf8'), packed = f.stored ? f.data : zlib.deflateRawSync(f.data, { level: 9 });
        const flags = f.locked ? 0x801 : 0x800, method = f.method !== undefined ? f.method : f.stored ? 0 : 8;
        const crc = f.crc !== undefined ? f.crc : zip.crc32(f.data), size = f.size !== undefined ? f.size : f.data.length;
        const head = Buffer.alloc(30), rec = Buffer.alloc(46);
        head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(flags, 6); head.writeUInt16LE(method, 8);
        head.writeUInt32LE(crc, 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(size, 22); head.writeUInt16LE(name.length, 26);
        rec.writeUInt32LE(0x02014b50, 0); rec.writeUInt16LE(20, 4); rec.writeUInt16LE(20, 6); rec.writeUInt16LE(flags, 8); rec.writeUInt16LE(method, 10);
        rec.writeUInt32LE(crc, 16); rec.writeUInt32LE(packed.length, 20); rec.writeUInt32LE(size, 24); rec.writeUInt16LE(name.length, 28); rec.writeUInt32LE(at, 42);
        parts.push(head, name, packed);
        listed.push(rec, name);
        at += 30 + name.length + packed.length;
    });
    const list = Buffer.concat(listed), end = Buffer.alloc(22), note = Buffer.from(comment || '');
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16); end.writeUInt16LE(note.length, 20);
    return Buffer.concat(parts.concat([list, end, note]));
}
/** the games that come with the app, and no others */
const BUNDLED = ['Pad_Test.nes', 'Snake.nes'];
/** a data pack as kit/tools/pack_data.py writes it */
function writePack(file, files) {
    const index = {}, blobs = [];
    let off = 0;
    Object.keys(files).forEach((n) => { const z = zlib.deflateRawSync(files[n]); index[n] = [off, z.length]; off += z.length; blobs.push(z); });
    const ix = zlib.deflateRawSync(Buffer.from(JSON.stringify({ files: index, split: {} }))), len = Buffer.alloc(4);
    len.writeUInt32LE(ix.length, 0);
    fs.writeFileSync(file, Buffer.concat([Buffer.from('MGUPACK1'), len, ix].concat(blobs)));
}

(async () => {
    console.log('node ' + process.version);
    const rom = testRom();
    const nes = new Nes({ wasm: path.join(ROOT, 'app/nes.wasm'), log });

    /* ---------- the emulator ---------- */
    await check('core: nes.wasm compiles and a cartridge loads', async () => {
        await nes.compile();
        assert(isRom(rom) && nes.load(rom), 'the test cartridge did not load');
        assert(Math.abs(nes.fps - 60.1) < 0.1, 'frame rate ' + nes.fps);
    });
    let blue, red;
    await check('core: the picture is 256 x 240 RGBA, one opaque colour from the test program', () => {
        const f = frames(nes, 20);
        assert(f && f.w === 256 && f.h === 240 && f.px.length === 256 * 240 * 4, 'picture ' + (f && f.w + 'x' + f.h));
        blue = colour(f);
        assert(blue, 'more than one colour on the screen');
        assert(f.px[3] === 255, 'alpha ' + f.px[3]);
        assert(blue[2] > blue[0] + 40, 'not blue: ' + blue);
    });
    await check('core: pad 1\'s A reaches the game (the screen turns red), and letting go turns it back', () => {
        red = colour(frames(nes, 6, BTN.A));
        assert(red && red[0] > red[2] + 40, 'not red with A held: ' + red);
        assert.deepStrictEqual(colour(frames(nes, 6, BTN.B | BTN.START | BTN.RIGHT)), blue, 'other buttons are not A');
    });
    await check('core: the edges are cut to 224 lines on request', () => {
        nes.setCrop(0, 8, 0, 8);
        const f = frames(nes, 2);
        assert(f.w === 256 && f.h === 224, 'picture ' + f.w + 'x' + f.h);
        nes.setCrop(0, 0, 0, 0);
    });
    await check('core: a save state brings the same machine back, also into a new instance', async () => {
        frames(nes, 4, BTN.A);
        const st = nes.saveState();
        assert(st && st.length > 500, 'no state');
        assert.deepStrictEqual(colour(frames(nes, 8)), blue);
        assert(nes.loadState(st), 'state did not load');
        assert.deepStrictEqual(colour(frames(nes, 1, BTN.A)), red, 'after the state: the screen it was saved with');
        const other = new Nes({ wasm: path.join(ROOT, 'app/nes.wasm'), log });
        other.mod = nes.mod;                                  // (the compiled module is shared)
        assert(other.load(rom) && other.loadState(st), 'state did not load into a new instance');
        assert.deepStrictEqual(colour(frames(other, 1, BTN.A)), red);
        assert(!nes.loadState(Buffer.alloc(64, 1)), 'garbage was taken for a state');
    });
    await check('core: what is no cartridge is refused; the next game still loads', () => {
        assert(!nes.load(Buffer.from('not a game')) && !nes.load(Buffer.alloc(30000, 7)));
        assert(nes.load(rom) && colour(frames(nes, 20)), 'no picture after loading again');
    });
    await check('core: a game\'s sound comes with each frame: 48000 samples a second, left and right, a 440 Hz note as 440 Hz', async () => {
        const tone = new Nes({ wasm: path.join(ROOT, 'app/nes.wasm'), log });
        await tone.compile();
        assert.strictEqual(tone.audio(), null, 'sound without a game');
        assert(tone.load(toneRom()), 'the cartridge with the note did not load');
        assert.strictEqual(tone.sampleRate, 48000);
        const parts = [];
        for (let i = 0; i < 90; i++) {
            tone.run();
            const a = tone.audio();
            assert(a && a.bytes.length === a.frames * 4 && Math.abs(a.frames - 48000 / tone.fps) < 3, 'frame ' + i + ': ' + (a && a.frames) + ' samples');
            if (i >= 30) parts.push(Buffer.from(a.bytes));       // (a copy: the next frame's sound takes its place)
        }
        const h = heard(Buffer.concat(parts)), seconds = h.frames / 48000;
        assert(h.swing > 2000, 'the note is not in the sound: ' + JSON.stringify(h));
        assert(Math.abs(h.cycles / seconds - 440.4) < 3, (h.cycles / seconds).toFixed(1) + ' Hz');
    });
    await check('core: the memory never grows (12 MiB from the start: Node 8 copies on growth)', () => {
        for (let i = 0; i < 20; i++) { assert(nes.load(rom)); frames(nes, 3); nes.saveState(); }
        assert.strictEqual(nes.mem.buffer.byteLength, 12 << 20);
    });

    /* ---------- controller and buttons -> pad ---------- */
    const ev = (knob, push, tilt) => ({ frontRotaryEncoderOperation: knob, frontRotaryEncoderPushButton: push, frontRotaryEncoderDeflection: tilt });
    let now = 0;
    const set = { press: 'a', turnR: 'b', turnL: 'start' };
    const mk = () => { const c = new Controls({ log, now: () => now, press: () => set.press, turnR: () => set.turnR, turnL: () => set.turnL }); c.enable(true); return c; };
    await check('controls: push holds the D-pad, press holds A (or B, by the setting)', () => {
        const c = mk();
        c.raw(ev(10, 0, 0), true);
        assert.strictEqual(c.mask(), 0);
        c.raw(ev(10, 1, 4), true);
        assert.strictEqual(c.mask(), BTN.RIGHT | BTN.A);
        c.raw(ev(10, 2, 'WEST_LANG_GEDRUECKT'), true);        // (the SDK's names work as the numbers do)
        assert.strictEqual(c.mask(), BTN.LEFT | BTN.A);
        set.press = 'b';
        assert.strictEqual(c.mask(), BTN.LEFT | BTN.B);
        set.press = 'a';
        c.raw(ev(10, 0, 0), true);
        assert.strictEqual(c.mask(), 0);
    });
    await check('controls: a push or press that is over before the next frame still reaches the game, for ' + SEEN + ' frames', () => {
        const c = mk();
        c.raw(ev(10, 0, 0), true);
        c.raw(ev(10, 1, 0), true); c.raw(ev(10, 0, 0), true);  // pressed and let go between two frames
        for (let i = 0; i < SEEN; i++) assert.strictEqual(c.mask(), BTN.A, 'frame ' + i);
        assert.strictEqual(c.mask(), 0);
        c.raw(ev(10, 0, 1), true); c.raw(ev(10, 0, 0), true);  // and a push
        for (let i = 0; i < SEEN; i++) assert.strictEqual(c.mask(), BTN.UP, 'frame ' + i);
        assert.strictEqual(c.mask(), 0);
        c.raw(ev(10, 0, 4), true); c.raw(ev(10, 0, 7), true);  // one direction, then another held on: the one held wins
        assert.strictEqual(c.mask(), BTN.DOWN);
        c.enable(false);
        c.raw(ev(10, 1, 0), true); c.raw(ev(10, 0, 0), true);  // a press while the game is stopped is not kept for its start
        c.enable(true);
        assert.strictEqual(c.mask(), 0);
    });
    await check('controls: each knob click is one tap (' + TAP + ' frames held, ' + GAP + ' let go); the first message only says where the knob stands', () => {
        const c = mk(), seq = () => { const s = []; for (let i = 0; i < 2 * (TAP + GAP) + 2; i++) s.push(c.mask()); return s; };
        c.raw(ev(65535, 0, 0), true);
        assert.strictEqual(c.mask(), 0, 'the first message tapped');
        c.raw(ev(1, 0, 0), true);                             // two clicks to the right, over the counter's wrap
        const s = seq(), want = [];
        for (let k = 0; k < 2; k++) { for (let i = 0; i < TAP; i++) want.push(BTN.B); for (let i = 0; i < GAP; i++) want.push(0); }
        assert.deepStrictEqual(s.slice(0, want.length), want);
        assert.deepStrictEqual(s.slice(want.length), [0, 0]);
        c.raw(ev(0, 0, 0), true);                             // one to the left
        assert.strictEqual(c.mask(), BTN.START);
        set.turnL = 'none';
        c.raw(ev(65535, 0, 0), true);
        for (let i = 0; i < TAP + GAP; i++) c.mask();
        assert.strictEqual(c.mask(), 0, '"Nothing" tapped');
        set.turnL = 'start';
    });
    await check('controls: a touch button taps; the HMI pressing one for the knob\'s own press does not', () => {
        const c = mk();
        assert(c.bar('BTN_SELECT') && c.mask() === BTN.SELECT && c.lit('BTN_SELECT') > 0);
        now += 1000;
        assert.strictEqual(c.lit('BTN_SELECT'), 0);
        c.raw(ev(5, 0, 0), false); c.raw(ev(5, 1, 0), false); // no controller gate: the HMI gets this press too
        assert(!c.bar('BTN_START'), 'the HMI\'s press counted as a tap');
        now += 1000;
        c.raw(ev(5, 0, 0), false);
        assert(c.bar('BTN_START'));
    });
    await check('controls: nothing while the game is stopped; a lost release is let go after 1.5 s', () => {
        const c = mk();
        c.raw(ev(3, 0, 0), true); c.raw(ev(3, 1, 7), true);
        c.enable(false);
        assert.strictEqual(c.mask(), 0);
        assert(!c.bar('BTN_A'));
        c.enable(true);
        assert.strictEqual(c.mask(), BTN.DOWN | BTN.A);
        for (let i = 0; i < 6; i++) c.raw(ev(3, 1, 7), true);  // the car repeats its messages...
        now += 2000;                                           // ...and then none comes
        assert.strictEqual(c.mask(), 0);
        c.setExternal(BTN.LEFT | BTN.RIGHT | BTN.A);           // (another pad: opposite directions cancel)
        assert.strictEqual(c.mask(), BTN.A);
        c.setExternal(BTN.B);
        c.enable(false); c.enable(true);                       // its buttons are let go with the game: no button stuck at the next start
        assert.strictEqual(c.mask(), 0);
    });

    await check('controls: while the tabs show, the controller and the four touch buttons steer them; the press that chose a game is not the game\'s until it was let go', () => {
        const got = [];
        const c = new Controls({ log, now: () => now, press: () => 'a', turnR: () => 'b', turnL: () => 'start', nav: (e) => got.push(e) });
        c.raw(ev(7, 0, 0), true);
        c.raw(ev(9, 0, 0), true);                              // nobody asked for the tabs yet
        assert.deepStrictEqual(got, []);
        c.navigate(true);
        c.raw(ev(11, 0, 0), true); c.raw(ev(10, 0, 0), true);
        c.raw(ev(10, 0, 1), true); c.raw(ev(10, 0, 2), true); c.raw(ev(10, 0, 0), true);    // pushed up, held on, let go: one push
        c.raw(ev(10, 0, 'OST_KURZ_GEDRUECKT'), true); c.raw(ev(10, 0, 7), true); c.raw(ev(10, 0, 10), true); c.raw(ev(10, 0, 0), true);
        c.raw(ev(10, 1, 0), true);
        assert.deepStrictEqual(got, [{ turn: 2 }, { turn: -1 }, { push: 'N' }, { push: 'E' }, { push: 'S' }, { push: 'W' }, { press: true }]);
        assert.strictEqual(c.mask(), 0, 'a button for a game while the tabs show');
        got.length = 0; now += 1000;
        ['BTN_SELECT', 'BTN_START', 'BTN_B', 'BTN_A'].forEach((b) => assert(c.bar(b), b));
        assert.deepStrictEqual(got, [{ tab: 1 }, { step: -1 }, { step: 1 }, { press: true }]);
        // the game starts with the press still down, and a gamepad's A and D-pad with it
        c.setExternal(BTN.A | BTN.RIGHT);
        c.enable(true); c.navigate(false);
        assert.strictEqual(c.mask(), 0, 'the press that chose the game reached it');
        c.setExternal(BTN.RIGHT); c.raw(ev(10, 0, 0), true);   // A let go, on both
        c.setExternal(BTN.RIGHT | BTN.A); c.raw(ev(10, 1, 0), true);
        assert.strictEqual(c.mask(), BTN.A, 'pressed anew it is the game\'s; what was never let go is not');
        got.length = 0;
        c.raw(ev(12, 0, 0), true);
        assert.deepStrictEqual(got, [], 'the tabs steered while a game runs');
        // and as it happens in the app: the game starts while the tabs are told of the press
        const d = new Controls({ log, now: () => now, press: () => 'a', turnR: () => 'b', turnL: () => 'start', nav: (e) => { if (e.press) { d.enable(true); d.navigate(false); } } });
        d.navigate(true);
        d.raw(ev(3, 0, 0), true); d.raw(ev(3, 1, 0), true);
        assert(d.enabled && d.mask() === 0, 'the press that started the game was its first button');
        d.raw(ev(3, 0, 0), true); d.raw(ev(3, 1, 0), true);
        assert.strictEqual(d.mask(), BTN.A);
    });

    /* ---------- the tabs of the game's screen (tabs.js) ---------- */
    // (a stand-in for the kit's Recorder: what was written, and which pictures were drawn where)
    const paper = () => {
        const said = [], images = [];
        const r = { said, images, text(t, x, y, size) { said.push(String(t)); return String(t).length * size * 0.5; }, textWidth: (t, size) => String(t).length * size * 0.5,
            image(id, x, y, w, h) { images.push([id, x, y, w, h]); return r; } };
        ['roundRect', 'strokeRoundRect', 'fillRect', 'circle', 'line', 'arc', 'fill'].forEach((k) => { r[k] = () => r; });
        return r;
    };
    {
        const kept = (schema) => {
            const v = {};
            schema.forEach((q) => { v[q.key] = q.default; });
            return { schema, v, get: (k) => v[k], set: (k, x) => { v[k] = x; }, shown: (q) => !q.hidden, display: (k) => { const q = schema.find((it) => it.key === k), o = (q.options || []).find((it) => it[0] === v[k]); return o ? o[1] : 'is ' + v[k]; } };
        };
        const games = 'Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo Lima'.split(' ').map((t, i) => ({ id: 'g' + i, title: t }));
        // (a card's buttons as an app gives them: one game has nothing to carry on from, one has a second disc)
        const actions = (g, last) => (g.id === 'g2' ? [{ id: 'play', label: 'Play' }]
            : [{ id: 'play', label: last ? 'Continue' : 'Play' }, { id: 'fresh', label: 'Start over' }].concat(g.id === 'g5' ? [{ id: 'disc', label: 'Disc 1 of 2', icon: 'disc', stay: true }] : []));
        const about = (g, last) => ({ tag: last ? 'Played last' : 'A game', lines: ['kept ' + g.id, 'where ' + g.id], note: 'note ' + g.id });
        await check('tabs: the games are a shelf of cards, the one played last first; the controller goes along them, a press plays the one in focus, a push down goes to its other buttons', () => {
            const played = [];
            let cur = games[3];
            const tabs = new Tabs({ games: () => games, current: () => cur, settings: kept([]), actions, about, onAct: (g, id) => played.push([g.id, id]) });
            tabs.open('games');
            assert.deepStrictEqual(tabs.rows().map((q) => q.game.id + (q.last ? '*' : '')), ['g3*'].concat(games.map((g) => g.id)));
            tabs.input({ press: true });
            tabs.input({ turn: 2 }); tabs.input({ push: 'S' }); tabs.input({ press: true });
            tabs.input({ press: true });                           // ("Start over" was for that one press)
            tabs.input({ push: 'S' }); tabs.input({ push: 'E' }); tabs.input({ press: true });   // (and is left by moving on; pushed right is the next card)
            tabs.input({ push: 'S' }); tabs.input({ push: 'S' }); tabs.input({ press: true });   // (that card has the one button)
            tabs.input({ push: 'W' }); tabs.input({ step: 1 }); tabs.input({ step: 1 }); tabs.input({ step: 1 }); tabs.input({ step: 1 });    // (a touch button: a card on)
            tabs.input({ push: 'S' }); tabs.input({ push: 'S' }); tabs.input({ push: 'S' }); tabs.input({ press: true });   // (its third and last button)
            tabs.input({ press: true });                           // (which keeps the focus: the next press is the disc after)
            tabs.input({ step: -1 }); tabs.input({ push: 'S' }); tabs.input({ push: 'N' }); tabs.input({ press: true });   // (down a button and up again: the first)
            assert.deepStrictEqual(played, [['g3', 'play'], ['g1', 'fresh'], ['g1', 'play'], ['g2', 'play'], ['g2', 'play'], ['g5', 'disc'], ['g5', 'disc'], ['g4', 'play']]);
            assert.strictEqual(tabs.zone, 'page');
        });
        await check('tabs: the card in focus is the wide one, with what is kept of its game and its buttons; as many more follow as the page is wide; a cover is drawn at its own size, a tile where there is none', () => {
            let cur = games[3];
            const asked = [], framed = [];
            const tabs = new Tabs({ name: 'NES', games: () => games, current: () => cur, settings: kept([]), actions, about, empty: ['Send them from a phone.'],
                cover: (g) => { asked.push(g.id); return g.id === 'g1' ? 21 : 0; }, frame: () => framed.push(asked.length) });
            tabs.open('games');
            // iDrive 7's page: 1836 wide beside the head unit's own column, 588 high over the touch buttons
            let r = paper();
            tabs.draw(r, 84, 0, 1, 1836, 588, { status: '12 games', pad: 'Xbox pad' });
            const titles = (q) => q.said.filter((t) => games.some((g) => g.title === t));
            assert.deepStrictEqual(titles(r), ['Delta', 'Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'], 'the card in focus, and the five that fit beside it (the last cut by the page\'s edge)');
            ['NES', 'Games', 'Add games', 'Settings', '12 games', 'Xbox pad', 'PLAYED LAST', 'kept g3', 'where g3', 'Continue', 'Start over', 'note g0', 'note g4', '1', 'of 13', 'A', 'L'].forEach((t) => assert(r.said.indexOf(t) >= 0, t + ' is not said: ' + r.said.join(' | ')));
            ['note g5', 'Play', 'Foxtrot'].forEach((t) => assert(r.said.indexOf(t) < 0, t + ' is said'));
            // the one cover there is: 256 screen pixels each way, 12 inside its card (the third: 40 + 520 + 20 + 300 from the page's edge)
            assert.deepStrictEqual(r.images, [[21, 84 + 880 + 12, 102 + 12, 256, 256]]);
            // every card on the page was asked for its cover, the one in focus first, then the next three and nothing before the first
            assert.deepStrictEqual([framed, asked], [[0], ['g3', 'g0', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7']]);
            // twice as big, as where there is no renderer the page is shown smaller or bigger than it is laid out
            r = paper();
            tabs.draw(r, 0, 10, 2, 1836, 588, {});
            assert.deepStrictEqual(r.images, [[21, 892 * 2, 10 + 114 * 2, 512, 512]]);
            // further along: the cards before the one in focus are off the page; the last one stands alone
            tabs.input({ turn: 6 });
            r = paper();
            tabs.draw(r, 84, 0, 1, 1836, 588, { notice: 'Parked only', pad: null });
            assert.deepStrictEqual(titles(r), ['Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo']);
            ['A GAME', 'Play', 'Start over', 'Disc 1 of 2', 'Parked only', 'No gamepad', '7', 'of 13'].forEach((t) => assert(r.said.indexOf(t) >= 0, t + ' is not said: ' + r.said.join(' | ')));
            tabs.input({ turn: 100 });
            r = paper();
            tabs.draw(r, 84, 0, 1, 1836, 588, {});
            assert.deepStrictEqual(titles(r), ['Lima']);
            // a long name takes as many lines as the card has room for, and is cut after them
            const long = [{ id: 'x', title: 'The Very Long Name Of A Game That Goes On And On Beyond Any Card' }];
            const wide = new Tabs({ games: () => long, current: () => null, settings: kept([]) });
            wide.open('games');
            r = paper();
            wide.draw(r, 0, 0, 1, 1836, 588, {});
            const lines = r.said.filter((t) => /^The |Name|^Of |\.\.\.$/.test(t));
            assert(lines.length === 3 && /\.\.\.$/.test(lines[2]) && lines.every((t) => t.length * 18 <= 212), 'its name is ' + JSON.stringify(lines));
            // no game played yet, no games at all
            cur = null;
            assert.strictEqual(tabs.rows().length, games.length);
            const none = new Tabs({ games: () => [], current: () => null, settings: kept([]), empty: ['Send them from a phone.'] });
            none.open('games');
            assert.strictEqual(none.zone, 'tabs', 'the focus on a page without cards');
            r = paper();
            none.draw(r, 0, 0, 1, 1836, 588, {});
            assert(r.said.indexOf('No games yet') >= 0 && r.said.indexOf('Send them from a phone.') >= 0);
            none.input({ press: true }); none.input({ push: 'S' }); none.input({ step: 1 }); none.input({ turn: 3 });
            assert.deepStrictEqual([none.zone, none.name], ['tabs', 'settings']);
            // an app that knows why there are none says so in its own words
            let why = { title: 'This needs the game loader', lines: ['Install it.'] };
            const told = new Tabs({ games: () => [], current: () => null, settings: kept([]), empty: () => why });
            told.open('games');
            r = paper(); told.draw(r, 0, 0, 1, 1836, 588, {});
            assert(r.said.indexOf('This needs the game loader') >= 0 && r.said.indexOf('Install it.') >= 0 && r.said.indexOf('No games yet') < 0, r.said.join(' | '));
            why = ['Send one.'];
            r = paper(); told.draw(r, 0, 0, 1, 1836, 588, {});
            assert(r.said.indexOf('No games yet') >= 0 && r.said.indexOf('Send one.') >= 0);
        });
        await check('tabs: up from a card\'s first button to the tabs, along them and down into a page; a gamepad\'s LB and RB go round them from anywhere', () => {
            const opened = [], drawn = [];
            const tabs = new Tabs({ games: () => games, current: () => null, settings: kept([{ key: 'a', label: 'A switch', type: 'bool', default: true }]), onTab: (n) => opened.push(n),
                drawAdd: (r, x, y, k, w, h) => drawn.push([x, y, k, w, h]) });
            tabs.open('games');
            tabs.input({ push: 'S' }); tabs.input({ push: 'N' });
            assert.deepStrictEqual([tabs.zone, tabs.at.games, tabs.act], ['page', 0, 0]);
            tabs.input({ push: 'N' });
            assert.strictEqual(tabs.zone, 'tabs');
            tabs.input({ push: 'W' }); tabs.input({ turn: -3 });   // the first tab: no further
            assert.deepStrictEqual([tabs.name, opened], ['games', []]);
            tabs.input({ turn: 1 });
            tabs.input({ press: true }); tabs.input({ push: 'S' }); tabs.input({ step: 1 });   // (the page of a phone's code has nothing to go to)
            assert.deepStrictEqual([tabs.name, tabs.zone], ['add', 'tabs']);
            tabs.draw(paper(), 100, 10, 2, 900, 500, {});
            assert.deepStrictEqual(drawn, [[100, 10 + 76 * 2, 2, 900, 424]], 'the page of a phone\'s code goes under the tabs');
            tabs.input({ push: 'E' }); tabs.input({ push: 'E' });
            tabs.input({ step: 1 });                                // (a touch button goes into the page from the tabs)
            assert.deepStrictEqual([tabs.name, tabs.zone, tabs.at.settings], ['settings', 'page', 0]);
            tabs.input({ tab: 1 });
            assert.deepStrictEqual([tabs.name, tabs.zone], ['games', 'page']);
            tabs.input({ tab: -1 }); tabs.input({ tab: -1 });
            assert.deepStrictEqual([tabs.name, tabs.zone], ['add', 'tabs'], 'nothing to go to on that page: the focus is on the tabs');
            assert.deepStrictEqual(opened, ['add', 'settings', 'games', 'settings', 'add']);
            const rev = tabs.rev;
            tabs.input({ turn: 1 });
            assert(tabs.rev > rev, 'what changed is not told (rev)');
        });
        await check('tabs: the settings by their groups, in two columns; a switch, or one value of several: a press goes on to the next, a push right or left as far as the last or first; hidden ones are no rows', () => {
            const s = kept([{ key: 'parked', label: 'Parked only (pauses while driving)', group: 'Play', type: 'bool', default: true },
                { key: 'turn', label: 'Turn left', group: 'Controls', type: 'choice', default: 'start', options: [['start', 'Start'], ['select', 'Select (the small one)'], ['none', 'Nothing']] },
                { key: 'late', label: 'Named late', group: 'Play', type: 'bool', default: false },
                { key: 'loose', label: 'In no group', type: 'bool', default: false },
                { key: 'secret', label: 'Not shown', type: 'bool', default: false, hidden: true }]);
            const tabs = new Tabs({ games: () => [], current: () => null, settings: s });
            tabs.open('settings');
            assert.deepStrictEqual(tabs.rows().map((q) => q.item.key), ['parked', 'late', 'turn', 'loose'], 'gone through as they are drawn: group by group');
            assert.deepStrictEqual(tabs.help(), { title: 'Parked only', text: 'Pauses while driving' });
            tabs.input({ press: true });
            assert.strictEqual(s.v.parked, false);
            tabs.input({ push: 'W' });
            assert.strictEqual(s.v.parked, false, 'off, pushed left');
            tabs.input({ push: 'E' });
            assert.strictEqual(s.v.parked, true);
            tabs.input({ turn: 1 }); tabs.input({ push: 'S' });
            tabs.input({ push: 'W' });
            assert.strictEqual(s.v.turn, 'start', 'the first value, pushed left');
            tabs.input({ push: 'E' }); tabs.input({ push: 'E' }); tabs.input({ push: 'E' });
            assert.strictEqual(s.v.turn, 'none');
            tabs.input({ press: true });
            assert.strictEqual(s.v.turn, 'start', 'a press goes round');
            tabs.input({ press: true });
            assert.strictEqual(s.v.turn, 'select');
            assert.deepStrictEqual(tabs.help(), { title: 'Turn left', text: 'Select: the small one' });
            const r = paper();
            tabs.draw(r, 0, 0, 1, 1836, 588, {});
            assert(['PLAY', 'CONTROLS', 'MORE', 'Parked only', 'On', 'Off', 'Turn left', 'Select', 'Named late', 'In no group'].every((t) => r.said.indexOf(t) >= 0) && r.said.indexOf('Not shown') < 0, r.said.join(' | '));
            assert(r.said.indexOf('PLAY') < r.said.indexOf('Named late') && r.said.indexOf('Named late') < r.said.indexOf('CONTROLS'), 'a group\'s settings stand together');
            // too many for the page: it moves up as far as the one in focus needs, and no row is drawn half
            const many = kept(Array.from({ length: 40 }, (q, i) => ({ key: 'k' + i, label: 'Setting ' + i, group: 'Group ' + (i >> 2), type: 'bool', default: false })));
            const long = new Tabs({ games: () => [], current: () => null, settings: many });
            long.open('settings');
            const seen = (q) => { const p = paper(); q.draw(p, 0, 0, 1, 1836, 588, {}); return p.said.filter((t) => /^Setting /.test(t)); };
            assert(seen(long).indexOf('Setting 0') >= 0 && seen(long).indexOf('Setting 19') < 0);
            long.input({ turn: 19 });
            assert(seen(long).indexOf('Setting 19') >= 0 && seen(long).indexOf('Setting 0') < 0, seen(long).join(' | '));
            long.input({ turn: 100 });
            assert(seen(long).indexOf('Setting 39') >= 0);
        });
        await check('tabs: the four touch buttons under the page say what they do on it, and beside them what steers it; a setting in focus is told in words', () => {
            const s = kept([{ key: 'sound', label: 'Sound (needs the loader)', group: 'Sound', type: 'bool', default: true }]);
            const tabs = new Tabs({ games: () => games, current: () => games[0], settings: s, actions, about, words: { ok: 'Cross', tabs: 'L1 and R1', noPad: 'BACK: the menu. A game wants a gamepad' }, addHints: ['Covers come with the games'] });
            const bar = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 200, y: 606, w: 180, h: 104, lit: i === 3 }));
            const told = (pad) => { const p = paper(); tabs.draw(paper(), 0, 0, 1, 1836, 588, { pad }); tabs.drawBar(p, bar, { x: 1000, y: 606, w: 900 }); return p.said; };
            tabs.open('games');
            assert.deepStrictEqual(told('Xbox pad'), ['TABS', 'PLAY', 'Turn: next game · Press: continue · Push down: start over', 'Gamepad: D-pad and Cross · L1 and R1 switch tabs']);
            tabs.input({ push: 'S' });
            assert.deepStrictEqual(told(null).slice(2), ['Push up or down: the card\'s buttons · Press: start over', 'BACK: the menu. A game wants a gamepad']);
            assert.strictEqual(new Tabs({ games: () => games, current: () => null, settings: s }).hints().lines[1], 'BACK: the menu', 'an app that says nothing of its own');
            tabs.input({ push: 'N' }); tabs.input({ push: 'N' });
            assert(/another tab/.test(told(null)[2]), 'the focus on the tabs');
            tabs.input({ tab: 1 });
            assert.deepStrictEqual(told(null), ['TABS', 'OK', 'Covers come with the games']);
            tabs.input({ tab: 1 }); tabs.input({ step: 1 });
            assert.deepStrictEqual(told(null), ['TABS', 'OK', 'Sound', 'Needs the loader', 'Push left or right, or press, to change it']);
            // without room for the words there are none, with little they are cut, and without the buttons the words alone
            let p = paper();
            tabs.drawBar(p, bar, null);
            assert.deepStrictEqual(p.said, ['TABS', 'OK']);
            p = paper();
            tabs.drawBar(p, bar, { x: 1500, y: 606, w: 300 });
            assert.deepStrictEqual(p.said.slice(2), ['Sound', 'Needs the loader', 'Push left or right, or p...']);
            p = paper();
            tabs.drawBar(p, [], { x: 40, y: 600, w: 900 });
            assert.deepStrictEqual(p.said, ['Sound', 'Needs the loader', 'Push left or right, or press, to change it']);
        });
    }

    /* ---------- the game's picture on the screen: the setting "Picture size" (picture.js) ---------- */
    {
        // iDrive 7's screen beside the HMI's back arrow column; the app's image without the renderer; iDrive 8's screen
        const CAR = { x: 84, y: 0, w: 1836, h: 720 }, SOFT = { x: 0, y: 0, w: 1600, h: 520 }, ID8 = { x: 0, y: 0, w: 2880, h: 960 };
        const at = (pw, ph, room, how, btnEnd) => { const p = picture.place(pw, ph, room, how, btnEnd || 0); return [p.x, p.y, p.w, p.h, p.side]; };
        await check('picture: whole pixels is the picture as it was before there was a choice, three times as big on the car\'s 720 lines; it is what any other value of the setting gives', () => {
            assert.deepStrictEqual(picture.SIZES, ['pixels', 'tv', 'wide', 'full']);
            assert.deepStrictEqual(at(256, 224, CAR, 'pixels'), [618, 24, 768, 672, false]);
            assert.deepStrictEqual(at(256, 240, CAR, 'pixels'), [618, 0, 768, 720, false]);
            assert.deepStrictEqual(at(256, 224, SOFT, 'pixels'), [544, 36, 512, 448, false], 'twice as big in the app\'s own image');
            assert.deepStrictEqual(at(256, 224, ID8, 'pixels'), [928, 32, 1024, 896, false]);
            [undefined, null, '', 'huge', 3, true].forEach((v) => assert.deepStrictEqual(at(256, 224, CAR, v), at(256, 224, CAR, 'pixels'), 'the setting as ' + JSON.stringify(v)));
        });
        await check('picture: the three bigger sizes are as high as the screen: a TV\'s shape (a pixel 8 / 7 as wide as high, with the edges hidden or shown), 16:9, and the whole width beside the back arrow column', () => {
            assert.deepStrictEqual(at(256, 224, CAR, 'tv'), [532, 0, 940, 720, false]);
            assert.deepStrictEqual(at(256, 240, CAR, 'tv'), [563, 0, 878, 720, false]);
            [[256, 224], [256, 240]].forEach((q) => {
                const p = picture.place(q[0], q[1], CAR, 'tv', 0), pixel = (p.w / q[0]) / (p.h / q[1]);
                assert(Math.abs(pixel - 8 / 7) < 0.002, q[1] + ' lines: a pixel is ' + pixel.toFixed(4) + ' as wide as high');
            });
            assert.deepStrictEqual(at(256, 224, CAR, 'wide'), [362, 0, 1280, 720, false]);
            assert.deepStrictEqual(at(256, 240, CAR, 'wide'), [362, 0, 1280, 720, false]);
            assert.deepStrictEqual(at(256, 224, CAR, 'full'), [84, 0, 1836, 720, false], 'the back arrow column stays the HMI\'s');
            assert.deepStrictEqual(at(256, 240, CAR, 'full'), [84, 0, 1836, 720, false]);
            // the same on the other screens
            assert.deepStrictEqual(['tv', 'wide', 'full'].map((how) => at(256, 224, SOFT, how).slice(0, 4)), [[461, 0, 679, 520], [338, 0, 924, 520], [0, 0, 1600, 520]]);
            assert.deepStrictEqual(['tv', 'wide', 'full'].map((how) => at(256, 224, ID8, how).slice(0, 4)), [[813, 0, 1254, 960], [587, 0, 1707, 960], [0, 0, 2880, 960]]);
        });
        await check('picture: no size leaves its room, whatever the room\'s shape; a room narrower than the shape keeps the shape; no picture yet is no size', () => {
            const rooms = [CAR, SOFT, ID8, { x: 10, y: 20, w: 400, h: 720 }, { x: 0, y: 0, w: 300, h: 300 }, { x: 5, y: 5, w: 257, h: 241 }];
            rooms.forEach((room) => picture.SIZES.forEach((how) => [[256, 224], [256, 240]].forEach((q) => {
                const p = picture.place(q[0], q[1], room, how, 0), what = how + ' in ' + room.w + ' x ' + room.h + ': ' + JSON.stringify(p);
                assert([p.x, p.y, p.w, p.h].every((v) => v === Math.round(v)), 'not whole pixels: ' + what);
                assert(p.w >= 1 && p.h >= 1 && p.x >= room.x && p.y >= room.y && p.x + p.w <= room.x + room.w && p.y + p.h <= room.y + room.h, 'outside: ' + what);
                // in the middle, to a pixel
                assert(Math.abs((p.x - room.x) - (room.x + room.w - p.x - p.w)) <= 1 && Math.abs((p.y - room.y) - (room.y + room.h - p.y - p.h)) <= 1, 'not in the middle: ' + what);
            })));
            assert.deepStrictEqual(at(256, 224, { x: 10, y: 20, w: 400, h: 720 }, 'tv'), [10, 227, 400, 306, false]);
            assert.deepStrictEqual(at(256, 224, { x: 10, y: 20, w: 400, h: 720 }, 'wide'), [10, 268, 400, 225, false]);
            picture.SIZES.forEach((how) => [[0, 0], [256, 0], [0, 224]].forEach((q) => {
                const p = picture.place(q[0], q[1], CAR, how, 1166);
                assert(p.w === 0 && p.h === 0 && p.side === false && [p.x, p.y].every((v) => v === Math.round(v)), how + ' of ' + q.join(' x ') + ': ' + JSON.stringify(p));
            }));
        });
        await check('picture: the touch buttons have room beside whole pixels, which go to the right edge for them; a bigger picture is in the middle with none drawn', () => {
            // (the buttons end near x 1166 on the car: the last may reach 40 px under the picture, where it is drawn up to it)
            assert.deepStrictEqual(at(256, 224, CAR, 'pixels', 1166), [1152, 24, 768, 672, true]);
            assert.deepStrictEqual(at(256, 240, CAR, 'pixels', 1166), [1152, 0, 768, 720, true]);
            assert.deepStrictEqual(at(256, 224, CAR, 'pixels', 1192), [1152, 24, 768, 672, true]);
            assert.deepStrictEqual(at(256, 224, CAR, 'pixels', 1193), [618, 24, 768, 672, false]);
            assert.deepStrictEqual(['tv', 'wide', 'full'].map((how) => at(256, 224, CAR, how, 1166)), ['tv', 'wide', 'full'].map((how) => at(256, 224, CAR, how, 0)));
            assert(['tv', 'wide', 'full'].every((how) => at(256, 224, CAR, how, 1166)[4] === false));
        });
        await check('picture: the app\'s setting has those four, whole pixels at first; the game\'s screen asks picture.js where the picture goes, with the renderer and without; a tap where the buttons would be is no button\'s while the picture is over them', () => {
            const s = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/app.json'), 'utf8')).settings.filter((q) => q.key === 'size');
            assert(s.length === 1 && s[0].type === 'choice' && s[0].default === 'pixels', JSON.stringify(s));
            assert.deepStrictEqual(s[0].options.map((o) => o[0]), picture.SIZES);
            assert(s[0].options.every((o) => typeof o[1] === 'string' && o[1].length > 0 && o[1].length <= 32), 'a choice\'s text of at most 32 letters, as the others');
            const main = fs.readFileSync(path.join(ROOT, 'app/main.js'), 'utf8');
            assert.strictEqual((main.match(/place\(pic\.w, pic\.h, \{[^}]*\}, settings\.get\('size'\), /g) || []).length, 2, 'the picture is placed elsewhere than by picture.js');
            assert(!/pic\.[wh] \* k/.test(main), 'a picture size worked out in main.js');
            assert(/settings\.get\('touch'\) !== false && !\(view === 'play' && barHid\)\) ctl\.bar\(b\)/.test(main), 'the hidden buttons are pressed by a finger on the picture');
        });
    }

    /* ---------- a USB gamepad: what its packets mean (loader/pad.js), and its buttons as the NES pad's (app/pad.js) ---------- */
    /** an Xbox pad's input report: its two button bytes and its left stick */
    const report = (b4, b5, x, y) => { const d = Buffer.alloc(18); d[0] = 0x20; d[3] = 0x0e; d[4] = b4; d[5] = b5; d.writeInt16LE(x || 0, 10); d.writeInt16LE(y || 0, 12); return d; };
    /** the same with its triggers and its right stick too */
    const whole = (b4, b5, lt, rt, x, y, rx, ry) => { const d = report(b4, b5, x, y); d.writeUInt16LE(lt, 6); d.writeUInt16LE(rt, 8); d.writeInt16LE(rx, 14); d.writeInt16LE(ry, 16); return d; };
    const XBOX_ONE_S = { vid: 0x045e, pid: 0x02ea };
    await check('gamepad: an Xbox One S pad is switched on by the kernel driver\'s four packets, counted; another make\'s pad by three', () => {
        const hexes = (list) => list.map((b) => b.toString('hex'));
        const g = new loader.pad.Gip(XBOX_ONE_S);
        assert.deepStrictEqual(hexes(g.start()), ['0520000100', '0520010f06', '0a200203000114', '062003020100']);
        assert.deepStrictEqual(hexes(g.start()), ['0520040100', '0520050f06', '0a200603000114', '062007020100'], 'asked again: the count goes on');
        assert.deepStrictEqual(hexes(new loader.pad.Gip({ vid: 0x0e6f, pid: 0x02a4 }).start()), ['0520000100', '0a200103000114', '062002020100']);
    });
    await check('gamepad: an Xbox pad\'s report is its buttons; the left stick is the D-pad too; anything else is no report', () => {
        const g = new loader.pad.Gip(XBOX_ONE_S), P = loader.pad.PAD, far = loader.pad.STICK + 1;
        const b = (d) => g.packet(d).buttons;
        assert.strictEqual(b(report(0, 0)), 0);
        [[0x04, 0, P.START], [0x08, 0, P.SELECT], [0x10, 0, P.A], [0x20, 0, P.B], [0x40, 0, P.X], [0x80, 0, P.Y], [0, 0x01, P.UP], [0, 0x02, P.DOWN],
            [0, 0x04, P.LEFT], [0, 0x08, P.RIGHT], [0, 0x10, P.L], [0, 0x20, P.R], [0x01, 0xc0, 0]].forEach((t) => assert.strictEqual(b(report(t[0], t[1])), t[2], 'bytes ' + t[0] + ' ' + t[1]));
        assert.strictEqual(b(report(0x50, 0x09)), P.A | P.X | P.UP | P.RIGHT);
        assert.strictEqual(b(report(0, 0, far, 0)), P.RIGHT);
        assert.strictEqual(b(report(0, 0, -far, far)), P.LEFT | P.UP, 'up is the greater number');
        assert.strictEqual(b(report(0, 0, 0, -far)), P.DOWN);
        assert.strictEqual(b(report(0, 0, far - 2, 2 - far)), 0, 'a stick at rest, or not far out');
        assert.strictEqual(b(report(0x10, 0).slice(0, 8)), P.A, 'a report without the sticks');
        [Buffer.alloc(0), Buffer.from([0x20, 0, 1]), Buffer.from([0x20, 0, 1, 2, 0x10]), Buffer.from([0x03, 0x20, 1, 4, 0x80, 0, 0, 0]), null].forEach((d) => assert.deepStrictEqual(g.packet(d), {}));
        // what an Xbox One S pad sent, read through nes-usbpipe, once it was switched on: its report with nothing held and
        // the sticks where they rest (a little off the middle), and every 20 seconds a packet that is no report
        assert.strictEqual(b(Buffer.from('20000c0e0000000000004906a7027c020cf8', 'hex')), 0);
        assert.deepStrictEqual(g.packet(Buffer.from('0320430480010000', 'hex')), {});
    });
    await check('gamepad: the packets a real Xbox One S pad sent for its buttons and its left stick are read as those', () => {
        // (captured through loader/nes-usbpipe with tools/pad-try.js --raw, a button or a direction held at a time)
        const g = new loader.pad.Gip(XBOX_ONE_S), P = loader.pad.PAD;
        const sent = {
            '2000230e8000000000004906a7027c020cf8': P.Y, '2000410e0400000000004906a7027c020cf8': P.START, '2000470e0800000000004906a7027c020cf8': P.SELECT,
            '20002f0e0002000000004906a7027c020cf8': P.DOWN, '20004f0e00100000000049062c027c020cf8': P.L, '20005e0e10080000000049062c027c020cf8': P.A | P.RIGHT,
            '2000ee0e0000000000004800004f6e051cfa': P.UP, '2000550e0000000000005f05dda86e051cfa': P.DOWN,           // the stick: up, down,
            '20009f0e0000000000009c8f79fd6e051cfa': P.LEFT, '2000d50e000000000000f84954036e051cfa': P.RIGHT,        // left, right
        };
        Object.keys(sent).forEach((hex) => assert.strictEqual(g.packet(Buffer.from(hex, 'hex')).buttons, sent[hex], hex));
        // its Xbox button, pressed and let go: each wants its own answer, and got it
        assert.strictEqual(g.packet(Buffer.from('07300102015b', 'hex')).send[0].toString('hex'), '01200109000720020000000000');
        assert.strictEqual(g.packet(Buffer.from('07300202005b', 'hex')).send[0].toString('hex'), '01200209000720020000000000');
    });
    await check('gamepad: the whole pad, for a program that wants it: both sticks, both triggers, the sticks pressed in, and the D-pad apart from the stick', () => {
        const g = new loader.pad.Gip(XBOX_ONE_S), P = loader.pad.PAD, F = loader.pad.PAD_FULL, far = loader.pad.STICK + 1;
        Object.keys(P).forEach((k) => assert.strictEqual(F[k], P[k], k + ' is the same bit in both'));
        assert(F.LS && F.RS && F.LS !== F.RS && !Object.keys(P).some((k) => P[k] & (F.LS | F.RS)), 'the sticks pressed in are bits of their own');
        let r = g.packet(whole(0x10, 0xc1, 300, 1023, -far, far, 32767, -32768));
        assert.deepStrictEqual(r.state, { buttons: P.A | P.UP | F.LS | F.RS, lt: 300, rt: 1023, lx: -far, ly: far, rx: 32767, ry: -32768 });
        assert.strictEqual(r.buttons, P.A | P.UP | P.LEFT, 'the NES app\'s buttons: the left stick is the D-pad too, a stick pressed in is nothing');
        r = g.packet(whole(0, 0, 0, 0, far, -far, 0, 0));
        assert.strictEqual(r.state.buttons, 0, 'a stick held out is no button of the whole pad');
        assert.strictEqual(r.buttons, P.RIGHT | P.DOWN);
        r = g.packet(whole(0, 0, 0xffff, 2000, 0, 0, 0, 0));
        assert(r.state.lt === loader.pad.TRIGGER_MAX && r.state.rt === loader.pad.TRIGGER_MAX && loader.pad.TRIGGER_MAX === 1023, 'a trigger is never more than all the way');
        // a report cut short tells what it has
        assert.deepStrictEqual(g.packet(whole(0x20, 0, 5, 6, 7, 8, 9, 10).slice(0, 8)).state, { buttons: P.B, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 });
        assert.deepStrictEqual(g.packet(whole(0x20, 0, 5, 6, 7, 8, 9, 10).slice(0, 14)).state, { buttons: P.B, lt: 5, rt: 6, lx: 7, ly: 8, rx: 0, ry: 0 });
        // what a real Xbox One S pad sent (tools/pad-try.js --raw): its right trigger pulled all the way; its right
        // stick full right, and far out another way; its left stick at each of its four ends; A with the D-pad's
        // right. Its left trigger and its sticks pressed in were not among what it sent.
        const sent = {
            '20007d0e00000000ff03610c46020f05d9f8': { buttons: 0, lt: 0, rt: 1023, lx: 3169, ly: 582, rx: 1295, ry: -1831 },
            '2000400e000000000000610c4602ff7fca03': { buttons: 0, lt: 0, rt: 0, lx: 3169, ly: 582, rx: 32767, ry: 970 },
            '2000620e000000000000610c4602c16a5fa1': { buttons: 0, lt: 0, rt: 0, lx: 3169, ly: 582, rx: 27329, ry: -24225 },
            '2000fa0e000000000000ff7fdbf86e051cfa': { buttons: 0, lt: 0, rt: 0, lx: 32767, ly: -1829, rx: 1390, ry: -1508 },
            '2000a00e00000000000000802cfd6e051cfa': { buttons: 0, lt: 0, rt: 0, lx: -32768, ly: -724, rx: 1390, ry: -1508 },
            '2000f10e00000000000014fdff7f6e051cfa': { buttons: 0, lt: 0, rt: 0, lx: -748, ly: 32767, rx: 1390, ry: -1508 },
            '2000570e000000000000820000806e051cfa': { buttons: 0, lt: 0, rt: 0, lx: 130, ly: -32768, rx: 1390, ry: -1508 },
            '20005e0e10080000000049062c027c020cf8': { buttons: P.A | P.RIGHT, lt: 0, rt: 0, lx: 1609, ly: 556, rx: 636, ry: -2036 },
        };
        Object.keys(sent).forEach((hex) => assert.deepStrictEqual(g.packet(Buffer.from(hex, 'hex')).state, sent[hex], hex));
    });
    await check('gamepad: the Xbox button\'s report is acknowledged; a pad that says hello later is switched on again, its buttons let go', () => {
        let t = 0;
        const g = new loader.pad.Gip(XBOX_ONE_S, () => t);
        g.start();
        assert.deepStrictEqual(g.packet(Buffer.from('07302a02015b', 'hex')).send.map((b) => b.toString('hex')), ['01202a09000720020000000000']);
        assert.deepStrictEqual(g.packet(Buffer.from('07202a02005b', 'hex')), {}, 'one that asks for no acknowledgement');
        const hello = Buffer.from('02200a1c7eed8be0', 'hex');
        assert.deepStrictEqual(g.packet(hello), {}, 'hello at the start: it is being switched on');
        t += 5000;
        const r = g.packet(hello);
        assert(r.buttons === 0 && r.send.length === 4 && r.send[0].toString('hex') === '0520040100', JSON.stringify(r));
        assert.deepStrictEqual(r.state, { buttons: 0, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 }, 'and its sticks and triggers');
        assert.deepStrictEqual(g.packet(hello), {}, 'and not again at once');
    });
    await check('gamepad: found on the USB bus as the head unit lists an Xbox One S pad; one a kernel driver has, or another device, is not', () => {
        // (as read on a head unit with the pad plugged in: probe-controller.txt)
        const iface = (cls, sub, proto, n) => ({ bInterfaceClass: cls, bInterfaceSubClass: sub, bInterfaceProtocol: proto, bInterfaceNumber: n });
        const tree = {
            usb1: { busnum: '1', devnum: '1', idVendor: '1d6b', idProduct: '0002', product: 'xHCI Host Controller' },
            '1-0:1.0': Object.assign(iface('09', '00', '00', '00'), { driver: '' }),
            '1-3': { busnum: '1', devnum: '2', idVendor: '0424', idProduct: '4502' },
            '1-3:1.0': Object.assign(iface('09', '00', '01', '00'), { driver: '' }),
            '1-3.1': { busnum: '1', devnum: '4', idVendor: '045e', idProduct: '02ea', product: 'Controller', manufacturer: 'Microsoft' },
            '1-3.1:1.0': Object.assign(iface('ff', '47', 'd0', '00'), { 'ep_02/bEndpointAddress': '02', 'ep_02/bmAttributes': '03', 'ep_02/wMaxPacketSize': '0040', 'ep_82/bEndpointAddress': '82', 'ep_82/bmAttributes': '03', 'ep_82/wMaxPacketSize': '0040' }),
            '1-3.1:1.1': iface('ff', '47', 'd0', '01'),
            '1-3.1:1.2': iface('ff', '47', 'd0', '02'),
            '1-3.3': { busnum: '1', devnum: '3', idVendor: '0424', idProduct: '2530', product: 'Bridge device' },
            '1-3.3:1.0': iface('ff', '00', '00', '00'),
        };
        const SYS = '/sys/bus/usb/devices';
        const entry = (file) => { const rel = file.slice(SYS.length + 1), i = rel.indexOf('/'); return [tree[i < 0 ? rel : rel.slice(0, i)], i < 0 ? null : rel.slice(i + 1)]; };
        const io = {
            list: (dir) => { if (dir === SYS) return Object.keys(tree); const e = entry(dir)[0]; return e ? Object.keys(e).map((k) => k.split('/')[0]).filter((k, i, all) => all.indexOf(k) === i) : []; },
            read: (file) => { const e = entry(file); return e[0] && e[0][e[1]] !== undefined ? e[0][e[1]] : null; },
            has: (file) => { const e = entry(file); return !!e[0] && e[0][e[1]] !== undefined; },
        };
        assert.deepStrictEqual(loader.pad.find({ io }), [{ kind: 'gip', node: '/dev/bus/usb/001/004', iface: 0, epIn: 0x82, epOut: 0x02, packet: 64, vid: 0x045e, pid: 0x02ea, name: 'Controller' }]);
        tree['1-3.1:1.0'].driver = '';                         // (a PC: its kernel's own driver has the pad)
        assert.deepStrictEqual(loader.pad.find({ io }), []);
        delete tree['1-3.1:1.0'].driver;
        delete tree['1-3.1:1.0']['ep_02/bEndpointAddress'];
        assert.deepStrictEqual(loader.pad.find({ io }), [], 'a pad that takes no packets cannot be switched on');
        assert.deepStrictEqual(loader.pad.find({ sys: path.join(os.tmpdir(), 'nes-test-no-such-folder') }), [], 'no USB bus to look at (a PC that is not Linux)');
    });
    await check('gamepad: the app knows the loader\'s buttons, and makes the NES pad of an Xbox pad\'s', () => {
        assert.deepStrictEqual(PAD, loader.pad.PAD);
        assert.strictEqual(toNes(PAD.UP | PAD.A), BTN.UP | BTN.A);
        assert.strictEqual(toNes(PAD.B), BTN.A);
        assert.strictEqual(toNes(PAD.X), BTN.B);
        assert.strictEqual(toNes(PAD.Y | PAD.LEFT | PAD.DOWN), BTN.B | BTN.LEFT | BTN.DOWN);
        assert.strictEqual(toNes(PAD.START | PAD.SELECT | PAD.RIGHT), BTN.START | BTN.SELECT | BTN.RIGHT);
        assert.strictEqual(toNes(PAD.L | PAD.R), 0);
    });

    /* ---------- games and saves ---------- */
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nes-test-'));
    const other = Buffer.concat([rom, Buffer.from('another')]);
    await check('library: games from the app\'s packs and from the data folder, by title; a later place wins', () => {
        writePack(path.join(tmp, 'games.pack'), { 'Snake.nes': rom, 'alpha_run.nes': rom });
        writePack(path.join(tmp, 'roms.pack'), { 'Zebra Quest (USA).nes': rom, 'alpha_run.nes': other, 'README.txt': Buffer.from('x') });
        fs.mkdirSync(path.join(tmp, 'roms'));
        fs.writeFileSync(path.join(tmp, 'roms', 'Middle Game [!].NES'), rom);
        fs.writeFileSync(path.join(tmp, 'roms', 'SNAKE.NES'), other);
        fs.writeFileSync(path.join(tmp, 'roms', 'notes.txt'), 'x');
        const lib = new Library({ packs: [path.join(tmp, 'games.pack'), path.join(tmp, 'roms.pack'), path.join(tmp, 'no.pack')], dirs: [path.join(tmp, 'roms'), path.join(tmp, 'none')], dataDir: tmp, log });
        assert.deepStrictEqual(lib.scan().map((g) => g.title), ['alpha run', 'Middle Game', 'SNAKE', 'Zebra Quest']);
        assert.deepStrictEqual(lib.games.map((g) => lib.read(g).equals(other)), [true, false, true, false], 'the same name in a later pack or a folder was not the one read');
        assert(lib.read(lib.games[1]).equals(rom) && lib.read(lib.games[3]).equals(rom));
        assert.strictEqual(titleOf('Some Game (Europe) (Rev 1) [b2].nes'), 'Some Game');
    });
    await check('library: games in a folder "nes" on a USB stick are there while the stick is', () => {
        const media = path.join(tmp, 'media'), mk = (p) => { p.split('/').reduce((d, part) => { const n = path.join(d, part); if (!fs.existsSync(n)) fs.mkdirSync(n); return n; }, media); };
        fs.mkdirSync(media);
        mk('STICK/nes'); mk('MUSIC/albums'); mk('OTHER/NES'); mk('OTHER/nes2');
        fs.writeFileSync(path.join(media, 'STICK', 'nes', 'Stick Game.nes'), rom);
        fs.writeFileSync(path.join(media, 'OTHER', 'NES', 'Other Game.nes'), rom);
        fs.writeFileSync(path.join(media, 'MUSIC', 'nes'), 'a file, not a folder');
        const names = ['nes', 'NES', 'Nes'], roots = [media, path.join(tmp, 'no-such-root')];
        const found = usbFolders(roots, names);
        assert.deepStrictEqual(found.dirs.map((d) => path.relative(media, d).replace(/\\/g, '/')).sort(), ['OTHER/NES', 'STICK/nes']);
        assert.deepStrictEqual(found.errors, [], 'a stick without the folder, or no stick at all, is no error');
        const lib = new Library({ packs: [], dirs: [], more: () => usbFolders(roots, names).dirs, dataDir: tmp, log });
        assert.deepStrictEqual(lib.scan().map((g) => g.title), ['Other Game', 'Stick Game']);
        assert(lib.read(lib.games[1]).equals(rom));
        fs.unlinkSync(path.join(media, 'STICK', 'nes', 'Stick Game.nes'));
        fs.rmdirSync(path.join(media, 'STICK', 'nes'));
        assert.deepStrictEqual(lib.scan().map((g) => g.title), ['Other Game'], 'the stick is out: its games are still listed');
    });
    await check('library: state, battery memory and the game played last are kept per game', () => {
        const lib = new Library({ packs: [path.join(tmp, 'roms.pack')], dirs: [path.join(tmp, 'roms')], dataDir: tmp, log });
        const a = lib.scan()[0], b = lib.games[1];
        assert(lib.state(a) === null && lib.sram(a) === null && lib.last() === null);
        assert(lib.setState(a, Buffer.from('state-a')) && lib.setSram(b, Buffer.from('sram-b')));
        lib.setLast(b);
        const again = new Library({ packs: [path.join(tmp, 'roms.pack')], dirs: [path.join(tmp, 'roms')], dataDir: tmp, log });
        again.scan();
        assert.strictEqual(String(again.state(again.byId(a.id))), 'state-a');
        assert.strictEqual(String(again.sram(again.byId(b.id))), 'sram-b');
        assert(again.state(again.byId(b.id)) === null);
        assert.strictEqual(again.last().id, b.id);
        again.dropState(again.byId(a.id));
        assert(again.state(again.byId(a.id)) === null);
        assert(!fs.readdirSync(path.join(tmp, 'saves')).some((f) => /\.tmp$/.test(f)), 'a temporary file was left');
    });

    /* ---------- the games' covers: a PNG into pixels (png.js), the pictures on the cards (covers.js), their words (cards.js) ---------- */
    const soon = async (what, fn) => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('never: ' + what); };
    /**
     * A PNG as a picture program writes one: lines: its rows as they are before packing (the samples, bit for bit);
     * o: { filters: [how each row is packed, 0..4, in turn], palette, clear (tRNS), interlace, says: [w, h] to claim, raw: in place of the rows }
     */
    const pngOf = (w, h, type, depth, lines, o) => {
        o = o || {};
        const bits = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type] * depth, row = Math.ceil(w * bits / 8), step = Math.max(1, bits >> 3), raw = Buffer.alloc((row + 1) * h);
        for (let y = 0; y < h && !o.raw; y++) {
            const kind = o.filters ? o.filters[y % o.filters.length] : 0, at = y * (row + 1);
            raw[at] = kind;
            for (let x = 0; x < row; x++) {
                const a = x >= step ? lines[y][x - step] : 0, c = y ? lines[y - 1][x] : 0, d = y && x >= step ? lines[y - 1][x - step] : 0;
                let sub = 0;
                if (kind === 1) sub = a; else if (kind === 2) sub = c; else if (kind === 3) sub = (a + c) >> 1;
                else if (kind === 4) { const q = a + c - d, qa = Math.abs(q - a), qc = Math.abs(q - c), qd = Math.abs(q - d); sub = qa <= qc && qa <= qd ? a : qc <= qd ? c : d; }
                raw[at + 1 + x] = (lines[y][x] - sub) & 255;
            }
        }
        const chunk = (name, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(name, 4, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(png.crc32(b, 4, 8 + data.length), 8 + data.length); return b; };
        const head = Buffer.alloc(13);
        head.writeUInt32BE(o.says ? o.says[0] : w, 0); head.writeUInt32BE(o.says ? o.says[1] : h, 4);
        head[8] = depth; head[9] = type; head[12] = o.interlace ? 1 : 0;
        const packed = zlib.deflateSync(o.raw || raw), cut = packed.length >> 1, parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head)];
        if (o.palette) parts.push(chunk('PLTE', Buffer.from(o.palette)));
        if (o.clear) parts.push(chunk('tRNS', Buffer.from(o.clear)));
        // (the packed pixels in two pieces, as a writer may, and a note in between that is nobody's business)
        parts.push(chunk('IDAT', packed.slice(0, cut)), chunk('IDAT', packed.slice(cut)), chunk('tEXt', Buffer.from('Comment\0made for a test')), chunk('IEND', Buffer.alloc(0)));
        return Buffer.concat(parts);
    };
    /** a picture of one colour per quarter, as RGBA pixels: something to tell apart from any other by its seed */
    const swatch = (w, h, seed) => {
        const px = Buffer.alloc(w * h * 4), tones = noise(12, seed);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const q = (y * 2 >= h ? 2 : 0) + (x * 2 >= w ? 1 : 0), o = (y * w + x) * 4; px[o] = tones[q * 3]; px[o + 1] = tones[q * 3 + 1]; px[o + 2] = tones[q * 3 + 2]; px[o + 3] = 255; }
        return px;
    };
    await check('png: a picture of each kind is read to the same pixels: RGB and RGBA of 8 and 16 bits, grey, grey with alpha, a palette of 8, 4 and 1 bits with see-through colours; each row packed any of the five ways', async () => {
        const w = 5, h = 6, all = [0, 1, 2, 3, 4];
        const rows = (n, seed, mask) => { const b = noise(n * h, seed); return Array.from({ length: h }, (q, y) => { const line = b.slice(y * n, y * n + n); if (mask !== undefined) for (let i = 0; i < n; i++) line[i] &= mask; return line; }); };
        const each = (lines, fn) => { const px = Buffer.alloc(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Buffer.from(fn(lines[y], x)).copy(px, (y * w + x) * 4); return px; };
        const palette = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120], clear = [0, 128];
        const ink = (v) => [palette[v * 3], palette[v * 3 + 1], palette[v * 3 + 2], v < clear.length ? clear[v] : 255];
        const kinds = [
            ['RGBA', 6, 8, rows(20, 1), (l, x) => [l[x * 4], l[x * 4 + 1], l[x * 4 + 2], l[x * 4 + 3]]],
            ['RGB', 2, 8, rows(15, 2), (l, x) => [l[x * 3], l[x * 3 + 1], l[x * 3 + 2], 255]],
            ['RGBA of 16 bits', 6, 16, rows(40, 3), (l, x) => [l[x * 8], l[x * 8 + 2], l[x * 8 + 4], l[x * 8 + 6]]],
            ['RGB of 16 bits', 2, 16, rows(30, 4), (l, x) => [l[x * 6], l[x * 6 + 2], l[x * 6 + 4], 255]],
            ['grey', 0, 8, rows(5, 5), (l, x) => [l[x], l[x], l[x], 255]],
            ['grey of 16 bits', 0, 16, rows(10, 6), (l, x) => [l[x * 2], l[x * 2], l[x * 2], 255]],
            ['grey of 2 bits', 0, 2, rows(2, 7), (l, x) => { const v = Math.round(((l[x >> 2] >> (6 - (x & 3) * 2)) & 3) * 85); return [v, v, v, 255]; }],
            ['grey with alpha', 4, 8, rows(10, 8), (l, x) => [l[x * 2], l[x * 2], l[x * 2], l[x * 2 + 1]]],
            ['a palette', 3, 8, rows(5, 9, 3), (l, x) => ink(l[x]), { palette, clear }],
            ['a palette of 4 bits', 3, 4, rows(3, 10, 0x33), (l, x) => ink((l[x >> 1] >> (x & 1 ? 0 : 4)) & 15), { palette, clear }],
            ['a palette of 1 bit', 3, 1, rows(1, 11), (l, x) => ink((l[0] >> (7 - x)) & 1), { palette, clear }],
        ];
        for (const k of kinds) {
            const file = pngOf(w, h, k[1], k[2], k[3], Object.assign({ filters: all }, k[5])), head = png.info(file);
            assert.deepStrictEqual([head.w, head.h, head.type, head.depth], [w, h, k[1], k[2]], k[0]);
            const pic = await png.decode(file, { w: 16, h: 16, bytes: 4096 });
            assert(pic.w === w && pic.h === h && pic.px.equals(each(k[3], k[4])), k[0] + ' came out as other pixels');
        }
        // and the app's own: what it writes, it reads; the loader takes it for a cover, any reader for a PNG
        const px = swatch(40, 28, 77), mine = png.encode(40, 28, px);
        assert((await png.decode(mine)).px.equals(px));
        assert.strictEqual(loader.covers.refuse(mine), null);
        assert.strictEqual(mine.readUInt32BE(mine.length - 4), 0xae426082, 'the checksum of its last part, which is the same in every PNG');
        assert(mine.length < px.length / 8, 'a picture of four colours is ' + mine.length + ' bytes');
    });
    await check('png: one that is no PNG, is interlaced, bigger than asked for, cut short, lies about its size or unpacks to more than it says (64 MB of a few kilobytes) is refused, with the reason', async () => {
        const w = 4, h = 4, lines = Array.from({ length: h }, (q, y) => noise(w * 4, 20 + y)), fine = pngOf(w, h, 6, 8, lines);
        const why = (file, max) => png.decode(file, max).then(() => 'read', (e) => (e.png ? e.message : 'not the picture\'s fault: ' + e.message));
        assert.strictEqual(await why(fine), 'read');
        assert.strictEqual(await why(Buffer.from('GIF89a' + 'x'.repeat(60))), 'not a PNG picture');
        assert.strictEqual(await why(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), noise(200, 3)])), 'not a PNG picture');
        assert.strictEqual(await why(null), 'not a PNG picture');
        assert(/interlaced/.test(await why(pngOf(w, h, 6, 8, lines, { interlace: true }))));
        assert.strictEqual(await why(fine, { w: 3, h: 16 }), 'a picture of 4 x 4 pixels: too big');
        assert.strictEqual(await why(fine, { bytes: fine.length - 1 }), 'a picture file too big');
        assert.strictEqual(await why(fine.slice(0, fine.length - 60)), 'a damaged picture', 'cut short in its pixels');
        assert.strictEqual(await why(fine.slice(0, fine.length - 12)), 'read', 'cut short after them: nothing is missing');
        assert.strictEqual(await why(pngOf(w, h, 6, 8, lines, { says: [4, 5] })), 'a damaged picture', 'fewer rows than it says');
        assert.strictEqual(await why(pngOf(w, h, 6, 8, lines, { says: [4, 3] })), 'a damaged picture (more in it than it says)');
        assert.strictEqual(await why(pngOf(w, h, 6, 8, lines, { raw: Buffer.concat([Buffer.from([9]), noise(w * 4 * h + h - 1, 5)]) })), 'a damaged picture', 'a row packed in no way there is');
        assert.strictEqual(await why(pngOf(w, h, 3, 8, lines.map((l) => l.slice(0, w)))), 'a damaged picture (no palette)');
        assert.strictEqual(await why(pngOf(w, h, 3, 8, lines.map((l) => l.slice(0, w)), { palette: [1, 2, 3, 4, 5, 6] })), 'a damaged picture', 'a colour its palette does not have');
        // the header says 16 x 16; what is packed in it is 64 MB of nothing: given up on at once, without unpacking the rest
        const bomb = pngOf(16, 16, 6, 8, [], { raw: Buffer.alloc(64 << 20) });
        assert(bomb.length < 100000, 'the bomb is ' + bomb.length + ' bytes');
        const before = Date.now();
        assert.strictEqual(await why(bomb, { w: 256, h: 256 }), 'a damaged picture (more in it than it says)');
        assert(Date.now() - before < 3000, 'it took ' + (Date.now() - before) + ' ms');
        assert.strictEqual(loader.covers.refuse(bomb), null, 'the loader, which does not unpack, takes it; the app, which does, refuses it (above)');
    });
    await check('covers: a picture is made small by the mean of what each new pixel covers, never bigger; a card shows it in the middle of a square of its own colour, darkened', () => {
        const pic = { w: 4, h: 2, px: Buffer.from([10, 20, 30, 255, 30, 40, 50, 255, 100, 0, 0, 255, 200, 0, 0, 0,
            20, 30, 40, 255, 40, 50, 60, 255, 0, 0, 0, 0, 0, 0, 0, 0]) };
        const small = fit(pic, 2);
        // (a see-through pixel has no say in the colour: the right half is the one red pixel, a quarter there)
        assert.deepStrictEqual([small.w, small.h, Array.from(small.px)], [2, 1, [25, 35, 45, 255, 100, 0, 0, 64]]);
        assert.strictEqual(fit(pic, 4), pic, 'one that fits is left as it is');
        assert.deepStrictEqual([fit({ w: 1000, h: 10, px: Buffer.alloc(40000) }, 256).w, fit({ w: 1000, h: 10, px: Buffer.alloc(40000) }, 256).h], [256, 3]);
        const sq = well(small, 4), at = (x, y) => Array.from(sq.slice((y * 4 + x) * 4, (y * 4 + x) * 4 + 4));
        // its ground: (25 * 255 + 100 * 64) / 319 = 40 of red and so on, a third as bright
        const ground = [Math.round((25 * 255 + 100 * 64) / 319 * 0.34), Math.round(35 * 255 / 319 * 0.34), Math.round(45 * 255 / 319 * 0.34)];
        assert.strictEqual(sq.length, 64);
        assert.deepStrictEqual(at(0, 0), ground.concat(255));
        assert.deepStrictEqual(at(1, 1), [25, 35, 45, 255], 'the picture, in the middle');
        assert.deepStrictEqual(at(2, 1), [0, 1, 2].map((c) => Math.round(([100, 0, 0][c] * 64 + ground[c] * 191) / 255)).concat(255), 'what is half see-through lets the ground through');
        assert.deepStrictEqual(at(3, 3), ground.concat(255));
        for (let i = 3; i < 64; i += 4) assert.strictEqual(sq[i], 255, 'the renderer takes no see-through picture');
        assert.deepStrictEqual(Array.from(well({ w: 1, h: 1, px: Buffer.from([9, 9, 9, 0]) }, 1)), [18, 21, 26, 255], 'see-through all over: the cards\' own dark');
    });
    const coverDir = path.join(tmp, 'covers');
    await check('covers: a game\'s cover is read between frames and handed to the renderer as a square of 256; the page being drawn first, in the order it asks; a broken one is tried once', async () => {
        fs.mkdirSync(coverDir);
        const names = Array.from({ length: SLOTS + 2 }, (q, i) => 'Game ' + i);
        names.forEach((n, i) => fs.writeFileSync(path.join(coverDir, n + '.png'), png.encode(64, 48, swatch(64, 48, 100 + i))));
        fs.writeFileSync(path.join(coverDir, 'Broken.png'), png.encode(64, 48, swatch(64, 48, 1)).slice(0, 90));
        fs.writeFileSync(path.join(coverDir, 'Huge.png'), pngOf(300, 2, 6, 8, [noise(1200, 1), noise(1200, 2)]));
        const game = (n) => ({ id: n.replace(/ /g, '_'), title: n, cover: path.join(coverDir, n + '.png') });
        const g = names.map(game), set = [], warned = [];
        let changed = 0;
        const covers = new Covers({ dir: coverDir, setImage: (id, w, h, px) => set.push({ id, w, h, px: Buffer.from(px) }), log: { warn: (m) => warned.push(m) }, onChange: () => changed++ });
        assert.strictEqual(covers.id({ id: 'none', title: 'None' }), 0, 'a game without a cover');
        assert.strictEqual(covers.id(null), 0);
        covers.frame();
        assert.deepStrictEqual([covers.id(g[0]), covers.id(g[1]), covers.id(g[2])], [0, 0, 0], 'not there yet: the card shows its tile');
        await soon('the three', () => set.length === 3);
        assert.deepStrictEqual(set.map((q) => [q.id, q.w, q.h, q.px.length]), [0, 1, 2].map((i) => [FIRST + i, SIDE, SIDE, SIDE * SIDE * 4]));
        assert.deepStrictEqual([covers.id(g[0]), covers.id(g[1]), covers.id(g[2]), changed, covers.rev], [FIRST, FIRST + 1, FIRST + 2, 3, 3]);
        // the picture in the middle (64 x 48 in 256 x 256: from 96, 104), its own colours, on its darkened ground
        const px = swatch(64, 48, 100), o = (104 * SIDE + 96) * 4, edge = set[0].px.slice(0, 4);
        assert(set[0].px.slice(o, o + 4).equals(px.slice(0, 4)) && !edge.equals(px.slice(0, 4)) && edge[3] === 255);
        // a page asks for two; before the first is read the page moves on and asks for another: that one is next
        covers.frame();
        covers.id(g[3]); covers.id(g[4]);
        covers.frame();
        covers.id(g[5]);
        await soon('the next three', () => set.length === 6);
        assert.deepStrictEqual(set.slice(3).map((q) => q.id), [FIRST + 3, FIRST + 5, FIRST + 4]);
        // no more are held than the renderer is asked to keep: the one not asked for longest makes room
        covers.frame();
        for (let i = 6; i < SLOTS; i++) covers.id(g[i]);
        await soon('all the slots', () => set.length === SLOTS);
        for (let i = 1; i < SLOTS; i++) assert(covers.id(g[i]) > 0);          // (all but the first were on a page since)
        assert.strictEqual(covers.id(g[SLOTS]), 0);
        await soon('one more', () => set.length === SLOTS + 1);
        assert.deepStrictEqual([set[SLOTS].id, covers.id(g[SLOTS]), covers.id(g[1])], [FIRST, FIRST, FIRST + 1], 'it has the place of the first');
        assert.strictEqual(covers.id(g[0]), 0, 'and the first is read anew when it is asked for');
        await soon('the first again', () => set.length === SLOTS + 2);
        assert.deepStrictEqual([set[SLOTS + 1].id, covers.id(g[0])], [FIRST + 2, FIRST + 2]);
        assert(set.every((q) => q.id >= FIRST && q.id < FIRST + SLOTS));
        // what cannot be read, or is no cover by its size: its card keeps the tile, and it is not read at every frame
        const broken = game('Broken'), huge = game('Huge');
        for (let i = 0; i < 5; i++) { assert.strictEqual(covers.id(broken) + covers.id(huge), 0); await new Promise((r) => setTimeout(r, 20)); }
        await soon('the warnings', () => warned.length === 2);
        assert(/Broken\.png: a damaged picture/.test(warned.join(' | ')) && /Huge\.png: a picture of 300 x 2 pixels: too big/.test(warned.join(' | ')), warned.join(' | '));
        assert.strictEqual(set.length, SLOTS + 2);
        // games came from a phone: every cover may be another file now
        const rev = covers.rev;
        fs.writeFileSync(path.join(coverDir, 'Broken.png'), png.encode(8, 8, swatch(8, 8, 5)));
        covers.reset();
        assert(covers.rev > rev);
        assert.deepStrictEqual([covers.id(g[1]), covers.id(broken)], [0, 0]);
        await soon('read anew', () => set.length === SLOTS + 4);
        assert(covers.id(g[1]) > 0 && covers.id(broken) > 0 && covers.id(broken) !== covers.id(g[1]));
    });
    await check('covers: an app whose covers are not its own files says where their bytes come from; a picture too big for a card is made small each time, and nothing is kept', async () => {
        const asked = [], set = [], kept = path.join(tmp, 'covers-none');
        const bytes = { 'cover:a': png.encode(64, 48, swatch(64, 48, 41)), 'art:b': png.encode(512, 384, swatch(512, 384, 42)), 'cover:c': png.encode(512, 384, swatch(512, 384, 43)) };
        const covers = new Covers({ dir: kept, setImage: (id, w, h, px) => set.push(Buffer.from(px)), log: { warn() {} },
            read: (what, max, game) => { asked.push([what, max, game.id]); return bytes[what] ? Promise.resolve(bytes[what]) : Promise.reject(new Error('not there')); } });
        const a = { id: 'a', cover: 'cover:a' }, b = { id: 'b', art: 'art:b' }, c = { id: 'c', cover: 'cover:c' }, d = { id: 'd', cover: 'cover:d' };
        covers.frame();
        [a, b, c, d].forEach((g) => covers.id(g));
        await soon('the two that can be shown', () => set.length === 2 && asked.length === 4);
        assert.deepStrictEqual(asked.map((q) => q[0] + ' ' + q[2] + ' ' + (q[1] >> 10)), ['cover:a a 320', 'art:b b 2048', 'cover:c c 320', 'cover:d d 320']);
        assert(covers.id(a) > 0 && covers.id(b) > 0 && covers.id(c) === 0 && covers.id(d) === 0, 'a cover bigger than a card is no cover; one that is not there neither');
        assert(set[1].equals(well(fit({ w: 512, h: 384, px: swatch(512, 384, 42) }, SIDE), SIDE)));
        assert(!fs.existsSync(kept), 'a covers folder was made');
    });
    await check('covers: a .png named as its game beside it on a USB stick is its cover: made small once, kept in the covers folder, and found there from then on', async () => {
        const stick = path.join(tmp, 'stick-art'), kept = path.join(tmp, 'covers-kept');
        fs.mkdirSync(stick);
        fs.writeFileSync(path.join(stick, 'Boxed Game (USA).nes'), rom);
        fs.writeFileSync(path.join(stick, 'boxed game (usa).PNG'), png.encode(512, 384, swatch(512, 384, 9)));
        fs.writeFileSync(path.join(stick, 'Bare Game.nes'), rom);
        fs.writeFileSync(path.join(stick, 'holiday.png'), png.encode(8, 8, swatch(8, 8, 2)));
        const lib = new Library({ packs: [], dirs: [stick], dataDir: tmp, coverDir: kept, log });
        const found = lib.scan();
        assert.deepStrictEqual(found.map((g) => [g.title, g.cover, g.art && path.basename(g.art)]), [['Bare Game', null, null], ['Boxed Game', null, 'boxed game (usa).PNG']]);
        const set = [], covers = new Covers({ dir: kept, setImage: (id, w, h, px) => set.push(Buffer.from(px)), log });
        assert.strictEqual(covers.id(found[0]) + covers.id(found[1]), 0);
        await soon('the cover', () => set.length === 1);
        const small = await png.decode(fs.readFileSync(path.join(kept, 'boxed game (usa).PNG')), { w: SIDE, h: SIDE });
        assert.deepStrictEqual([small.w, small.h], [256, 192]);
        assert(small.px.slice(0, 4).equals(swatch(512, 384, 9).slice(0, 4)), 'its colours');
        assert(set[0].equals(well(small, SIDE)), 'what the card shows is what was kept');
        assert.deepStrictEqual(fs.readdirSync(kept), ['boxed game (usa).PNG'], 'the covers folder');
        const again = lib.scan();
        assert.strictEqual(again[1].cover, path.join(kept, 'boxed game (usa).PNG'), 'at the next look it is the game\'s cover');
        assert(covers.id(found[1]) > 0);
    });
    await check('cards: a card says what is kept of its game and where the game is; it carries on with a game that has a place to carry on from, and has "Start over" for that one alone', () => {
        let resume = true, live = null;
        const card = cards({ lib: { size: (g) => g.bytes }, romDir: '/car/roms', resume: () => resume, live: (g) => g === live });
        const own = { file: 'Snake.nes', pack: {}, dir: null, bytes: null, state: false, sram: false };
        const car = { file: 'Long Quest.nes', dir: '/car/roms', bytes: 262160, state: true, sram: true };
        const usb = { file: 'Stick Game.nes', dir: '/media/STICK/nes', zip: 'Collection.zip', bytes: null, state: false, sram: true };
        const dot = '·';
        assert.deepStrictEqual(card.about(own, false), { tag: 'Not played yet', lines: ['Not played yet', 'Comes with the app'], note: 'Comes with the app' });
        assert.deepStrictEqual(card.about(car, true), { tag: 'Played last', lines: ['Saved game ' + dot + ' battery save', 'On the car ' + dot + ' 256 KB'], note: 'Saved game ' + dot + ' battery save' });
        assert.strictEqual(card.about(car, false).tag, 'Saved game');
        assert.deepStrictEqual(card.about(usb, false), { tag: 'Battery save', lines: ['Battery save', 'USB stick ' + dot + ' in a .zip'], note: 'USB stick' });
        assert.strictEqual(card.about(Object.assign({}, usb, { state: true }), false).note, 'USB stick ' + dot + ' saved game');
        const labels = (g) => card.actions(g).map((a) => a.id + ':' + a.label);
        assert.deepStrictEqual([labels(own), labels(car), labels(usb)], [['play:Play'], ['play:Continue', 'fresh:Start over'], ['play:Play']]);
        resume = false;
        assert.deepStrictEqual(labels(car), ['play:Play'], 'the setting "carry on" is off: every game starts from its beginning');
        live = usb;
        assert.deepStrictEqual(labels(usb), ['play:Continue', 'fresh:Start over'], 'the game the console holds is carried on with');
        assert.deepStrictEqual([require(path.join(ROOT, 'app/cards')).size(300), require(path.join(ROOT, 'app/cards')).size(524288), require(path.join(ROOT, 'app/cards')).size(1048576)], ['1 KB', '512 KB', '1.0 MB']);
    });
    await check('add games: the page says what to scan and what came in, a game with its cover or without; or why there is nothing to scan', () => {
        assert.deepStrictEqual(addpage.told({ name: 'A.nes', cover: true }), ['A.nes', 'Added, with its cover', false]);
        assert.deepStrictEqual(addpage.told({ name: 'A.nes', replaced: true }), ['A.nes', 'Replaced', false]);
        assert.deepStrictEqual(addpage.told({ name: 'A.nes', cover: false }), ['A.nes', 'Added. No cover found by its name: pick a picture on the phone', false]);
        assert.deepStrictEqual(addpage.told({ name: 'A.nes', coverOnly: true, cover: true }), ['A.nes', 'Its cover is here', false]);
        assert.deepStrictEqual(addpage.told({ name: 'A.nes', removed: true, cover: true }), ['A.nes', 'Removed', false]);
        assert.deepStrictEqual(addpage.told({ name: 'notes.txt', refused: 'not a game' }), ['notes.txt', 'Not taken: not a game', true]);
        assert.deepStrictEqual(addpage.told({ name: 'scph1001.bin', bios: true }), ['scph1001.bin', 'A console BIOS, added', false]);
        const words = { files: '.nes files, or .zip files of them', loader: 'NES game loader', folder: 'nes' };
        const page = { url: 'http://192.168.0.1:8493/0123456789abcdef0123/', nets: [{ kind: 'car' }], saved: [{ name: 'Old.nes' }, { name: 'One.nes', cover: true }, { name: 'Two.nes', cover: false }, { name: 'notes.txt', refused: 'not an NES game' }] };
        const said = (o) => { const p = paper(); p.squares = 0; p.fillRect = () => { p.squares++; return p; }; addpage.draw(p, 84, 76, 1, 1836, 512, Object.assign({ words }, o)); return p; };
        let p = said({ state: { step: 'open', page } });
        ['Scan with your phone', 'The phone on the car\'s Wi-Fi (wireless CarPlay, or its hotspot)', 'Scan the code with the camera and pick your games: .nes files, or .zip files of them', page.url,
            'One.nes', 'Added, with its cover', 'Two.nes', 'notes.txt', 'Not taken: not an NES game'].forEach((t) => assert(p.said.indexOf(t) >= 0, t + ' is not said: ' + p.said.join(' | ')));
        assert(p.said.indexOf('Old.nes') < 0 && p.squares > 100, 'the last three, and a code of ' + p.squares + ' runs');
        p = said({ state: { step: 'open', page: Object.assign({}, page, { nets: [{ kind: 'joined' }, { kind: 'car' }], saved: [] }) }, joined: true });
        assert(p.said.some((t) => /same Wi-Fi as the car/.test(t)) && p.said.some((t) => /wireless CarPlay is on the car's own Wi-Fi/.test(t)), p.said.join(' | '));
        const first = (o) => said(o).said[0];
        assert.deepStrictEqual([first({ wait: true, state: { step: 'open', page } }), first({ state: { step: 'open', page: {} } }), first({ state: { step: 'open', page: {} }, joined: true }),
            first({ state: { step: 'missing' } }), first({ state: { step: 'refused' } }), first({ state: { step: 'failed', error: 'no' } }), first({ state: { step: 'asking' } })],
        ['Parked only', 'The car\'s Wi-Fi is off', 'No Wi-Fi to send over', 'This needs the NES game loader', 'Restart the head unit once', 'The page did not open', 'Opening the page...']);
        // a game that takes minutes to arrive says how far it is; an app may have steps and lines of its own
        const own = { loader: 'PS1 game loader', steps: ['Pick a game', 'Keep the page open'], idle: ['Room for 3 GB more'], missing: ['It keeps the games.'], size: (n) => (n >> 20) + ' megs' };
        p = said({ words: own, state: { step: 'open', page: Object.assign({}, page, { receiving: { name: 'Big Disc.chd', got: 100 << 20, size: 400 << 20 } }) } });
        assert(['Pick a game', 'Keep the page open', 'Receiving Big Disc.chd: 100 megs of 400 megs', 'Two.nes', 'notes.txt'].every((t) => p.said.indexOf(t) >= 0) && p.said.indexOf('One.nes') < 0 && !p.said.some((t) => /Covers come along/.test(t)), p.said.join(' | '));
        p = said({ words: own, state: { step: 'open', page: Object.assign({}, page, { saved: [] }) } });
        assert(p.said.indexOf('Room for 3 GB more') >= 0, p.said.join(' | '));
        p = said({ words: own, state: { step: 'missing' } });
        assert(p.said.indexOf('This needs the PS1 game loader') >= 0 && p.said.indexOf('It keeps the games.') >= 0 && !p.said.some((t) => /USB stick/.test(t)), p.said.join(' | '));
        assert(said({ state: { step: 'missing' } }).said.some((t) => /put your \.nes files, or \.zip files of them in a folder "nes" on a USB stick/.test(t)));
    });

    /* ---------- .zip files of games (app/zip.js; loader/zip.js is the same file) ---------- */
    await check('zip: the unpacking, which is the app\'s own, gives back what zlib packed, however it packed it; a byte more or less than a file says is an error, and so is a file cut short', () => {
        assert(fs.readFileSync(path.join(ROOT, 'app/zip.js')).equals(fs.readFileSync(path.join(ROOT, 'loader/zip.js'))), 'app/zip.js and loader/zip.js are not the same file');
        assert.strictEqual(zip.crc32(Buffer.from('123456789')), 0xcbf43926, 'the checksum of "123456789"');
        const plain = [Buffer.alloc(0), Buffer.from([7]), Buffer.alloc(70000), noise(70000), Buffer.concat([rom, rom, noise(3000), rom]), fs.readFileSync(path.join(ROOT, 'app/games/Snake.nes'))];
        const S = zlib.constants, ways = [{ level: 0 }, { level: 1 }, { level: 9 }, { level: 6, strategy: S.Z_FIXED }, { level: 6, strategy: S.Z_HUFFMAN_ONLY }, { level: 9, memLevel: 1 }];
        plain.forEach((p, i) => ways.forEach((w) => {
            const packed = zlib.deflateRawSync(p, w), what = 'file ' + i + ' packed ' + JSON.stringify(w);
            assert(zip.inflate(packed, p.length).equals(p), what);
            if (!p.length) return;
            assert.throws(() => zip.inflate(packed, p.length - 1), (e) => e.zip === true && /more in it/.test(e.message), what + ': a byte more than it says');
            assert.throws(() => zip.inflate(packed, p.length + 1), (e) => e.zip === true && /less in it/.test(e.message), what + ': a byte less than it says');
            if (packed.length > 2) assert.throws(() => zip.inflate(packed.slice(0, packed.length >> 1), p.length), (e) => e.zip === true, what + ': cut short');
        }));
    });
    await check('zip: an archive\'s files are listed, folders and what a Mac adds not among them; each comes out whole, from memory as from disk, where only its list and that file are read', () => {
        const filler = noise(200000, 3);
        const a = zipOf([{ name: 'Folder/', data: Buffer.alloc(0), stored: true }, { name: 'Filler.bin', data: filler, stored: true }, { name: 'Folder/Alpha Game (USA).nes', data: rom },
            { name: 'Beta.nes', data: other, stored: true }, { name: 'read me.txt', data: Buffer.from('hello') }, { name: '__MACOSX/Folder/._Alpha Game (USA).nes', data: Buffer.from('a Mac\'s') },
            { name: '.DS_Store', data: Buffer.from('x') }, { name: 'Gänse\\Gamma.NES', data: rom }], 'a comment at its end');
        const files = zip.entries(a);
        assert.deepStrictEqual(files.map((f) => [f.name, f.base, f.size]), [['Filler.bin', 'Filler.bin', filler.length], ['Folder/Alpha Game (USA).nes', 'Alpha Game (USA).nes', rom.length],
            ['Beta.nes', 'Beta.nes', other.length], ['read me.txt', 'read me.txt', 5], ['Gänse/Gamma.NES', 'Gamma.NES', rom.length]]);
        assert(zip.read(a, files[1], 1 << 20).equals(rom) && zip.read(a, files[2], 1 << 20).equals(other) && String(zip.read(a, files[3], 1 << 20)) === 'hello' && zip.read(a, files[4], 1 << 20).equals(rom));
        const file = path.join(tmp, 'on-disk.zip');
        fs.writeFileSync(file, a);
        const fd = fs.openSync(file, 'r');
        try {
            let asked = 0;
            const src = { size: a.length, read(pos, len) { asked += len; const b = Buffer.alloc(len); return b.slice(0, fs.readSync(fd, b, 0, len, pos)); } };
            assert.deepStrictEqual(zip.entries(src), files);
            assert(zip.read(src, files[2], 1 << 20).equals(other) && zip.read(src, files[1], 1 << 20).equals(rom));
            assert(asked < a.length / 2, 'the whole archive was read for two small files of it: ' + asked + ' of ' + a.length + ' bytes');
        } finally { fs.closeSync(fd); }
    });
    await check('zip: what is wrong with an archive is said and not unpacked: more in a file than it says (32 MB in a few KB), a file bigger than allowed, a password, another checksum, a packing this does not undo, no archive at all', () => {
        const says = (fn, re, what) => assert.throws(fn, (e) => e.zip === true && re.test(e.message), what);
        const nothing = Buffer.alloc(32 << 20);
        const bomb = zipOf([{ name: 'Bomb.nes', data: nothing, size: 1 << 20 }]);
        assert(bomb.length < 64 << 10, 'the archive is ' + bomb.length + ' bytes');
        says(() => zip.read(bomb, zip.entries(bomb)[0], 8 << 20), /more in it than it says/, 'a file that unpacks to more than it says');
        const honest = zipOf([{ name: 'Big.nes', data: nothing }]);
        says(() => zip.read(honest, zip.entries(honest)[0], 8 << 20), /bigger than 8 MB/, 'a file bigger than allowed');
        const one = (f) => { const a = zipOf([Object.assign({ name: 'Game.nes', data: rom }, f)]); return () => zip.read(a, zip.entries(a)[0], 8 << 20); };
        assert(one({})().equals(rom));
        says(one({ locked: true }), /password/, 'a password');
        says(one({ crc: 1 }), /checksum/, 'another checksum');
        says(one({ method: 14 }), /cannot unpack/, 'a packing other than deflate');
        says(one({ stored: true, size: rom.length - 1 }), /damaged/, 'not packed, and yet another size');
        says(one({ data: noise(100000), size: 100 }), /damaged/, 'far more packed bytes than the file is said to hold');
        says(() => zip.entries(Buffer.from('no archive at all, though long enough to be one')), /not a \.zip file/);
        says(() => zip.entries(rom), /not a \.zip file/);
        const whole = zipOf([{ name: 'Game.nes', data: rom }]);
        says(() => zip.entries(whole.slice(0, whole.length - 30)), /not a \.zip file/, 'its end is gone');
        says(() => zip.entries(whole.slice(40)), /damaged archive/, 'its start is gone');
    });
    await check('library: a .zip file counts for the .nes files inside it, in a folder as in the app\'s packs; a game is read out of it when it is played, and is the same game in an archive or out of it; a file that begins with a dot is nobody\'s game', () => {
        const dir = path.join(tmp, 'zipped'), archive = path.join(dir, 'Collection.ZIP');
        fs.mkdirSync(dir);
        fs.writeFileSync(archive, zipOf([{ name: 'Alpha Game (USA).nes', data: rom }, { name: 'more/Beta Game.nes', data: other }, { name: 'read me.txt', data: Buffer.from('x') },
            { name: '__MACOSX/._Alpha Game (USA).nes', data: Buffer.from('a Mac\'s') }]));
        fs.writeFileSync(path.join(dir, 'Gamma.nes'), rom);
        fs.writeFileSync(path.join(dir, '._Gamma.nes'), 'a Mac\'s');
        fs.writeFileSync(path.join(dir, '._Collection.ZIP'), 'a Mac\'s');
        fs.writeFileSync(path.join(dir, 'no archive.zip'), 'something else, with an archive\'s name');
        writePack(path.join(tmp, 'zipped.pack'), { 'Packed.zip': zipOf([{ name: 'Delta.nes', data: other }]), '.hidden.nes': rom });
        const warned = [];
        const lib = new Library({ packs: [path.join(tmp, 'zipped.pack')], dirs: [dir], dataDir: path.join(tmp, 'zipped-data'), log: Object.assign({}, log, { warn: (s) => warned.push(s) }) });
        const what = (g) => { const b = lib.read(g); return !b ? 'not read' : b.equals(rom) ? 'rom' : b.equals(other) ? 'other' : 'something else'; };
        assert.deepStrictEqual(lib.scan().map((g) => g.title), ['Alpha Game', 'Beta Game', 'Delta', 'Gamma']);
        assert.deepStrictEqual(lib.games.map((g) => [g.file, g.zip, g.entry]), [['Alpha Game (USA).nes', 'Collection.ZIP', 'Alpha Game (USA).nes'], ['Beta Game.nes', 'Collection.ZIP', 'more/Beta Game.nes'],
            ['Delta.nes', 'Packed.zip', 'Delta.nes'], ['Gamma.nes', null, null]]);
        assert.deepStrictEqual(lib.games.map(what), ['rom', 'other', 'other', 'rom']);
        assert(warned.length === 1 && /no archive\.zip: not a \.zip file/.test(warned[0]), 'what is no archive is said, once: ' + warned.join(' | '));
        // an archive's list of files is read when it is first seen, not at every look for games
        const first = lib.zips.get(archive);
        lib.scan(); lib.scan();
        assert(first && lib.zips.get(archive) === first && warned.length === 1, 'the archive was read again');
        // the same game out of its archive: the same saves
        const alpha = lib.games[0];
        assert(lib.setState(alpha, Buffer.from('where it was')));
        const alone = new Library({ packs: [], dirs: [path.join(tmp, 'zipped-alone')], dataDir: path.join(tmp, 'zipped-data'), log });
        fs.mkdirSync(path.join(tmp, 'zipped-alone'));
        fs.writeFileSync(path.join(tmp, 'zipped-alone', 'Alpha Game (USA).nes'), rom);
        assert.strictEqual(alone.scan()[0].id, alpha.id);
        assert.strictEqual(String(alone.state(alone.games[0])), 'where it was');
        // another archive under the same name: its games; one whose game went bad since it was listed: not read, and said
        const before = lib.games[1];
        fs.writeFileSync(archive, zipOf([{ name: 'Epsilon.nes', data: rom }, { name: 'more/Beta Game.nes', data: other, crc: 5 }, { name: 'filler.txt', data: noise(500) }]));
        assert.deepStrictEqual(lib.scan().map((g) => g.title), ['Beta Game', 'Delta', 'Epsilon', 'Gamma']);
        assert.deepStrictEqual([what(before), what(lib.games[2])], ['not read', 'rom']);
        assert(/Collection\.ZIP: Beta Game\.nes: .*checksum/.test(warned[warned.length - 1]), warned[warned.length - 1]);
        assert.strictEqual(what(alpha), 'not read', 'a game that is no longer in its archive');
        // the archive gone: so are its games, and what was kept of it
        fs.unlinkSync(archive);
        assert.deepStrictEqual(lib.scan().map((g) => g.title), ['Delta', 'Gamma']);
        assert.deepStrictEqual(Array.from(lib.zips.keys()).map((k) => path.basename(k)).sort(), ['no archive.zip', 'pack 0: Packed.zip']);
    });

    /* ---------- the games that come with the app (app/games/, built from games/ by games/build.sh) ---------- */
    const bundled = (n) => fs.readFileSync(path.join(ROOT, 'app/games', n));
    await check('library: a scan says of each game what is kept of it and where its cover is; a cover is its game\'s by its name, in whatever letters; a game in a .zip takes one named as the game, or else as its archive', () => {
        const dir = path.join(tmp, 'marks'), data = path.join(tmp, 'marks-data');
        [dir, data, path.join(data, 'covers')].forEach((d) => fs.mkdirSync(d));
        ['First Game (USA).nes', 'Second Game.NES'].forEach((n) => fs.writeFileSync(path.join(dir, n), rom));
        fs.writeFileSync(path.join(dir, 'Third Pack.zip'), zipOf([{ name: 'Third Game.nes', data: rom }, { name: 'sub/Fourth Game.nes', data: other }]));
        fs.writeFileSync(path.join(data, 'covers', 'first game (usa).png'), png.encode(8, 8, swatch(8, 8, 1)));
        fs.writeFileSync(path.join(data, 'covers', 'Fourth Game.png'), png.encode(8, 8, swatch(8, 8, 2)));
        fs.writeFileSync(path.join(data, 'covers', 'Third Pack.png'), png.encode(8, 8, swatch(8, 8, 3)));
        fs.writeFileSync(path.join(data, 'covers', 'Second Game.nes.png'), 'x');
        fs.writeFileSync(path.join(data, 'covers', '.Second Game.png.1.part'), 'x');
        fs.writeFileSync(path.join(data, 'covers', 'Second Game.jpg'), 'x');
        fs.writeFileSync(path.join(dir, 'third pack.PNG'), png.encode(8, 8, swatch(8, 8, 4)));
        const lib = new Library({ packs: [], dirs: [dir], dataDir: data, log });
        const g = lib.scan(), marks = () => lib.games.map((q) => [q.state, q.sram]);
        assert.deepStrictEqual(g.map((q) => q.title), ['First Game', 'Fourth Game', 'Second Game', 'Third Game']);
        assert.deepStrictEqual(g.map((q) => q.cover && path.relative(data, q.cover).replace(/\\/g, '/')), ['covers/first game (usa).png', 'covers/Fourth Game.png', null, 'covers/Third Pack.png']);
        assert.deepStrictEqual(g.map((q) => q.art && path.basename(q.art)), [null, 'third pack.PNG', null, 'third pack.PNG'], 'a picture beside the archive is its games\'');
        assert.deepStrictEqual(marks(), [[false, false], [false, false], [false, false], [false, false]]);
        assert.deepStrictEqual([lib.size(g[0]), lib.size(g[3])], [rom.length, null], 'a game in an archive has no size of its own to tell');
        lib.setState(g[0], Buffer.from('s')); lib.setSram(g[2], Buffer.from('m')); lib.setState(g[3], Buffer.from('s')); lib.setSram(g[3], Buffer.from('m'));
        assert.deepStrictEqual(marks(), [[true, false], [false, false], [false, true], [true, true]], 'as soon as it is kept');
        lib.scan();
        assert.deepStrictEqual(marks(), [[true, false], [false, false], [false, true], [true, true]], 'and found again');
        lib.dropState(lib.games[3]);
        assert.deepStrictEqual([lib.games[3].state, lib.scan()[3].state, lib.games[3].sram], [false, false, true]);
        assert.strictEqual(new Library({ packs: [path.join(tmp, 'games.pack')], dirs: [], dataDir: data, log }).scan().map((q) => lib.size(q))[0], null, 'a game of the app\'s own has no size to tell');
    });
    await check('games: app/games/ holds the two games written for the app, and nothing else to play', () => {
        assert.deepStrictEqual(fs.readdirSync(path.join(ROOT, 'app/games')).filter((f) => !/^(README\.txt|\.packignore)$/.test(f)).sort(), BUNDLED);
        BUNDLED.forEach((n) => assert(isRom(bundled(n)) && bundled(n).length === 16 + 16384 + 8192, n + ' is not a 16 KB cartridge'));
        ['games/src/pad_test.s', 'games/src/snake.s', 'games/src/common.inc', 'games/src/nrom.cfg', 'games/mkchr.js', 'games/build.sh'].forEach((f) => assert(fs.existsSync(path.join(ROOT, f)), 'their source: ' + f));
    });
    await check('games: Pad Test lights each button while it is held, counts its presses, and its clock runs', () => {
        assert(nes.load(bundled('Pad_Test.nes')), 'did not load');
        nes.setCrop(0, 0, 0, 0);
        const rows = { UP: 8, DOWN: 10, LEFT: 12, RIGHT: 14, SELECT: 16, START: 18, B: 20, A: 22 };
        const lit = (f, b) => { const c = middle(f, 16, rows[b]); return c[1] > c[0] + 60 && c[1] > c[2] + 60; };       // green between its brackets
        const count = (f, b) => tiles(f, 20, rows[b], 3);
        const idle = shot(nes, 30);
        Object.keys(rows).forEach((b) => assert(!lit(idle, b), b + ' is lit with nothing held'));
        Object.keys(rows).forEach((b) => {
            const held = shot(nes, 3, BTN[b]);
            Object.keys(rows).forEach((o) => assert.strictEqual(lit(held, o), o === b, o + (o === b ? ' is not lit while held' : ' is lit while ' + b + ' is held')));
            const after = shot(nes, 3);
            assert(!lit(after, b), b + ' stays lit');
            assert(!count(after, b).equals(count(idle, b)), b + ': a press did not count');
            Object.keys(rows).forEach((o) => assert(o === b || rows[o] < rows[b] || count(after, o).equals(count(idle, o)), o + ' counted a press of ' + b));
        });
        const once = shot(nes, 1);
        assert(count(once, 'A').equals(count(once, 'B')) && !count(once, 'A').equals(count(idle, 'A')), 'one press each: the counts differ');
        shot(nes, 3, BTN.A);
        assert(count(shot(nes, 3, BTN.A), 'A').equals(count(shot(nes, 3), 'A')) && !count(shot(nes, 1), 'A').equals(count(once, 'A')), 'held on: one press, not one a frame');
        const clock = (f) => tiles(f, 13, 24, 7), t0 = shot(nes, 1);
        assert(!clock(shot(nes, 70)).equals(clock(t0)), 'the clock stands');
    });
    await check('games: Snake starts on a push, turns, eats an apple, pauses, ends at the wall and starts again', () => {
        assert(nes.load(bundled('Snake.nes')), 'did not load');
        const green = (c) => c[1] > c[0] + 60 && c[1] > c[2] + 60, score = (f) => tiles(f, 16, 2, 3), best = (f) => tiles(f, 26, 2, 3);
        const field = (f) => { const rows = []; for (let y = 5; y <= 26; y++) rows.push(tiles(f, 2, y, 28)); return Buffer.concat(rows); };
        const ready = shot(nes, 30);
        assert(green(middle(ready, 16, 15)) && green(middle(ready, 14, 15)) && !green(middle(ready, 17, 15)), 'the snake is not where a new game has it');
        assert(field(shot(nes, 40)).equals(field(ready)), 'it moves before a button');
        shot(nes, 2, BTN.RIGHT);                               // starts it; a step every 12 frames
        let f = shot(nes, 108, BTN.DOWN);                      // nine steps down
        assert(green(middle(f, 16, 24)) && green(middle(f, 16, 22)) && !green(middle(f, 16, 21)) && !green(middle(f, 16, 15)), 'it did not turn down, three long');
        assert(score(f).equals(score(ready)), 'a score without an apple');
        // the apple is where chance put it at the start: find it (red) and steer there
        let apple = null;
        for (let y = 5; y <= 26 && !apple; y++) for (let x = 2; x <= 29; x++) { const c = middle(f, x, y); if (c[0] > c[1] + 60 && c[0] > c[2] + 60) { apple = [x, y]; break; } }
        assert(apple, 'no apple on the field');
        const go = (b, n) => { for (let i = 0; i < n; i++) f = shot(nes, 12, BTN[b]); };
        const dx = apple[0] - 16, dy = apple[1] - 24;
        if (dx) go(dx < 0 ? 'LEFT' : 'RIGHT', Math.abs(dx));   // along its row to the apple's column,
        else if (dy < 0) go('LEFT', 1);                        // (or round its own body, with the apple straight above)
        if (dy) go(dy < 0 ? 'UP' : 'DOWN', Math.abs(dy));      // then up or down to it
        if (!dx && dy < 0) go('RIGHT', 1);
        assert(!score(f).equals(score(ready)), 'the apple at ' + apple + ' did not count');
        const paused = shot(nes, 3, BTN.START);
        assert(field(shot(nes, 40)).equals(field(paused)), 'it moves while paused');
        shot(nes, 3, BTN.START);
        assert(!field(shot(nes, 40, BTN.UP)).equals(field(paused)), 'it stands after the pause');
        f = shot(nes, 400, BTN.UP);                            // into a wall
        assert(field(shot(nes, 60)).equals(field(f)), 'it moves after the end');
        assert(!best(f).equals(best(ready)) && best(f).equals(score(f)), 'the best score is not this game\'s');
        shot(nes, 3, BTN.A);
        f = shot(nes, 20);
        assert(green(middle(f, 16, 15)) && score(f).equals(score(ready)) && !best(f).equals(best(ready)), 'no new game with the best score kept');
    });

    /* ---------- games from a phone: the code on the screen, the loader, the page ---------- */
    await check('phone: a QR code is, module for module, what a reference encoder makes of the same text', () => {
        // (from python-qrcode: byte mode, level L, the mask named; rows from the top, 8 modules a byte)
        const known = [
            ['A', 1, 0, 'fe5bfc13906eb6bb74a5dba2aec10507faafe01b00eff6258411979a22b1844368aa804aabfaddf05fb8bad76dd311aeb22305046feeab80'],
            ['http://172.16.222.97:8493/0123456789abcdef0123', 3, 6, 'fe9e4bfc1334d06e8becbb741ae5dba521aec1167107faaaafe016c100da726a0dea5ce5bacde82828f6b3143d9360f063b56d8d7f61bb1a6125ca6db505c1ceafbfe55fc38bf945cf6036ff006dc463f8f5eb10410910ba933f85d6e88b6e895c270517665fed7aec00'],
            ['m'.repeat(106), 5, 1, 'fea22223fc155555506e955554bb74eeeee5dbaa22222ec155555507faaaaaafe015555500e6e8888f9e46eeeedb7da555542a5bd5555bafb08888b4509eeeedb6cdd55542a3015555ba03e8888b4689eeeedb418d55542a8355555ba5f08888b4746eeeedb69a555542ba215555ba7ac8888b4222eeeedb7e8d55542a52d5555bacf48888fc006eeee477f8d5552ab05d555719ba48889fd5d2eeeea76ead55512b0515555e8fe88888a480'],
        ];
        known.forEach((k) => {
            const q = qr(k[0], { mask: k[2] });
            assert(q.version === k[1] && q.size === 17 + 4 * k[1] && q.modules.length === q.size * q.size, 'version ' + q.version + ' for ' + k[0].slice(0, 20));
            const bytes = Buffer.alloc(Math.ceil(q.modules.length / 8));
            q.modules.forEach((d, i) => { if (d) bytes[i >> 3] |= 0x80 >> (i & 7); });
            assert.strictEqual(bytes.toString('hex'), k[3], 'the code of ' + k[0].slice(0, 30));
        });
        const best = qr('http://172.16.222.97:8493/0123456789abcdef0123/');
        assert(best.version === 3 && best.mask >= 0 && best.mask < 8, 'the page\'s address is a version 3 code');
        assert.throws(() => qr('n'.repeat(107)), /too long/);
    });
    const game = bundled('Snake.nes');
    const spec0 = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/app.json'), 'utf8'));
    await check('loader: a name is made safe; what is no NES game is refused', () => {
        const names = { 'Super Game (USA).nes': 'Super Game (USA).nes', '../../etc/passwd': null, '../../evil.nes': 'evil.nes', 'C:\\roms\\Zelda.NES': 'Zelda.nes', '.hidden.nes': 'hidden.nes',
            '   .nes': null, 'game.zip': null, 'a\u0000b\n.nes': 'a_b_.nes', '': null, 'G\u00e4nse & Co [!].nes': 'G_nse & Co [!].nes' };
        Object.keys(names).forEach((n) => assert.strictEqual(loader.games.safeName(n), names[n], JSON.stringify(n)));
        assert(loader.games.safeName('x'.repeat(300) + '.nes').length <= 80);
        assert.strictEqual(loader.games.refuse(game), null);
        assert(/too small/.test(loader.games.refuse(game.slice(0, 5000))) && /not an NES game/.test(loader.games.refuse(Buffer.alloc(30000, 7))));
        assert(/bigger/.test(loader.games.refuse(Buffer.concat([game.slice(0, 16), Buffer.alloc(loader.games.MAX_GAME)]))));
    });
    await check('loader: a game goes into the games folder whole, under its safe name, and out again', () => {
        const dir = path.join(tmp, 'loader-games');
        const saved = loader.games.save(dir, '../My Game.NES', game);
        assert.deepStrictEqual(saved, { name: 'My Game.nes', size: game.length, replaced: false });
        assert(fs.readFileSync(path.join(dir, 'My Game.nes')).equals(game));
        assert.strictEqual(loader.games.save(dir, 'my game.nes', game).replaced, true, 'the same name in other letters is the same game');
        assert.deepStrictEqual(fs.readdirSync(dir), ['my game.nes'], 'one file, and none half written');
        assert.throws(() => loader.games.save(dir, 'notes.txt', game), (e) => e.refused === true);
        assert.throws(() => loader.games.save(dir, 'broken.nes', Buffer.alloc(20000)), (e) => e.refused === true && /not an NES game/.test(e.message));
        if (process.platform !== 'win32') {
            // a link someone left under the game's name is replaced, never written through
            const outside = path.join(tmp, 'outside.txt');
            fs.writeFileSync(outside, 'untouched');
            fs.symlinkSync(outside, path.join(dir, 'Trap.nes'));
            loader.games.save(dir, 'Trap.nes', game);
            assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'untouched');
            assert(fs.lstatSync(path.join(dir, 'Trap.nes')).isFile());
        }
        assert.deepStrictEqual(loader.games.list(dir).map((g) => g.name).filter((n) => n !== 'Trap.nes'), ['my game.nes']);
        assert(loader.games.remove(dir, 'MY GAME.nes') && !loader.games.remove(dir, 'my game.nes') && !loader.games.remove(dir, '../outside.txt'));
    });
    await check('loader: a .zip file\'s games go into the games folder, each under its own name and checked as any game is; what in it is no game is named and left; an archive with none is refused, and so is what is no archive', () => {
        const dir = path.join(tmp, 'loader-zipped'), said = [];
        const a = zipOf([{ name: 'Set/First Game (USA).nes', data: game }, { name: 'Set/second game.NES', data: game, stored: true }, { name: 'Set/notes.txt', data: Buffer.from('x') },
            { name: 'Set/Not a game.nes', data: Buffer.alloc(30000, 3) }, { name: '__MACOSX/Set/._First Game (USA).nes', data: Buffer.from('a Mac\'s') },
            { name: 'Set/Damaged.nes', data: game, crc: 9 }, { name: '../../Outside.nes', data: game }]);
        const got = loader.games.saveZip(dir, a, (m) => said.push(m));
        assert.deepStrictEqual(got.games, [{ name: 'First Game (USA).nes', size: game.length, replaced: false }, { name: 'second game.nes', size: game.length, replaced: false }, { name: 'Outside.nes', size: game.length, replaced: false }]);
        assert.deepStrictEqual(got.left.map((l) => l.name), ['Not a game.nes', 'Damaged.nes']);
        assert(/not an NES game/.test(got.left[0].why) && /checksum/.test(got.left[1].why) && got.more === 0, JSON.stringify(got.left));
        assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['First Game (USA).nes', 'Outside.nes', 'second game.nes'], 'the games folder: the games, nothing else of the archive, nothing outside it');
        assert(!fs.existsSync(path.join(tmp, 'Outside.nes')) && fs.readdirSync(dir).every((n) => fs.readFileSync(path.join(dir, n)).equals(game)));
        assert.deepStrictEqual(said.map((m) => m.event + ' ' + m.name), ['saved First Game (USA).nes', 'saved second game.nes', 'refused Not a game.nes', 'refused Damaged.nes', 'saved Outside.nes']);
        assert(loader.games.saveZip(dir, a).games.every((g) => g.replaced), 'sent again, its games are replaced');
        assert.throws(() => loader.games.saveZip(dir, zipOf([{ name: 'notes.txt', data: Buffer.from('x') }])), (e) => e.refused === true && /no \.nes file in it/.test(e.message));
        assert.throws(() => loader.games.saveZip(dir, game), (e) => e.refused === true && /not a \.zip file/.test(e.message));
        assert.throws(() => loader.games.saveZip(dir, zipOf([{ name: 'Only.nes', data: Buffer.alloc(30000, 3) }]), (m) => said.push(m)), (e) => e.refused === true && e.told === true && /^Only\.nes: not an NES game/.test(e.message));
        // of many that are left, some are named and the rest counted
        const many = [];
        for (let i = 0; i < 25; i++) many.push({ name: 'Bad ' + i + '.nes', data: Buffer.alloc(20000, 1) });
        const most = loader.games.saveZip(dir, zipOf(many.concat([{ name: 'Good.nes', data: game }])));
        assert.deepStrictEqual([most.games.length, most.left.length, most.more], [1, 20, 5]);
        assert(loader.games.isZip('Games.ZIP') && !loader.games.isZip('Games.nes') && !loader.games.isZip(null));
        assert.strictEqual(loader.games.shownName('../some folder/My\u0000 games.zip'), 'My_ games.zip');
    });
    await check('loader: the app\'s user is the number in its folder\'s name, whoever owns the folder; no games folder yet is no games, one that cannot be read is an error', () => {
        const oap = path.join(tmp, 'oap-names'), root = path.join(oap, 'oap_12244');
        [oap, root, path.join(root, 'source'), path.join(root, 'data'), path.join(oap, 'oap_12201'), path.join(oap, 'notes')].forEach((d) => fs.mkdirSync(d));
        assert.strictEqual(loader.games.findApp(oap), null, 'no app yet');
        fs.writeFileSync(path.join(root, 'source', 'package.json'), JSON.stringify({ name: 'clucraft_nes' }));
        const app = loader.games.findApp(oap);
        assert.deepStrictEqual([app.root, app.data, app.games, app.uid], [root, path.join(root, 'data'), path.join(root, 'data', 'roms'), 12244]);
        assert.deepStrictEqual(loader.games.list(app.games), []);
        assert.strictEqual(loader.games.unusable(app.games), null, 'no folder yet, where one can be made');
        assert.strictEqual(loader.games.unusable(path.join(app.games, 'deeper', 'still')), 'ENOENT');
        if (process.platform !== 'win32' && process.getuid() !== 0) {
            fs.mkdirSync(app.games);
            fs.chmodSync(app.games, 0);
            try {
                assert.throws(() => loader.games.list(app.games), (e) => e.code === 'EACCES');
                assert.strictEqual(loader.games.unusable(app.games), 'EACCES');
            } finally { fs.chmodSync(app.games, 0o755); }
        }
        // the page says so to the phone, and to the service for the car's screen, in place of "no games"
        const notAFolder = path.join(root, 'source', 'package.json'), told = [];
        const page = loader.page.createPage({ token: 'a'.repeat(20), port: 1, dir: notAFolder, tell: (m) => told.push(m) });
        const ask = (method, url, body) => new Promise((resolve) => {
            const req = new (require('events'))();
            Object.assign(req, { method, url, headers: {}, destroy() {} });
            page.handle(req, { writeHead(code) { this.code = code; }, end(data) { resolve({ status: this.code, body: JSON.parse(String(data)) }); } });
            if (body) { req.emit('data', body); req.emit('end'); }
        });
        const loud = console.error;
        console.error = () => {};           // (the page tells its journal too)
        return ask('GET', '/' + 'a'.repeat(20) + '/games').then((r) => {
            assert.deepStrictEqual(r, { status: 500, body: { ok: false, error: 'The car cannot read its games folder (ENOTDIR)' } });
            return ask('POST', '/' + 'a'.repeat(20) + '/games?name=A.nes', game);
        }).then((r) => {
            console.error = loud;
            assert.deepStrictEqual(r, { status: 500, body: { ok: false, error: 'the car could not save it (ENOTDIR)' } });
            assert.deepStrictEqual(told, [{ event: 'refused', name: 'A.nes', why: 'the car could not save it (ENOTDIR)' }]);
        }, (e) => { console.error = loud; throw e; });
    });
    await check('loader: the page is on the car\'s own Wi-Fi; on a Wi-Fi the car has joined only when the app asks, and that one is first then; never on the car\'s other networks', () => {
        const v4 = (address, internal) => [{ address, family: 'IPv4', internal: !!internal }, { address: 'fe80::1', family: 'IPv6', internal: !!internal }];
        // (as a head unit had them, on its owner's home Wi-Fi: its /sys/class/net and /proc/net/fib_trie)
        const unit = { lo: v4('127.0.0.1', true), 'p2p-wlan0-0': [], socnet0: v4('160.48.199.99'), vlan65: v4('160.48.199.119'), vlan73: v4('160.48.199.161'), wlan0: v4('192.168.1.173'), wlan_bridge: v4('172.16.222.97') };
        const pick = (only, joined, all) => loader.service.carWifi(only, joined, all).map((i) => i.kind + ' ' + i.name + ' ' + i.address);
        const but = (name) => { const o = Object.assign({}, unit); delete o[name]; return o; };
        assert.deepStrictEqual(pick(null, false, unit), ['car wlan_bridge 172.16.222.97']);
        assert.deepStrictEqual(pick(null, true, unit), ['joined wlan0 192.168.1.173', 'car wlan_bridge 172.16.222.97']);
        // it has joined nothing, or has no address there yet
        assert.deepStrictEqual(pick(null, true, but('wlan0')), ['car wlan_bridge 172.16.222.97']);
        assert.deepStrictEqual(pick(null, true, Object.assign({}, unit, { wlan0: v4('169.254.10.7') })), ['car wlan_bridge 172.16.222.97']);
        // it has no Wi-Fi of its own (no hotspot, no CarPlay): the one it joined, when asked, and nothing else
        assert.deepStrictEqual(pick(null, true, but('wlan_bridge')), ['joined wlan0 192.168.1.173']);
        assert.deepStrictEqual(pick(null, false, but('wlan_bridge')), []);
        // an access point of its own under another name, a second Wi-Fi joined, a cable
        assert.deepStrictEqual(pick(null, true, { uap0: v4('192.168.50.1'), wlan1: v4('10.0.0.12'), eth0: v4('10.1.1.1') }), ['joined wlan1 10.0.0.12', 'car uap0 192.168.50.1']);
        // a test's own choice, and the emulator's
        assert.deepStrictEqual(pick(['lo'], false, unit), ['car lo 127.0.0.1']);
        assert.deepStrictEqual(pick(['*'], true, { lo: v4('127.0.0.1', true), eth0: v4('192.168.1.20') }), ['joined eth0 192.168.1.20', 'joined lo 127.0.0.1']);
    });
    await check('loader: the firewall listing is read as the head unit prints it; a rule names one interface, the port and our mark', () => {
        const listing = ['table ip filter { # handle 1', '\tchain INPUT { # handle 1', '\t\ttype filter hook input priority filter; policy drop;',
            '\t\tiifname "wlan_bridge" tcp dport 8470 accept comment "mgu-updater-web" # handle 77',
            '\t\tiifname "wlan_bridge" tcp dport 8493 accept comment "clucraft-nes-loader" # handle 91', '\t\tct state established,related accept # handle 5', '\t}',
            '\tchain OUTPUT { # handle 2', '\t\ttype filter hook output priority filter; policy drop;', '\t}', '\tchain helper { # handle 3', '\t\ttcp dport 22 accept # handle 12', '\t}', '}',
            'table inet mgu_uplink { # handle 4', '\tchain in { # handle 1', '\t\ttype filter hook input priority 10; policy accept;', '\t}', '}'].join('\n');
        assert.deepStrictEqual(loader.nft.chains(listing), [
            { family: 'ip', table: 'filter', chain: 'INPUT', hook: 'input', mine: ['91'] }, { family: 'ip', table: 'filter', chain: 'OUTPUT', hook: 'output', mine: [] },
            { family: 'ip', table: 'filter', chain: 'helper', hook: null, mine: [] }, { family: 'inet', table: 'mgu_uplink', chain: 'in', hook: 'input', mine: [] }]);
        assert.deepStrictEqual(loader.nft.rulesFor('input', ['wlan_bridge', 'x"; drop'], 8493).map((r) => r.join(' ')), ['iifname "wlan_bridge" tcp dport 8493 accept comment "clucraft-nes-loader"']);
        assert.deepStrictEqual(loader.nft.rulesFor('output', ['uap0'], 8493).map((r) => r.join(' ')), ['oifname "uap0" tcp sport 8493 accept comment "clucraft-nes-loader"']);
        assert.deepStrictEqual(loader.nft.rulesFor('forward', ['uap0'], 8493), []);
        assert.strictEqual(loader.nft.rulesFor('input', ['uap0', 'wlan_bridge', 'uap0'], 8493).length, 2, 'an interface with two addresses is named twice: one rule for it');
    });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (fn()) return; await sleep(50); } throw new Error('never: ' + what); };
    if (process.platform === 'win32') console.log('skip loader: the service with a firewall and the app (a head unit runs Linux: these need its kind of sockets and a shell)');
    else {
        // the head unit in small: an app's folder as MainApp lays it out, and a firewall that drops what no rule accepts
        const oap = path.join(tmp, 'oap'), appRoot = path.join(oap, 'oap_12345'), state = path.join(tmp, 'nft.json'), nftProgram = path.join(tmp, 'nft');
        [oap, appRoot, path.join(appRoot, 'source'), path.join(appRoot, 'data'), path.join(oap, 'oap_12201'), path.join(oap, 'oap_12201', 'source')].forEach((d) => fs.mkdirSync(d));
        fs.writeFileSync(path.join(oap, 'oap_12201', 'source', 'package.json'), JSON.stringify({ name: 'mainapp' }));
        const ruleset = () => JSON.parse(fs.readFileSync(state, 'utf8'));
        const rules = (family, table, chain) => ruleset().tables.find((t) => t.family === family && t.name === table).chains.find((c) => c.name === chain).rules.map((r) => r.text);
        const fresh = () => fs.writeFileSync(state, JSON.stringify({ next: 100, tables: [
            { family: 'ip', name: 'filter', chains: [{ name: 'INPUT', hook: 'input', policy: 'drop', rules: [{ text: 'ct state established,related accept', handle: 5 }] }, { name: 'OUTPUT', hook: 'output', policy: 'drop', rules: [] }, { name: 'side', rules: [] }] },
            { family: 'inet', name: 'mgu_uplink', chains: [{ name: 'in', hook: 'input', rules: [{ text: 'iifname "vethuplink" drop', handle: 9 }] }, { name: 'fwd', hook: 'forward', rules: [] }] },
            { family: 'ip6', name: 'filter', chains: [{ name: 'INPUT', hook: 'input', rules: [] }] }] }));
        fs.writeFileSync(nftProgram, '#!/bin/sh\nFAKE_NFT_STATE="' + state + '" exec "' + process.execPath + '" "' + path.join(ROOT, 'test', 'fake-nft.js') + '" "$@"\n');
        fs.chmodSync(nftProgram, 0o755);
        const mark = 'comment "clucraft-nes-loader"';
        await check('loader: the port is opened in every chain packets come in and go out through, once, and closed without a trace', () => {
            fresh();
            let r = loader.nft.open(['wlan_bridge'], 8493, { program: nftProgram });
            assert(r.changed && r.chains === 3 && !r.errors.length, JSON.stringify(r));
            assert.deepStrictEqual(rules('ip', 'filter', 'INPUT'), ['iifname "wlan_bridge" tcp dport 8493 accept ' + mark, 'ct state established,related accept'], 'our rule is first: before what drops');
            assert.deepStrictEqual(rules('ip', 'filter', 'OUTPUT'), ['oifname "wlan_bridge" tcp sport 8493 accept ' + mark]);
            assert.deepStrictEqual(rules('inet', 'mgu_uplink', 'in'), ['iifname "wlan_bridge" tcp dport 8493 accept ' + mark, 'iifname "vethuplink" drop']);
            assert(!rules('ip', 'filter', 'side').length && !rules('inet', 'mgu_uplink', 'fwd').length && !rules('ip6', 'filter', 'INPUT').length, 'a chain that is not on the way got a rule');
            r = loader.nft.open(['wlan_bridge'], 8493, { program: nftProgram, last: r.signature });
            assert(!r.changed && r.chains === 3 && rules('ip', 'filter', 'INPUT').length === 2, 'asked again: rules were added again');
            r = loader.nft.open(['wlan_bridge', 'uap0'], 8493, { program: nftProgram, last: r.signature });
            assert(r.changed && !r.errors.length);
            assert.deepStrictEqual(rules('ip', 'filter', 'INPUT'), ['iifname "wlan_bridge" tcp dport 8493 accept ' + mark, 'iifname "uap0" tcp dport 8493 accept ' + mark, 'ct state established,related accept'], 'a second interface');
            assert.strictEqual(loader.nft.shut({ program: nftProgram }), 6);
            assert.deepStrictEqual([rules('ip', 'filter', 'INPUT'), rules('ip', 'filter', 'OUTPUT'), rules('inet', 'mgu_uplink', 'in')], [['ct state established,related accept'], [], ['iifname "vethuplink" drop']], 'the firewall is not as it was');
            assert.strictEqual(loader.nft.shut({ program: nftProgram }), 0);
            assert.strictEqual(loader.nft.open(['wlan_bridge'], 8493, { program: path.join(tmp, 'no-such-nft') }).errors.length, 1, 'no nft: an error to show, nothing thrown');
        });
        const request = (method, address, body) => new Promise((resolve, reject) => {
            const u = require('url').parse(address);
            const r = http.request({ method, hostname: u.hostname, port: u.port, path: u.path }, (m) => { const parts = []; m.on('data', (d) => parts.push(d)); m.on('end', () => resolve({ status: m.statusCode, type: m.headers['content-type'], body: Buffer.concat(parts).toString() })); });
            r.on('error', reject);
            r.end(body);
        });
        const socket = path.join(tmp, 'loader.sock');
        const said = [];
        const service = loader.service.createService({ listen: socket, oapDir: oap, port: 18493, interfaces: ['lo'], nft: nftProgram, asSelf: true, exit: false, refreshMs: 100, idleMs: 1e9, log: (s) => said.push(s) });
        const phone = new Phone({ socket, log });
        try {
            await check('loader: without the NES app on the head unit there is no page; without the loader the app says it is missing', async () => {
                phone.open();
                await until('an answer', () => phone.state.step === 'failed');
                assert(/not installed/.test(phone.state.error), phone.state.error);
                phone.close();
                const lost = new Phone({ socket: path.join(tmp, 'no-loader.sock'), log });
                lost.open();
                await until('missing', () => lost.state.step === 'missing');
                lost.close();
                assert.strictEqual(lost.state.step, 'off');
            });
            fs.writeFileSync(path.join(appRoot, 'source', 'package.json'), JSON.stringify({ name: 'clucraft_nes', version: spec0.version }));
            let base = null;
            await check('loader: the app asks, and gets a page on the car Wi-Fi behind an address nobody can guess, its port open in the firewall', async () => {
                fresh();
                phone.open();
                await until('the page', () => phone.state.step === 'open' && phone.state.page.url);
                base = phone.state.page.url;
                assert(/^http:\/\/127\.0\.0\.1:18493\/[0-9a-f]{20}\/$/.test(base), base);
                assert(phone.state.page.nets[0].url === base && phone.state.page.nets.every((n) => n.kind === 'car' && n.name === 'lo'), JSON.stringify(phone.state.page.nets));
                assert.strictEqual(qr(base).version, 3, 'the address fits a small code');
                await until('the rules', () => rules('ip', 'filter', 'INPUT').length === 2);
                assert.deepStrictEqual(rules('ip', 'filter', 'INPUT')[0], 'iifname "lo" tcp dport 18493 accept ' + mark);
                let r = null;
                for (let i = 0; i < 40 && !r; i++) { r = await request('GET', base).catch(() => null); if (!r) await sleep(50); }
                assert(r && r.status === 200 && /^text\/html/.test(r.type) && /Choose games/.test(r.body), 'the page: ' + (r && r.status));
                assert.strictEqual((await request('GET', base.slice(0, -1))).status, 302);
                for (const wrong of ['http://127.0.0.1:18493/', base.replace(/[0-9a-f]\/$/, 'x/'), base.replace(/\/$/, 'ff/'), 'http://127.0.0.1:18493/' + '0'.repeat(20) + '/games']) {
                    assert.strictEqual((await request('GET', wrong)).status, 404, wrong);
                }
            });
            await check('loader: a game sent to the page is in the app\'s games folder and on the app\'s screen; what is no game is not', async () => {
                const roms = path.join(appRoot, 'data', 'roms');
                let r = await request('POST', base + 'games?name=' + encodeURIComponent('../../Sent from a phone (v1).nes'), game);
                assert.deepStrictEqual([r.status, JSON.parse(r.body)], [200, { ok: true, name: 'Sent from a phone (v1).nes', size: game.length, replaced: false }]);
                assert(fs.readFileSync(path.join(roms, 'Sent from a phone (v1).nes')).equals(game));
                r = await request('POST', base + 'games?name=notes.txt', game);
                assert(r.status === 400 && JSON.parse(r.body).ok === false);
                r = await request('POST', base + 'games?name=broken.nes', Buffer.alloc(30000, 3));
                assert(r.status === 400 && /not an NES game/.test(JSON.parse(r.body).error));
                r = await request('POST', base + 'games?name=huge.nes', Buffer.concat([game.slice(0, 16), Buffer.alloc(loader.games.MAX_GAME)])).catch((e) => ({ status: 413, body: e.code }));
                assert.strictEqual(r.status, 413, 'more than the app reads is cut off');
                assert.deepStrictEqual(fs.readdirSync(roms), ['Sent from a phone (v1).nes'], 'the games folder');
                assert.deepStrictEqual(fs.readdirSync(path.join(appRoot, 'data')), ['roms'], 'nothing beside the games folder');
                assert.deepStrictEqual(JSON.parse((await request('GET', base + 'games')).body), { games: [{ name: 'Sent from a phone (v1).nes', size: game.length, cover: false }] });
                await until('the app hearing of it', () => (phone.state.page.saved || []).length >= 3);
                const heard = phone.state.page.saved;
                assert(heard[0].name === 'Sent from a phone (v1).nes' && !heard[0].refused && heard[1].refused && heard[2].refused, JSON.stringify(heard));
                // the app finds it as any game in its folder
                const lib = new Library({ packs: [], dirs: [roms], dataDir: tmp, log });
                assert.deepStrictEqual(lib.scan().map((g) => g.title), ['Sent from a phone']);
                assert.strictEqual((await request('DELETE', base + 'games?name=' + encodeURIComponent('sent from a phone (v1).nes'))).status, 200);
                assert.deepStrictEqual(fs.readdirSync(roms), []);
            });
            await check('loader: a .zip file sent to the page is taken for the games in it: they are in the app\'s games folder and on the app\'s screen, the archive is not, and the answer names them; the app is told the page takes archives', async () => {
                const roms = path.join(appRoot, 'data', 'roms');
                assert.strictEqual(phone.state.page.zip, true, 'the page\'s status says it takes archives');
                assert(/\.zip files/.test((await request('GET', base)).body), 'the page says so to the phone');
                const a = zipOf([{ name: 'Zipped One (USA).nes', data: game }, { name: 'more/Zipped Two.nes', data: game }, { name: 'Zipped Bad.nes', data: Buffer.alloc(30000, 3) }, { name: 'read me.txt', data: Buffer.from('x') }]);
                let r = await request('POST', base + 'games?name=' + encodeURIComponent('../My games.zip'), a);
                assert.strictEqual(r.status, 200, r.body);
                assert.deepStrictEqual(JSON.parse(r.body), { ok: true, games: [{ name: 'Zipped One (USA).nes', size: game.length, replaced: false }, { name: 'Zipped Two.nes', size: game.length, replaced: false }],
                    left: [{ name: 'Zipped Bad.nes', why: 'not an NES game (a .nes file in iNES format)' }], more: 0 });
                assert.deepStrictEqual(fs.readdirSync(roms).sort(), ['Zipped One (USA).nes', 'Zipped Two.nes'], 'the games folder');
                assert(fs.readFileSync(path.join(roms, 'Zipped Two.nes')).equals(game));
                assert.deepStrictEqual(fs.readdirSync(path.join(appRoot, 'data')), ['roms'], 'nothing beside the games folder');
                r = await request('POST', base + 'games?name=empty.zip', zipOf([{ name: 'read me.txt', data: Buffer.from('x') }]));
                assert(r.status === 400 && /no \.nes file in it/.test(JSON.parse(r.body).error), r.body);
                r = await request('POST', base + 'games?name=fake.zip', game);
                assert(r.status === 400 && /not a \.zip file/.test(JSON.parse(r.body).error), r.body);
                r = await request('POST', base + 'games?name=huge.zip', Buffer.alloc(loader.games.MAX_ZIP + 1)).catch((e) => ({ status: 413, body: e.code }));
                assert.strictEqual(r.status, 413, 'an archive bigger than the page holds is cut off');
                const mine = () => (phone.state.page.saved || []).filter((g) => /Zipped|\.zip$/.test(g.name));
                await until('the app hearing of them', () => mine().length >= 6);
                assert.deepStrictEqual(mine().map((g) => (g.refused ? 'refused ' : 'saved ') + g.name), ['saved Zipped One (USA).nes', 'saved Zipped Two.nes', 'refused Zipped Bad.nes', 'refused empty.zip', 'refused fake.zip', 'refused huge.zip']);
                // the app finds them as any game in its folder
                const lib = new Library({ packs: [], dirs: [roms], dataDir: tmp, log });
                assert.deepStrictEqual(lib.scan().map((g) => g.title), ['Zipped One', 'Zipped Two']);
                for (const n of ['Zipped One (USA).nes', 'Zipped Two.nes']) assert.strictEqual((await request('DELETE', base + 'games?name=' + encodeURIComponent(n))).status, 200);
                assert.deepStrictEqual(fs.readdirSync(roms), []);
            });
            await check('loader: a game\'s cover sent to the page is in the app\'s covers folder, named as its game, and on the game\'s card; what is no cover is not; it goes with its game', async () => {
                const data = path.join(appRoot, 'data'), roms = path.join(data, 'roms'), kept = path.join(data, 'covers');
                const art = png.encode(256, 176, swatch(256, 176, 31)), name = 'Boxed (USA).nes', at = base + 'covers?name=' + encodeURIComponent(name);
                const post = async (address, body) => { const r = await request('POST', address, body); return [r.status, JSON.parse(r.body)]; };
                // no cover for a game that is not there, and none before its game
                assert.deepStrictEqual(await post(at, art), [400, { ok: false, error: 'no such game in the car' }]);
                assert.strictEqual((await request('GET', at)).status, 404);
                assert.strictEqual((await request('POST', base + 'games?name=' + encodeURIComponent(name), game)).status, 200);
                assert.deepStrictEqual(await post(at, art), [200, { ok: true, name, size: art.length, replaced: false }]);
                assert.deepStrictEqual(fs.readdirSync(kept), ['Boxed (USA).png']);
                assert(fs.readFileSync(path.join(kept, 'Boxed (USA).png')).equals(art));
                let r = await new Promise((resolve, reject) => { http.get(at, (m) => { const parts = []; m.on('data', (d) => parts.push(d)); m.on('end', () => resolve({ status: m.statusCode, type: m.headers['content-type'], body: Buffer.concat(parts) })); }).on('error', reject); });
                assert(r.status === 200 && r.type === 'image/png' && r.body.equals(art), 'the cover as the page shows it: ' + r.status);
                assert.deepStrictEqual(JSON.parse((await request('GET', base + 'games')).body), { games: [{ name, size: game.length, cover: true }] });
                // another one for the same game takes its place, whatever the letters of the name it comes with
                const other = png.encode(120, 256, swatch(120, 256, 32));
                assert.deepStrictEqual(await post(base + 'covers?name=' + encodeURIComponent('../BOXED (usa).NES'), other), [200, { ok: true, name, size: other.length, replaced: true }]);
                assert.deepStrictEqual(fs.readdirSync(kept), ['Boxed (USA).png'], 'named as the game in the folder is');
                // what is no cover: no PNG, one bigger than a card shows, one of a kind the page does not make, one that is damaged, one too long
                const wide = png.encode(257, 8, swatch(257, 8, 1)), grey = pngOf(8, 8, 0, 8, Array.from({ length: 8 }, () => noise(8, 4)));
                for (const [body, why] of [[Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>' + ' '.repeat(40)), /not a PNG picture/], [Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), noise(400, 1)]), /not a PNG picture/],
                    [wide, /not 256 pixels each way at most/], [grey, /not a PNG of the kind the page makes/], [art.slice(0, art.length - 20), /a damaged picture/], [Buffer.concat([art, Buffer.from('more')]), /a damaged picture/]]) {
                    const got = await post(at, body);
                    assert(got[0] === 400 && got[1].ok === false && why.test(got[1].error), JSON.stringify(got));
                }
                r = await request('POST', at, Buffer.concat([art.slice(0, 33), Buffer.alloc(loader.covers.MAX_COVER)])).catch((e) => ({ status: 413, body: e.code }));
                assert.strictEqual(r.status, 413, 'more than a cover may be is cut off');
                assert.deepStrictEqual(await post(base + 'covers?name=notes.txt', art), [400, { ok: false, error: 'not a game\'s name' }]);
                assert.strictEqual((await request('PUT', at, art)).status, 405);
                assert.deepStrictEqual([fs.readdirSync(kept), fs.readdirSync(data).sort()], [['Boxed (USA).png'], ['covers', 'roms']], 'nothing else was written');
                assert(fs.readFileSync(path.join(kept, 'Boxed (USA).png')).equals(other));
                // the app hears of it with the game: on the car's screen "Added, with its cover"; a second game for which the phone found none says so
                assert.strictEqual((await request('POST', base + 'games?name=Bare.nes', game)).status, 200);
                assert.deepStrictEqual(await post(base + 'covers?name=Bare.nes&found=0', null), [200, { ok: true }]);
                // (the loader keeps the last few lines only: these two are among them)
                const mine = () => (phone.state.page.saved || []).filter((g) => (g.name === name || g.name === 'Bare.nes') && !g.removed);
                await until('the app hearing of them', () => { const s = mine(); return s.length === 2 && s[0].cover === true && s[1].cover === false; });
                const heard = mine();
                assert.deepStrictEqual(heard.map((g) => addpage.told(g).slice(0, 2)), [[name, 'Added, with its cover'], ['Bare.nes', 'Added. No cover found by its name: pick a picture on the phone']]);
                // the app finds the cover as the game's, and its card shows it
                const lib = new Library({ packs: [], dirs: [roms], dataDir: data, log });
                const found = lib.scan();
                assert.deepStrictEqual(found.map((g) => [g.title, g.cover]), [['Bare', null], ['Boxed', path.join(kept, 'Boxed (USA).png')]]);
                const set = [], shown = new Covers({ dir: kept, setImage: (id, w, h, px) => set.push([id, w, h, px.length]), log });
                shown.id(found[1]);
                await until('its picture', () => set.length === 1);
                assert.deepStrictEqual(set[0], [FIRST, SIDE, SIDE, SIDE * SIDE * 4]);
                // taken out again by itself, and with its game
                assert.deepStrictEqual([(await request('DELETE', at)).status, (await request('DELETE', at)).status, fs.readdirSync(kept)], [200, 404, []]);
                assert.deepStrictEqual(await post(at, art), [200, { ok: true, name, size: art.length, replaced: false }]);
                assert.strictEqual((await request('DELETE', base + 'games?name=' + encodeURIComponent(name))).status, 200);
                assert.deepStrictEqual([fs.readdirSync(kept), fs.readdirSync(roms)], [[], ['Bare.nes']]);
                assert.strictEqual((await request('DELETE', base + 'games?name=Bare.nes')).status, 200);
            });
            await check('loader: covers by themselves: a name is its game\'s with .png; the folder holds 16 MB of them and no more; a cover cut short on its way leaves nothing', () => {
                const dir = path.join(tmp, 'cv'), roms = path.join(tmp, 'cv-roms'), art = png.encode(32, 32, swatch(32, 32, 7));
                fs.mkdirSync(roms);
                ['One.nes', 'Two.nes'].forEach((n) => fs.writeFileSync(path.join(roms, n), game));
                assert.deepStrictEqual([loader.covers.coverName('../x/One.nes'), loader.covers.coverName('Two (USA).NES'), loader.covers.coverName('One.png'), loader.covers.coverName('')], ['One.png', 'Two (USA).png', null, null]);
                assert.deepStrictEqual([loader.covers.list(dir), loader.covers.read(dir, 'One.nes'), loader.covers.remove(dir, 'One.nes')], [[], null, false], 'no covers folder yet');
                assert.deepStrictEqual(loader.covers.mark(loader.games.list(roms), dir), [{ name: 'One.nes', size: game.length, cover: false }, { name: 'Two.nes', size: game.length, cover: false }]);
                assert.deepStrictEqual(loader.covers.save(dir, roms, 'One.nes', art), { name: 'One.nes', size: art.length, replaced: false });
                assert.deepStrictEqual(loader.covers.mark(loader.games.list(roms), dir).map((g) => g.cover), [true, false]);
                assert(loader.covers.read(dir, 'one.NES').equals(art));
                // the folder full but for a little: one more does not fit, another for a game that has one does
                fs.writeFileSync(path.join(dir, 'Filler.png'), Buffer.alloc(loader.covers.MAX_FOLDER - art.length - 10));
                assert.throws(() => loader.covers.save(dir, roms, 'Two.nes', art), (e) => e.refused && /no room for more covers/.test(e.message));
                assert.deepStrictEqual(loader.covers.save(dir, roms, 'One.nes', art).replaced, true);
                fs.unlinkSync(path.join(dir, 'Filler.png'));
                // a link someone left where the cover goes is not written through, and what a cut-short save left is swept
                fs.writeFileSync(path.join(dir, '.Two.png.1.part'), 'half');
                fs.writeFileSync(path.join(tmp, 'elsewhere'), 'untouched');
                fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(dir, 'Two.png'));
                assert.strictEqual(loader.covers.mark(loader.games.list(roms), dir)[1].cover, false, 'a link is no cover');
                loader.covers.save(dir, roms, 'Two.nes', art);
                assert.strictEqual(fs.readFileSync(path.join(tmp, 'elsewhere'), 'utf8'), 'untouched');
                assert(fs.lstatSync(path.join(dir, 'Two.png')).isFile() && fs.readFileSync(path.join(dir, 'Two.png')).equals(art));
                loader.covers.sweep(dir);
                assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['One.png', 'Two.png']);
                assert.deepStrictEqual([loader.covers.remove(dir, 'Two.nes'), fs.readdirSync(dir)], [true, ['One.png']]);
                assert.deepStrictEqual([loader.covers.SIDE, loader.covers.MAX_COVER], [SIDE, require(path.join(ROOT, 'app/covers')).MAX_FILE], 'the loader takes what the app shows, and the app reads what the loader takes');
            });
            await check('loader: the phone\'s page looks covers up at the one place it names, by the game\'s name, and nowhere else; its script is one a phone of any age runs', () => {
                const page = require(path.join(ROOT, 'loader/page'));
                assert.strictEqual(page.ART_HOST, 'https://raw.githubusercontent.com');
                const html = page.HTML, script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
                new Function(script);                                    // (it parses)
                assert(!/%[A-Z]+%/.test(html), 'a word was not filled in: ' + (/%[A-Z]+%/.exec(html) || [])[0]);
                assert(html.indexOf(page.ART_HOST + '/libretro-thumbnails/' + page.WORDS.ART + '/master/Named_Boxarts/') >= 0, 'where a cover is looked up');
                assert.strictEqual(page.WORDS.ART, 'Nintendo_-_Nintendo_Entertainment_System');
                assert.deepStrictEqual((html.match(/https?:\/\/[^\s'"<>)]+/g) || []).filter((u) => u.indexOf(page.ART_HOST + '/libretro-thumbnails/') !== 0), [], 'another address in the page');
                assert(!/=>|\bconst\b|\blet\b|`|\basync\b|\bfetch\(/.test(script), 'the script wants a newer phone than it has to');
                assert(/Find covers by name/.test(html) && /Pick a picture/.test(script) && new RegExp('\\b' + page.WORDS.SIDE + '\\b').test(script));
            });
            await check('loader: when the app leaves the screen the page is gone, and the firewall is as it was', async () => {
                phone.close();
                await until('the rules gone', () => rules('ip', 'filter', 'INPUT').length === 1 && !rules('ip', 'filter', 'OUTPUT').length && rules('inet', 'mgu_uplink', 'in').length === 1);
                await until('the page gone', () => service.status().page.open === false);
                let r = 'answered';
                for (let i = 0; i < 40 && r === 'answered'; i++) { r = await request('GET', base).then(() => 'answered', (e) => e.code); if (r === 'answered') await sleep(50); }
                assert.strictEqual(r, 'ECONNREFUSED', 'the page still answers');
                // and when the app goes without a word (it crashed): the same
                // (this time asked for on a Wi-Fi the head unit has joined, as the app's setting has it: the loader says which kind)
                const gone = new Phone({ socket, log, joined: () => true });
                gone.open();
                await until('a page again', () => gone.state.step === 'open' && rules('ip', 'filter', 'INPUT').length === 2);
                assert.notStrictEqual(gone.state.page.url, base, 'the same address twice');
                assert(gone.state.page.nets.length && gone.state.page.nets.every((n) => n.kind === 'joined'), JSON.stringify(gone.state.page.nets));
                assert(said.some((l) => /page open for .*on a Wi-Fi the head unit has joined too/.test(l)), said.join(' | '));
                gone.conn.destroy();
                gone.wanted = false;
                await until('the rules gone again', () => rules('ip', 'filter', 'INPUT').length === 1);
                assert(said.some((l) => /page closed: the app left/.test(l)), said.join(' | '));
            });
        } finally {
            phone.close();
            service.stop(0);
        }

        // The folders as a car has them (read on one, 2026-11-20): the apps' folder opens to a group the head
        // unit gives its apps' processes, the app's folder belongs to whoever installed it. A page started as the
        // folder's owner, or outside it, answered a game with "the car could not save it (EACCES)" there.
        if (process.getuid() !== 0) console.log('skip loader: the page as the app\'s own user, in an app\'s folder as a head unit has it (as root alone: wsl -u root)');
        else await check('loader: as on a head unit, the page is the app\'s own user and saves a game in a folder that user cannot get to from outside', async () => {
            const door = path.join(tmp, 'door'), root = path.join(door, 'oap_12244'), data = path.join(root, 'data'), roms = path.join(data, 'roms');
            const dir = (d, mode, uid, gid) => { fs.mkdirSync(d); fs.chownSync(d, uid, gid); fs.chmodSync(d, mode); };
            dir(door, 0o770, 8000, 903);
            dir(root, 0o750, 12201, 12244);
            dir(path.join(root, 'source'), 0o750, 12201, 12244);
            dir(data, 0o770, 12201, 12244);
            fs.writeFileSync(path.join(root, 'source', 'package.json'), JSON.stringify({ name: 'clucraft_nes' }));
            const lines = [], at = path.join(tmp, 'door.sock');
            const behind = loader.service.createService({ listen: at, oapDir: door, port: 18494, interfaces: ['lo'], nft: null, exit: false, refreshMs: 100, idleMs: 1e9, log: (s) => lines.push(s) });
            const asker = new Phone({ socket: at, log });
            try {
                asker.open();
                await until('the page', () => asker.state.step === 'open' && asker.state.page.url);
                const url = asker.state.page.url;
                let r = null;
                for (let i = 0; i < 40 && !r; i++) { r = await request('GET', url + 'games').catch(() => null); if (!r) await sleep(50); }
                assert(r, 'the page does not answer: ' + lines.join(' | '));
                assert.deepStrictEqual([r.status, JSON.parse(r.body)], [200, { games: [] }]);
                r = await request('POST', url + 'games?name=Behind.nes', game);
                assert.strictEqual(r.status, 200, r.body + ' ' + lines.join(' | '));
                // and its cover, in a folder beside the games folder: the app's own user's too
                r = await request('POST', url + 'covers?name=Behind.nes', png.encode(16, 16, swatch(16, 16, 3)));
                assert.strictEqual(r.status, 200, r.body + ' ' + lines.join(' | '));
                const cst = fs.statSync(path.join(data, 'covers', 'Behind.png')), cfolder = fs.statSync(path.join(data, 'covers'));
                assert.deepStrictEqual([cst.uid, cst.gid, cfolder.uid, cfolder.gid, cst.mode & 0o777], [12244, 12244, 12244, 12244, 0o644], 'whose the cover and its folder are');
                const st = fs.statSync(path.join(roms, 'Behind.nes')), folder = fs.statSync(roms);
                assert.deepStrictEqual([st.uid, st.gid, folder.uid, folder.gid], [12244, 12244, 12244, 12244], 'whose the game and its folder are');
                assert(fs.readFileSync(path.join(roms, 'Behind.nes')).equals(game));
                assert.deepStrictEqual(JSON.parse((await request('GET', url + 'games')).body), { games: [{ name: 'Behind.nes', size: game.length, cover: true }] });
                assert(lines.some((l) => /page open for .*as user 12244/.test(l)) && !lines.some((l) => /cannot use the games folder/.test(l)), lines.join(' | '));
                asker.close();
                await until('the page gone', () => behind.status().page.open === false);
                // a link where the data folder was: root does not walk into what it points at
                fs.renameSync(data, path.join(root, 'elsewhere'));
                fs.symlinkSync(path.join(root, 'elsewhere'), data);
                asker.open();
                await until('an answer', () => asker.state.step === 'failed');
                assert(/no data folder/.test(asker.state.error), asker.state.error);
            } finally {
                asker.close();
                behind.stop(0);
            }
        });
    }

    /* ---------- a USB gamepad, from the program that reads it to the app (a stand-in for that program: test/fake-usbpipe.js) ---------- */
    {
        // (Windows has pipes of this kind of name where other systems have socket files)
        const sock = (name) => (process.platform === 'win32' ? '\\\\.\\pipe\\nes-test-' + process.pid + '-' + name : path.join(tmp, name + '.sock'));
        const padLog = path.join(tmp, 'pad.log'), wrote = () => (fs.existsSync(padLog) ? fs.readFileSync(padLog, 'utf8').split('\n').filter(Boolean) : []);
        // the pad, once switched on: A; let go and left on the D-pad; the stick right with X; Menu; nothing; the
        // Xbox button, which wants an answer; and then it waits to be pulled out
        const does = [report(0x10, 0), report(0, 0x04), report(0x40, 0, 30000, 0), report(0x04, 0), report(0, 0)].map((b) => b.toString('hex')).concat(['07302a02015b', 'pulled']).join(',');
        const dev = { kind: 'gip', node: '/dev/bus/usb/001/004', iface: 0, epIn: 0x82, epOut: 0x02, packet: 64, vid: 0x045e, pid: 0x02ea, name: 'Controller' };
        const padSaid = [], seen = [], own = [];
        let plugged = false;
        const padService = loader.service.createService({ listen: sock('pad'), nft: null, asSelf: true, exit: false, idleMs: 1e9, padScanMs: 40, padFind: () => (plugged ? [dev] : []),
            padPipe: [process.execPath, path.join(ROOT, 'test', 'fake-usbpipe.js'), padLog, does], padEnv: process.env, log: (s) => padSaid.push(s) });
        const pad = new Pad({ socket: sock('pad'), log, onMask: (m) => seen.push(m), onButtons: (b) => own.push(b) });
        try {
            await check('gamepad: the app asks while a game runs; a pad plugged in then is switched on, and its buttons are the NES pad\'s in the app', async () => {
                pad.start();
                await until('the loader\'s answer', () => padService.status().pad.on === true);
                await sleep(150);
                assert(pad.name === null && !seen.length && !wrote().length, 'no pad is plugged in yet');
                plugged = true;
                await until('its buttons', () => seen.length >= 5);
                assert.deepStrictEqual(seen, [BTN.A, BTN.LEFT, BTN.RIGHT | BTN.B, BTN.START, 0]);
                assert.deepStrictEqual(own, [PAD.A, PAD.LEFT, PAD.RIGHT | PAD.X, PAD.START, 0], 'the pad\'s own buttons, for the tabs');
                assert.strictEqual(pad.name, 'Controller');
                const log0 = wrote();
                assert.strictEqual(log0[0], 'args /dev/bus/usb/001/004 0 82 2 64', 'what the program is started with');
                assert.deepStrictEqual(log0.slice(1, 5), ['out 0520000100', 'out 0520010f06', 'out 0a200203000114', 'out 062003020100'], 'what switches the pad on');
                await until('the answer to the Xbox button', () => wrote().indexOf('out 01202a09000720020000000000') >= 0);
                assert.strictEqual(padService.status().page.open, false, 'a gamepad opens no page and no port');
            });
            await check('gamepad: pulled out, it is gone for the app; plugged in again, it is read again; the game stopping lets go of it', async () => {
                plugged = false;
                fs.writeFileSync(padLog + '.pull', '');
                await until('the pad gone', () => wrote().indexOf('gone') >= 0 && pad.name === null && padService.status().pad.name === null);
                assert(padSaid.some((l) => /gamepad: unplugged/.test(l)), padSaid.join(' | '));
                assert.strictEqual(seen.length, 5, 'buttons from a pad that is gone');
                fs.unlinkSync(padLog + '.pull');
                plugged = true;
                await until('the pad again', () => wrote().filter((l) => /^args /.test(l)).length === 2 && seen.length >= 6);
                assert.strictEqual(seen[5], BTN.A);
                pad.stop();
                assert.strictEqual(seen[seen.length - 1], 0, 'a button held when the game stops is let go');
                await until('the loader letting go', () => padService.status().pad.on === false && wrote().indexOf('end') >= 0);
                const n = seen.length;
                await sleep(200);
                assert.strictEqual(seen.length, n, 'buttons after the game stopped');
            });
            await check('gamepad: read by a program of one\'s own, the whole pad is told whenever anything of it changes, and its buttons as the loader gets them', async () => {
                const log2 = path.join(tmp, 'pad-whole.log'), states = [], bits = [], P = loader.pad.PAD, F = loader.pad.PAD_FULL;
                const st = (buttons, lt, rt, lx, ly, rx, ry) => ({ buttons, lt, rt, lx, ly, rx, ry });
                // a trigger pulled a little, then all the way; the same again; let go, with A and the right stick
                // pressed in and out to the left; all let go
                const steps = [whole(0, 0, 0, 200, 0, 0, 0, 0), whole(0, 0, 0, 1023, 0, 0, 0, 0), whole(0, 0, 0, 1023, 0, 0, 0, 0), whole(0x10, 0x80, 0, 0, 0, 0, -20000, 9), whole(0, 0, 0, 0, 0, 0, 0, 0)]
                    .map((b) => b.toString('hex')).concat(['pulled']).join(',');
                let closed = null;
                const reader = loader.pad.open(dev, { pipe: [process.execPath, path.join(ROOT, 'test', 'fake-usbpipe.js'), log2, steps], env: process.env,
                    onState: (s) => states.push(s), onButtons: (b) => bits.push(b), onClose: (why) => { closed = why; } });
                try {
                    await until('the pad at rest again', () => states.length >= 4);
                    assert.deepStrictEqual(states, [st(0, 0, 200, 0, 0, 0, 0), st(0, 0, 1023, 0, 0, 0, 0), st(P.A | F.RS, 0, 0, 0, 0, -20000, 9), st(0, 0, 0, 0, 0, 0, 0)]);
                    assert.deepStrictEqual(bits, [P.A, 0], 'a trigger and a stick pressed in are no button of the NES app\'s');
                } finally { reader.close(); }
                await until('the program let go of', () => fs.existsSync(log2) && fs.readFileSync(log2, 'utf8').split('\n').indexOf('end') >= 0);
                assert.strictEqual(closed, null, 'let go of by its reader, it does not say it ended');
            });
            await check('gamepad: a program that cannot read the pad is not started over and over; a loader from before gamepads is asked once', async () => {
                const said = [];
                const broken = loader.service.createService({ listen: sock('pad-broken'), nft: null, asSelf: true, exit: false, idleMs: 1e9, padScanMs: 20, padFind: () => [dev],
                    padPipe: [process.execPath, '-e', 'console.error("nes-usbpipe: interface 0 of /dev/bus/usb/001/004: permission denied"); process.exit(2)'], padEnv: process.env, log: (s) => said.push(s) });
                const p = new Pad({ socket: sock('pad-broken'), log, onMask: (m) => seen.push(m) });
                try {
                    p.start();
                    await until('giving up', () => p.given === true);
                    assert(/cannot be read.*permission denied/.test(p.said), p.said);
                    const tries = said.filter((l) => /Controller \(045e:02ea\)/.test(l)).length;
                    await sleep(200);
                    assert.strictEqual(said.filter((l) => /Controller \(045e:02ea\)/.test(l)).length, tries, 'started again after giving up');
                    assert(tries >= 2 && tries <= 5, tries + ' tries');
                } finally { p.stop(); broken.stop(0); }
                let asked = 0;
                const old = net.createServer((c) => { asked++; c.on('error', () => {}); c.on('data', () => c.write('{"ok":false,"error":"unknown: pad"}\n')); });
                await new Promise((r) => old.listen(sock('pad-old'), r));
                const q = new Pad({ socket: sock('pad-old'), log });
                try {
                    q.start();
                    await until('its answer', () => q.given === true);
                    await sleep(150);
                    assert.strictEqual(asked, 1);
                } finally { q.stop(); old.close(); }
            });
        } finally {
            pad.stop();
            padService.stop(0);
        }
    }

    /* ---------- a game's sound: the app, the loader, the program that plays it, and the car's speakers ---------- */
    {
        const sock = (name) => (process.platform === 'win32' ? '\\\\.\\pipe\\nes-test-' + process.pid + '-' + name : path.join(tmp, name + '.sock'));
        const soundLog = path.join(tmp, 'sound.log'), wrote = () => (fs.existsSync(soundLog) ? fs.readFileSync(soundLog, 'utf8').split('\n').filter(Boolean) : []);
        const pcm = () => (fs.existsSync(soundLog + '.pcm') ? fs.readFileSync(soundLog + '.pcm') : Buffer.alloc(0));
        const said = [];
        const service = loader.service.createService({ listen: sock('sound'), nft: null, asSelf: true, exit: false, idleMs: 1e9,
            soundPipe: [process.execPath, path.join(ROOT, 'test', 'fake-sound.js'), soundLog], soundEnv: process.env, soundAgainMs: 30, log: (s) => said.push(s) });
        const states = [];
        const sound = new Sound({ socket: sock('sound'), log, onChange: (s) => states.push(s.step + (s.player ? ' ' + s.player : '')) });
        try {
            await check('sound: the app asks while a game runs; what it sends then reaches the program that plays it, whole and in order, and what that program says comes back', async () => {
                assert.strictEqual(sound.write(Buffer.alloc(400, 1)), false, 'sound taken before anybody asked for it');
                sound.start(48000);
                await until('the loader\'s yes', () => sound.ready);
                assert.strictEqual(service.status().sound.on, true);
                const sent = [];
                for (let i = 0; i < 20; i++) {
                    const b = Buffer.alloc(3196, i + 1); b.writeUInt32LE(i, 0); sent.push(b); assert(sound.write(b), 'part ' + i + ' not sent'); await sleep(5);
                    // (the program says it waits after its first bytes and that it plays after 4000: on a slow run both came
                    // at once and the first was never seen. As the SNES and PS1 projects' tests have it)
                    if (!i) await until('the program waiting for the speakers', () => states.indexOf('on waiting') >= 0);
                }
                const all = Buffer.concat(sent);
                await until('all of it', () => pcm().length >= all.length);
                assert(pcm().equals(all), 'what was played is not what was sent');
                await until('playing', () => sound.state.player === 'playing');
                assert.deepStrictEqual(wrote()[0], 'args ' + loader.sound.DEVICE + ' 48000', 'what the program is started with');
                assert(states.indexOf('on waiting') >= 0 && states[states.length - 1] === 'on playing', states.join(' | '));
                assert(said.some((l) => /sound: the app sends a game's, 48000 samples a second/.test(l)) && said.some((l) => l === 'sound: playing'), said.join(' | '));
                assert.strictEqual(service.status().page.open, false, 'a sound opens no page and no port');
                // the lines of other connections are still lines
                const other = new Phone({ socket: sock('sound'), log });
                other.open();
                await until('an answer to another connection', () => other.state.step !== 'off' && other.state.step !== 'asking');
                other.close();
            });
            await check('sound: when the game stops the program\'s input ends and it goes; asked again, it plays again; far too much at once is not sent', async () => {
                sound.stop();
                await until('the program gone', () => wrote().indexOf('end') >= 0 && service.status().sound.on === false);
                assert.strictEqual(sound.state.step, 'off');
                assert(said.some((l) => /sound: no longer played: the app left/.test(l)), said.join(' | '));
                sound.start(44100);
                await until('the loader\'s yes again', () => sound.ready && wrote().filter((l) => /^args/.test(l)).length === 2);
                assert.strictEqual(wrote().filter((l) => /^args/.test(l))[1], 'args ' + loader.sound.DEVICE + ' 44100');
                let refused = 0;
                for (let i = 0; i < 64; i++) if (!sound.write(Buffer.alloc(65536))) refused++;      // 4 MiB in one go: 20 s of sound
                assert(refused > 0, 'everything was taken: the sound would run late');
                sound.stop();
            });
            await check('sound: a program that cannot play is not started over and over, and the app is told why; without one, or with a loader from before, the app is told once', async () => {
                const log2 = [];
                const broken = loader.service.createService({ listen: sock('sound-broken'), nft: null, asSelf: true, exit: false, idleMs: 1e9, soundAgainMs: 20, log: (s) => log2.push(s),
                    soundPipe: [process.execPath, '-e', 'console.log(JSON.stringify({ ev: "error", error: "dlopen libasound.so.2: no such file" })); process.exit(3)'], soundEnv: process.env });
                const s = new Sound({ socket: sock('sound-broken'), log });
                try {
                    s.start(48000);
                    await until('giving up', () => s.state.player === 'error');
                    assert(/libasound/.test(s.state.error), s.state.error);
                    assert(log2.some((l) => /not tried again/.test(l)), log2.join(' | '));
                } finally { s.stop(); broken.stop(0); }
                const none = loader.service.createService({ listen: sock('sound-none'), nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null, log: () => {} });
                const t = new Sound({ socket: sock('sound-none'), log });
                try {
                    t.start(48000);
                    await until('its answer', () => t.given === true);
                    assert(t.state.step === 'failed' && /No sound on this computer/.test(t.state.error), JSON.stringify(t.state));
                    assert.strictEqual(t.write(Buffer.alloc(64)), false);
                } finally { t.stop(); none.stop(0); }
                let asked = 0;
                const old = net.createServer((c) => { asked++; c.on('error', () => {}); c.on('data', () => c.write('{"ok":false,"error":"unknown: sound"}\n')); });
                await new Promise((r) => old.listen(sock('sound-old'), r));
                const q = new Sound({ socket: sock('sound-old'), log });
                try {
                    q.start(48000);
                    await until('its answer', () => q.given === true);
                    await sleep(150);
                    assert(asked === 1 && /update it in the MGU Store/.test(q.state.error), asked + ' ' + q.state.error);
                } finally { q.stop(); old.close(); }
            });
        } finally {
            sound.stop();
            service.stop(0);
        }
        await check('sound: the program that plays runs as nobody in the head unit\'s sound group, by the head unit\'s own numbers; without that group there is no sound', () => {
            const etc = path.join(tmp, 'etc');
            fs.mkdirSync(etc);
            fs.writeFileSync(path.join(etc, 'passwd'), 'root:x:0:0:root:/root:/bin/sh\nnobody:x:65534:65534:nobody:/:/sbin/nologin\n');
            fs.writeFileSync(path.join(etc, 'group'), 'root:x:0:\nmgu_usb:x:912:\nmgu_alsa:x:905:ent_audiomanager,nobody\n');
            assert.deepStrictEqual(loader.sound.ids(etc), { uid: 65534, gid: 905 });
            fs.writeFileSync(path.join(etc, 'group'), 'root:x:0:\nmgu_alsa_x:x:906:\n');
            assert.throws(() => loader.sound.ids(etc), /no group "mgu_alsa"/);
            assert.throws(() => loader.sound.ids(path.join(tmp, 'no-etc')), /no user "nobody"/);
        });
        await check('sound: the car\'s speakers are asked for as other apps ask: source 287 made available and connected to the front speakers, and only this app\'s connection ended', async () => {
            const calls = [], list = [{ mainConnectionID: 7, sourceID: 12, sinkID: 1024 }];
            let next = 40;
            const signals = {
                proxy: async (iface) => ({ iface }),
                call: async (p, method, args) => {
                    calls.push(method + ' ' + JSON.stringify(args));
                    if (method === 'getListMainConnections') return { listConnections: list.slice() };
                    if (method === 'connect') { list.push({ mainConnectionID: ++next, sourceID: args.sourceID, sinkID: args.sinkID }); return { amError: 'E_OK', mainConnectionID: next }; }
                    if (method === 'disconnect') { const i = list.findIndex((c) => c.mainConnectionID === args.mainConnectionID); if (i >= 0) list.splice(i, 1); return { amError: 'E_OK' }; }
                    return {};
                },
            };
            const file = path.join(tmp, 'speakers.json');
            const audio = createCarAudio(signals, log, file, { retryMs: 20 });
            audio.want(true);
            await until('connected', () => audio.state().connected);
            assert.deepStrictEqual(calls.filter((c) => !/^getList/.test(c)), [
                'hookSourceAvailablityStatusChange {"sourceID":287,"availability":{"availability":"A_AVAILABLE","availabilityReason":0}}',
                'connect {"sourceID":287,"sinkID":1024}']);
            assert.deepStrictEqual(list.map((c) => c.mainConnectionID), [7, 41]);
            audio.want(true);                                       // (asked again and again: nothing more)
            await sleep(60);
            assert.strictEqual(calls.filter((c) => /^connect/.test(c)).length, 1);
            calls.length = 0;
            audio.want(false);
            await until('hung up', () => !audio.state().connected);
            assert.deepStrictEqual(calls.filter((c) => !/^getList/.test(c)), ['disconnect {"mainConnectionID":41}',
                'hookSourceAvailablityStatusChange {"sourceID":287,"availability":{"availability":"A_UNAVAILABLE","availabilityReason":0}}']);
            assert.deepStrictEqual(list.map((c) => c.mainConnectionID), [7], 'another source\'s connection was touched');
            assert(!fs.existsSync(file), 'the connection\'s number is kept though it is gone');
        });
        // the program itself, where it can run: Linux for the head unit's processor. Its loader is where the head
        // unit has it, which is not where a PC's Linux has it, so it is started through the PC's.
        const ld = '/lib64/ld-linux-x86-64.so.2', player = path.join(ROOT, 'loader', 'nes-sound');
        if (process.platform !== 'linux' || process.arch !== 'x64' || !fs.existsSync(ld)) console.log('skip sound: the program that plays it, loader/nes-sound, run on a tone (it is a Linux program for x86-64)');
        else {
            const run = (args, env, feed) => new Promise((resolve) => {
                const { spawn } = require('child_process');
                const c = spawn(ld, [player].concat(args), { env: Object.assign({}, process.env, env), stdio: ['pipe', 'pipe', 'pipe'] });
                let out = '';
                c.stdout.on('data', (d) => { out += d; });
                c.stdin.on('error', () => {});
                c.on('exit', (code) => resolve({ code, events: out.split('\n').filter(Boolean).map((l) => JSON.parse(l)) }));
                feed(c.stdin);
            });
            /** seconds of a note at rate, handed over as a game hands its sound over: in pieces, as much as the clock says is due */
            const note = (stdin, rate, hz, seconds) => new Promise((done) => {
                const t0 = Date.now(), total = Math.round(seconds * rate);
                let n = 0;
                const t = setInterval(() => {
                    const due = Math.min(total, Math.round((Date.now() - t0) * rate / 1000)) - n;
                    if (due > 0) {
                        const b = Buffer.alloc(due * 4);
                        for (let k = 0; k < due; k++, n++) { const v = Math.round(9000 * Math.sin(2 * Math.PI * hz * n / rate)); b.writeInt16LE(v, k * 4); b.writeInt16LE(-v, k * 4 + 2); }
                        stdin.write(b);
                    }
                    if (n >= total) { clearInterval(t); setTimeout(() => { stdin.end(); done(); }, 150); }
                }, 8);
            });
            await check('sound: the program plays a note at the device\'s 48000 samples a second as the note it is, from a game\'s 48000 and from 44100, and ends with its input', async () => {
                for (const rate of [48000, 44100]) {
                    const file = path.join(tmp, 'played-' + rate + '.raw');
                    // (as root, as this suite also runs, it plays only when told that it may: the loader never tells it)
                    const r = await run(['a-device', String(rate)], { NES_SOUND_OUT: 'file:' + file, NES_SOUND_AS_ROOT: '1' }, (stdin) => note(stdin, rate, 440, 1.5));
                    assert.strictEqual(r.code, 0, JSON.stringify(r.events));
                    assert(r.events.some((e) => e.ev === 'open' && e.device === 'a-device' && e.rate === rate) && r.events.some((e) => e.ev === 'playing'), JSON.stringify(r.events));
                    const b = fs.readFileSync(file), h = heard(b);
                    // (what is not silence: the note starts once 40 ms of it wait, and silence follows it until the input ends)
                    let first = 0, end = h.frames;
                    while (first < h.frames && Math.abs(b.readInt16LE(first * 4)) < 200) first++;
                    while (end > first && Math.abs(b.readInt16LE((end - 1) * 4)) < 200) end--;
                    const loud = heard(b.slice(first * 4, end * 4)), seconds = loud.frames / 48000;
                    assert(seconds > 1.2 && seconds < 1.7, rate + ': ' + seconds.toFixed(2) + ' s of the note');
                    assert(Math.abs(loud.cycles / seconds - 440) < 6, rate + ': ' + (loud.cycles / seconds).toFixed(1) + ' Hz');
                    assert(loud.peak > 8000 && loud.peak <= 9001, rate + ': peak ' + loud.peak);
                    for (let i = first; i < h.frames; i += 97) assert(Math.abs(b.readInt16LE(i * 4) + b.readInt16LE(i * 4 + 2)) <= 2, 'left and right are not what was sent');
                }
            });
            await check('sound: the program reaches the C library\'s own loader of libraries (it has no sound library on a PC, and says so), and does not run as root', async () => {
                const r = await run(['plug:smartx:CarLifeMedia_CF_48_STEREO', '48000'], { NES_SOUND_OUT: '' }, (stdin) => stdin.end());
                if (process.getuid() === 0) assert(r.code === 2 && /not as root/.test(r.events[0].error), JSON.stringify(r));
                else if (r.events.some((e) => e.ev === 'open')) console.log('     (this PC has a sound library and that device: played to it)');
                else assert(r.events.length >= 1 && /libasound\.so\.2|snd_pcm_open/.test(r.events[0].error), JSON.stringify(r));
            });
        }
    }

    /* ---------- the MGU Store: mgu-repo.json and store/ (the Store's docs/PUBLISHING.md, "Repo tree") ---------- */
    const json = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const SEMVER = /^\d+\.\d+\.\d+$/, relPath = (p) => typeof p === 'string' && !!p && !path.isAbsolute(p) && p.split('/').indexOf('..') < 0;
    const spec = json('app/app.json');
    let entry = null, output = null, members = [];
    await check('store: mgu-repo.json lists the app with a build script and a committed output', () => {
        const repo = json('mgu-repo.json');
        assert(repo.schema === 1 && Array.isArray(repo.components) && repo.components.length === 1, 'schema 1 with one component');
        entry = repo.components[0];
        assert.strictEqual(entry.id, spec.id);
        assert(/^[a-z0-9]+_[a-z0-9_]+$/.test(entry.id), 'the id has a prefix of its own: ' + entry.id);
        assert(entry.kind === 'app' && relPath(entry.path), 'kind app and a path in the repository');
        const b = entry.build;
        assert(b && relPath(b.node) && b.python === undefined && fs.existsSync(path.join(ROOT, b.node)), 'build.node names a script in the repository');
        assert(Array.isArray(b.args) && b.args.every((a) => typeof a === 'string') && !b.network && !b.sdk, 'args are strings; no network, no SDK folder');
        // (with "shared", an install downloads the app's folder, these and the script, not the whole repository)
        assert(Array.isArray(b.shared) && b.shared.length && b.shared.every((f) => relPath(f) && fs.existsSync(path.join(ROOT, f))), 'build.shared names files in the repository');
        assert(Array.isArray(entry.mguHmi) && entry.mguHmi.length && entry.mguHmi.every((h) => h === 'ID7' || h === 'ID8'), 'mguHmi');
        assert(Array.isArray(entry.needs) && entry.needs.every((n) => /^[a-z][a-z0-9-]*$/.test(n)), 'needs: capabilities');
        assert(Object.keys(entry.requires).every((k) => k !== entry.id && SEMVER.test(entry.requires[k])), 'requires: ids to x.y.z versions');
    });
    await check('store: store/app.json is this version of the app, with a title, a description and an icon', () => {
        const m = json(path.join(entry.path, 'app.json'));
        assert.strictEqual(m.id, entry.id);
        assert.strictEqual(m.version, spec.version, 'store/ is version ' + m.version + ', app/app.json ' + spec.version + ': run "npm run build:store"');
        assert(SEMVER.test(m.version) && m.title === spec.title && m.description === spec.description && m.description.length > 20);
        const icon = fs.readFileSync(path.join(ROOT, entry.path, 'icon.png'));
        assert(icon.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && icon.length <= 128 << 10, 'icon.png: a PNG of at most 128 KiB');
        assert(icon.readUInt32BE(16) === 140 && icon.readUInt32BE(20) === 140, 'icon.png is 140 x 140');
        assert(icon.equals(fs.readFileSync(path.join(ROOT, 'app/icon.png'))), 'it is the app\'s own icon');
        const fill = (t) => t.replace(/\{id\}/g, entry.id).replace(/\{version\}/g, m.version).replace(/\{dir\}/g, entry.path);
        output = fill(entry.build.output);
        assert(relPath(output) && fs.existsSync(path.join(ROOT, output)), 'the build\'s output ' + output + ' is in the repository');
        assert.deepStrictEqual(fs.readdirSync(path.join(ROOT, entry.path)).filter((f) => /\.tgz$/.test(f)), [path.basename(output)], 'one package in store/');
    });
    await check('store: the package is an OAP package of that id and version, without an SDK and without games of anyone\'s', () => {
        members = unpack(fs.readFileSync(path.join(ROOT, output)));
        assert(members.length > 50 && members.every((m) => m.name.indexOf('package/') === 0 && m.name.indexOf('..') < 0), 'its files are under package/');
        const bad = members.filter((m) => /node_modules|oap-sdk\/|roms\.pack$|\.nes$/i.test(m.name)).map((m) => m.name);
        assert(!bad.length, 'must not be published: ' + bad.join(' '));
        const pkg = JSON.parse(members.find((m) => m.name === 'package/package.json').data.toString());
        assert(pkg.name === entry.id && pkg.version === spec.version && pkg.main === 'javascript/app.js', pkg.name + '@' + pkg.version);
        assert.deepStrictEqual(pkg.mguHmi, entry.mguHmi);
        assert.strictEqual(pkg.license, 'GPL-2.0-or-later');
        ['package/rhmiData/application.json', 'package/manifest.json', 'package/permissions.json', 'package/javascript/kit/mgu.js'].forEach((n) => assert(members.some((m) => m.name === n), n + ' is missing'));
        // the head unit generates the oap-sdk module for a package whose javascript asks for it and ships none
        assert(/require\(['"]oap-sdk['"]\)/.test(members.find((m) => m.name === 'package/javascript/kit/mgu.js').data.toString()));
    });
    await check('store: the package holds this app/ (else: npm run build:store)', () => {
        const inPkg = (n) => { const m = members.find((x) => x.name === 'package/javascript/' + n); assert(m, n + ' is not in the package'); return m.data; };
        [['app.js', 'main.js'], ['controls.js'], ['library.js'], ['nes-core.js'], ['phone.js'], ['pad.js'], ['qr.js'], ['picture.js'], ['tabs.js'], ['covers.js'], ['png.js'], ['cards.js'], ['addpage.js'], ['nes.wasm'], ['LICENSE'], ['NOTICE']].forEach((q) => {
            assert(inPkg(q[0]).equals(fs.readFileSync(path.join(ROOT, 'app', q[1] || q[0]))), 'app/' + (q[1] || q[0]) + ' changed since the package was built');
        });
        // the games in it: the app's own two, as they are in app/games/
        const packed = path.join(tmp, 'store-games.pack');
        fs.writeFileSync(packed, inPkg('games.pack'));
        const pack = openPack(packed);
        assert(pack, 'games.pack is no data pack');
        assert.deepStrictEqual(pack.names.slice().sort(), BUNDLED, 'the games in the package');
        BUNDLED.forEach((n) => assert(pack.read(n).equals(bundled(n)), 'app/games/' + n + ' changed since the package was built'));
        const rt = JSON.parse(inPkg('kit/app-spec.json').toString());
        ['id', 'title', 'version', 'screens', 'settings', 'config'].forEach((k) => assert.deepStrictEqual(rt[k], spec[k], 'app/app.json "' + k + '" changed since the package was built'));
    });
    await check('store: the NES game loader is listed as a tool the Store can pack: its files and units are there, its hooks among them', () => {
        const repo = json('mgu-repo.json');
        assert(Array.isArray(repo.tools) && repo.tools.length === 1, 'one tool');
        const tool = repo.tools[0], c = json(path.join(tool.path, 'component.json'));
        assert(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(tool.id) && tool.id !== spec.id && relPath(tool.path) && tool.build === undefined, 'its entry');
        assert(c.id === tool.id && c.kind === 'tool' && SEMVER.test(c.version) && c.build === undefined, 'component.json names ' + tool.id + ', a tool with a version and no build step');
        assert.strictEqual(c.version, loader.service.VERSION, 'the service says another version than component.json');
        assert(tool.optional === true && tool.uninstallable === true && Array.isArray(tool.mguHmi), 'optional, removable, for named head units');
        assert(Object.keys(c.requires).every((k) => k !== c.id && SEMVER.test(c.requires[k])) && c.requires['mgu-deploy'], 'requires the deploy tool its "deactivate" needs');
        const inFolder = (rel) => relPath(rel) && fs.existsSync(path.join(ROOT, tool.path, rel));
        c.files.forEach((f) => assert(relPath(f.path) && /^[0-7]{3,4}$/.test(f.mode) && inFolder(f.from || f.path), 'file ' + JSON.stringify(f)));
        c.units.forEach((u) => assert(/^[A-Za-z0-9@_.-]+\.(service|socket)$/.test(u.name) && inFolder(u.from || u.name), 'unit ' + JSON.stringify(u)));
        const paths = c.files.map((f) => f.path), units = c.units.map((u) => u.name);
        // every .js the service loads is installed with it
        fs.readdirSync(path.join(ROOT, tool.path)).filter((f) => /\.js$/.test(f)).forEach((f) => assert(paths.indexOf(f) >= 0, f + ' is not among the files'));
        assert(paths.indexOf(c.check[0]) >= 0 && c.deactivate[0] === 'node' && paths.indexOf(c.deactivate[1]) >= 0, 'check and deactivate are files of the tool');
        c.enable.forEach((e) => assert(units.indexOf(e.unit) >= 0, 'enabled: ' + e.unit));
        c.restart.forEach((u) => assert(units.indexOf(u) >= 0, 'restarted: ' + u));
        assert(c.recmgr.every((n) => /^[A-Za-z0-9:._+@-]+$/.test(n)));
        // the units run what the Store installs, where it installs it
        const unitText = (n) => fs.readFileSync(path.join(ROOT, tool.path, c.units.find((u) => u.name === n).from), 'utf8');
        const svc = unitText(tool.id + '.service'), sock = unitText(tool.id + '.socket');
        ['service.js', 'cleanup.js'].forEach((f) => assert(svc.indexOf('/var/opt/' + tool.id + '/current/' + f) >= 0, 'the service unit runs ' + f));
        assert(/^LimitCORE=1$/m.test(svc) && !/^WantedBy=/m.test(svc), 'the service: no core files, and not started at boot');
        assert(sock.indexOf('ListenStream=' + require(path.join(ROOT, 'app/phone')).SOCKET) >= 0 && /^SocketMode=0600$/m.test(sock), 'the socket is the one the app asks at, root\'s alone until sockgroup.js opens it to the app');
        assert.strictEqual(spec.config.loaderSocket, require(path.join(ROOT, 'app/phone')).SOCKET);
        assert.strictEqual(require(path.join(ROOT, 'loader/games')).APP, spec.id, 'the loader looks for another app');
        // the program that reads a gamepad: for the head unit's processor, needing no library of the head unit's
        // (tools/build-usbpipe.js builds it from loader/src/nes-usbpipe/main.go)
        // the program that plays a game's sound: for the head unit's processor, started by the head unit's own
        // loader of programs and asking for no version of a C library function (tools/build-sound.js builds it so)
        const asks = require(path.join(ROOT, 'tools/build-sound')).asks(path.join(ROOT, tool.path, 'nes-sound'));
        assert(c.files.some((f) => f.path === 'nes-sound' && f.mode === '0755') && c.files.some((f) => f.path === 'sound.js'), 'nes-sound and sound.js are installed');
        assert.deepStrictEqual([asks.loader, asks.versions], ['/lib/ld-linux-x86-64.so.2', []], 'nes-sound: build it with tools/build-sound.js');
        assert(asks.needs.every((n) => ['libc.so.6', 'libdl.so.2', 'libpthread.so.0'].indexOf(n) >= 0), 'nes-sound needs ' + asks.needs.join(', '));
        const pipe = fs.readFileSync(path.join(ROOT, tool.path, 'nes-usbpipe'));
        assert(c.files.some((f) => f.path === 'nes-usbpipe' && f.mode === '0755'), 'nes-usbpipe is installed as a program');
        assert(pipe.slice(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && pipe[4] === 2 && pipe[5] === 1 && pipe.readUInt16LE(16) === 2 && pipe.readUInt16LE(18) === 0x3e, 'nes-usbpipe is a 64-bit x86 Linux program');
        const heads = pipe.readUInt32LE(32), headSize = pipe.readUInt16LE(54), headCount = pipe.readUInt16LE(56);   // (the program headers; none names a loader for libraries: type 3)
        for (let i = 0; i < headCount; i++) assert.notStrictEqual(pipe.readUInt32LE(heads + i * headSize), 3, 'nes-usbpipe needs libraries: build it with tools/build-usbpipe.js');
    });
    await check('store: the on-unit build passes with only the files an install downloads, and says what is wrong without the package', () => {
        const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'nes-store-'));
        const put = (rel) => {
            const from = path.join(ROOT, rel), to = path.join(copy, rel);
            if (fs.statSync(from).isDirectory()) { fs.mkdirSync(to); fs.readdirSync(from).forEach((f) => put(rel + '/' + f)); return; }
            rel.split('/').slice(0, -1).reduce((d, part) => { const n = path.join(d, part); if (!fs.existsSync(n)) fs.mkdirSync(n); return n; }, copy);
            fs.writeFileSync(to, fs.readFileSync(from));
        };
        [entry.path].concat(entry.build.shared, [entry.build.node]).forEach(put);
        const args = entry.build.args.map((a) => a.replace(/\{id\}/g, entry.id).replace(/\{version\}/g, spec.version).replace(/\{dir\}/g, entry.path));
        const run = () => spawnSync(process.execPath, [entry.build.node].concat(args), { cwd: copy, encoding: 'utf8' });
        let r = run();
        assert(r.status === 0 && fs.statSync(path.join(copy, output)).isFile(), 'the build failed: ' + r.stdout + r.stderr);
        fs.unlinkSync(path.join(copy, output));
        r = run();
        assert(r.status === 1 && /build:store/.test(r.stderr), 'no clear failure without the package: ' + r.status + ' ' + r.stderr);
    });
    await check('app: one drawn screen, the game\'s, and every picture goes to it (the GPU renderer shows an app\'s first drawn screen only; a car\'s HMI took no picture for a second); a menu of four rows before it', () => {
        assert.deepStrictEqual(spec.screens.filter((s) => s.kind === 'canvas').map((s) => s.name), ['GAME']);
        const main = fs.readFileSync(path.join(ROOT, 'app/main.js'), 'utf8');
        const to = (main.match(/ui\.image\('[A-Z_]+'/g) || []).filter((v, i, all) => all.indexOf(v) === i);
        assert.deepStrictEqual(to, ['ui.image(\'GAME_GFX\''], 'a picture for another screen');
        assert(!/ui\.open\('(?!MAIN'|GAME'|SETTINGS')/.test(main), 'a screen opened that is not the menu, the game\'s, or the HMI\'s own of the settings');
        assert.deepStrictEqual(spec.screens[0].items.map((it) => it[1]), ['BTN_PLAY', 'BTN_GAMES', 'BTN_ADD', 'BTN_SET', 'MENU_INFO'], 'the menu\'s rows');
        assert(spec.screens[0].settings !== true && spec.settings.length > 0, 'the settings are not rows of the menu: the kit makes the HMI\'s own screen of them');
        // every row of the menu is answered, and the four touch buttons have a name on the tabs
        spec.screens[0].items.filter((it) => it[0] === 'button').forEach((it) => assert(main.indexOf('ui.onClick(\'' + it[1] + '\'') >= 0, it[1] + ' does nothing'));
        // the sound: the two interfaces of the head unit's audio manager, each only if the head unit has it, and a setting
        ['org.genivi.am.commandinterface.CommandControl', 'org.genivi.am.routinginterface.RoutingControlObserver'].forEach((i) => {
            assert(spec.signals[i] && spec.signals[i]._optional && spec.signals[i]._instances === '1' && spec.signals[i]._methods.length, i + ' is not asked for as an option');
        });
        assert(spec.settings.some((s) => s.key === 'sound' && s.type === 'bool' && s.default === true), 'no setting for the sound');
        const bar = spec.screens.find((s) => s.name === 'GAME').buttons.map((b) => b[0]);
        assert.deepStrictEqual(bar, ['BTN_SELECT', 'BTN_START', 'BTN_B', 'BTN_A']);
        // (what each does while the tabs show: controls.js; what it says there: tabs.js draws it)
        assert.deepStrictEqual(Object.keys(require(path.join(ROOT, 'app/controls')).BAR_NAV), bar, 'a touch button does nothing on the tabs');
        assert(/tabs\.drawBar\(/.test(main), 'the touch buttons say nothing on the tabs');
        // the covers are pictures of the game's screen like the game's own: their ids are apart from it, and no more than the renderer keeps (64)
        assert(/\bIMG = 1\b/.test(main), 'the game\'s own picture is not image 1');
        assert(FIRST > 1 && FIRST + SLOTS <= 64, 'covers are images ' + FIRST + ' to ' + (FIRST + SLOTS - 1));
        assert(spec.settings.some((q) => q.key === 'covers' && q.type === 'bool' && q.default === true) && /settings\.get\('covers'\)/.test(main), 'no setting for the covers');
        assert(spec.settings.every((q) => typeof q.group === 'string' && q.group), 'a setting in no group');
    });

    console.log(failed ? failed + ' failed' : 'nes: all ok');
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
