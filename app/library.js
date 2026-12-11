'use strict';
/**
 * library.js - the games (ROM files) the app can start, and what it keeps for each of them.
 *
 * Games come from these places, a later one's file winning over an earlier one's of the same name:
 *   games.pack         app/games/*.nes: the free games that come with the app (games/ has their source)
 *   roms.pack          app/roms/*.nes on the PC: your own, packed into the app by a build for your car
 *                      (kit/tools/pack_data.py); never in a package that is published
 *   <data>/roms/       .nes files copied to the app's data folder on the head unit (and any folder
 *                      listed in app.json config.romDirs)
 *   a USB stick        .nes files in a folder "nes" at the top of a stick that is plugged in
 *                      (usbFolders; they are played from the stick, not copied)
 * In each of these a .zip file counts for the .nes files inside it (zip.js): every one of them is a game, as
 * if it lay there itself. An archive's list of files is read when the archive is first seen, a game when it is
 * played; nothing is unpacked to disk. A file whose name begins with a dot is nobody's game (a Mac leaves such
 * beside every file it copies to a stick).
 *
 * Kept per game in <data>/saves/: <game>.srm (the cartridge's battery memory) and <game>.state (where
 * the game stood when it was last left). <data>/last.json names the game played last. A scan notes for each
 * game which of the two it has (game.state, game.sram): its card says so (tabs.js).
 *
 * A game's cover is a .png named as the game (covers.js draws it): in <data>/covers/, where the page a phone
 * sends games through puts it (game.cover), or beside the game in its own folder, a USB stick's as a rule
 * (game.art), from which one is made for the covers folder the first time it is shown. A game inside a .zip
 * takes a picture named as the game, or else one named as its archive.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const zip = require('./zip');

const MAGIC = 'MGUPACK1';
const ROM_RE = /\.nes$/i;
const ZIP_RE = /\.zip$/i;
const ART_RE = /\.png$/i;                           // a cover, or a picture to make one of
const MAX_ROM = 8 << 20;

function mkdirp(dir) {
    // (Node 8's mkdirSync has no { recursive })
    if (fs.existsSync(dir)) return;
    mkdirp(path.dirname(dir));
    try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

/** a short stable number for a name (FNV-1a), as 8 hex digits */
function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
}

/** "Some Game (USA) (Rev 1).nes" -> "Some Game": the name shown in the menu */
function titleOf(file) {
    const base = path.basename(file).replace(ROM_RE, '');
    const t = base.replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    return (t || base).slice(0, 48);
}

/** the files of a data pack: { names: [...], read(name) -> Buffer } (pack_data.py's format), or null */
function openPack(file) {
    let fd;
    try { fd = fs.openSync(file, 'r'); } catch (e) { return null; }
    try {
        const head = Buffer.alloc(12);
        fs.readSync(fd, head, 0, 12, 0);
        if (head.toString('latin1', 0, 8) !== MAGIC) throw new Error('not a data pack');
        const ilen = head.readUInt32LE(8), ibuf = Buffer.alloc(ilen);
        fs.readSync(fd, ibuf, 0, ilen, 12);
        const index = JSON.parse(zlib.inflateRawSync(ibuf).toString('utf8'));
        const base = 12 + ilen;
        return {
            names: Object.keys(index.files || {}),
            read(name) {
                const e = index.files[name];
                if (!e) return null;
                const b = Buffer.alloc(e[1]);
                fs.readSync(fd, b, 0, e[1], base + e[0]);
                return zlib.inflateRawSync(b);
            },
        };
    } catch (e) {
        try { fs.closeSync(fd); } catch (e2) { /* ignore */ }
        return null;
    }
}

/** fn(src) on a file as zip.js takes one on disk: only the parts it asks for are read */
function onDisk(file, fn) {
    const fd = fs.openSync(file, 'r');
    try {
        return fn({ size: fs.fstatSync(fd).size, read(pos, len) { const b = Buffer.alloc(len); return b.slice(0, fs.readSync(fd, b, 0, len, pos)); } });
    } finally { fs.closeSync(fd); }
}

/**
 * The games folders of the USB sticks plugged in: <root>/<stick>/<name> for the first of names that
 * is there on each stick. The head unit mounts a stick at /media/<its label>.
 * -> { dirs: [folders], errors: [what could not be read, e.g. the app may not look there] }
 */
