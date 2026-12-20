// Guitar and bass tab (tab.js): each note on a string and fret a player would use
const test = require('node:test')
const assert = require('node:assert/strict')
const T = require('../tab')

test('tuning: guitars and the bass guitar get tab, nothing else does', () => {
  assert.equal(T.tuningFor('clean_electric_guitar'), T.GUITAR)
  assert.equal(T.tuningFor('acoustic_guitar'), T.GUITAR)
  assert.equal(T.tuningFor('electric_bass'), T.BASS)
  assert.equal(T.tuningFor('contrabass'), null)
  assert.equal(T.tuningFor('synth_pad'), null)
})

test('open strings: each open string\'s note is that string at fret 0', () => {
  const r = T.assign(T.GUITAR.map((m, i) => [i, i + 0.5, m]), T.GUITAR)
  assert.deepEqual(r.map((x) => [x.s, x.f]), [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]])
})

test('a chord: every note on its own string (an open E major: 0 2 2 1 0 0)', () => {
  const r = T.assign([[0, 1, 40], [0, 1, 47], [0, 1, 52], [0, 1, 56], [0, 1, 59], [0, 1, 64]], T.GUITAR)
  assert.equal(new Set(r.map((x) => x.s)).size, 6)
  assert.deepEqual(r.map((x) => x.f), [0, 2, 2, 1, 0, 0])
})

test('the hand stays put: a rising phrase moves at most a hand\'s stretch (5 frets) from note to note', () => {
  // an A minor pentatonic phrase over two octaves
  const ms = [45, 48, 50, 52, 55, 57, 60, 62, 64, 67, 69, 72]
  const r = T.assign(ms.map((m, i) => [i * 0.25, i * 0.25 + 0.2, m]), T.GUITAR)
  assert.equal(r.length, ms.length)
  const fretted = r.filter((x) => x.f > 0)
  for (let i = 1; i < fretted.length; i++) assert.ok(Math.abs(fretted[i].f - fretted[i - 1].f) <= 5, JSON.stringify(r.map((x) => [x.s, x.f])))
})

test('bass: four strings, its notes and nothing out of reach', () => {
  const r = T.assign([[0, 1, 28], [1, 2, 33], [2, 3, 31], [3, 4, 20], [4, 5, 70]], T.BASS)
  assert.deepEqual(r.map((x) => [x.s, x.f]), [[0, 0], [1, 0], [0, 3]])
})

// 0.15.156: a heard chord as its usual guitar shape
test('chordShape: E major open, F barre, A minor on the A shape; on the guitar as the frets players use', () => {
  assert.deepEqual(T.chordShape(4, 0), [40, 47, 52, 56, 59, 64])
  const frets = (notes) => T.assign(notes.map((m) => [0, 1, m]), T.GUITAR).map((n) => n.f)
  assert.deepEqual(frets(T.chordShape(4, 0)), [0, 2, 2, 1, 0, 0])
  assert.deepEqual(frets(T.chordShape(5, 0)), [1, 3, 3, 2, 1, 1])
  assert.deepEqual(frets(T.chordShape(9, 1)), [0, 2, 2, 1, 0])
  assert.deepEqual(T.chordShape(7, 2), [43, 50, 55])
})

// 0.15.159: a chord is always playable: no fret 20 beside open strings; what one hand can't reach is left out
test('assign: a chord stays within one hand\'s stretch', () => {
  const ns = [48, 55, 60, 64, 67, 61].map((m) => [0, 1, m])   // a C shape plus a stray C#4 at the same moment
  const got = T.assign(ns, T.GUITAR)
  const fr = got.filter((n) => n.f > 0).map((n) => n.f)
  assert.ok(Math.max(...fr) - Math.min(...fr) <= 4, JSON.stringify(got))
})
