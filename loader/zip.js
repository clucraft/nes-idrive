'use strict';
/**
 * zip.js - the files inside a .zip archive, read where the archive is: nothing is unpacked to disk.
 *
 *   const files = zip.entries(src);               // [{ name, base, size, ... }]: its files, folders left out
 *   const bytes = zip.read(src, files[0], max);   // one file's bytes, checked against the archive's checksum
 *
 * src is the archive as a Buffer, or { size, read(pos, len) -> Buffer } for one on disk: of that one only
 * the list of files and the file asked for are read.
 *
 * An archive is somebody else's file. What a file in it says it unpacks to is checked first (max), and the
 * unpacking stops at that size whatever the packed bytes go on to say. That is why the unpacking is done
 * here and not by Node's zlib: the head unit's Node 8 has no limit on what zlib gives back, a few kilobytes
 * can unpack to gigabytes, and an app that runs out of memory there loses its saves and games. Whatever is
 * wrong with an archive is an Error with `zip: true`, worded to follow a file's name ("Game.nes: ...").
 *
 * Not read: archives over 4 GB (zip64), files with a password, and packing other than "deflate" or none.
 *
 * The same file is in app/ and in loader/, which the MGU Store installs apart; test/run.js holds the two
 * equal. Part of nes-idrive (GPL-2.0-or-later). Runs on the head unit's Node 8.
 */
const END = 0x06054b50, LISTED = 0x02014b50, LOCAL = 0x04034b50;
const MAX_LIST = 4 << 20;           // an archive's list of files: one longer than this is no handful of games
const ARCHIVE = 'a damaged archive', CUT = 'damaged in the archive (it ends too soon)', BAD = 'damaged in the archive', MORE = 'damaged in the archive (more in it than it says)';

function bad(message) { const e = new Error(message); e.zip = true; return e; }
const sizeOf = (src) => (Buffer.isBuffer(src) ? src.length : src.size);
function at(src, pos, len) {
    if (!(pos >= 0 && len >= 0 && pos + len <= sizeOf(src))) throw bad(CUT);
    const b = Buffer.isBuffer(src) ? src.slice(pos, pos + len) : src.read(pos, len);
    if (!b || b.length !== len) throw bad('could not be read');
    return b;
}

/** The archive's files: [{ name (its path in the archive, with /), base (its own name), size, packed, method, crc, at, locked }]. */
function entries(src) {
    const size = sizeOf(src);
    if (size < 22) throw bad('not a .zip file');
    // the record at the archive's end: its last 22 bytes, or before a comment of up to 65535
    const tail = at(src, Math.max(0, size - 22 - 65535), Math.min(size, 22 + 65535));
    let end = -1;
    for (let i = tail.length - 22; i >= 0 && end < 0; i--) if (tail.readUInt32LE(i) === END && i + 22 + tail.readUInt16LE(i + 20) <= tail.length) end = i;
    if (end < 0) throw bad('not a .zip file');
    const count = tail.readUInt16LE(end + 10), listLen = tail.readUInt32LE(end + 12), listAt = tail.readUInt32LE(end + 16);
    if (count === 0xffff || listLen === 0xffffffff || listAt === 0xffffffff) throw bad('too big an archive');
    if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6)) throw bad('one part of an archive in several');
    if (listLen > MAX_LIST) throw bad('an archive of too many files');
    if (listAt + listLen > size) throw bad(ARCHIVE + ' (it ends too soon)');
    const list = at(src, listAt, listLen), out = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
        if (p + 46 > list.length || list.readUInt32LE(p) !== LISTED) throw bad(ARCHIVE);
        const flags = list.readUInt16LE(p + 8), n = list.readUInt16LE(p + 28);
        if (p + 46 + n > list.length) throw bad(ARCHIVE);
        const name = list.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + n).replace(/\\/g, '/');
        const base = name.split('/').pop();
        // (a folder has no name of its own; what begins with a dot or is under __MACOSX is a Mac's own, not a file of the archive's)
        if (base && base[0] !== '.' && !/(^|\/)__MACOSX\//.test(name)) {
            out.push({
                name, base, method: list.readUInt16LE(p + 10), crc: list.readUInt32LE(p + 16), packed: list.readUInt32LE(p + 20),
                size: list.readUInt32LE(p + 24), at: list.readUInt32LE(p + 42), locked: !!(flags & 1),
            });
        }
        p += 46 + n + list.readUInt16LE(p + 30) + list.readUInt16LE(p + 32);
    }
    return out;
}

/** One of entries()'s files as a Buffer of at most max bytes. Throws when it is bigger, cannot be unpacked, or is not what the archive's checksum says. */
function read(src, e, max) {
    if (e.locked) throw bad('has a password');
    if (e.method !== 0 && e.method !== 8) throw bad('packed in a way this cannot unpack');
    if (e.size > max) throw bad('bigger than ' + (max >= 1 << 20 ? (max >> 20) + ' MB' : max + ' bytes'));
    // (packing never adds more than a little: what says otherwise is not read, however many packed bytes it says it has)
    if (e.packed > e.size + (e.size >> 3) + 1024) throw bad(BAD);
    const head = at(src, e.at, 30);
    if (head.readUInt32LE(0) !== LOCAL) throw bad(BAD);
    const packed = at(src, e.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.packed);
    let out;
    if (e.method === 0) {
        if (e.packed !== e.size) throw bad(BAD);
        out = Buffer.from(packed);                       // (a copy: the archive need not stay in memory for it)
    } else out = inflate(packed, e.size);
    if (crc32(out) !== e.crc) throw bad('damaged in the archive (its checksum is another)');
    return out;
}

