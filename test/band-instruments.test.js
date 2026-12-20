'use strict'
const test = require('node:test')
const assert = require('node:assert')
const B = require('../band-instruments')

const run = (part, fam, name, from, n, p = 0.5) => Array.from({ length: n }, (_, i) => [from + 2 * i, from + 2 * i + 5, part, fam, name, p])

test('band instruments: a family needs 8 s of windows; a one-window guess never shows', () => {
  const v = B.vote([...run(2, 6, 196, 0, 6), ...run(2, 4, 191, 40, 1)])
  assert.deepEqual(v[2].map((x) => x.label), ['Flute'])
  assert.deepEqual(v[0], [])
})

test('band instruments: the specific name only when one instrument leads most windows', () => {
  const mixed = [...run(2, 5, 186, 0, 3), ...run(2, 5, 187, 6, 3)]     // horn and trumpet, half each
  assert.deepEqual(B.vote(mixed)[2].map((x) => x.label), ['Brass'])
  assert.deepEqual(B.vote(run(1, 3, -1, 0, 10))[1].map((x) => x.label), ['Synth pad'])
})

test('band instruments: a note in the other part takes the family playing at its time', () => {
  const w = [...run(2, 6, 196, 0, 5), ...run(2, 5, 187, 20, 5)]
  const v = B.vote(w)
  assert.equal(B.familyAt(w, v, 2, 3), 6)
  assert.equal(B.familyAt(w, v, 2, 25), 5)
  assert.equal(B.familyAt(w, v, 2, 60), -1)
})

// 0.15.156: a first play's band in the written-out band's rows: guitar and bass as tab, keys as named chords
test('liveRows: the guitar\'s chords named with its lead line, the bass on its tab, the keys as named chords', () => {
  const rows = B.liveRows({ bass: [[0, 1, 40], [1, 2, 43]], chords: { guitar: [[0, 2, 4, 0]], keys: [[0, 2, 9, 1], [2, 4, 5, 0]], other: [] }, lead: { guitar: [[2, 3, 64]], keys: [], other: [] }, instr: [] })
  const by = Object.fromEntries(rows.map((r) => [r.label, r]))
  // 0.15.160: a first play's guitar shows the chords it is heard playing, named (no tab until its real notes exist)
  assert.equal(by['live-guitar'].tab, null)
  assert.deepEqual(by['live-guitar'].chords.map((c) => c[2]), ['E'])
  assert.equal(by['live-guitar'].bars.length, 1)
  assert.equal(by['live-bass'].strings, 4)
  assert.deepEqual(by['live-keys'].chords.map((c) => c[2]), ['Am', 'F'])
  assert.equal(by['live-keys'].tab, null)
})

// 0.15.162: a chord with its quality (engine chord reader) is named by it
test('liveRows: a chord\'s quality names it (Fm7, Bbsus4)', () => {
  const rows = B.liveRows({ bass: [], chords: { guitar: [], keys: [[0, 2, 5, 1, 'min7'], [2, 4, 10, 0, 'sus4']], other: [] }, lead: {}, instr: [] })
  const keys = rows.find((r) => r.label === 'live-keys')
  assert.deepEqual(keys.chords.map((c) => c[2]), ['Fm7', 'Bbsus4'])
})
