// The song clock (0.15.62): the one time source every lyric consumer runs on, like a studio's house
// word clock. Before it, the lyrics view, the sheet-notes band, the listening refiner and the
// alignment recorder each smoothed Apple's 2/s time pushes on their own, so they drifted apart and
// the band's strip (a 1x Web Animation) stepped back each time the words' clock eased.
//
// Main owns the master (createSongClock over the heard time, epoch ms): it takes Apple's player time
// with the moment the page read it (freshTime: a late push is aged, not read as "ahead"), eases small
// differences (lyrics-timing syncClock: 0.5-1.5x, never a step back), and snaps only on a real seek, a
// stall or a new song, which it announces by bumping `epoch` (a discontinuity). Each tick (2/s) it
// pushes the snapshot { anchor, at, corr, playing, key, epoch }; the views take it to their own time
// base once (localize) and interpolate with timeAt / rateAt, so every consumer shows the same instant
// with no per-frame IPC. Electron-free (tests: test/song-clock.test.js).
// 0.15.64, a house clock / PLL (Marcy: no jumps any more, but the band's speed wavered, a little
// faster, a little slower, to meet the timing of the words): the clock no longer eases each push's
// error in at 0.5-1.5x. It runs at exactly 1x; the phase error is the median of the pushes' offsets
// over the last PLL_WINDOW ms (late or stray pushes are outvoted) and is trimmed by a slew of at most
// PLL_SLEW (0.5 %, inaudible, invisible). Only an error over PLL_SNAP (or one push over PLL_JUMP: a
// seek), a pause, a stall or a new song is a clean discontinuity (epoch bump).
'use strict'
const T = require('./lyrics-timing')

/** Song time (s) at nowMs from a snapshot (the same math every consumer uses). */
function timeAt(st, nowMs) { return T.clockTime(st, nowMs) }

const PLL_WINDOW = 3000   // ms of pushes the phase estimate is the median of
const PLL_SLEW = 0.005    // the most the clock's rate leaves 1 to trim its phase
const PLL_TAU = 2         // s: the phase error is trimmed at err / PLL_TAU per s (capped at PLL_SLEW)
const PLL_SNAP = 0.25     // s: an estimated error over this (3+ pushes agreeing) is a discontinuity
const PLL_JUMP = 1        // s: one push this far off is a seek: a discontinuity at once
// 0.15.65, song boundaries (Marcy: a jump at the start of each song): Apple's player resets its time
// to the new song's start ~a tick before it names the new song, so that push read as a seek in the OLD song
// (snapped back to 0:00, the old words and band flashed), then the song changed. A drop from over
// BOUNDARY_FROM s to under BOUNDARY_TO s now waits up to BOUNDARY_WAIT ms for the song change (no push: the
// views run on); only if none comes is it a seek. A new song's first SEED_PUSHES pushes seed its phase quietly:
// a resume or a small offset (< PLL_JUMP) is slewed in, never a step.
// 0.15.70 (QC 2026-10 #1): only a drop that can be a song change holds: the old song was in its last BOUNDARY_END s
// (or its length is unknown) and the player doesn't repeat one song. A drop earlier in the song (Previous more
// than ~3 s in, a scrub back to 0:00) or under repeat-one is the same song starting again: a clean epoch at once.
const BOUNDARY_TO = 2
const BOUNDARY_FROM = 5
const BOUNDARY_WAIT = 1500
const BOUNDARY_END = 10
const SEED_PUSHES = 3

