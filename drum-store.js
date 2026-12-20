'use strict'
// The drum hits of each song (rhythm-game lanes, 0.15.131): heard by look-ahead on a first play (the engine's
// 'drums' messages), kept per song so later plays show the lanes too. One small JSON file per song
// (<userData>/drum-hits/<hash>.json: [[t, lane], ...], lane 0 kick, 1 snare, 2 cymbals), newest MAX_SONGS kept.

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const MAX_SONGS = 1000
const SAME_S = 0.03            // two hits of one lane closer than this are the same hit (a play measured again)

// 0.15.135: the same store keeps the bass notes ([[t, end, midi], ...], <userData>/bass-notes): opts.bass
const DRUM = { ok: (h) => [0, 1, 2].includes(h[1]), lane: (h) => h[1], keep: (h) => [Math.round(h[0] * 1000) / 1000, h[1]] }
// 0.15.139: guitar and keys chords ([[t, end, root 0-11, minor 0/1], ...], <userData>/guitar-chords, keys-chords): opts.chords
// 0.15.162: a 5th field, the chord's quality as the engine's chord reader names it (BTC: 'maj', 'min7', 'sus4', ...)
const QUALITY = /^[a-z0-9]{1,6}$/
const CHORD = { ok: (h) => Number.isFinite(h[1]) && h[1] > h[0] && Number.isInteger(h[2]) && h[2] >= 0 && h[2] <= 11 && (h[3] === 0 || h[3] === 1 || h[3] === 2) && (h[4] === undefined || (typeof h[4] === 'string' && QUALITY.test(h[4]))), lane: (h) => h[2] * 3 + h[3], keep: (h) => [Math.round(h[0] * 1000) / 1000, Math.round(h[1] * 1000) / 1000, h[2], h[3]].concat(typeof h[4] === 'string' ? [h[4]] : []) }
// 0.15.162: the song's beats ([[t, down], ...], down 1 on a bar's first beat; engine 'beats'), <userData>/beats: opts.beats
const BEAT = { ok: (h) => h[1] === 0 || h[1] === 1, lane: () => 0, keep: (h) => [Math.round(h[0] * 1000) / 1000, h[1]] }
// lead guitar / keys melody notes ([[t, end, midi], ...]): opts.lead
const LEAD = { ok: (h) => Number.isFinite(h[1]) && h[1] > h[0] && Number.isInteger(h[2]) && h[2] >= 36 && h[2] <= 100, lane: (h) => h[2], keep: (h) => [Math.round(h[0] * 1000) / 1000, Math.round(h[1] * 1000) / 1000, h[2]] }
const BASS = { ok: (h) => Number.isFinite(h[1]) && h[1] > h[0] && Number.isInteger(h[2]) && h[2] >= 12 && h[2] <= 72, lane: (h) => h[2], keep: (h) => [Math.round(h[0] * 1000) / 1000, Math.round(h[1] * 1000) / 1000, h[2]] }

// 0.15.142: the instruments in each band part ([[t, end, part 0-2, family 0-7, name, p], ...], engine 0.2.38 windows on a
// 2 s grid: one per part per start), <userData>/band-instruments: opts.instruments
const INSTR = { ok: (h) => Number.isFinite(h[1]) && h[1] > h[0] && [0, 1, 2].includes(h[2]) && Number.isInteger(h[3]) && h[3] >= 0 && h[3] <= 7 && Number.isInteger(h[4]) && Number.isFinite(h[5]), lane: (h) => h[2], keep: (h) => [Math.round(h[0] * 1000) / 1000, Math.round(h[1] * 1000) / 1000, h[2], h[3], h[4], Math.round(h[5] * 100) / 100] }

// 0.15.145: the band pass's notes ([[t, end, midi, label], ...], label MuScriptor's instrument name), <userData>/band-notes:
// opts.band. One note per instrument and pitch at a time (a chord's notes are separate)
const BAND = { ok: (h) => Number.isFinite(h[1]) && h[1] > h[0] && Number.isInteger(h[2]) && h[2] >= 0 && h[2] <= 127 && typeof h[3] === 'string' && /^[a-z_]{2,40}$/.test(h[3]), lane: (h) => h[3] + ':' + h[2], keep: (h) => [Math.round(h[0] * 1000) / 1000, Math.round(h[1] * 1000) / 1000, h[2], h[3]] }