function usbFolders(roots, names) {
    const dirs = [], errors = [];
    (roots || []).forEach((root) => {
        let sticks = [];
        try { sticks = fs.readdirSync(root); } catch (e) { if (e.code !== 'ENOENT') errors.push(root + ': ' + (e.code || e.message)); return; }
        sticks.forEach((stick) => {
            for (let i = 0; i < names.length; i++) {
                const dir = path.join(root, stick, names[i]);
                try {
                    if (!fs.statSync(dir).isDirectory()) continue;
                    fs.readdirSync(dir);                       // (it can be read)
                    dirs.push(dir);
                    return;
                } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') errors.push(dir + ': ' + (e.code || e.message)); }
            }
        });
    });
    return { dirs, errors };
}

class Library {
    /**
     * opts: { packs: [data packs with .nes files, the app's own], dirs: [folders with .nes files] (in both, .zip files of them too),
     *         more: () => [folders that come and go, looked up at each scan], dataDir, coverDir (<dataDir>/covers), log }
     */
    constructor(opts) {
        this.o = opts;
        this.log = opts.log || console;
        this.saveDir = path.join(opts.dataDir, 'saves');
        this.coverDir = opts.coverDir || path.join(opts.dataDir, 'covers');
        this.lastFile = path.join(opts.dataDir, 'last.json');
        this.games = [];
        this.packs = null;
        this.zips = new Map();           // an archive -> { stamp, games: [{ file, entry }] }: what was found in it
    }

    /**
     * Look for games: [{ id, title, file, dir | null, pack | null, zip | null, entry | null, cover | null, art | null, state, sram }] by title.
     * file is the game's own name; one inside an archive has the archive's name as zip and its path in there as entry.
     * cover: its picture in the covers folder; art: a .png of its name beside it; state, sram: what is kept of it.
     */
    scan() {
        const found = new Map();                 // lower-case file name -> game
        /** the pictures among a folder's files: a game's name in lower case -> the picture's file name */
        const pictures = (names) => { const m = new Map(); names.forEach((n) => { if (ART_RE.test(n) && n[0] !== '.') m.set(n.slice(0, -4).toLowerCase(), n); }); return m; };
        let covers = new Map(), saves = [];
        try { covers = pictures(fs.readdirSync(this.coverDir)); } catch (e) { /* none yet */ }
        try { saves = fs.readdirSync(this.saveDir); } catch (e) { /* none yet */ }
        const kept = (ext) => new Set(saves.filter((n) => n.slice(-ext.length) === ext).map((n) => n.slice(0, -ext.length)));
        const states = kept('.state'), srams = kept('.srm');
        const add = (file, dir, pack, archive, entry, art) => {
            const name = path.basename(file), base = name.replace(ROM_RE, '').toLowerCase(), box = archive ? path.basename(archive).replace(ZIP_RE, '').toLowerCase() : base;
            const id = name.replace(ROM_RE, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) + '-' + hash(name.toLowerCase());
            const of = (m) => (m && (m.get(base) || m.get(box))) || null;
            found.set(name.toLowerCase(), {
                id, title: titleOf(name), file, dir, pack, zip: archive || null, entry: entry || null,
                cover: of(covers) ? path.join(this.coverDir, of(covers)) : null,
                art: dir && of(art) ? path.join(dir, of(art)) : null,
                state: states.has(id), sram: srams.has(id),
            });
        };
        // the games inside an archive: its list of files is read once, and again when the file is another (stamp)
        const seen = new Set();
        const inside = (key, stamp, list) => {
            seen.add(key);
            let z = this.zips.get(key);
            if (!z || z.stamp !== stamp) {
                z = { stamp, games: [] };
                try { z.games = list().filter((f) => ROM_RE.test(f.base)).map((f) => ({ file: f.base, entry: f.name })); } catch (e) { this.log.warn('nes: ' + key + ': ' + e.message); }
                this.zips.set(key, z);
            }
            return z.games;
        };
        const mine = (n) => n[0] !== '.';
        if (!this.packs) this.packs = (this.o.packs || []).map(openPack).filter(Boolean);
        this.packs.forEach((pack, i) => pack.names.filter(mine).forEach((n) => {
            if (ROM_RE.test(n)) add(n, null, pack);
            else if (ZIP_RE.test(n)) inside('pack ' + i + ': ' + n, 0, () => zip.entries(pack.read(n))).forEach((g) => add(g.file, null, pack, n, g.entry));
        }));
        (this.o.dirs || []).concat(this.o.more ? this.o.more() : []).forEach((dir) => {
            let list = [];
            try { list = fs.readdirSync(dir); } catch (e) { return; }
            const art = pictures(list);
            list.filter(mine).forEach((n) => {
                if (ROM_RE.test(n)) return add(n, dir, null, null, null, art);
                if (!ZIP_RE.test(n)) return;
                const f = path.join(dir, n);
                let st = null;
                try { st = fs.statSync(f); } catch (e) { return; }
                if (st.isFile()) inside(f, st.size + ' ' + st.mtimeMs, () => onDisk(f, zip.entries)).forEach((g) => add(g.file, dir, null, n, g.entry, art));
            });
        });
        Array.from(this.zips.keys()).forEach((k) => { if (!seen.has(k)) this.zips.delete(k); });
        this.games = Array.from(found.values()).sort((a, b) => a.title.toLowerCase() < b.title.toLowerCase() ? -1 : a.title.toLowerCase() > b.title.toLowerCase() ? 1 : 0);
        return this.games;
    }
    byId(id) { return this.games.find((g) => g.id === id) || null; }
    /** how big the game's file is, in bytes; null for one that came with the app, or is inside an archive */
    size(g) { try { return g.dir && !g.zip ? fs.statSync(path.join(g.dir, g.file)).size : null; } catch (e) { return null; } }