// 0.15.77, whole-second times (Marcy 2026-10-19: the words up to ~1 s late, "corrected ~979 ms (player ahead:
// eased)"): MusicKit's time is often whole seconds, and any clock inside [v, v+1) read as in step, so a clock
// seeded at v could sit almost a second behind for good. Each such push still says the song is in [v, v+1) at
// its moment; those spans, kept in the clock's frame like the offsets, overlap to the true phase (the pushes
// come every 470 ms, main.js lyricsTick, so they land all over the second). Once the overlap is narrower than
// COARSE_LOCK s the clock aims at its middle; until then (or when the spans disagree: a seek) only at its edge.
const COARSE_TOL = 0.05   // s of slack on each side of a whole-second span (the read moment's jitter)
const COARSE_LOCK = 0.35  // s: an overlap this narrow or narrower is locked on (its middle)
// 0.15.83 (Marcy 2026-10-20: the clock is the cause: the song reports' corrections at the same song times with the same
// sizes in different songs, so the clock's own doing): the lock found the clock ~150 ms behind, trimmed it at
// PLL_SLEW (0.5 %, 2 ms a push) and lost it 3 s later when its narrow samples left PLL_WINDOW (the wider overlap then
// held 0): the words stayed ~150 ms late all song, with a correction counted every ~8 s. Whole-second spans stay true
// until a discontinuity (the clock runs at 1x and cum tracks every trim), so they are kept COARSE_WINDOW ms; an
// error the estimate agrees on, over PLL_FAST_FROM, is trimmed at up to PLL_SLEW_FAST (150 ms in about 8 s; 2 % is
// no audible or visible speed change; still never a step back).
const COARSE_WINDOW = 20000
const COARSE_MAX = 48     // whole-second samples kept (20 s of 470 ms pushes)
const PLL_SLEW_FAST = 0.02
const PLL_FAST_FROM = 0.06

// the overlap of the samples' spans, each moved by the phase trimmed since (cum): { lo, hi } or null (they disagree)
function overlap(samples, cum) {
  let lo = -Infinity
  let hi = Infinity
  // loop: HOT-PATH-OK — N <= 8, once a push (2/s)
  for (const x of samples) { lo = Math.max(lo, x.lo - (cum - x.cum)); hi = Math.min(hi, x.hi - (cum - x.cum)) }
  return lo <= hi ? { lo, hi } : null
}

// the phase error to trim from whole-second samples: the overlap's middle once narrow, else its nearest edge (0 inside)
function coarseError(samples, cum) {
  const o = overlap(samples, cum)
  if (!o) return null
  if (samples.length >= 3 && o.hi - o.lo <= COARSE_LOCK) return (o.lo + o.hi) / 2
  return o.lo > 0 ? o.lo : o.hi < 0 ? o.hi : 0
}

function median(xs) {
  const a = xs.slice().sort((x, y) => x - y)   // loop: HOT-PATH-OK — one sort a push (2/s), N <= 8
  const m = a.length >> 1
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}

/** The clock's speed at nowMs: 0 paused, its steady rate (1 +/- PLL_SLEW) while playing. */
function rateAt(st, nowMs) {
  if (!st || !st.playing || st.anchor == null) return 0
  if (Number.isFinite(st.rate)) return st.rate
  const c = st.corr || 0
  const e = Math.max(0, (nowMs - st.at) / 1000)
  return Math.abs(c) - e * T.SLEW_RATE > 0 ? 1 + Math.sign(c) * T.SLEW_RATE : 1
}

/** A snapshot stamped in the master's base (epoch ms) moved to a local base: at += localNow - masterNow. */
function localize(st, masterNowMs, localNowMs) {
  if (!st) return null
  return Object.assign({}, st, { at: st.at - masterNowMs + localNowMs, seekAt: undefined })
}

const newTally = () => ({ n: 0, max: 0, maxCause: '', causes: {}, at: [], pushes: 0, coarse: 0 })
const AT_MAX = 20   // corrections a song keeps with their song time (the song report lists when each came)
function count(t, off, cause, songT) {
  const ms = Math.round(Math.abs(off) * 1000)
  if (t.at && t.at.length < AT_MAX && Number.isFinite(songT)) t.at.push([Math.round(songT * 10) / 10, Math.round(off * 1000), cause])
  t.n++
  t.causes[cause] = (t.causes[cause] || 0) + 1
  if (ms > t.max) { t.max = ms; t.maxCause = cause }
}
/** "song clock: 23 corrections in the last minute (largest 512 ms, seek or stall; 20 player ahead, 3 seek or stall)" */
function minuteLine(t) {
  // loop: NOT-WORTH — at most 4 causes, once a minute
  const by = Object.keys(t.causes).sort((a, b) => t.causes[b] - t.causes[a]).map((c) => t.causes[c] + ' ' + c).join(', ')
  return 'song clock: ' + t.n + ' correction' + (t.n === 1 ? '' : 's') + ' in the last minute (largest ' + t.max + ' ms, ' + t.maxCause + (t.n > 1 ? '; ' + by : '') + ')'
}

