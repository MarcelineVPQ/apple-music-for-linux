'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createDrumStore } = require('../drum-store')

test('drum store: hits merge sorted, a repeat within 30 ms of the same lane is one hit, saved per song', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drums-'))
  const s = createDrumStore(dir)
  assert.deepStrictEqual(s.get('a'), [])
  assert.strictEqual(s.add('a', [[1.0, 0], [1.5, 1]]).length, 2)
  assert.strictEqual(s.add('a', [[1.01, 0], [1.01, 2], [0.5, 2]]).length, 2)   // 1.01 kick = the same hit
  assert.deepStrictEqual(s.get('a'), [[0.5, 2], [1, 0], [1.01, 2], [1.5, 1]])
  assert.strictEqual(s.add('a', [['x', 0], [2, 7]]).length, 0)                  // junk refused
  await new Promise((r) => setTimeout(r, 5200))
  const again = createDrumStore(dir)
  assert.deepStrictEqual(again.get('a'), [[0.5, 2], [1, 0], [1.01, 2], [1.5, 1]])
  fs.rmSync(dir, { recursive: true, force: true })
})

// 0.15.162: chords keep their quality; beats are kept per song
test('drum store: chord quality kept, beats kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-'))
  const ch = createDrumStore(dir, { chords: true })
  assert.deepEqual(ch.add('k', [[0, 1, 5, 1, 'min7'], [1, 2, 5, 1, 'bad;']]), [[0, 1, 5, 1, 'min7']])
  const bt = createDrumStore(path.join(dir, "b"), { beats: true })
  assert.deepEqual(bt.add('k', [[0.5, 1], [1.0, 0], [1.01, 0], [2, 3]]), [[0.5, 1], [1, 0]])
})