    /** the ROM file's bytes, or null */
    read(g) {
        try {
            if (g.zip) {
                // out of its archive: from a folder, the archive's list of files and this game are read, not the whole file
                const take = (src) => { const e = zip.entries(src).find((x) => x.name === g.entry); return e ? zip.read(src, e, MAX_ROM) : null; };
                if (g.dir) return onDisk(path.join(g.dir, g.zip), take);
                const a = g.pack && g.pack.read(g.zip);
                return a ? take(a) : null;
            }
            if (g.dir) {
                const f = path.join(g.dir, g.file);
                if (fs.statSync(f).size > MAX_ROM) return null;
                return fs.readFileSync(f);
            }
            const b = g.pack && g.pack.read(g.file);
            return b && b.length <= MAX_ROM ? b : null;
        } catch (e) { this.log.warn('nes: ' + (g.zip ? g.zip + ': ' : '') + g.file + ': ' + e.message); return null; }
    }

    /* ---------- what is kept per game ---------- */
    _file(g, ext) { return path.join(this.saveDir, g.id + ext); }
    _get(g, ext) { try { return fs.readFileSync(this._file(g, ext)); } catch (e) { return null; } }
    /** written to a temporary file first: a save cut short (the head unit going down) leaves the old one */
    _put(g, ext, data) {
        try {
            mkdirp(this.saveDir);
            const f = this._file(g, ext);
            fs.writeFileSync(f + '.tmp', data);
            fs.renameSync(f + '.tmp', f);
            return true;
        } catch (e) { this.log.warn('nes: saving ' + g.id + ext + ': ' + e.message); return false; }
    }
    state(g) { return this._get(g, '.state'); }
    setState(g, b) { const ok = this._put(g, '.state', b); if (ok) g.state = true; return ok; }
    dropState(g) { try { fs.unlinkSync(this._file(g, '.state')); } catch (e) { /* none */ } g.state = false; }
    sram(g) { return this._get(g, '.srm'); }
    setSram(g, b) { const ok = this._put(g, '.srm', b); if (ok) g.sram = true; return ok; }

    /** the game played last (still there), or null */
    last() {
        try { return this.byId(JSON.parse(fs.readFileSync(this.lastFile, 'utf8')).id); } catch (e) { return null; }
    }
    setLast(g) {
        try { mkdirp(this.o.dataDir); fs.writeFileSync(this.lastFile, JSON.stringify({ id: g.id, title: g.title })); } catch (e) { /* not kept */ }
    }
}

module.exports = { Library, titleOf, mkdirp, openPack, usbFolders };
