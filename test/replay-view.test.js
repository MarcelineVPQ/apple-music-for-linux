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

test('replayView: a look-ahead commit that moves a lit word later is a move back, named "stream"', () => {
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
