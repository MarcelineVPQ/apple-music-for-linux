// The highlight's direction check (0.15.96). Marcy 2026-10-28, top priority: at a line's start the first words light
// back and forth before they are sung, every song. While a line stays lit and the song plays on, its words only
// ever light forward; a move back is reported with what moved it, so one play names the cause instead of guessing:
// 'clock' (the shown time went back) or the last change of that line's word times ('stream' look-ahead commits,
// 'align', 'refine', 'relearn', 'held' a timing kept while lit and taken after). The fix's test asserts none.
// Electron-free (tests: test/highlight-trace.test.js).
'use strict'

/** wentBack(before, after): `after` ({ k, now }, lyrics-view wordState) lights fewer words or an earlier word than `before` */
function wentBack(before, after) {
  if (!before || !after) return false
  return after.k < before.k || (before.now >= 0 && after.now >= 0 && after.now < before.now)
}

/**
 * backRow({ key, line, text, row, before, after, time, lastTime, change, nowMs }) -> the report row
 * change: { src, at } (performance ms) of the line's last timing change, or null.
 * cause: 'clock' when the shown time went back since the last render, else the line's last change, else 'unknown'.
 */
function backRow(o) {
  const clockBack = Number.isFinite(o.lastTime) && o.time < o.lastTime
  const row = {
    key: o.key, line: o.line, text: String(o.text || '').slice(0, 40), row: o.row || 'words',
    from: { k: o.before.k, now: o.before.now }, to: { k: o.after.k, now: o.after.now },
    at: Math.round(o.time * 1000) / 1000, cause: 'unknown', ms: null
  }
  if (clockBack) { row.cause = 'clock'; row.ms = Math.round((o.time - o.lastTime) * 1000) }
  else if (o.change && o.change.src) { row.cause = o.change.src; row.ms = Math.round(o.nowMs - o.change.at) }
  return row
}

/** One log line: 'highlight went back on line 12 "She pictures the broken glass": word 2 → 1 at 63.42 s (stream, 40 ms after it)' */
function backLine(r) {
  const why = r.cause === 'clock' ? 'clock stepped back ' + Math.abs(r.ms) + ' ms'
    : r.cause === 'unknown' ? 'cause unknown'
      : r.cause + ' retimed the line ' + r.ms + ' ms before'
  const word = (p) => (p.now >= 0 ? 'word ' + (p.now + 1) : 'none lit') + ' (' + p.k + ' reached)'
  return 'highlight went back on line ' + (r.line + 1) + (r.row === 'bg' ? ' (backing)' : '') + ' "' + r.text + '": ' +
    word(r.from) + ' → ' + word(r.to) + ' at ' + r.at.toFixed(2) + ' s (' + why + ')'
}

const PER_SONG = 30   // log lines per song at most (a broken song still names its cause in the first few); the rest counted

/** a row from the lyrics window, checked field by field (main.js 'lyrics-command' 'highlight-back'), or null */
function cleanRow(r) {
  if (!r || typeof r !== 'object') return null
  const int = (v) => Number.isInteger(v) && v >= -1 && v < 10000
  const pos = (p) => p && typeof p === 'object' && int(p.k) && int(p.now) ? { k: p.k, now: p.now } : null
  const from = pos(r.from)
  const to = pos(r.to)
  if (typeof r.key !== 'string' || !int(r.line) || r.line < 0 || !from || !to || !Number.isFinite(r.at)) return null
  const causes = ['clock', 'stream', 'align', 'refine', 'relearn', 'held', 'unknown']
  return {
    key: r.key.slice(0, 300), line: r.line, text: typeof r.text === 'string' ? r.text.slice(0, 40) : '', row: r.row === 'bg' ? 'bg' : 'words',
    from, to, at: r.at, cause: causes.includes(r.cause) ? r.cause : 'unknown', ms: Number.isFinite(r.ms) ? Math.round(r.ms) : 0
  }
}

/** createBackLog(log) -> note(row): logs each move back (PER_SONG per song), then one count of the rest at the next song */
function createBackLog(log) {
  let key = null
  let n = 0   // cache: OK — key=the song of the last row; invalidated=a row for another song; bound=one counter
  return function note(raw) {
    const r = cleanRow(raw)
    if (!r) return
    if (r.key !== key) {
      if (n > PER_SONG) log('lyrics: ' + (n - PER_SONG) + ' more highlight moves back on the previous song (not logged)')
      key = r.key
      n = 0
    }
    n++
    if (n <= PER_SONG) log('lyrics: ' + backLine(r))
  }
}

module.exports = { wentBack, backRow, backLine, cleanRow, createBackLog, PER_SONG }
