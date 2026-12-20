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

test('keepVoices: only songs marked with two or more singers, mono, with their lines; stops when full', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-data-'))
  const pcm = Buffer.alloc(22050 * 4)
  pcm.writeInt16LE(1000, 0); pcm.writeInt16LE(3000, 2)   // the first frame: left 1000, right 3000
  const one = { lines: [{ t: 1, end: 2, text: 'a', agent: 'v1' }, { t: 2, end: 3, text: 'b', agent: 'group' }] }
  assert.equal(A.keepVoices(dir, { key: 'solo', rate: 22050 }, pcm, one), null)
  const duet = { artist: 'Peter Gabriel', lines: [{ t: 1, end: 2, text: 'a', agent: 'v1', words: [{ t: 1, end: 1.5, text: 'a', x: 1 }] }, { t: 2, end: 3, text: 'b', agent: 'v2' }, { t: null, text: 'c', agent: 'v1' }] }
  const f = A.keepVoices(dir, { key: 'duet', title: 'Duet', rate: 22050 }, pcm, duet)
  const b = fs.readFileSync(f)
  assert.equal(b.readUInt16LE(22), 1)
  assert.equal(b.readUInt32LE(40), pcm.length / 2)
  assert.equal(b.readInt16LE(44), 2000)
  const j = JSON.parse(fs.readFileSync(f.replace(/\.wav$/, '.json'), 'utf8'))
  assert.equal(j.artist, 'Peter Gabriel')
  assert.deepEqual(j.lines, [{ t: 1, end: 2, text: 'a', agent: 'v1', words: [{ t: 1, end: 1.5, text: 'a' }] }, { t: 2, end: 3, text: 'b', agent: 'v2' }])
  assert.equal(A.keepVoices(dir, { key: 'more', rate: 22050 }, pcm, duet, () => {}, 1000), null)
  assert.ok(A.keepVoices(dir, { key: 'duet', rate: 22050 }, pcm, duet, () => {}, 1000))   // the same song again: rewritten
})

test('main: the voice data is the song on screen, Development builds only', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
  assert.match(src, /if \(channel === 'lyrics-data'\) lastLyricsData = args\[0\]/)
  assert.match(src, /lastLyricsData\.key === meta\.key\) A\.keepVoices\(path\.join\(app\.getPath\('userData'\), 'voice-data'\)/)
})

// 0.15.154: a song's kept recording is found by its key, and only its own (a band pass cut short is redone from it)
test('kept: the recording of this song only, or null', () => {
  const os = require('os'), fs = require('fs'), path = require('path')
  const A = require('../song-audio')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-'))
  assert.equal(A.kept(dir, 'a|b|~1'), null)
  A.keep(dir, { key: 'a|b|~1', title: 'a', rate: 22050 }, Buffer.alloc(400))
  assert.equal(A.kept(dir, 'a|b|~1'), path.join(dir, A.fileName('a|b|~1')))
  assert.equal(A.kept(dir, 'a b ~1'), null)   // same file name, another song
  fs.rmSync(dir, { recursive: true, force: true })
})
