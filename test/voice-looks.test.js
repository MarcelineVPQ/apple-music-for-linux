// The emotion engine's looks (Marcy 2026-12-19): grit, air, tuned and runs judged against the whole song
const test = require('node:test')
const assert = require('node:assert/strict')
const X = require('../lyrics-expressive')

const expr = (words) => X.compact({ version: X.VERSIONS[X.VERSIONS.length - 1], words: words.map((w, k) => Object.assign({ line: 0, word: k, conf: 0.9 }, w)) })

test('grit and air: unpitched words against the song\'s loud words', () => {
  const ws = []
  // loop: NOT-WORTH — test data
  for (let k = 0; k < 12; k++) ws.push({ u: 0.1, db: -20 })
  ws.push({ u: 0.9, db: -21 }, { u: 0.9, db: -40 }, { u: 0.1, db: -40 })
  const looks = X.voiceLooks(expr(ws))
  assert.deepEqual(looks.get('0:12'), { grit: true })
  assert.deepEqual(looks.get('0:13'), { air: true })
  assert.equal(looks.get('0:14'), undefined)   // quiet but pitched: neither
})

test('tuned: only in a song where enough words sit tight on its own grid', () => {
  const natural = []
  // loop: NOT-WORTH — test data
  for (let k = 0; k < 30; k++) natural.push({ ph: (k * 37) % 100 - 50, sp: 18 })
  assert.equal(X.voiceLooks(expr(natural)).size, 0)
  const tuned = natural.map((w, k) => (k % 5 === 0 ? { ph: 12, sp: 3 } : w))
  // loop: NOT-WORTH — test data
  for (let k = 0; k < 10; k++) tuned.push({ ph: 12, sp: 3 })
  const looks = X.voiceLooks(expr(tuned))
  assert.ok([...looks.values()].every((l) => l.tuned))
  assert.ok(looks.size >= 16)
  assert.equal(X.voiceLooks(expr(natural.slice(0, 10).concat([{ ph: 0, sp: 1 }]))).size, 0)   // too few words judged
})

test('a run reaches the view word with its note onsets after the word start', () => {
  const doc = X.forView(expr([{ run: [10.1, 10.3, 10.5] }]), true)
  const got = X.lineExpressions(doc, 0, [{ text: 'Oh', t: 10, end: 11 }], null, 'Oh')
  assert.deepEqual(got[0].m.look.run, [0.1, 0.3, 0.5])
})
