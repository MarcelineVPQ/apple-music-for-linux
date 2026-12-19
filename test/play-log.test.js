'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const P = require('../play-log')
const { createSongClock } = require('../song-clock')
const { createSongReport } = require('../song-report')

// a recorded play, made the way main makes one: the wrapped clock and report, a fake wall clock
function record(play, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-log-'))
  let wall = 1760000000000
  const timers = []
  const logLines = []
  const log = P.createPlayLog({ dir, now: () => wall, version: '0.15.76-dev.1', keep: opts.keep, keepFailed: opts.keepFailed })
  const clock = log.wrapClock(createSongClock({ now: () => wall, epochNow: () => wall, log: () => {} }))
  const report = log.wrapReport(createSongReport({
    log: (m) => { logLines.push(m); if (m.startsWith('song report "')) log.written(m) },
    clock: () => clock.corrections(), setTimeout: (f) => { timers.push(f); return timers.length }, clearTimeout: () => {}
  }))
  play({ clock, report, log, at: (ms) => { wall = ms }, get wall() { return wall }, set wall(v) { wall = v } })
  // loop: NOT-WORTH — a test's timers
  while (timers.length) timers.shift()()
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.json'))
  return { dir, files, logLines, doc: files.length ? JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), 'utf8')) : null }
}
const LINES = [10, 20, 30, 40].map((t) => ({ t, words: [{ text: 'hold', t, end: t + 1 }, { text: 'on', t: t + 1, end: t + 2 }] }))
const EXPR = { words: [0, 1, 2, 3].map((l) => ({ l, w: 0, i0: 1, i1: 2, x: 'o', t: LINES[l].t + 0.1, e: LINES[l].t + 1.2 })), voc: [] }

// one song played for `secs`, pushes every 500 ms; tell(k): what Apple's player says at push k
function song(env, { key = 'k', secs = 50, tell = (k) => k * 0.5, info = null, arrive = [], expr = null, helper = null }) {
  env.report.begin({ key, id: 'T|A', title: 'Hold On (Live)', version: '0.15.76-dev.1', engine: '0.2.8', kind: 'first play', starts: LINES.map((l) => l.t) })
  env.log.sent('lyrics-data', { key, lines: LINES })
  const t0 = env.wall
  // loop: NOT-WORTH — a test's pushes
  for (let k = 0; k <= secs * 2; k++) {
    env.wall = t0 + k * 500
    env.clock.setSong(key, 300)
    env.clock.push(tell(k), true, key, env.wall, info ? info(k) : undefined)
    env.report.heard(key, env.clock.time())
    // loop: NOT-WORTH — a test's arrivals
    for (const a of arrive) if (a.k === k) env.report.arrived(key, a.kind, a.lines, env.clock.time())
    if (expr && expr.k === k) env.log.sent('lyrics-expr', { key, expr: EXPR, final: false })
    if (helper && helper.k === k) env.report.helper(helper.kind)
  }
  env.report.drawn({ key, rows: [{ i: 0, n: 1, x: { m: 1, d: 1, s: {} } }] })
  env.report.end()
}

test('a recorded play replays to the same song report on the same build', () => {
  const r = record((env) => song(env, { arrive: [{ k: 10, kind: 'notes', lines: [0, 1] }, { k: 50, kind: 'notes', lines: [2, 3] }], expr: { k: 4 } }))
  assert.equal(r.files.length, 1)
  assert.equal(r.doc.format, P.FORMAT)
  assert.ok(!('audio' in r.doc), 'no audio in a play log')
  const back = P.replay(r.doc)
  assert.equal(back.report, r.doc.report)
  assert.match(back.report, /notes ready before sung 100 % \(median lead 10\.0 s, worst 5\.0 s\)/)
  assert.deepEqual(back.view, { measured: 4, drawable: 4, lines: 4 }, 'the view model: every line had its expression before it lit')
  fs.rmSync(r.dir, { recursive: true, force: true })
})