/**
 * createSongClock({ now() ms (the clock's base), epochNow() epoch ms (for readAt), jump (s), log(line) })
 * -> { setSong(key, duration), push(t, isPlaying, key, readAt, info) -> snapshot | null, seek(t), snapshot(), time(), epoch, holding }
 * info: { repeatOne } (the player repeats this song: a drop to its start is never a song change).
 * holding: a drop to a song's start is waiting for its song change (the snapshot is still the old song's).
 * push: null while a new song's gate waits for its first own sample (lyrics-timing trackSample), or for
 * another song's time. A step of more than `jump` (default 0.05 s) in the shown time is a discontinuity.
 */
function createSongClock(opts = {}) {
  const now = opts.now || (() => Date.now())
  const epochNow = opts.epochNow || (() => Date.now())
  const jump = opts.jump || 0.05
  let clock = null
  let key = null
  let gate = null
  let epoch = 0
  let gateDone = false   // this push is a new song's first
  let boundaryAt = null  // when a drop to a song's start began waiting for its song change (BOUNDARY_WAIT)
  let seedLeft = 0       // the new song's pushes still seeding its phase quietly
  let duration = 0       // this song's length (s; 0 unknown): only a drop near its end can be a song change
  let played = false     // this song's clock has run (its start is set once, at its first playing push)
  let lastRaw = null     // the last push's raw player time and its aged value: a repeated raw time keeps that value,
  let lastFresh = null   // so a frozen player (a stall while it says playing) reads as a stall, not as time running on
  const log = opts.log || null
  let samples = []   // cache: OK — key=this song's pushes in the last PLL_WINDOW ms (whole-second ones COARSE_WINDOW); invalidated=a discontinuity, seek, pause or new song; bound=COARSE_MAX
  let cum = 0        // s of phase trimmed so far (the integral of rate - 1)
  // corrections over 100 ms, counted: the minute's (one log line when the minute is over, 0.15.73: was the first
  // one a minute, which hid how many came) and the song's (song-report.js)
  let minute = null   // cache: OK — key=the minute since its first correction; invalidated=its line logged; bound=one tally
  let song = newTally()   // cache: OK — key=this song; invalidated=setSong (a new song); bound=one tally (causes: 4 keys)

  function snapshot() {
    if (!clock) return null
    return { anchor: clock.anchor, at: clock.at, corr: clock.corr || 0, rate: Number.isFinite(clock.rate) ? clock.rate : 1, playing: !!clock.playing, key, epoch }
  }
  function setSong(k, dur) {
    if (k === key) { if (dur > 0) duration = dur; return }
    duration = dur > 0 ? dur : 0
    gate = T.trackGate(clock, dur, now())
    key = k
    clock = null
    samples = []
    lastRaw = lastFresh = null
    boundaryAt = null
    seedLeft = 0
    played = false
    song = newTally()
  }
  function flushMinute(n) {
    if (!minute || n - minute.since < 60000) return
    if (log) log(minuteLine(minute))
    minute = null
  }
  // the phase detector: this push's offset from the shown time (null: no information), as syncClock reads it
  function offset(fresh, shown, n, coarse) {
    if (!Number.isFinite(fresh)) return null
    let d
    if (coarse) {
      // a whole-second time (MusicKit's nearest second, lyrics-timing.js COARSE_HALF): the clock within half a second is in step
      if (shown >= fresh - T.COARSE_HALF - 0.05 && shown < fresh + T.COARSE_HALF + 0.05) return 0
      d = shown < fresh - T.COARSE_HALF ? fresh - T.COARSE_HALF - shown : fresh + T.COARSE_HALF - shown
    } else d = fresh - shown
    if (clock.seekAt != null && n - clock.seekAt < 1200 && Math.abs(d) > 1.05) return null   // a push from before a seek
    return d
  }
  return {
    setSong,
    push(t, isPlaying, k, readAt, info) {
      if (typeof k === 'string' && k !== key) setSong(k, 0)
      const n = now()
      if (gate) {
        if (!T.trackSample(gate, t, isPlaying, n)) return null
        gate = null
        gateDone = true
      }
      // QC 2026-10 #5: the same raw time again is the same instant (its age jitters by ms, so equal times never
      // compared equal and a stall ran on in a saw-tooth): syncClock then sees the repeat and holds
      // a whole-second player time (info.coarse: look-ahead's heard time is it minus a fractional delay)
      const coarse = info && typeof info.coarse === 'boolean' ? info.coarse : Number.isInteger(t)
      const fresh = Number.isFinite(t) && t === lastRaw && isPlaying !== false ? lastFresh : T.freshTime(t, isPlaying, readAt, epochNow())
      lastRaw = t
      lastFresh = fresh
      let shown = clock ? T.clockTime(clock, n) : null
      // a drop to the start of a song: the song change it most likely is comes first (BOUNDARY_WAIT)
      const recentSeek = clock && clock.seekAt != null && n - clock.seekAt < 1200
      const nearEnd = !(duration > 0) || shown >= duration - BOUNDARY_END
      const canChange = nearEnd && !(info && info.repeatOne)
      if (clock && clock.playing && !recentSeek && canChange && Number.isFinite(fresh) && fresh < BOUNDARY_TO && shown > BOUNDARY_FROM) {
        if (boundaryAt == null) boundaryAt = n
        if (n - boundaryAt < BOUNDARY_WAIT) return null   // held: the views run on, the old song never shows 0:00
      }
      boundaryAt = null   // no drop, or none came in BOUNDARY_WAIT: a seek to the start after all
      let next = T.syncClock(clock, fresh, isPlaying, n, coarse)   // pause, stall, resume and the first time
      let seeded = false   // this push set a new song's start (not a correction)
      const seeding = seedLeft > 0 && clock && shown != null && Number.isFinite(fresh) && Math.abs(fresh - shown) <= PLL_JUMP
      if (seedLeft > 0) seedLeft--
      // a resume after a pause (Marcy 2026-10-19: "corrected 148 ms (jump…)" at each resume with look-ahead, whose
      // heard delay settles back over the first moments): on from where the clock stood, the small offset slewed in
      const resumed = !seeding && clock && !clock.playing && clock.anchor != null && next.playing && shown != null && Number.isFinite(fresh) && Math.abs(fresh - shown) <= PLL_JUMP
      if ((seeding || resumed) && next.playing && !clock.playing) {
        // the new song's player said "paused" at its first push and plays now: on from where it is, the
        // offset slewed in by the PLL below (Marcy's log: "corrected 227 ms (jump…)" at a song's start).
        // 0.15.85: a new song's start takes the precise time it has reached at once (look-ahead held the heard time at
        // 0:00 while its line filled; going on from 0:00 left the words 0.3-0.4 s late for a second, then a step:
        // Marcy's song reports 2026-10-20, "at 0:00.0 +377, 0:00.5 +372, 0:00.9 +365", on every song). Nothing is
        // sung in its first moment, so the start is set, not slewed; a resume mid-song still goes on from where it stood.
        const start = !played && !coarse && Number.isFinite(fresh) && fresh >= shown && fresh - shown <= PLL_JUMP
        clock = Object.assign({}, clock, { playing: true, at: n, rate: 1 }, start ? { anchor: fresh } : {})
        if (start) { seeded = true; shown = fresh }   // the phase detector below starts from the set start
      }
      if (clock && clock.playing && next.playing && clock.anchor != null) {
        cum += ((Number.isFinite(clock.rate) ? clock.rate : 1) - 1) * Math.max(0, n - clock.at) / 1000
        const d = offset(fresh, shown, n, coarse)
        const keep = { last: next.last, prev: next.prev, prev2: next.prev2, seekAt: next.seekAt, playing: true, corr: 0 }
        if (d != null && Math.abs(d) > PLL_JUMP && !seeding) {
          next = Object.assign(keep, { anchor: fresh, at: n, rate: 1 })   // a seek: snapped
          samples = []
        } else {
          // a whole-second sample keeps its span [v, v+1) as an offset span; a fine one is a point (lo = hi)
          const span = coarse && Number.isFinite(fresh) ? { lo: fresh - T.COARSE_HALF - shown - COARSE_TOL, hi: fresh + T.COARSE_HALF - shown + COARSE_TOL } : { lo: d, hi: d }
          if (d != null) samples.push({ t: n, off: d, cum, coarse, lo: span.lo, hi: span.hi })
          samples = samples.filter((x) => n - x.t <= (x.coarse ? COARSE_WINDOW : PLL_WINDOW))   // loop: HOT-PATH-OK — once a push (2/s), N <= COARSE_MAX
          samples = samples.slice(samples.every((x) => x.coarse) ? -COARSE_MAX : -8)   // loop: HOT-PATH-OK — N <= COARSE_MAX, 2/s
          // whole seconds: their spans' overlap; spans that disagree (a stray read, a seek or a stall): the oldest go
          // until the rest agree (this push's span always does)
          let err = 0
          let sure = false
          if (samples.length && samples.every((x) => x.coarse)) {   // loop: HOT-PATH-OK — N <= COARSE_MAX, 2/s
            err = coarseError(samples, cum)
            // loop: HOT-PATH-OK — N <= COARSE_MAX, only when spans disagree; ends at one sample (always agrees)
            while (err == null) { samples = samples.slice(1); err = coarseError(samples, cum) }
            const o = overlap(samples, cum)
            sure = samples.length >= 3 && o.hi - o.lo <= COARSE_LOCK
          } else if (samples.length) { err = median(samples.map((x) => x.off - (cum - x.cum))); sure = samples.length >= 3 }   // loop: HOT-PATH-OK — N <= 8, 2/s
          const slewMax = sure && Math.abs(err) > PLL_FAST_FROM ? PLL_SLEW_FAST : PLL_SLEW
          if (samples.length >= 3 && err > PLL_SNAP && !seeding) {
            next = Object.assign(keep, { anchor: shown + err, at: n, rate: 1 })   // far behind and agreed on: one clean step forward
            samples = []
          } else if (samples.length >= 3 && err < -PLL_SNAP && !seeding) {
            // far ahead and agreed on (0.15.108): never a step back, a lit syllable would go dark and light again
            // (Marcy 2026-12-19: syllables highlighted twice); the clock runs slower (lyrics-timing.js SLEW_RATE) until in step
            next = Object.assign(keep, { anchor: shown, at: n, rate: 1 - T.SLEW_RATE })
          } else next = Object.assign(keep, { anchor: shown, at: n, rate: 1 + Math.max(-slewMax, Math.min(slewMax, err / PLL_TAU)) })
        }
      } else samples = []
      const stepped = shown != null && !seeded && Math.abs(T.clockTime(next, n) - shown) > jump
      if (shown == null || stepped || seeded) epoch++
      if (shown == null) seedLeft = SEED_PUSHES
      // a correction over 100 ms: one debug line a minute at most, with its size and cause (Marcy's log
      // then shows it if anything still jumps)
      // (a whole-second time is in step anywhere in its second: only what lies outside it counts)
      const off = shown == null || !next.playing || !Number.isFinite(fresh) ? 0 : coarse ? (offset(fresh, shown, n, true) || 0) : fresh - shown
      // which time the song ran on (the song report: whole seconds from MusicKit, or the element's precise time)
      if (next.playing && Number.isFinite(fresh)) { song.pushes++; if (coarse) song.coarse++ }
      flushMinute(n)
      if (Math.abs(off) > 0.1) {
        const cause = stepped ? (gateDone ? 'new song' : 'seek or stall') : off < 0 ? 'player behind' : 'player ahead'
        if (!minute) minute = Object.assign(newTally(), { since: n })
        count(minute, off, cause)
        count(song, off, cause, shown)
      }
      gateDone = false
      clock = next
      if (clock.playing) played = true
      return snapshot()
    },
    /** A seek from a view: shown at once, stale pushes from before it are ignored (seekClock). */
    seek(t) {
      clock = T.seekClock(clock, t, now())
      samples = []
      epoch++
      return snapshot()
    },
    snapshot,
    get holding() { return boundaryAt != null },
    /** This song's corrections: { n, max (ms), causes: { cause: n }, at: [[song s, signed ms, cause]] (the first AT_MAX),
     * pushes, coarse (playing pushes, and how many of them were whole seconds) } (a copy). */
    corrections() { return { n: song.n, max: song.max, causes: Object.assign({}, song.causes), at: song.at.slice(), pushes: song.pushes, coarse: song.coarse } },
    time() { return clock ? T.clockTime(clock, now()) : 0 },
    get epoch() { return epoch }
  }
}

