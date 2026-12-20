'use strict'
// Learn (0.15.163, Marcy 2026-12-20): a song, its album or Up Next played through once, quietly, so every song in it
// is learned (words timed, notes, expression, the band) before it is ever listened to. The player plays as usual; the
// look-ahead's output is silenced (lookahead.js quiet) while Sonata keeps hearing the music before that output. Songs
// already learned are skipped. Nothing here touches Electron or the page: main.js drives it.

const SKIP = new Set(['learned', 'nothing'])   // lookahead.learnState / decide: nothing left to learn in this song
const STOPPED_S = 15                            // the player stopped this long while learning: the queue has ended

function createLearner() {
  // { what: 'song' | 'album' | 'queue', total, at (songs started), learned (heard), skipped, last, stoppedS }
  let s = null
  return {
    get active() { return !!s },
    get state() { return s ? Object.assign({}, s) : null },
    start(what, total) {
      s = { what, total: Math.max(1, Math.floor(total) || 1), at: 0, learned: 0, skipped: 0, last: '', stoppedS: 0 }
    },
    /** A new song began (the look-ahead's decision for it). -> 'skip' | 'listen' | 'done' | null (not learning). */
    song(key, why) {
      if (!s) return null
      if (key && key === s.last) return SKIP.has(why) ? 'skip' : 'listen'   // the same song decided again: not counted twice
      s.last = key || ''
      s.at += 1
      if (s.at > s.total) return 'done'
      if (SKIP.has(why)) { s.skipped += 1; return 'skip' }
      s.learned += 1
      return 'listen'
    },
    /** The 5 s tick: -> true when the player has stopped long enough that the queue is over. */
    tick(playing, dtS) {
      if (!s) return false
      s.stoppedS = playing ? 0 : s.stoppedS + dtS
      return s.at > 0 && s.stoppedS >= STOPPED_S
    },
    /** -> the summary of the run, and learning off. */
    stop() {
      const r = s ? { what: s.what, total: s.total, learned: s.learned, skipped: s.skipped } : null
      s = null
      return r
    }
  }
}

const WHAT = { song: 'this song', album: 'this album', queue: 'Up Next' }

/** The words for the Studio and the tray: where learning is. */
function statusText(st) {
  if (!st) return ''
  return 'Learning ' + WHAT[st.what] + ': song ' + Math.min(Math.max(st.at, 1), st.total) + ' of ' + st.total
}

/**
 * The Studio's Learn panel (stage-ui learnPanel): idle, the three choices (enabled when look-ahead runs) and the
 * speed knob; learning, the muted warning, where it is and Stop.
 * st: learner.state or null · o: { ready (look-ahead runs), album (the song's album is known), speeds, speed }
 */
function panelState(st, o) {
  const base = { ready: !!o.ready, album: !!o.album, speeds: o.speeds, speed: o.speed }
  if (!st) return Object.assign(base, { on: false, line: o.ready ? 'Plays songs through with your speakers muted, and learns each one before you listen.' : 'Needs look-ahead play: play a song for a moment first.' })
  const at = Math.min(Math.max(st.at, 1), st.total)
  const title = (st.last || '').split('|')[0]
  return Object.assign(base, { on: true, line: WHAT[st.what].replace(/^this /, 'This ') + ': song ' + at + ' of ' + st.total, song: title })
}

/** The words when learning ends (summary from stop()); why: 'done' | 'stopped' | a reason. */
function doneText(r, why) {
  if (!r) return ''
  const n = (k, one, many) => k + ' ' + (k === 1 ? one : many)
  const got = n(r.learned, 'song learned', 'songs learned') + (r.skipped ? ', ' + n(r.skipped, 'already known', 'already known') : '')
  if (why === 'done') return 'Finished learning ' + WHAT[r.what] + ': ' + got
  if (why === 'stopped') return 'Stopped learning ' + WHAT[r.what] + ': ' + got
  return 'Learning stopped (' + why + '): ' + got
}

module.exports = { createLearner, statusText, panelState, doneText, SKIP, STOPPED_S }
