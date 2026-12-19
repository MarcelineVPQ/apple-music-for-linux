'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const H = require('../highlight-trace')

test('wentBack: forward moves and a first paint are not reported', () => {
  assert.equal(H.wentBack(null, { k: 1, now: 0 }), false)
  assert.equal(H.wentBack({ k: 1, now: 0 }, { k: 2, now: 1 }), false)
  assert.equal(H.wentBack({ k: 2, now: 1 }, { k: 2, now: -1 }), false)   // a word ends: still forward
})

test('wentBack: fewer words reached, or an earlier word lit, is a move back', () => {
  assert.equal(H.wentBack({ k: 2, now: 1 }, { k: 1, now: 0 }), true)      // "pictures" back to "She"
  assert.equal(H.wentBack({ k: 1, now: 0 }, { k: 0, now: -1 }), true)     // the first word goes dark again
})

test('backRow: the clock going back names the clock, else the line\'s last timing change', () => {
  const base = { key: 's', line: 4, text: 'She pictures the broken glass', before: { k: 2, now: 1 }, after: { k: 1, now: 0 } }
  const c = H.backRow(Object.assign({ time: 10.1, lastTime: 10.3, change: { src: 'stream', at: 900 }, nowMs: 1000 }, base))
  assert.equal(c.cause, 'clock')
  assert.equal(c.ms, -200)
  const s = H.backRow(Object.assign({ time: 10.3, lastTime: 10.1, change: { src: 'stream', at: 960 }, nowMs: 1000 }, base))
  assert.equal(s.cause, 'stream')
  assert.equal(s.ms, 40)
  const u = H.backRow(Object.assign({ time: 10.3, lastTime: 10.1, change: null, nowMs: 1000 }, base))
  assert.equal(u.cause, 'unknown')
  assert.match(H.backLine(s), /line 5 "She pictures the broken glass": word 2 \(2 reached\) → word 1 \(1 reached\) at 10\.30 s \(stream retimed the line 40 ms before\)/)
})

test('cleanRow: refuses malformed rows, bounds the strings, unknown causes read unknown', () => {
  assert.equal(H.cleanRow(null), null)
  assert.equal(H.cleanRow({ key: 's', line: -1, from: { k: 0, now: -1 }, to: { k: 0, now: -1 }, at: 1 }), null)
  assert.equal(H.cleanRow({ key: 's', line: 1, from: { k: 'x', now: 0 }, to: { k: 0, now: -1 }, at: 1 }), null)
  const r = H.cleanRow({ key: 's', line: 1, text: 'x'.repeat(99), from: { k: 1, now: 0 }, to: { k: 0, now: -1 }, at: 1, cause: 'evil' })
  assert.equal(r.text.length, 40)
  assert.equal(r.cause, 'unknown')
})

test('createBackLog: PER_SONG lines a song, then one count of the rest at the next song', () => {
  const out = []
  const note = H.createBackLog((m) => out.push(m))
  const row = (key) => ({ key, line: 0, text: 'a', from: { k: 1, now: 0 }, to: { k: 0, now: -1 }, at: 1, cause: 'stream', ms: 5 })
  for (let i = 0; i < H.PER_SONG + 3; i++) note(row('a'))
  assert.equal(out.length, H.PER_SONG)
  note(row('b'))
  assert.equal(out.length, H.PER_SONG + 2)
  assert.match(out[H.PER_SONG], /3 more highlight moves back/)
  note({ bad: true })
  assert.equal(out.length, H.PER_SONG + 2)
})
