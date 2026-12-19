// A recorded play (play-log.js) through THIS checkout's real lyrics view (lyrics-view.js on tools/stand-in-dom.js):
// the song clock replays its pushes and the view gets its snapshots, the lyrics, and every change of a line's word
// times (look-ahead stream, Precise word timing, refine, Expressive words) at the moment the window got them. The
// view's own frames run on a stand-in timeline (every requestAnimationFrame 1/60 s later, setTimeout at its time),
// so it paints what the lyrics window painted. Returns every move back of a lit word (highlight-trace.js): the
// flicker check. Not replayed: layout, the pop and other drawing (the stand-in has no CSS).
//   replayView(doc) -> { backs: [row], frames, firstLit: { line index: the song time its first word lit } }
'use strict'
const { createSongClock } = require('../song-clock')
const { makeList } = require('./stand-in-dom')

const FRAME_MS = 1000 / 60

function replayView(doc) {
  if (!doc || !Array.isArray(doc.ev)) throw new Error('not a play log')
  let wall = doc.t0
  // the stand-in timeline: the view's clock reads (performance.now, Date.now) and its timers are the replay's
  const timers = []   // { due, fn, id }
  let nextId = 1
  const saved = { perf: globalThis.performance, now: Date.now, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame, st: globalThis.setTimeout, ct: globalThis.clearTimeout }
  const add = (fn, ms) => { const id = nextId++; timers.push({ due: wall + Math.max(0, ms || 0), fn, id }); return id }
  const drop = (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1) }
  Object.defineProperty(globalThis, 'performance', { value: { now: () => wall }, configurable: true, writable: true })
  Date.now = () => wall
  globalThis.requestAnimationFrame = (fn) => add(() => fn(wall), FRAME_MS)
  globalThis.cancelAnimationFrame = drop
  globalThis.setTimeout = (fn, ms) => add(fn, ms)
  globalThis.clearTimeout = drop
  let frames = 0
  const backs = []
  const firstLit = {}
  try {
    const { createLyricsView } = require('../lyrics-view')
    const clock = createSongClock({ now: () => wall, epochNow: () => wall })
    const list = makeList()
    const view = createLyricsView({ container: list, layout: 'scroll', onSeek() {}, onBack: (r) => backs.push(r) })
    // when each line's first word lit (song time): the lit lines (1-3) after each frame and time push
    const lit = () => {
      const rows = list.children.filter((e) => e.has('line'))
      // loop: NOT-WORTH — the song's lines (a stand-in's), then a lit line's word spans, per replayed frame (a tool)
      rows.forEach((e, i) => {
        if (i in firstLit || !e.has('active')) return
        if (e.all().some((w) => w.has('w') && (w.has('now') || w.has('sung')))) firstLit[i] = Math.round(view.time() * 1000) / 1000
      })
    }
    // loop: NOT-WORTH — the timers due before `t` (a frame per 1/60 s of a play), once per replay
    const runUntil = (t) => {
      for (;;) {
        let k = -1
        for (let i = 0; i < timers.length; i++) if (timers[i].due <= t && (k < 0 || timers[i].due < timers[k].due)) k = i   // loop: NOT-WORTH — ≤ a few timers pending
        if (k < 0) break
        const [tm] = timers.splice(k, 1)
        wall = tm.due
        frames++
        tm.fn()
        lit()
      }
      wall = t
    }
    let last = doc.t0
    // loop: NOT-WORTH — a recorded play's events (≤ play-log MAX_EVENTS), once per replay
    for (const [dt, type, args] of doc.ev) {
      const at = type.startsWith('c.') ? args[0] : doc.t0 + dt
      runUntil(Math.max(last, at))
      last = wall
      if (type === 'c.push') { const snap = clock.push(...args.slice(1)); if (snap) view.setTime(snap) }
      else if (type === 'c.seek') { clock.seek(args[1]); const snap = clock.snapshot(); if (snap) view.setTime(snap) }
      else if (type === 'c.setSong') clock.setSong(args[1], args[2])
      else if (type === 'l.data') view.setData(args[0])
      else if (type === 'l.stream') view.stream(args[0])
      else if (type === 'l.aligned') view.align(args[0])
      else if (type === 'l.refined') view.refine(args[0])
      else if (type === 'l.expr') view.express(args[0])
      else if (type === 'l.measured') view.measured(args[0])
      else if (type === 'l.singers') view.singers(args[0])
      lit()
    }
    runUntil(last + 1000)
  } finally {
    Object.defineProperty(globalThis, 'performance', { value: saved.perf, configurable: true, writable: true })
    Date.now = saved.now
    globalThis.requestAnimationFrame = saved.raf
    globalThis.cancelAnimationFrame = saved.caf
    globalThis.setTimeout = saved.st
    globalThis.clearTimeout = saved.ct
  }
  return { backs, frames, firstLit }
}

module.exports = { replayView, FRAME_MS }