/**
 * How a clocked Web Animation (the band's strip, the interlude dots, Expressive stretches and ghosts)
 * follows the song clock. cur: where the animation is (s from its start), want: where the clock says it should be, clockRate: the clock's
 * speed now (rateAt), jumpNow: the clock had a discontinuity (a seek, a new song) or is paused.
 * -> { snap, rate }: snap only on a discontinuity or a drift over FOLLOW_SNAP s; otherwise a speed
 * (FOLLOW_MIN-FOLLOW_MAX x, never backwards) that closes the drift in about a second.
 */
const FOLLOW_SNAP = 1
const FOLLOW_MIN = 0.5
const FOLLOW_MAX = 1.5
const FOLLOW_DEAD = 0.03   // s of drift a clocked animation lets be (its rate stays the clock's)
const FOLLOW_TRIM = 0.02   // the most a small drift moves its rate
function followRate(cur, want, clockRate, jumpNow) {
  const base = Number.isFinite(clockRate) && clockRate > 0 ? clockRate : 1
  const d = want - cur
  const round = (r) => Math.round(r * 1000) / 1000
  if (jumpNow || !Number.isFinite(d) || Math.abs(d) > FOLLOW_SNAP) return { snap: true, rate: round(base) }
  // 0.15.64: in step (within FOLLOW_DEAD) it runs at the clock's own rate, a small drift is trimmed by at
  // most FOLLOW_TRIM (invisible), only a big one (a hidden window, a stall) is eased in faster
  if (Math.abs(d) <= FOLLOW_DEAD) return { snap: false, rate: round(base) }
  if (Math.abs(d) <= 0.25) return { snap: false, rate: round(base + Math.max(-FOLLOW_TRIM, Math.min(FOLLOW_TRIM, d))) }
  return { snap: false, rate: round(Math.min(FOLLOW_MAX, Math.max(FOLLOW_MIN, base + d))) }
}

/**
 * Keeps one Web Animation on the clock: a.currentTime only on a discontinuity (the clock's epoch moved,
 * paused) or a drift over FOLLOW_SNAP; otherwise its speed eases the drift in, so it never steps back.
 * wantMs: where the clock says it is (ms from the animation's start).
 */
function follow(a, wantMs, clockRate, epoch, paused) {
  const fit = followRate((a.currentTime || 0) / 1000, wantMs / 1000, clockRate, paused || a.sonataEpoch !== epoch)
  a.sonataEpoch = epoch
  if (fit.snap) a.currentTime = wantMs
  if (a.playbackRate !== fit.rate) a.playbackRate = fit.rate
}

module.exports = { createSongClock, minuteLine, timeAt, rateAt, localize, followRate, follow, FOLLOW_SNAP, FOLLOW_MIN, FOLLOW_MAX, PLL_SLEW, PLL_SNAP }
