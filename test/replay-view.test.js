'use strict'
// tools/replay-view.js: a recorded play through the real lyrics view, every move back of a lit word with its cause.
// The synthetic plays here are built the way play-log.js records (wall-time clock events, the window's messages).
const test = require('node:test')
const assert = require('node:assert/strict')
const { replayView } = require('../tools/replay-view')

const KEY = 'isrc:TEST00000001'
const DATA = {
  key: KEY, title: 'Test', artist: 'Tester', duration: 60, estimate: true,
  lines: [{ t: 10, text: 'She pictures the broken glass' }, { t: 16, text: 'the next line follows here' }]
}

// a play: lyrics at the start, then the player's time pushed twice a second (precise times) from 8 s to `to` s,
// `extra` events ([songTime, type, payload]) inserted at their song time (song time = wall time here)
function play(to, extra = []) {
  const ev = [[0, 'c.setSong', [0, KEY, 60]], [0, 'l.data', [DATA]]]
  const pending = extra.slice().sort((a, b) => a[0] - b[0])
  for (let t = 8; t <= to; t += 0.5) {
    while (pending.length && pending[0][0] <= t) { const [at, type, msg] = pending.shift(); ev.push([at * 1000, type, [msg]]) }
    const wall = t * 1000
    ev.push([wall, 'c.push', [wall, t + 0.0001, true, KEY, wall, { coarse: false }]])
  }
  return { format: 1, t0: 0, ev }
}

test('replayView: a plain play lights forward only', () => {
  const r = replayView(play(20))
  assert.ok(r.frames > 0)
  assert.deepEqual(r.backs, [])
})

test('replayView: the check catches a move back: a commit on a lit line when the song is not measured (its stream failed)', () => {
  // at 10.3 s the line is lit on its estimate ("She" from 10.0); the helper then commits "She" at 10.5
  const commit = { key: KEY, lines: { 0: { text: 'She pictures the broken glass', words: [{ index: 0, text: 'She', t: 10.5, end: 10.8 }] } } }
  const r = replayView(play(14, [[10.3, 'l.stream', commit]]))
  assert.ok(r.backs.length >= 1, 'a move back is found')
  assert.equal(r.backs[0].cause, 'stream')
  assert.equal(r.backs[0].line, 0)
})

test('replayView: the globals it borrows are given back', () => {
  const now = Date.now
  const perf = globalThis.performance
  replayView(play(9))
  assert.equal(Date.now, now)
  assert.equal(globalThis.performance, perf)
})

// the fix (0.15.98, lyrics-view.js litWords): a look-ahead play lights a word only from its measured time
const MEASURED = Object.assign({}, DATA, { measured: true })
function measuredPlay(to, extra) {
  const p = play(to, extra)
  p.ev[1] = [0, 'l.data', [MEASURED]]
  return p
}
const commitShe = { key: KEY, lines: { 0: { text: 'She pictures the broken glass', words: [{ index: 0, text: 'She', t: 10.5, end: 10.8 }] } } }

test('measured song: the estimate never lights a word; the first word lights at its measured time, never back', () => {
  const r = replayView(measuredPlay(14, [[10.3, 'l.stream', commitShe]]))
  assert.deepEqual(r.backs, [])
  assert.ok(r.firstLit[0] >= 10.5 - 0.05 - 0.02, 'lit at its measured 10.5 s (the 50 ms word lead), was ' + r.firstLit[0])
  assert.ok(r.firstLit[0] < 10.6)
})

test('measured song: a line with no measured word yet lights no word', () => {
  const r = replayView(measuredPlay(14))
  assert.equal(r.firstLit[0], undefined)
})

test('measured song: the commit arrives before the word is sung (look-ahead ahead): lit at its time', () => {
  const r = replayView(measuredPlay(14, [[8.5, 'l.stream', commitShe]]))
  assert.deepEqual(r.backs, [])
  assert.ok(Math.abs(r.firstLit[0] - 10.5) < 0.08, 'was ' + r.firstLit[0])
})

test('measured song whose stream fails: the estimate lights the words again, as before', () => {
  const off = { key: KEY, on: false }
  const r = replayView(measuredPlay(14, [[9, 'l.measured', off]]))
  assert.ok(r.firstLit[0] < 10.3, 'the estimate lit it, was ' + r.firstLit[0])
})
