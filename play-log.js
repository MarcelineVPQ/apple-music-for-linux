// Play logs and their replay (0.15.76, Marcy 2026-10-19: a bad play should reproduce against a new build in seconds).
// Per play shown in a lyric view, everything that drives the app-side logic is recorded EXCEPT audio:
//   - the song clock's inputs: every push (Apple's time, playing, key, its read stamp, the info) and seek, with
//     the wall time they came at;
//   - the song report's inputs (song-report.js): the song and its line starts, look-ahead, the play kind, when each
//     line's words / notes / expression arrived (wall time: the replay asks its own clock), draws from the lyrics
//     window, helper failures;
//   - the lyrics payloads, as the lyrics window got them: the song's lyrics ('lyrics-data'), every Expressive words
//     document, and each change of a line's word times while it plays (look-ahead 'lyrics-stream', Precise word
//     timing 'lyrics-aligned', 'lyrics-refined'), so tools/replay-view.js can run the real lyrics view on them.
// One compact JSON file per play in <userData>/play-log/, written once, with the song report, at the play's end.
// Bounded: the newest KEEP plays, plus the newest KEEP_FAILED plays that had a helper failure (named -failed).
//
// replay(doc) runs a recorded play through this build's song clock, song report and Expressive words view model
// (lyrics-expressive.js lineExprReport: what each line could draw when it lit) and returns the song report it gets;
// tools/replay.js prints it. Not replayed: the align session's choices (they follow the audio, which isn't kept).
// Electron-free: test/play-log.test.js (the recorder, the bounds, replays of tonight's failures).
'use strict'
const fsMod = require('fs')
const path = require('path')
const { createSongClock } = require('./song-clock')
const { createSongReport } = require('./song-report')
const X = require('./lyrics-expressive')

const FORMAT = 1
const DIR_NAME = 'play-log'
const KEEP = 50
const KEEP_FAILED = 50
const MAX_EVENTS = 20000      // ~3 h of pushes at 2/s: a guard, a real play has ~1000
// a line's word times changed while it plays: the lyrics window's view.stream / align / refine (tools/replay-view.js)
const RETIMES = { 'lyrics-stream': 'l.stream', 'lyrics-aligned': 'l.aligned', 'lyrics-refined': 'l.refined', 'lyrics-measured': 'l.measured', 'lyrics-singers': 'l.singers' }
const REPORT_CALLS = ['begin', 'end', 'arrived', 'heard', 'setLookahead', 'mark', 'drawn', 'helper']

function slug(s) { return String(s || '').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'song' }

/**
 * The recorder. deps: { dir (or a function), io (fs), now() wall ms, keep, keepFailed, version, on() (record plays: main, Development builds), log }
 *   wrapReport(report)  the song report with every call recorded (the same object API)
 *   wrapClock(clock)    the song clock with push / seek / setSong recorded
 *   sent(channel, msg)  a lyrics payload main sends ('lyrics-data', 'lyrics-expr')
 *   written(text)       the song report's text was logged: the play's file is written
 */
function createPlayLog(deps) {
  const io = deps.io || fsMod
  const now = deps.now || (() => Date.now())
  let play = null      // cache: OK — key=the play shown (begin); invalidated=its report written; bound=MAX_EVENTS events
  let closing = null   // cache: OK — key=the play that ended, until its report text; invalidated=written(); bound=one play
  // main sends a song's lyrics a moment before its report begins: the play starts with them (0.15.99: Midnight Sun's
  // play had none)
  let lastData = null  // cache: OK — key=the last 'lyrics-data' sent; invalidated=the next one; bound=one payload
  function ev(type, args) {
    const p = play || closing
    if (!p || p.ev.length >= MAX_EVENTS) return
    p.ev.push([now() - p.t0, type, args])
  }
  function write(doc) {
    const name = new Date(doc.t0).toISOString().replace(/[:.]/g, '-') + '-' + slug(doc.title) + (doc.failed ? '-failed' : '') + '.json'
    // error: LOGGED-OK — a developer's record: a failed write loses one play's file, the song report is in the journal anyway
    try {
      const dir = typeof deps.dir === 'function' ? deps.dir() : deps.dir
      io.mkdirSync(dir, { recursive: true })
      const f = path.join(dir, name)
      io.writeFileSync(f + '.tmp', JSON.stringify(doc), { mode: 0o600 })
      io.renameSync(f + '.tmp', f)
      prune(dir, deps.keep || KEEP, deps.keepFailed || KEEP_FAILED, io)
    } catch (e) { if (deps.log) deps.log('play log: not written: ' + e.message) }
  }
  return {
    wrapReport(report) {
      const out = Object.create(report)
      // loop: NOT-WORTH — the report's 8 methods, once at start
      for (const m of REPORT_CALLS) {
        out[m] = function (...args) {
          if (m === 'begin' && args[0] && args[0].key && (!play || play.key !== args[0].key)) {
            if (play) closing = play
            play = null
          }
          if (m === 'begin' && !play && args[0] && args[0].key && (!deps.on || deps.on())) {
            play = { format: FORMAT, sonata: deps.version || '', key: args[0].key, title: String(args[0].title || ''), t0: now(), failed: false, ev: [] }
            if (lastData && lastData.key === play.key) play.ev.push([0, 'l.data', [lastData]])
          }
          if (m === 'helper') { const p = play || closing; if (p) p.failed = true }
          ev('r.' + m, m === 'end' ? [] : args)
          const r = report[m].apply(report, args)
          if (m === 'end' && play) { closing = play; play = null }
          return r
        }
      }
      return out
    },
    wrapClock(clock) {
      const out = Object.create(clock)
      out.push = (...args) => { ev('c.push', [now()].concat(args)); return clock.push(...args) }
      out.seek = (t) => { ev('c.seek', [now(), t]); return clock.seek(t) }
      let last = null   // cache: OK — key=the song the clock was last set to; invalidated=another song; bound=one string
      out.setSong = (k, d) => { if (k !== last) { last = k; ev('c.setSong', [now(), k, d]) } return clock.setSong(k, d) }
      return out
    },
    sent(channel, msg) {
      if (channel === 'lyrics-data' && msg) lastData = msg
      if (!msg || (!play && !closing)) return
      if (channel === 'lyrics-data' && play && msg.key === play.key) ev('l.data', [msg])
      else if (channel === 'lyrics-expr') ev('l.expr', [{ key: msg.key, expr: msg.expr, final: !!msg.final }])
      else if (RETIMES[channel]) ev(RETIMES[channel], [msg])
    },
    written(text) {
      const p = closing
      if (!p) return
      closing = null
      p.report = text
      write(p)
    },
    RETIMES,
    get recording() { return !!play }
  }
}