/* ---------- "deflate" undone (RFC 1951), into exactly `size` bytes ---------- */
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_MORE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_MORE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** a Huffman code from its symbols' lengths (n of them, from lengths[from]): how many codes of each length, and the symbols in the codes' order */
function huffman(lengths, from, n) {
    const count = new Uint16Array(16), symbol = new Uint16Array(n), next = new Uint16Array(16);
    for (let i = 0; i < n; i++) count[lengths[from + i]]++;
    let left = 1;
    for (let len = 1; len <= 15; len++) { left = (left << 1) - count[len]; if (left < 0) throw bad(BAD); }      // more codes than there are
    for (let len = 1; len < 15; len++) next[len + 1] = next[len] + count[len];
    for (let i = 0; i < n; i++) { const l = lengths[from + i]; if (l) symbol[next[l]++] = i; }
    return { count, symbol };
}
let fixedCodes = null;
function fixed() {
    if (!fixedCodes) {
        const l = new Uint8Array(288 + 30);
        l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288); l.fill(5, 288);
        fixedCodes = { lit: huffman(l, 0, 288), dist: huffman(l, 288, 30) };
    }
    return fixedCodes;
}

/** src unpacked: a Buffer of size bytes. Throws when src holds more, less, or no deflate stream. */
function inflate(src, size) {
    const out = Buffer.alloc(size);
    let pos = 0, buf = 0, cnt = 0, n = 0;            // the next byte of src; bits of it not used yet, and how many; bytes out
    const bits = (need) => {
        while (cnt < need) {
            if (pos >= src.length) throw bad(CUT);
            buf |= src[pos++] << cnt;
            cnt += 8;
        }
        const v = buf & ((1 << need) - 1);
        buf >>>= need;
        cnt -= need;
        return v;
    };
    const decode = (h) => {
        let code = 0, first = 0, index = 0;
        for (let len = 1; len <= 15; len++) {
            if (!cnt) { if (pos >= src.length) throw bad(CUT); buf = src[pos++]; cnt = 8; }
            code |= buf & 1; buf >>>= 1; cnt--;
            const count = h.count[len];
            if (code - count < first) return h.symbol[index + (code - first)];
            index += count; first = (first + count) << 1; code <<= 1;
        }
        throw bad(BAD);
    };
    let last = 0;
    do {
        last = bits(1);
        const type = bits(2);
        if (type === 0) {
            // not packed: from the next whole byte, its length twice over, then the bytes
            buf = 0; cnt = 0;
            if (pos + 4 > src.length) throw bad(CUT);
            const len = src[pos] | (src[pos + 1] << 8);
            if (len !== (~(src[pos + 2] | (src[pos + 3] << 8)) & 0xffff)) throw bad(BAD);
            pos += 4;
            if (pos + len > src.length) throw bad(CUT);
            if (n + len > size) throw bad(MORE);
            src.copy(out, n, pos, pos + len);
            pos += len; n += len;
        } else if (type === 1 || type === 2) {
            let lit, dist;
            if (type === 1) { lit = fixed().lit; dist = fixed().dist; } else {
                // the block's own two codes, their lengths packed with a third
                const nlit = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
                if (nlit > 286 || ndist > 30) throw bad(BAD);
                const cl = new Uint8Array(19), lengths = new Uint8Array(nlit + ndist);
                for (let i = 0; i < ncode; i++) cl[ORDER[i]] = bits(3);
                const lencode = huffman(cl, 0, 19);
                for (let i = 0; i < nlit + ndist;) {
                    const sym = decode(lencode);
                    if (sym < 16) { lengths[i++] = sym; continue; }
                    let prev = 0, rep;
                    if (sym === 16) { if (!i) throw bad(BAD); prev = lengths[i - 1]; rep = 3 + bits(2); } else rep = sym === 17 ? 3 + bits(3) : 11 + bits(7);
                    if (i + rep > nlit + ndist) throw bad(BAD);
                    while (rep--) lengths[i++] = prev;
                }
                if (!lengths[256]) throw bad(BAD);                 // (no way to end the block)
                lit = huffman(lengths, 0, nlit);
                dist = huffman(lengths, nlit, ndist);
            }
            for (;;) {
                let sym = decode(lit);
                if (sym < 256) { if (n >= size) throw bad(MORE); out[n++] = sym; continue; }
                if (sym === 256) break;
                sym -= 257;
                if (sym >= 29) throw bad(BAD);
                const len = LEN_BASE[sym] + bits(LEN_MORE[sym]);
                const ds = decode(dist);
                if (ds >= 30) throw bad(BAD);
                const back = DIST_BASE[ds] + bits(DIST_MORE[ds]);
                if (back > n) throw bad(BAD);
                if (n + len > size) throw bad(MORE);
                for (let k = 0; k < len; k++, n++) out[n] = out[n - back];
            }
        } else throw bad(BAD);
    } while (!last);
    if (n !== size) throw bad('damaged in the archive (less in it than it says)');
    return out;
}

let crcTable = null;
/** the checksum a .zip keeps of each file (CRC-32) */
function crc32(b) {
    if (!crcTable) {
        crcTable = new Int32Array(256);
        for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crcTable[i] = c; }
    }
    let c = -1;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
}

module.exports = { entries, read, inflate, crc32 };
