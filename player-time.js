// The player's precise time (0.15.85). Apple's MusicKit gives the song's time in whole seconds; the
// playing audio element's currentTime is precise but need not be the song's time: Marcy's song reports 2026-10-20
// ran on whole seconds after most song changes ("Brother", "No Excuses", "Sludge Factory", "Down In a Hole"), the
// page's element read then disagreeing with MusicKit by more than the 1.5 s it was allowed (its own timeline, e.g.
// the queue's, or another element). Each element's offset from the song time is learned instead, from el - v over
// reads of the 470 ms tick that land all over the second.
// 0.15.106 (Marcy's plays 2026-12-18/19, an album playing straight through: the element counts on from the first
// song): MusicKit's whole second v is the NEAREST second, not the one the song is in. Taken as rounded down, every
// offset came out half a second short and the clock ran ahead (measured: the vowels heard 0.36-0.58 s after Apple's
// word times on five such songs, ~0.05 s on songs whose element agreed; "dime" predicted 0.46, heard 0.47). With
// the nearest second the song's time is within half a second of v, so offset lies in (largest el - v - 0.5,
// smallest el - v + 0.5]: once the reads' el - v spread over LOCK_SPREAD of the second (LOCK_READS reads), its
// middle is the offset to (1 - spread) / 2: within 60 ms. Until then MusicKit's whole second stays (as before). Electron-free (tests:
// test/player-time.test.js).
// 0.15.118 (Marcy 2026-12-19, "Tough Guy" after "Sure Shot": 18 clock corrections, the clock 243 ms ahead for the first
// 8 s): two faults. (1) Each song learned its element offset from scratch, so its first seconds ran on MusicKit's whole
// second and then on a guess. On an album playing straight through the element counts on, so the next song's offset is
// the last one's plus that song's length (Apple's durationInMillis): known from the first read (PREDICT_TOL checks it).
// (2) A locked offset was re-centred on every read as lo/hi grew by milliseconds, each move a clock correction: now it
// holds still while the reads stay consistent with it (inside (hi - 0.5, lo + 0.5]) and moves only to that band's edge.
'use strict'

const LOCK_READS = 4      // reads of one element before its offset is trusted
const LOCK_SPREAD = 0.88  // s: and their el - v spread at least this much: the offset known to (1 - spread) / 2
const MOVED = 0.15        // s: an el - v this far under the estimate: the element's timeline moved (a seek): start over
const AGREE = 1.5         // s: an element this close to MusicKit's time is the song's time itself (offset ~0)
const ELEMENTS = 4        // elements looked at
const PREDICT_TOL = 0.6   // s: a read this close to the predicted offset (nearest second: within 0.5, plus jitter) keeps it

/**
 * createPlayerTime({ log }) -> { read(sample) -> { t, coarse, via }, reset() }
 * sample: { key (the song), mk (MusicKit's time), els: [[currentTime, paused 0|1], ...] }
 * t: the song's time (s); coarse: true when it is MusicKit's whole second (no element is trusted yet);
 * via: '' (MusicKit) | 'element' (an element agreeing with MusicKit) | 'offset' (an element with a learned offset).
 */
function createPlayerTime(opts = {}) {
  const log = opts.log || null
  let key = null
  let est = []   // cache: OK — key=this song's elements by index; invalidated=a new song (read) or reset(); bound=ELEMENTS
  let said = ''  // the last element/offset logged for this song (one line when it locks or moves)
  let used = null   // the offset in use: { j, off, dur } (the next song's prediction)

  function reset() { key = null; est = []; said = ''; used = null }

  function read(s) {
    const mk = Number(s && s.mk)
    const els = (s && Array.isArray(s.els) ? s.els : []).slice(0, ELEMENTS)
    if (!Number.isFinite(mk)) return { t: 0, coarse: true, via: '' }
    if (s.key !== key) {
      key = s.key
      est = []
      said = ''
      // straight on from the last song: its element counts on, so this song starts where that one ended
      if (used && used.dur > 0) est[used.j] = { lo: Infinity, hi: -Infinity, n: 0, off: used.off + used.dur, pred: true }
      used = null
    }
    // MusicKit precise already: as it is
    if (!Number.isInteger(mk)) return { t: mk, coarse: false, via: '' }
    let best = null
    // loop: HOT-PATH-OK — ≤ ELEMENTS elements, once a lyrics tick (2/s)
    els.forEach((e, j) => {
      const t = Number(e && e[0])
      const paused = !!(e && e[1])
      if (!(t > 0) || paused) return
      // the song's own element: in step with MusicKit (the old rule, kept)
      if (Math.abs(t - mk) < AGREE && (!best || best.via !== 'element')) best = { t, coarse: false, via: 'element', j, off: 0 }
      const d = t - mk
      let x = est[j]
      // a predicted offset the read contradicts (not this element's song after all, or a seek): learn it instead
      if (x && x.pred && Math.abs(d - x.off) > PREDICT_TOL) x = est[j] = null
      // new, its timeline moved back (a seek on it), or spread over more than a second (moved forward): start over
      if (!x || (!x.pred && (d < x.lo - MOVED || d > x.lo + 1 + MOVED))) x = est[j] = { lo: d, hi: d, n: 0 }
      x.lo = Math.min(x.lo, d)
      x.hi = Math.max(x.hi, d)
      x.n++
      if (x.off == null && x.n >= LOCK_READS && x.hi - x.lo >= LOCK_SPREAD) x.off = (x.lo + x.hi) / 2   // the middle of (hi - 0.5, lo + 0.5]
      // held while the reads agree with it; past the band's edge (hi - 0.5, lo + 0.5] it moves to that edge only
      if (x.off != null) x.off = Math.min(Math.max(x.off, x.hi - 0.5), x.lo + 0.5)
      if (x.off != null && !best) best = { t: t - x.off, coarse: false, via: 'offset', j, off: x.off }
    })
    if (!best) return { t: mk, coarse: true, via: '' }
    used = { j: best.j, off: best.off, dur: Number(s.dur) || 0 }
    const line = best.via + ' ' + best.j + (best.via === 'offset' ? ' ' + best.off.toFixed(1) : '')
    if (log && best.via === 'offset' && line !== said) log('player time: element ' + best.j + ' runs ' + best.off.toFixed(2) + ' s from the song (MusicKit gives whole seconds); its time is used')
    said = line
    return { t: best.t, coarse: false, via: best.via }
  }

  return { read, reset }
}

module.exports = { createPlayerTime, LOCK_READS, LOCK_SPREAD, MOVED, AGREE, PREDICT_TOL }