/** Keeps the newest `keep` plays and the newest `keepFailed` failed ones (and drops temp files). */
function prune(dir, keep, keepFailed, io = fsMod) {
  let names
  // error: NOT-WORTH — no folder: nothing to prune
  try { names = io.readdirSync(dir) } catch (e) { return [] }
  const removed = []
  // loop: NOT-WORTH — the folder's files (≤ ~100), once per play
  for (const n of names) if (n.endsWith('.tmp')) { try { io.unlinkSync(path.join(dir, n)); removed.push(n) } catch (e) {} }   // error: NOT-WORTH — tried again next play
  const files = names.filter((n) => n.endsWith('.json')).sort()   // ISO time first: oldest first
  // loop: NOT-WORTH — two kinds, once per play
  for (const [failed, max] of [[false, keep], [true, keepFailed]]) {
    const kind = files.filter((n) => n.endsWith('-failed.json') === failed)
    // loop: NOT-WORTH — the oldest extras (usually one)
    for (const n of kind.slice(0, Math.max(0, kind.length - max))) {
      // error: NOT-WORTH — a file removed meanwhile is already gone
      try { io.unlinkSync(path.join(dir, n)); removed.push(n) } catch (e) {}
    }
  }
  return removed
}

/**
 * A recorded play through this build's logic. -> { report (the song report's text), clockLines (the clock's minute
 * lines), view: { measured, drawable, lines } (Expressive words: what each sung line could draw when it lit, from
 * the documents that had arrived by then) }
 */
function replay(doc) {
  if (!doc || doc.format !== FORMAT || !Array.isArray(doc.ev)) throw new Error('not a play log (format ' + FORMAT + ')')
  let wall = doc.t0
  const clockLines = []
  const clock = createSongClock({ now: () => wall, epochNow: () => wall, log: (m) => clockLines.push(m) })
  const out = []
  let pending = null
  const report = createSongReport({ log: (m) => out.push(m), clock: () => clock.corrections(), setTimeout: (f) => { pending = f; return 1 }, clearTimeout: () => { pending = null } })
  let lines = []
  const docs = []     // [song time it arrived, expr doc]
  // loop: NOT-WORTH — a recorded play's events (≤ MAX_EVENTS), once per replay
  for (const [dt, type, args] of doc.ev) {
    wall = doc.t0 + dt
    if (type === 'c.push') { wall = args[0]; clock.push(...args.slice(1)) }
    else if (type === 'c.seek') { wall = args[0]; clock.seek(args[1]) }
    else if (type === 'c.setSong') { wall = args[0]; clock.setSong(args[1], args[2]) }
    else if (type === 'l.data') { lines = (args[0].lines || []).map((l) => ({ t: l.t, words: l.words || [] })); if (args[0].expr) docs.push([-Infinity, args[0].expr]) }   // loop: NOT-WORTH — a recorded song's lines, per lyrics payload
    else if (type === 'l.expr') docs.push([clock.time(), args[0].expr])
    else if (type === 'r.arrived') report.arrived(args[0], args[1], args[2], clock.time())   // this build's clock says when
    else if (type === 'r.heard') report.heard(args[0], clock.time())
    else if (type === 'r.end') report.end()
    else if (type.startsWith('r.') && typeof report[type.slice(2)] === 'function') report[type.slice(2)](...args)
  }
  report.end()
  if (pending) pending()
  // the Expressive words view model: each line heard, with the newest document that came before it lit
  const view = { measured: 0, drawable: 0, lines: 0 }
  const heard = clock.time()
  // loop: NOT-WORTH — the song's lines (≤ ~150) x the documents sent (a few), once per replay
  lines.forEach((l, i) => {
    if (!Number.isFinite(l.t) || l.t > heard) return
    const known = docs.filter(([at]) => at <= l.t).pop()
    if (!known || !known[1]) return
    const r = X.lineExprReport(known[1], i, l.words, null)
    view.lines++
    view.measured += r.measured
    view.drawable += r.drawable
  })
  return { report: out.find((m) => m.startsWith('song report "')) || '', clockLines, view }
}

module.exports = { FORMAT, DIR_NAME, KEEP, KEEP_FAILED, MAX_EVENTS, RETIMES, createPlayLog, prune, replay }