// 2026-10-19 (fixed in 0.15.72): look-ahead's heard time from whole-second player times (the player's time minus the
// delay is no longer an integer, but is still only good to the second): the words jumped ~0.5 s back and forth
test('regression: whole-second times behind a 2.5 s look-ahead delay make no corrections', () => {
  const r = record((env) => song(env, { tell: (k) => Math.floor(k * 0.5 + 3) - 2.5, info: () => ({ coarse: true }), secs: 60 }))
  const back = P.replay(r.doc)
  assert.match(back.report, /clock: (no corrections|1 correction )/, back.report)
  fs.rmSync(r.dir, { recursive: true, force: true })
})

// 2026-10-19 (fixed in 0.15.72): a stalled player saying "playing" (buffering): the lit words ran ahead and back
test('regression: a 3 s stall while "playing" is no seek or stall snap storm', () => {
  const r = record((env) => song(env, { tell: (k) => (k >= 40 && k < 46 ? 20 : k < 46 ? k * 0.5 : (k - 6) * 0.5) }))
  const back = P.replay(r.doc)
  const m = back.report.match(/clock: (\d+) corrections?/)
  assert.ok(!m || Number(m[1]) <= 3, back.report)
  fs.rmSync(r.dir, { recursive: true, force: true })
})

test('a failed play is kept apart (-failed) and its helper failure is in the replayed report', () => {
  const r = record((env) => song(env, { helper: { k: 20, kind: 'stream' } }))
  assert.match(r.files[0], /-failed\.json$/)
  assert.match(P.replay(r.doc).report, /helper: 1 stream failed/)
  fs.rmSync(r.dir, { recursive: true, force: true })
})

test('bounded: the newest plays and the newest failed plays are kept, each up to its limit', () => {
  const r = record((env) => {
    // loop: NOT-WORTH — a test's plays
    for (let i = 0; i < 5; i++) { env.wall += 3600e3; song(env, { key: 'k' + i, secs: 2, helper: i % 2 ? { k: 1, kind: 'timeout' } : null }) }
  }, { keep: 2, keepFailed: 1 })
  assert.equal(r.files.length, 3)
  assert.equal(r.files.filter((n) => n.endsWith('-failed.json')).length, 1)
  fs.rmSync(r.dir, { recursive: true, force: true })
})

test('replay refuses what is not a play log; the tool prints both reports', () => {
  assert.throws(() => P.replay({ format: 99 }), /not a play log/)
  const r = record((env) => song(env, { secs: 5 }))
  const out = require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'replay.js'), path.join(r.dir, r.files[0])], { encoding: 'utf8' })
  assert.match(out, /^recorded \(Sonata 0\.15\.76-dev\.1\):\nsong report "Hold On \(Live\)"/)
  assert.match(out, /replayed \(this checkout\):\nsong report "Hold On \(Live\)"/)
  fs.rmSync(r.dir, { recursive: true, force: true })
})

test('main records plays only on Development builds, through the wrapped clock, report and lyrics sends', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
  assert.match(main, /on: \(\) => require\('\.\/update-feed'\)\.isDevVersion\(app\.getVersion\(\)\)/)
  assert.match(main, /const songClock = playLog\.wrapClock\(/)
  assert.match(main, /const songReport = playLog\.wrapReport\(/)
  assert.match(main, /playLog\.sent\(channel, args\[0\]\)/)
})

test('a play starts with the lyrics main sent just before its report began (0.15.99)', () => {
  const r = record((env) => {
    env.log.sent('lyrics-data', { key: 'k', lines: LINES })   // before begin, as main sends them
    song(env, { key: 'k', secs: 5 })
  })
  const data = r.doc.ev.filter((e) => e[1] === 'l.data')
  assert.ok(data.length >= 1)
  assert.equal(r.doc.ev.findIndex((e) => e[1] === 'l.data'), 0)
})
