'use strict'
// song-audio.js: Development builds keep the songs heard whole (singer research, 0.15.102)
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const A = require('../song-audio')

test('keep: a playable WAV + its note, newest KEEP kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'song-audio-'))
  const pcm = Buffer.alloc(22050 * 4)   // one second, s16le stereo
  const f = A.keep(dir, { key: "Don't Give Up|Peter Gabriel|GBCPB1200865", title: "Don't Give Up", rate: 22050 }, pcm)
  const b = fs.readFileSync(f)
  assert.equal(b.toString('ascii', 0, 4), 'RIFF')
  assert.equal(b.readUInt32LE(24), 22050)
  assert.equal(b.readUInt16LE(22), 2)
  assert.equal(b.readUInt32LE(40), pcm.length)
  assert.equal(JSON.parse(fs.readFileSync(f.replace(/\.wav$/, '.json'), 'utf8')).title, "Don't Give Up")
  // loop: NOT-WORTH — a test's songs
  for (let i = 0; i < A.KEEP + 2; i++) A.keep(dir, { key: 'song ' + i, rate: 22050 }, pcm)
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.wav')).length, A.KEEP)
  assert.equal(A.keep(dir, { key: 'x', rate: 22050 }, Buffer.alloc(0)), null)
})

test('main: songs are kept only on Development builds', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
  assert.match(src, /keepAudio: updateFeed\.isDevVersion\(app\.getVersion\(\)\) \?/)
})
