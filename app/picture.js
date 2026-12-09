'use strict';
/**
 * picture.js - where the game's picture goes on the screen and how big it is there: the setting
 * "Picture size".
 *
 *   pixels   whole screen pixels for each of the console's, as many as fit: every pixel the same size,
 *            and square. On the 720 lines of iDrive 7 that is 3 x 3, 768 wide, with room beside it for
 *            the touch buttons.
 *   tv       the screen's height, and as wide as a TV showed it: there a pixel of the console is 8 / 7
 *            as wide as it is high (940 x 720 with 224 lines, 878 x 720 with 240)
 *   wide     the screen's height, 16 : 9 (1280 x 720): everything about a third wider than on a TV
 *   full     all the room there is (1836 x 720 beside the HMI's back arrow column): nearly twice as wide
 *
 * The console draws 256 pixels across and no more, so a wider picture is the same picture pulled wider:
 * nothing more of the game is seen.
 *
 * But for "pixels", the console's pixels are not all the same size on the screen. The renderer takes
 * the nearest of them for each pixel of the screen (kit record.js: image), so where a size is no whole
 * multiple, some columns or rows are one screen pixel bigger than their neighbours. On iDrive 7 "wide"
 * is a whole 5 across, and the screen's height a whole 3 down once all 240 lines show (setting
 * "Picture edges").
 *
 *   const { place, SIZES } = require('./picture');
 *   place(256, 224, { x: 84, y: 0, w: 1836, h: 720 }, 'tv', btnEnd)   ->   { x, y, w, h, side }
 */
const SIZES = ['pixels', 'tv', 'wide', 'full'];
const PIXEL = 8 / 7;                // a pixel of the console on a TV (NTSC): this much wider than high
const WIDE = 16 / 9;
const UNDER = 40;                   // the last touch button may reach this far under the picture: it is drawn up to it

/** the picture pw x ph in a room of aw x ah: { w, h } in the room's pixels */
function size(pw, ph, aw, ah, how) {
    if (!(pw > 0 && ph > 0 && aw > 0 && ah > 0)) return { w: 0, h: 0 };
    if (how === 'full') return { w: Math.floor(aw), h: Math.floor(ah) };
    if (how === 'tv' || how === 'wide') {
        // the room's height, or as high as its width allows; shape: how wide for a height of 1
        const shape = how === 'wide' ? WIDE : pw * PIXEL / ph;
        const h = Math.min(ah, aw / shape);
        return { w: Math.max(1, Math.round(h * shape)), h: Math.max(1, Math.round(h)) };
    }
    const k = Math.max(1, Math.floor(Math.min(ah / ph, aw / pw)));
    return { w: pw * k, h: ph * k };
}

/**
 * The picture pw x ph in the room { x, y, w, h }, at the size `how` (one of SIZES; anything else is
 * "pixels"): -> { x, y, w, h, side }.
 *
 * btnEnd is where the touch buttons end, 0 without any. They start at the room's left and are drawn
 * beside the picture: `side` says they have room there, and the picture is at the room's right edge
 * then. Without, it is in the middle, and the buttons are not drawn.
 */
function place(pw, ph, room, how, btnEnd) {
    const s = size(pw, ph, room.w, room.h, SIZES.indexOf(how) >= 0 ? how : 'pixels');
    const right = room.x + room.w;
    const side = btnEnd > 0 && s.w > 0 && btnEnd <= right - s.w + UNDER;
    return {
        x: side ? right - s.w : room.x + Math.round((room.w - s.w) / 2),
        y: room.y + Math.round((room.h - s.h) / 2),
        w: s.w, h: s.h, side,
    };
}

module.exports = { SIZES, size, place };