function createDrumStore(dir, opts = {}) {
  const kind = opts.beats ? BEAT : opts.band ? BAND : opts.instruments ? INSTR : opts.lead ? LEAD : opts.bass ? BASS : opts.chords ? CHORD : DRUM
  // cache: OK — key=song key; invalidated=never (hits only grow); bound=the songs played this session, one array each
  const mem = new Map()
  const file = (key) => path.join(dir, crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 20) + '.json')
  // lifetime: OK — one pending write per song at most, 5 s after its last hits; released when written
  // cache: OK — key=song key; invalidated=when its write runs; bound=the songs with a write pending (5 s each)
  const timers = new Map()

  function get(key) {
    if (!key) return []
    if (mem.has(key)) return mem.get(key)
    let hits = []
    try {
      const got = JSON.parse(fs.readFileSync(file(key), 'utf8'))
      // loop: NOT-WORTH — one song's hits (≤ a few thousand), once per song
      if (Array.isArray(got)) hits = got.filter((h) => Array.isArray(h) && Number.isFinite(h[0]) && kind.ok(h))
    } catch (e) { /* error: NOT-WORTH — no file yet (a song never heard by look-ahead): no lanes */ }
    mem.set(key, hits)
    return hits
  }

  /** Merge new hits into the song's; -> the hits that were new. */
  function add(key, hits) {
    if (!key || !Array.isArray(hits) || !hits.length) return []
    const have = get(key)
    const fresh = []
    // loop: NOT-WORTH — one hop's hits (a few) against the song's, by binary search
    for (const h of hits) {
      if (!Array.isArray(h) || !Number.isFinite(h[0]) || !kind.ok(h)) continue
      let lo = 0, hi = have.length
      while (lo < hi) { const mid = (lo + hi) >> 1; if (have[mid][0] < h[0] - SAME_S) lo = mid + 1; else hi = mid }
      let dup = false
      // loop: NOT-WORTH — the hits within SAME_S (one or two)
      for (let i = lo; i < have.length && have[i][0] <= h[0] + SAME_S; i++) if (kind.lane(have[i]) === kind.lane(h)) { dup = true; break }
      if (dup) continue
      // its sorted place: past every hit at or before it
      let at = lo
      // loop: NOT-WORTH — the hits within SAME_S before it (one or two)
      while (at < have.length && have[at][0] <= h[0]) at++
      have.splice(at, 0, kind.keep(h))
      fresh.push(have[at])
    }
    if (fresh.length) save(key)
    return fresh
  }

  function save(key) {
    if (timers.has(key)) return
    // lifetime: OK — one 5 s one-shot per song at most (timers), removed when it runs
    timers.set(key, setTimeout(() => {
      timers.delete(key)
      try {
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(file(key), JSON.stringify(mem.get(key) || []))
        trim()
      } catch (e) { console.error('drum hits: not saved:', e.message) }   // error: LOGGED-OK — the lanes still show this play; the next play hears them again
    }, 5000))
  }

  function trim() {
    let names
    // loop: NOT-WORTH — the folder's file names (≤ MAX_SONGS + a few), once per saved song
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')) } catch (e) { return }   // error: NOT-WORTH — no folder: nothing to trim
    if (names.length <= MAX_SONGS) return
    // loop: NOT-WORTH — the folder's files (≤ MAX_SONGS + a few), once per saved song
    const byAge = names.map((n) => { const p = path.join(dir, n); return { p, t: fs.statSync(p).mtimeMs } }).sort((a, b) => a.t - b.t)
    // loop: NOT-WORTH — the few files over the cap
    for (const f of byAge.slice(0, names.length - MAX_SONGS)) { try { fs.unlinkSync(f.p) } catch (e) { /* error: NOT-WORTH — gone already */ } }
  }

  // 0.15.138 (Marcy 2026-12-19: every song, every play, the whole band): a song whose look-ahead stream ran to its end
  // has its whole drum line; until then it plays with look-ahead (lookahead.js learnState 'band'). A marker file beside
  // its hits (<hash>.full), so a song with no drums at all (a cappella) is complete with no hits
  const marker = (key) => file(key).replace(/\.json$/, '.full')
  function isFull(key) {
    if (!key) return false
    try { return fs.existsSync(marker(key)) } catch (e) { return false }   // error: NOT-WORTH — unreadable: not complete (heard again)
  }
  function markFull(key) {
    if (!key) return
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(marker(key), '') } catch (e) { console.error('drum hits: complete mark not saved:', e.message) }   // error: LOGGED-OK — the song is heard again next play
  }

  return { get, add, isFull, markFull }
}

module.exports = { createDrumStore, MAX_SONGS }
