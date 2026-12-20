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
