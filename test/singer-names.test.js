'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const S = require('../singer-names')

const green = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/musicbrainz-green-day-members.json'), 'utf8'))

test('singer names: a band\'s lead singer from its members (MusicBrainz, real answer for Green Day)', () => {
  assert.deepStrictEqual(S.singersFrom(S.membersOf(green.relations)), ['Billie Joe Armstrong'])
})

test('singer names: a person sings their own songs; a band is looked up once and kept on disk', async () => {
  const asked = []
  const getJson = async (url) => {
    asked.push(url)
    if (/query=/.test(url) && /Green/.test(decodeURIComponent(url))) return { artists: [{ id: 'gd', name: 'Green Day', type: 'Group', score: 100 }] }
    if (/query=/.test(url)) return { artists: [{ id: 'kb', name: 'Kate Bush', type: 'Person', score: 100 }] }
    if (/artist\/gd\?/.test(url)) return green
    throw new Error('unexpected ' + url)
  }
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'singers-')), 'singer-names.json')
  const singer = S.createSingerNames(file, getJson)
  assert.deepStrictEqual(await singer('Green Day'), ['Billie Joe Armstrong'])
  assert.deepStrictEqual(await singer('Kate Bush'), ['Kate Bush'])
  const n = asked.length
  const again = S.createSingerNames(file, getJson)
  assert.deepStrictEqual(await again('green day'), ['Billie Joe Armstrong'])
  assert.strictEqual(asked.length, n)          // from disk, no new request
  fs.rmSync(path.dirname(file), { recursive: true, force: true })
})

test('singer names: offline gives no name and never throws', async () => {
  const singer = S.createSingerNames(path.join(os.tmpdir(), 'none-' + process.pid + '.json'), async () => { throw new Error('offline') })
  assert.deepStrictEqual(await singer('Green Day'), [])
})
