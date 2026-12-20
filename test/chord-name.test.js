// The chords an instrument plays (chord-name.js): named as a keyboard player reads them
const test = require('node:test')
const assert = require('node:assert/strict')
const C = require('../chord-name')
const w = (pcs) => { const a = new Array(12).fill(0); for (const p of pcs) a[p] += 1; return a }

test('names: major, minor, power chord, seventh; one note is no chord', () => {
  assert.equal(C.nameOf(w([0, 4, 7])), 'C')
  assert.equal(C.nameOf(w([9, 0, 4])), 'Am')
  assert.equal(C.nameOf(w([7, 2])), 'G5')
  assert.equal(C.nameOf(w([7, 11, 2, 5])), 'G7')
  assert.equal(C.nameOf(w([4])), '')
})

test('runs: a held chord is one run; a change starts the next; a passing moment joins the chord before', () => {
  const ns = []
  for (const p of [48, 52, 55]) ns.push([0, 2, p])            // C for 2 s
  ns.push([2, 2.2, 50])                                        // a passing D
  for (const p of [45, 48, 52]) ns.push([2.25, 4, p])          // Am for 1.75 s
  const r = C.runs(ns)
  assert.deepEqual(r.map((x) => x[2]), ['C', 'Am'])
  assert.equal(r[0][0], 0)
  assert.ok(Math.abs(r[1][1] - 4) < 1e-6)
})

test('spelling: a song in sharp keys reads sharps (D#m, not Ebm)', () => {
  const ns = []
  const chord = (t, ps) => { for (const p of ps) ns.push([t, t + 2, p]) }
  chord(0, [59, 63, 66]); chord(2, [54, 58, 61]); chord(4, [61, 65, 68]); chord(6, [63, 66, 70])   // B F# C# D#m
  assert.deepEqual(C.runs(ns).map((x) => x[2]), ['B', 'F#', 'C#', 'D#m'])
})

test('chords or a line: a pad holding notes together plays chords, a flute line does not', () => {
  assert.equal(C.playsChords([[0, 2, 48], [0, 2, 52], [0, 2, 55], [2, 4, 45], [2, 4, 48]]), true)
  assert.equal(C.playsChords([[0, 0.5, 72], [0.5, 1, 74], [1, 1.5, 76], [1.5, 2, 77]]), false)
})

// 0.15.162: the engine's chord qualities as players read them
test('suffixOf: BTC qualities read as chord names', () => {
  assert.equal(C.suffixOf('maj'), '')
  assert.equal(C.suffixOf('min7'), 'm7')
  assert.equal(C.suffixOf('sus4'), 'sus4')
  assert.equal(C.suffixOf('hdim7'), 'm7b5')
  assert.equal(C.suffixOf('nope'), null)
  assert.deepEqual(C.spell([[0, 1, 'F#m7'], [1, 2, 'Bbsus4']]).map((r) => r[2]), ['F#m7', 'Bbsus4'])
})
