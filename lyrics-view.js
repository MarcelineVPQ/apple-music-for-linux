// The lyrics engine both lyric views run: the lyrics window (lyrics.html, 'scroll' layout: every line
// in a scrolling list) and the visualizer overlay (visualizer.html, 'stage' layout: the line being sung
// big and centred, the next line under it). One copy of the model, the clock, the word timing and the
// rendering; the pages only add their own chrome and styles (shared word/dot styles: lyrics-view.css).
//
// Data path (main.js lyrics feed, the same for both windows):
//   'lyrics-data'    -> setData(data)      full line/word objects, estimated + learned timing applied
//   'lyrics-time'    -> setTime(t, playing)  2 pushes/s; the smooth clock (lyrics-timing syncClock)
//   'lyrics-refined' -> refine(msg)       Level 1 refined words for one line
//   'lyrics-aligned' -> align(msg)        Level 2 aligned words for the song's lines (precise word timing)
//   'lyrics-stream'  -> stream(msg)       look-ahead play: words committed while the song plays, a few at a time
//   'lyrics-align-state' -> alignState(t) a short state for the timing note ("Precise timing paused while you play")
//   'lyrics-expr-note' -> exprNote(n)     Expressive words' line while it can't draw yet (lyrics-expressive.js noteFor), null: none
//   'lyrics-expr'    -> express(msg)      first play: the expression measured so far ({ key, expr, final }), at line boundaries
//   data.expr (Expressive words, lyrics-expressive.js forView): only when the setting is on and the song's
//   notes carry the engine's measured expression; without it the view is exactly the plain karaoke.
// The pure helpers (prepare, refinedLine, alignedLines, timingNote, writtenBy, wordState, stageNext) are tested
// in test/lyrics-view.test.js.
//
// Karaoke: the word being sung is lit as a whole (.w.now). Apple words timed in several spans carry
// their syllables (word.syl, lyrics-sources.js): those render as .s spans inside the word and only
// the syllable being sung pops (.s.now); other words pop as a whole, as before. Words without Apple
// syllables get estimated ones (lyrics-syllables.js: hyphenation patterns for data.lang, en-US by
// default), once per line when the lyrics load or a line's timing is refined or aligned.
//
// Render path ("draw once, animate on the compositor", docs/research/gpu-render-hdr-2026-10.md): a word
// change is class writes only, never a layout. The sung word shows a stacked bold copy (.b) instead of
// changing its weight; the line's colour change is a crossfade of stacked copies (lyrics.html); the
// countdown dots are Web Animations made once per interlude (dotKeyframes); a dots row opening or
// closing slides the lines around it with a transform (FLIP), never a height animation.
const T = require('./lyrics-timing')
const C = require('./song-clock')
const S = require('./lyrics-syllables')
const HT = require('./highlight-trace')
const X = require('./lyrics-expressive')
const L = require('./lyrics-lanes')
const { createInfoTip } = require('./info-tip')
const SEC = require('./lyrics-sections')

const WORD_LEAD = 0.05    // s: words light up a touch early to cover the IPC hop
// A jump (a seek, a track change, a resume after sleep) snaps the list straight to the line: more than
// JUMP_S of song time or JUMP_LINES lines since the last render. Only continuous play scrolls smoothly
// (a long smooth scroll ran through every line, 0.15.41-dev.1).
const JUMP_S = 3
const JUMP_LINES = 2

/**
 * Lines and layout facts for a 'lyrics-data' payload (estimated word timing when asked for, estimated
 * syllables for timed words). hyphenate: the lyrics language's hyphenator (null: no syllables).
 * duet: how a song with more than one singer is drawn (lyrics-lanes.js duetPlan; duetOpts overrides its flags).
 */
function prepare(data, duetOpts) {
  const raw = (data && Array.isArray(data.lines)) ? data.lines : []
  const words = learnFrom(data && data.estimate ? T.estimateWords(raw) : raw, data && data.onset)
  const hyphenate = S.hyphenatorFor(data && data.lang)
  const split = hyphenate ? words.map((l) => S.lineWithSyllables(l, hyphenate)) : words
  const lines = split.every((l, i) => l === words[i]) ? words : split
  return { lines, hyphenate, wordTimed: T.hasWordTiming(lines), duet: L.duetPlan(lines, duetOpts), gaps: T.findInterludes(lines) }
}

/**
 * What the song's aligned/refined lines teach the estimated ones (lyrics-timing.js): plain estimated
 * lines take the song's sung pace and onset (repace), and repeats of an aligned/refined line (choruses)
 * take its timing (reuseRepeats). onset: the song's onset stored with it, used while too few lines are
 * aligned/refined (lyrics-timing repace opts.onset). Same array when nothing changes.
 */
function learnFrom(lines, onset) {
  return T.boundHolds(T.reuseRepeats(T.repace(lines, { onset: Number.isFinite(onset) ? onset : undefined })))
}

/**
 * The line after a 'lyrics-refined' message, or null when the message isn't for this song, this
 * line isn't estimated, or the words don't match (only the timing of the same words may change).
 */
function refinedLine(lines, msg, key) {
  if (!msg || msg.key !== key) return null
  const line = lines[msg.lineIndex]
  const words = msg.words
  // a repeat mapped from an aligned line keeps that (aligned beats refined)
  // once per play, estimated words only (0.15.62): never a line timed by Apple / LRC, aligned (Precise word
  // timing), streamed, or already refined (learned or earlier this play), so no word moves twice
  if (!line || !line.estimated || line.aligned || line.refined || line.streaming || line.repeat === 'aligned' || !Array.isArray(words) || !line.words ||
      words.length !== line.words.length || words.some((w, i) => !w || w.text !== line.words[i].text)) return null
  const out = Object.assign({}, line, { words: words.map((w) => T.copyWord(w)), refined: true })
  delete out.repeat
  delete out.repeatOf
  return out
}

/**
 * The lines after a 'lyrics-aligned' message ({ key, lines: { index: { text, words } } }), or null
 * when the message isn't for this song or changes nothing. A line takes the aligned words only when
 * it isn't aligned yet and its text and words match (only the timing of the same words may change).
 * Returns { lines, changed: [index] }.
 */
function alignedLines(lines, msg, key) {
  if (!msg || msg.key !== key || !msg.lines || typeof msg.lines !== 'object') return null
  const next = lines.slice()
  const changed = []
  // loop: NOT-WORTH — one pass over the message's lines (at most the song's line count) · per 'lyrics-aligned' message
  for (const [k, a] of Object.entries(msg.lines)) {
    const i = Number(k)
    const line = next[i]
    const words = a && a.words
    if (!line || line.aligned || !line.words || !Array.isArray(words) || a.text !== line.text ||
        // loop: NOT-WORTH — one line's words (~5-12) per message line, per 'lyrics-aligned' message (a few per song)
        words.length !== line.words.length || words.some((w, j) => !w || w.text !== line.words[j].text)) continue
    // loop: NOT-WORTH — one line's words (~5-12) per message line, per 'lyrics-aligned' message (a few per song)
    const out = Object.assign({}, line, { words: words.map((w) => T.copyWord(w)), aligned: true })
    delete out.estimated
    delete out.repeat
    delete out.repeatOf
    next[i] = out
    changed.push(i)
  }
  return changed.length ? { lines: next, changed } : null
}

/**
 * The lines after a 'lyrics-stream' message (look-ahead play, lookahead.js: the helper hears the song a few
 * seconds before the listener and commits words as it goes; { key, lines: { index: { text, words: [{ t,
 * end, text, index, late? }] } } }), or null when it changes nothing. A word takes its committed time where
 * its line's word at that index has the same text; a committed word never moves again (the pop is
 * sacred). The line's words still to come keep their estimate, moved to follow the last committed one; a
 * line whose words are all committed is aligned. `late`: committed after the listener reached it (shown at
 * once, without its pop). Returns { lines, changed: [index] }.
 */
function streamedLines(lines, msg, key) {
  if (!msg || msg.key !== key || !msg.lines || typeof msg.lines !== 'object') return null
  const next = lines.slice()
  const changed = []
  // loop: NOT-WORTH — the lines of one message (one or two per hop) and their words
  for (const [k, a] of Object.entries(msg.lines)) {
    const i = Number(k)
    const line = next[i]
    if (!line || line.aligned || !Array.isArray(line.words) || !a || a.text !== line.text || !Array.isArray(a.words)) continue
    const words = line.words.slice()
    let last = -1
    for (const w of a.words) {
      const j = w && Number.isInteger(w.index) ? w.index : -1
      if (j < 0 || j >= words.length || !words[j] || words[j].text !== w.text || words[j].streamed) continue
      const nw = T.copyWord(w)
      nw.streamed = true
      if (w.late) nw.late = true
      words[j] = nw
      if (j > last) last = j
    }
    if (last < 0) continue
    // the words still to come: after the last committed one, in order
    let floor = words[last].end
    // loop: NOT-WORTH — the rest of one line's words, per 'lyrics-stream' message
    for (let j = last + 1; j < words.length && !words[j].streamed; j++) {
      if (words[j].t < floor) {
        const d = floor - words[j].t
        words[j] = Object.assign({}, words[j], { t: words[j].t + d, end: words[j].end + d })
        delete words[j].syl   // its syllables are spread again on the new times (lineWithSyllables)
      }
      floor = words[j].end
    }
    const out = Object.assign({}, line, { words })
    // the words measured so far, from the line's start (look-ahead commits them in order): the ones that may light
    // while the song's words come measured (0.15.98, litWords)
    let measured = 0
    // loop: NOT-WORTH — one streamed line's words (~5-12), per 'lyrics-stream' message
    while (measured < words.length && words[measured].streamed) measured++
    out.measured = measured
    // loop: HOT-PATH-OK — one streamed line's words (~5-12), per 'lyrics-stream' message (look-ahead hops)
    if (words.every((w) => w.streamed)) { out.aligned = true; delete out.estimated; delete out.repeat; delete out.repeatOf; delete out.streaming } else out.streaming = true
    next[i] = out
    changed.push(i)
  }
  return changed.length ? { lines: next, changed } : null
}

/**
 * The songwriter credit at the end of the lyrics: ['A'] -> 'Written by A', ['A', 'B'] -> 'Written by A & B',
 * ['A', 'B', 'C'] -> 'Written by A, B & C'; '' when there are none (only real data is shown: main sends
 * Apple's TTML songwriters or the catalog's composerName, else nothing).
 */
function writtenBy(writers) {
  const names = (Array.isArray(writers) ? writers : []).map((w) => String(w || '').trim()).filter(Boolean)
  if (!names.length) return ''
  return 'Written by ' + (names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1])
}

/** The word timing note: aligned beats refined beats estimated; some lines left estimated says so. */
function timingNote(lines, aligned, refined, alignState) {
  const base = timingNoteBase(lines, aligned, refined)
  return alignState ? base + ' · ' + alignState : base
}
function timingNoteBase(lines, aligned, refined) {
  if (aligned) return lines.some((l) => l.estimated) ? 'Word timing aligned on this PC (some lines estimated)' : 'Word timing aligned on this PC'
  return refined ? 'Word timing estimated, refined by listening' : 'Word timing estimated'
}

// --- the lookup's state and the version note (the ⓘ rule, info-tip.js: visible text ≤ TEXT_MAX characters,
// the rest behind the ⓘ) ---

const mmss = (s) => { const v = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(v / 60) + ':' + String(v % 60).padStart(2, '0') }
const clockAt = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
// how LRCLIB failed, from the HTTP status (0: not reached)
function lrclibFailure(status) {
  if (status === 429) return { short: 'is rate-limited', long: 'answered HTTP 429: too many requests just now' }
  if (status >= 500) return { short: 'is overloaded', long: 'answered HTTP ' + status + ': busy or overloaded' }
  if (status > 0) return { short: 'is failing', long: 'answered HTTP ' + status }
  return { short: 'is unreachable', long: 'could not be reached (offline, or the site is down)' }
}

// the evidence behind an instrumental verdict (the ⓘ): only what was found, never a guess
function instrumentalInfo(ev, apple) {
  const appleWhy = apple === 'failed' ? ' Apple Music’s lyrics didn’t load this time; the next play asks again.' : ' Apple Music has no lyrics for it.'
  if (ev.by === 'lrclib') {
    return 'Marked instrumental on LRCLIB (lrclib.net), the free lyrics database, for a recording of this length' +
      (ev.duration ? ' (' + mmss(ev.duration) + ')' : '') + '.' + appleWhy
  }
  if (ev.by === 'title') return 'The title marks this recording as instrumental' + (ev.marker ? ' (“' + ev.marker + '”)' : '') + '.' + appleWhy
  return ''
}

/**
 * The empty view's text when a song has no lines: what is true about each source. data: 'lyrics-data'
 * ({ title, status, lookup: { lrclib: { status }, apple: 'none' | 'failed', appleError, none, lrclibOn,
 * retry: { tries, max, at } } }). -> { text, info }
 *   status 'lrclib'         LRCLIB failing, a retry is due (Apple has none, or Apple's failed too)
 *   status 'lrclib-failed'  LRCLIB kept failing: no more retries this play
 *   status 'apple'          Apple's lookup failed and nothing stood in, a retry is due
 *   status 'apple-failed'   Apple's lookup kept failing
 *   none                    no lyrics: on Apple Music and LRCLIB ('both'), on Apple Music with LRCLIB off ('apple')
 *   instrumental            { by: 'lrclib', duration } | { by: 'title', marker } (lyrics-sources.js): the calm
 *                           "Instrumental" state (kind 'instrumental', drawn large), its evidence behind the ⓘ
 * -> also kind: 'instrumental' for that state (lyrics.html #empty.instrumental), '' otherwise
 */
function statusText(data) {
  const d = data || {}
  if (!d.title) return { text: 'Play a song to see its lyrics', info: '' }
  const lk = d.lookup || {}
  if (lk.instrumental) return { text: 'Instrumental', info: instrumentalInfo(lk.instrumental, lk.apple), kind: 'instrumental' }
  const retry = lk.retry || null
  const next = retry && retry.at ? ' Try ' + retry.tries + ' of ' + retry.max + ' failed; the next one at ' + clockAt(retry.at) + '.' : ''
  const appleNone = lk.apple !== 'failed'
  const appleWhy = appleNone ? 'Apple Music has no lyrics for this recording.' : 'Apple Music’s lyrics lookup failed' + (lk.appleError ? ' (' + lk.appleError + ')' : '') + '.'
  if (d.status === 'lrclib' || d.status === 'lrclib-failed') {
    const f = lrclibFailure(lk.lrclib && Number(lk.lrclib.status))
    const lr = ' LRCLIB (lrclib.net), the free lyrics database Sonata asks next, ' + f.long + '.'
    if (d.status === 'lrclib-failed') {
      return { text: appleNone ? 'No Apple lyrics; LRCLIB kept failing, asks again next play' : 'Apple’s and LRCLIB’s lyrics didn’t load; next play retries',
        info: appleWhy + lr + ' Sonata tried ' + ((retry && retry.max) || '') + ' times and stopped for now; the next time this song plays it asks again.' }
    }
    return { text: (appleNone ? 'No Apple lyrics; LRCLIB ' : 'Apple’s lyrics didn’t load; LRCLIB ') + f.short + ', retrying',
      info: appleWhy + lr + next }
  }
  if (d.status === 'apple') return { text: 'Apple Music’s lyrics didn’t load, trying again…', info: appleWhy + next }
  if (d.status === 'apple-failed') return { text: 'Apple Music’s lyrics didn’t load; next play asks again', info: appleWhy + ' Sonata tried a few times and stopped for now; the next time this song plays it asks again.' }
  if (lk.none === 'both') return { text: 'No lyrics on Apple Music or LRCLIB for this song', info: 'Apple Music has no lyrics for this recording, and LRCLIB (lrclib.net) has none for it either.' }
  if (lk.none === 'apple' && !lk.lrclibOn) return { text: 'No Apple Music lyrics for this song', info: 'Apple Music has no lyrics for this recording. Sonata can also look on LRCLIB (lrclib.net), a free lyrics database: Settings → Lyrics & Studio → LRCLIB lyrics.' }
  return { text: 'No lyrics available for this song', info: '' }
}

/**
 * The note over lyrics whose line times are for another version (main.js: recording-id timingMismatch),
 * while the lines show untimed. v: { precise, reason?, lyricsEnd?, duration? }. -> { text, info }
 */
function versionNote(v) {
  if (!v) return { text: '', info: '' }
  const later = ' Sonata works out each line’s time from this recording’s audio on this PC once the song has played to its end; a line it can’t find stays un-highlighted. From the next play the lyrics follow the singing.'
  // LRCLIB's plain lyrics: the source note already says they aren't time-synced
  if (v.reason === 'untimed') return v.precise ? { text: 'No line timing: Sonata times these lyrics after this play', info: 'LRCLIB has these lyrics without line times.' + later } : { text: '', info: '' }
  if (v.reason === 'shorthand') {
    const fact = 'LRCLIB’s lyrics say ' + (v.marker ? '“' + v.marker + '”' : 'a repeat') + ' instead of the sung lines, so Sonata wrote them out (' + (v.added || 0) + ' more lines). Their times aren’t known.'
    return v.precise ? { text: 'Lyrics were shorthand, written out: timed after this play', info: fact + later }
      : { text: 'Lyrics were shorthand, written out: shown without timing', info: fact + ' With Precise word timing on (Settings → Precise timing) Sonata can time the lines from this recording’s audio on this PC.' }
  }
  const fact = v.reason === 'runs-past-end' ? 'LRCLIB’s line times run to ' + mmss(v.lyricsEnd) + ', past the end of this recording (' + mmss(v.duration) + '), so they belong to a longer version.'
    : v.reason === 'ends-early' ? 'LRCLIB’s line times end at ' + mmss(v.lyricsEnd) + ', but this recording runs ' + mmss(v.duration) + ', so they belong to a shorter version.'
      : 'LRCLIB’s line times don’t fit this recording.'
  if (v.precise) {
    return { text: 'Lyric timing is for another version: timed after this play',
      info: fact + ' Sonata leaves them out rather than highlight the wrong lines.' + later }
  }
  return { text: 'Lyric timing is for another version, so it’s hidden',
    info: fact + ' Sonata leaves them out rather than highlight the wrong lines. With Precise word timing on (Settings → Precise timing) it can time the lines from this recording’s audio on this PC.' }
}

/**
 * Karaoke position of a line's words at `time`: k words have started, `now` is the word being sung
 * (-1 for none), `syl` the syllable of that word being sung (-1 when the word has no syllables or
 * sits between two of them).
 */
function wordState(words, time, n) {
  const pos = T.wordPos(words, time, n)
  const w = pos.now >= 0 ? words[pos.now] : null
  // a held note that has sung SUSTAIN_AFTER s into its hold settles into the sustain (hold: true)
  const from = w && (w.held || w.holdFrom != null) ? (w.holdFrom != null ? w.holdFrom : w.t) : null
  return { k: pos.k, now: pos.now, syl: w && w.syl ? T.wordPos(w.syl, time).now : -1, hold: from != null && time >= from + T.SUSTAIN_AFTER }
}

/**
 * Stage layout: the line shown under the current one (-1 for none). During an interlude it's the
 * line the countdown dots lead into; otherwise the line after the one that lit up last (the first
 * line before the song's singing starts).
 */
function stageNext(lineCount, latest, interlude) {
  if (interlude) return interlude.index
  return latest + 1 < lineCount ? latest + 1 : -1
}

// Backing vocals under the words they answer (mock-up B, after 0.15.40): the backing line (x-bg) starts
// under the main-line word it comes in on. backingAnchor picks that word from the timing and the text,
// backingOffset turns it and the measured line into the backing row's side paddings (px). The view
// measures once per line when it's laid out (setData, a resize, a stage line shown, new timing), never
// per frame.
const BG_TOL = 0.05   // s: a backing line starting this close before a word starts on it
const BG_SPARE = 1    // px
const bgNorm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * Which main word the backing line starts under: { index, after } or null (no main words or backing,
 * or the backing starts before the line: it starts at the line's start, as before). An echo (the
 * backing repeats the line's words: "Took a couple months" / "(Took a couple months)") starts under the
 * word it echoes; when the text repeats in several places, the longest match closest in time wins.
 * Otherwise it starts under the main word being sung when it comes in; after: true when it comes in
 * after the line's last word ends (it starts where that word ends).
 */
function backingAnchor(words, bg) {
  if (!Array.isArray(words) || !words.length || !Array.isArray(bg) || !bg.length) return null
  const start = bg[0] && typeof bg[0].t === 'number' ? bg[0].t : null
  // loop: NOT-WORTH — one line's backing words (~2-8), once per line placed (load, resize frame, stage line shown)
  const B = bg.map((w) => bgNorm(w && w.text))
  // loop: NOT-WORTH — one line's main words (~5-12), once per line placed (load, resize frame, stage line shown)
  const M = words.map((w) => bgNorm(w && w.text))
  let best = null
  // loop: NOT-WORTH — main words x backing words (a line's, ~5-12 each), once per line laid out
  for (let j = 0; j < M.length; j++) {
    let run = 0
    while (run < B.length && j + run < M.length && B[run] && B[run] === M[j + run]) run++
    if (!run || run < Math.min(2, B.length, M.length - j)) continue
    const dt = start === null || typeof words[j].t !== 'number' ? 0 : Math.abs(words[j].t - start)
    if (!best || run > best.run || (run === best.run && dt < best.dt)) best = { index: j, run, dt }
  }
  if (best) return { index: best.index, after: false }
  if (start === null) return null
  const last = words[words.length - 1]
  const lastEnd = typeof last.end === 'number' ? last.end : last.t
  if (typeof lastEnd === 'number' && start >= lastEnd) return { index: words.length - 1, after: true }
  let at = -1
  // loop: NOT-WORTH — a line's main words, once per line laid out
  for (let i = 0; i < words.length; i++) if (typeof words[i].t === 'number' && words[i].t <= start + BG_TOL) at = i
  return at >= 0 ? { index: at, after: false } : null
}

/**
 * The backing row's paddings so its first word starts under the anchor word: { start, end } in px
 * (physical left and right). box: { align: 'left'|'right'|'center' (the row's text-align), width (the
 * line's content width), words: [{ left, right, top }] (main words, px from the line's left edge),
 * anchor (backingAnchor), lead (px from the row's start to its first word's box), bgWidth (the row's
 * width on one line), arrow (px: the ↳ that hangs before the row's first word, with its gap) }. A
 * left-aligned row always starts at least `arrow` in, so the ↳ sits inside the line's text column (under
 * the main line's start), never hanging out to its left: the same for an anchored row, one under the first
 * word, one with no anchor and a wrapped one (0.15.42). { 0, 0 } (the line's own alignment) when there's no anchor, the
 * anchor word isn't on the line's last row (a wrapped line: the backing sits under the last row), or
 * the backing doesn't fit on one row (it wraps as before). A backing row that would run past the line's
 * end moves back just enough to fit. Right-aligned rows are padded from the right (mirrored), centred
 * rows on the side that moves them.
 */
function backingOffset(box) {
  const r = (v) => Math.round(Math.max(0, v) * 2) / 2
  const arrow = box && box.align === 'left' && box.arrow > 0 ? box.arrow : 0
  const none = { start: r(arrow), end: 0 }
  if (!box || !box.anchor || !Array.isArray(box.words) || !box.words.length) return box ? none : { start: 0, end: 0 }
  const w = box.words[box.anchor.index]
  const lastRow = box.words[box.words.length - 1].top
  const free = box.width - box.bgWidth
  if (!w || !(free > BG_SPARE) || Math.abs(w.top - lastRow) > 1) return none
  // BG_SPARE: layout widths are whole pixels, so a row fitted to the line's end keeps a pixel spare (never wraps)
  const x = Math.max(arrow, Math.min(free - BG_SPARE, Math.max(0, (box.anchor.after ? w.right : w.left) - (box.lead || 0))))
  if (box.align === 'right') return { start: 0, end: r(free - x) }
  if (box.align === 'center') return { start: r(2 * x - free), end: r(free - 2 * x) }
  return { start: r(x), end: 0 }
}

// The pop's room (Marcy 2026-10-18: a long popped word ate the space after it, "amends,that's", "predic|table" (quote-ok: text on screen)
// crowding "it's"). The pop itself is unchanged (lyrics-view.css: scale, lift, timing, overshoot, the held
// note's 1.05); only where a word's growth would bring its ink closer than POP_GAP to a neighbour's does it
// change: first its transform-origin moves (the growth goes to the side with room: a row's outer edge is
// free), and only when both sides are short of room is its scale capped (--pop-max, lyrics-view.css). Short
// words and words with room keep exactly today's numbers. Measured once per layout (popRoom in the view).
const POP_GAP = 0.28       // em of the row's text: the clear gap a popped word always leaves (a space between words at rest is ~0.43em)
const POP = { word: 1.1, bgWord: 1.08, syl: 1.12, bgSyl: 1.08 }   // = lyrics-view.css's pop scales (test/pop-room.test.js)
// the syllable pop's overshoot (lyrics-view.css cubic-bezier(.3,1.6,.5,1)): it peaks at 1.111 of its growth
const SYL_OVERSHOOT = 1.111

/**
 * Where one popping element may grow: null when its pop fits as it is (today's origin and scale), else
 * { ox, max }: its new transform-origin x (0..1 of its box) and the scale it may reach (≤ its own; the
 * CSS takes min(scale, max)). p: { inkL, inkR (px: its ink at rest), boxL, boxW (px: the box its origin is
 * relative to), ox (0..1: today's origin), scale (its pop's peak scale, overshoot included), k (that peak's
 * growth over the CSS value's: SYL_OVERSHOOT or 1), prev, next (px: the neighbours' ink edges at rest; null:
 * nothing there, a row's edge or a hyphen joint, which touches as written), gap (px) }.
 */
function popFit(p) {
  const P = p.prev == null ? -Infinity : p.prev + p.gap
  const N = p.next == null ? Infinity : p.next - p.gap
  const s = p.scale
  const o0 = p.boxL + p.ox * p.boxW
  const left = (o, k) => o + k * (p.inkL - o)
  const right = (o, k) => o + k * (p.inkR - o)
  const EPS = 0.01
  if (left(o0, s) >= P - EPS && right(o0, s) <= N + EPS) return null
  const w = p.inkR - p.inkL
  // the largest scale whose ink fits between P and N (no less than 1: the word at rest is where it is)
  const sc = Math.max(1, Math.min(s, w > 0 ? (N - P) / w : s))
  if (sc <= 1 + 1e-6) return { ox: p.ox, max: 1 }
  // the origins that keep both edges inside at sc: o <= hi (left edge), o >= lo (right edge); the nearest to today's
  const hi = (sc * p.inkL - P) / (sc - 1)
  const lo = (sc * p.inkR - N) / (sc - 1)
  const o = Math.min(hi, Math.max(lo, o0))
  const ox = Math.round((o - p.boxL) / p.boxW * 1000) / 1000
  const max = sc >= s ? null : Math.floor((1 + (sc - 1) / (p.k || 1)) * 1000) / 1000
  return { ox, max }
}

const BREATHE = 2.6       // rad/s: the countdown row's gentle breathe, 1 + 0.06 sin(2.6 t), t = song time
const DOT_STEP = Math.PI / BREATHE / 4   // s between breathe keyframes (8 per breath; linear in between)

/**
 * The countdown dots of an interlude as Web Animation keyframes (compositor-only: opacity and
 * transform), the same values the old per-frame code wrote (interludeProgress): each dot fills from
 * 0.25 opacity / scale 0.8 to 1 / 1 in turn, and the row breathes with the song time and fades and
 * shrinks out over the last 0.6 s. Time runs from g.start to the interlude's end (duration, s);
 * an animation's currentTime is (song time - g.start) in ms.
 * still (prefers-reduced-motion): the dots only fill (opacity) and the row only fades out, no scale.
 * -> { duration, dots: [keyframes] x3, row: keyframes }
 */
function dotKeyframes(g, still) {
  const end = g.end - T.LINE_LEAD
  const duration = Math.max(0.001, end - g.start)
  const at = (t) => Math.min(1, Math.max(0, (t - g.start) / duration))
  const dot = (fill) => ({ opacity: +(0.25 + 0.75 * fill).toFixed(4), transform: 'scale(' + (still ? 1 : 0.8 + 0.2 * fill).toFixed(4) + ')' })
  const span = Math.max(0.001, end - g.start - 0.6)
  // loop: NOT-WORTH — 3 dots x 4 keyframes, once per interlude shown (g.anims made once)
  const dots = [0, 1, 2].map((d) => [
    Object.assign({ offset: 0 }, dot(0)),
    Object.assign({ offset: at(g.start + span * d / 3) }, dot(0)),
    Object.assign({ offset: at(g.start + span * (d + 1) / 3) }, dot(1)),
    Object.assign({ offset: 1 }, dot(1))
  ])
  // the row: sampled breathe x exit (exact at the samples, linear between), plus the exit's corners
  const times = new Set([g.start, end, Math.max(g.start, end - 0.6)])
  // loop: NOT-WORTH — one keyframe per 1/8 breath (~0.3 s) across the interlude, once per interlude shown
  for (let t = Math.ceil(g.start / DOT_STEP) * DOT_STEP; t < end; t += DOT_STEP) times.add(t)
  const row = [...times].sort((a, b) => a - b).map((t) => {
    const exit = T.interludeProgress(g, t).exit
    const breathe = 1 + 0.06 * Math.sin(t * BREATHE)
    return { offset: at(t), opacity: +exit.toFixed(4), transform: 'scale(' + (still ? 1 : breathe * exit).toFixed(4) + ')' }
  })
  return { duration, dots, row }
}

/**
 * FLIP: how far each element must start from (translateY, px) so a layout change looks like a slide:
 * before/after are { top, height } per element; dots rows use their centre (they grow from their top).
 * Elements that didn't move (|dy| < 0.5 px) are left out. -> [{ i, dy }]
 */
function slideFrom(before, after, centre) {
  const out = []
  // loop: NOT-WORTH — the shown elements around a countdown (at most the window's lines), per dots open/close
  for (let i = 0; i < before.length; i++) {
    if (!before[i] || !after[i]) continue
    const pos = (r) => r.top + (centre && centre[i] ? r.height / 2 : 0)
    const dy = pos(before[i]) - pos(after[i])
    if (Math.abs(dy) >= 0.5) out.push({ i, dy: Math.round(dy * 10) / 10 })
  }
  return out
}

/**
 * createLyricsView({ container, layout: 'scroll' | 'stage', onSeek(t)?, onFrame(time)?,
 *   emptyText(data)? -> string|null, notes: bool, credits: bool, anchor?: number | () => number,
 *   room?: () => px, onRoom?(el | null) })
 *   -> { setData, recenter, setTime, refine, align, time, playing }
 * room (scroll layout; the Studio's sheet notes "Over the sung line", sheet-notes-ui.js): the sung line
 * (or the countdown that stands for it) opens that many px of room above itself (.room, a transparent
 * top border: no line's text moves into it); the lines around slide to their new places on the
 * compositor (FLIP, as the countdown does), and onRoom(el) tells the page where the room is now.
 */
function createLyricsView(opts) {
  const container = opts.container
  const doc = container.ownerDocument
  // Vertical only: scrollIntoView and a focus() that scrolls also scroll sideways (inline 'nearest') when
  // a line is wider than the list (a popped word at the edge), which pushed every line's start past
  // the card's left edge (0.15.39-dev.1). So the list scrolls by its scrollTop alone, always back at left 0.
  function scrollToLine(el, block, snap) {
    const box = container.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    let top = container.scrollTop + r.top - box.top
    if (block === 'center') top -= box.height * anchor() - r.height / 2
    else if (r.top >= box.top && r.bottom <= box.bottom) top = container.scrollTop   // 'nearest': already in view
    else if (r.bottom > box.bottom) top -= box.height - r.height
    container.scrollTo({ top: Math.max(0, top), left: 0, behavior: snap ? 'instant' : still() ? 'auto' : 'smooth' })   // 'instant': lyrics.html's list has scroll-behavior: smooth, which 'auto' follows
  }
  const stage = opts.layout === 'stage'
  // scroll: where the sung line is held, as a fraction of the list's height from its top (the lyrics
  // window: the middle; its stage form, lyrics.html body.stage: a third of the way down). A number or a
  // function read at each scroll, so the page can change it with its layout.
  const anchor = () => { const a = typeof opts.anchor === 'function' ? opts.anchor() : opts.anchor; return Number.isFinite(a) ? a : 0.5 }
  // cache: OK — key=line index; invalidated=replaced on setData/refine/align/stream; bound=the song's lines (≤ ~150)
  let lines = []
  // cache: OK — key=line index; invalidated=reset in setData (new song or layout); bound=the song's lines
  let lineEls = []          // per line: { el, side, words: [span], bg: [span], pos, bgPos, bgKey }; a word span
                            // with syllables has span.syl = [syllable span]; bgKey: the layout the backing
                            // row was placed for (placeBacking), null when it needs placing
  // cache: OK — key=countdown order; invalidated=reset in setData; bound=the song's interludes (a few)
  let interludes = []       // [{ index, start, end, el, dots: [i], row, anims }]
  let wordTimed = false
  let live = new Set()      // lines currently .active
  // cache: OK — key=line index of the song on screen; invalidated=setData (a new song or layout) and each line's end (render); bound=the lines lit at once (1–3)
  let held = new Map()      // new timing for a line that was lit when it came (0.15.59): taken at the line's end, never mid-line
  let shownInterlude = -1
  let shownNext = -1        // stage: line currently .next
  let scrollTarget = null
  let roomEl = null         // the element holding the room above itself (opts.room), or null
  let roomPx = 0
  let clock = null
  let masterEpoch = -1      // the song clock's discontinuity count (song-clock.js) this view last took
  let seekHold = null       // after a click-seek here: { epoch, until } (master pushes from before it are dropped)
  let waiting = null        // a new song's lyrics wait for its first time sample (lyrics-timing trackGate); null: the clock is the song's
  let shownTime = null      // the song time and the latest line of the last render (a jump snaps, see JUMP_S)
  let shownLatest = -1
  let raf = 0
  let wake = 0
  let genreClass = ''      // the view's genre-* class (genre-look.js), '' when none
  let songOnset            // the song's onset stored with it ('lyrics-data' onset, s; undefined: none)
  // who sings each line, heard on the look-ahead stream (0.15.103, singer recognition; main 'lyrics-singers'): for a
  // song whose lyrics mark one singer. Kept across re-layouts of the same song, dropped with it.
  let heard = null          // cache: OK — key=songKey; invalidated=a new song (setData) or Apple's own duet marks; bound=the song's lines
  let measuredSong = false  // this song's words come measured (look-ahead), litWords; set by setData and 'lyrics-measured'
  let songKey = ''          // the recording (main's key; title|artist without one), matches 'lyrics-refined'/'-aligned' to the song on screen
  let hyphenate = null      // the song's hyphenator, for syllables of refined/aligned words
  let refined = false       // learned or live-refined word timing in use
  let aligned = false       // word timing aligned to the vocals on this PC (precise word timing)
  let alignState = ''       // e.g. "Precise timing paused while you play" (gaming guard, main.js)
  let xnote = null          // Expressive words' line: { text, info, action } (main.js expressiveNote), null: none
  let xnoteEl = null
  let notesEl = null
  let notes = []
  let xdoc = null           // Expressive words: the song's measured expression (data.expr), null: the plain karaoke
  let ghostLayer = null     // the ghost vocalise layer behind the lines (only with xdoc and a ghosting word)
  let xvoc = []             // wordless vocalise the lyrics leave out, ghosted as "ooo" (its own sub-setting; lyrics-expressive.js vocaliseExpressions)
  let xlive = []            // the expressions playing: [{ kind: 'stretch' | 'ghost', it, line, t0, t1, anims, el? }]
  let xpend = null          // first play: { expr, final } waiting for a line boundary (express)
  let xvocStale = false     // a new expression came while a vocalise ghost played: xvoc is refreshed when it ends (QC 2026-10 #8)
  // loop: NOT-WORTH — a line's measured words (0-3), per line laid out or per applyExpr pass (line boundaries)
  const xKey = (xl) => (xl.length ? JSON.stringify(xl.map((x) => [x.i, x.m])) : '')   // a line's expression, compared on a swap
  let roving = null         // scroll: the line the keyboard enters the list on (tabindex 0), see setRoving
  // prefers-reduced-motion: no pop, bounce, slide or smooth scroll (lyrics-view.css has the CSS half);
  // read when used, so a change of the desktop setting applies from the next word
  const motion = doc.defaultView.matchMedia ? doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)') : null
  const still = () => !!motion && motion.matches
  // the keyboard in the lyrics window's list: the timed lines are buttons (Enter/Space plays from that
  // line, like a click), one Tab stop for the list (roving tabindex), Up/Down/Home/End move between lines
  const keys = !stage && !!opts.onSeek

  // a word: its regular text (.r) and, stacked on it, the bold copy the sung word shows (.b): the
  // switch is a visibility change, so a word change never lays the line out (lyrics-view.css). With
  // syllables, the bold copy holds them side by side (no spaces) in one row; only it pops them.
  // text: the line's text, so the pieces of a hyphen run ("Hey-", "hey-", "ay") are written together
  function wordSpans(parent, words, text, xs) {
    // cache: NOT-WORTH — key=word index; invalidated=new array per line laid out, .fit dropped on resize; bound=its words
    const spans = []
    const glue = text != null ? T.wordGlue(text, words) : null
    // loop: NOT-WORTH — one line's words (and their syllables), once per line per track in setData
    words.forEach((w, i) => {
      const joined = !!(i && glue && glue[i])
      if (i && !joined) parent.appendChild(doc.createTextNode(' '))
      const span = doc.createElement('span')
      span.className = 'w'
      if (w.late) span.classList.add('late')   // look-ahead: committed after it was reached: lit at once, no pop
      // a hyphen piece written straight after the previous one ("Yeah-" "oh,"): the two touch as written
      // (lyrics-view.css .w.gj / .w.gn: no word gap or bold-width slack at the joint)
      if (joined) { span.classList.add('gj'); spans[i - 1].classList.add('gn') }
      span.dataset.text = w.text
      const xm = xs ? xs.get(i) : null   // Expressive words: this word's measured expression (lyrics-expressive.js matchWord)
      const r = doc.createElement('span')
      r.className = 'r'
      const b = doc.createElement('span')
      b.className = 'b'
      b.setAttribute('aria-hidden', 'true')
      if (w.syl) {
        span.classList.add('hs')
        r.textContent = w.syl.map((y) => y.text).join('')
        const row = doc.createElement('span')
        row.className = 'sr'
        // loop: NOT-WORTH — a word's syllables (a handful), once per line per track
        const lastFrom = w.text.length - (w.syl[w.syl.length - 1].text || '').length
        span.syl = w.syl.map((y, k) => {
          const s = doc.createElement('span')
          s.className = 's'
          const g = doc.createElement('span')   // the syllable's brightness layer (filter: brightness only, compositor)
          g.className = 'sg'
          // the held vowel's syllable (always the last for a stretch, lyrics-expressive.js matchWord) holds its letters
          if (xm && xm.i0 >= 0 && k === w.syl.length - 1 && xm.i0 >= lastFrom && (xm.stretch || xm.vb)) expressLetters(g, y.text, xm, lastFrom)
          else g.textContent = y.text
          s.appendChild(g)
          row.appendChild(s)
          return s
        })
        b.appendChild(row)
      } else {
        r.textContent = w.text
        if (xm && xm.i0 >= 0 && (xm.stretch || xm.vb)) expressLetters(b, w.text, xm, 0)
        else if (xm && xm.look && xm.look.run) rippleLetters(b, w.text, xm.look.run)
        else b.textContent = w.text
      }
      span.append(r, b)
      if (xm) expressWord(span, xm)
      parent.appendChild(span)
      spans.push(span)
    })
    return spans
  }

  // Expressive words: a word's measured ink (a belted word gains ink, a whispered one reads a shade lighter)
  // and, for a stretch or a vibrato, its vowel letters as their own boxes (lyrics-view.css .xv / .xe / .xc)
  function expressWord(span, xm) {
    span.xm = xm
    if (xm.ink > 0) { span.classList.add('xi'); span.style.setProperty('--xi', xm.ink.toFixed(2)) }
    if (xm.quiet) span.classList.add('xq')
    if (xm.stretch) span.classList.add('xs')
    // the emotion engine's looks (Marcy 2026-12-19, mock-up picks): grit = distressed edges, air = mist,
    // tuned = digital static; a run ripples its letters (rippleLetters). lyrics-view.css .xgrit/.xair/.xtune/.xrun
    const look = xm.look
    if (look) {
      if (look.grit) span.classList.add('xgrit')
      if (look.air) span.classList.add('xair')
      if (look.tuned) span.classList.add('xtune')
      if (look.run && span.querySelector && span.querySelector('.xrl')) span.classList.add('xrun')
      if (look.grit) roughFilter()
    }
  }
  // the looks that move, started as the word pops (Web Animations on transform and opacity only, composited):
  // a run's letters rise one per note; tuned flickers in hard steps. Still (reduced motion): neither.
  function lookMotion(span) {
    if (still()) return
    const look = span.xm.look
    if (look.run) {
      // loop: NOT-WORTH — one word's letters (≤ ~15), once when it pops
      for (const el of span.querySelectorAll('.xrl')) {
        el.animate([{ transform: 'none' }, { transform: 'translateY(-0.22em)', offset: 0.45 }, { transform: 'none' }],
          { duration: 240, delay: (parseFloat(el.dataset.at) || 0) * 1000, easing: 'ease-out' })
      }
    }
    if (look.tuned) {
      const b = span.querySelector('.b')
      if (b) b.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateX(-0.03em)', opacity: 0.82, offset: 0.3 },
        { transform: 'translateX(0.02em)', opacity: 1, offset: 0.6 }, { transform: 'none', opacity: 1 }],
        { duration: 500, iterations: Math.max(1, Math.ceil(((span.xm.ve || 0) - (span.xm.vt || 0)) * 2)), easing: 'steps(1)' })
    }
  }
  // a run (several notes on one vowel): the bold copy's letters as their own boxes, letter k rising with the
  // note it falls on (the notes' onsets after the word's start: the CSS delay, started when the word pops)
  function rippleLetters(box, text, run) {
    const letters = [...text]
    // loop: NOT-WORTH — one word's letters (≤ ~15), once per line laid out
    letters.forEach((ch, k) => {
      const s = doc.createElement('span')
      s.className = 'xrl'
      s.textContent = ch
      const note = run[Math.min(run.length - 1, Math.floor(k * run.length / letters.length))]
      s.dataset.at = note.toFixed(3)
      box.appendChild(s)
    })
  }
  // grit's distressed edges: one SVG turbulence filter in the document (lyrics-view.css .xgrit: filter url(#xrough))
  function roughFilter() {
    if (!doc.getElementById || !doc.body || doc.getElementById('xrough')) return   // the replay's stand-in DOM has neither
    const ns = 'http://www.w3.org/2000/svg'
    const svg = doc.createElementNS(ns, 'svg')
    svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true')
    svg.style.position = 'absolute'
    svg.innerHTML = '<filter id="xrough"><feTurbulence type="fractalNoise" baseFrequency="0.55" numOctaves="3" seed="3">' +
      '<animate attributeName="seed" values="1;5;9;2;7;4" dur="0.24s" repeatCount="indefinite"/></feTurbulence>' +
      '<feDisplacementMap in="SourceGraphic" scale="9"/></filter>'
    doc.body.appendChild(svg)
  }
  // into `box` (the bold copy, or its held syllable's text): the text before the vowel, each vowel letter (.xv,
  // the wave), a zero-width anchor (.xa) holding the extra letters out of the flow (.xt > .xe > .xw: born one
  // by one into the gap after the word; the wave on the inner box), and the coda (.xc, as written, riding
  // after the newest letter). The word's boxes are exactly the written word's: nothing is reserved in the
  // line and the pop's origins don't move. from: where `piece` starts in the word's text.
  function expressLetters(box, piece, xm, from) {
    const a = xm.i0 - from
    const b = xm.i1 - from
    if (a > 0) box.appendChild(doc.createTextNode(piece.slice(0, a)))
    // loop: NOT-WORTH — a held vowel's letters (1-3), once per line laid out
    for (const ch of piece.slice(a, b)) {
      const v = doc.createElement('span')
      v.className = 'xv'
      v.textContent = ch
      box.appendChild(v)
    }
    if (!xm.stretch) {
      if (b < piece.length) box.appendChild(doc.createTextNode(piece.slice(b)))
      return
    }
    const anchor = doc.createElement('span')
    anchor.className = 'xa'
    const tail = doc.createElement('span')
    tail.className = 'xt'
    // loop: NOT-WORTH — the extra letters (≤ MAX_EXTRA), once per line laid out
    for (let k = 0; k < xm.extra; k++) {
      const e = doc.createElement('span')
      e.className = 'xe'
      const inner = doc.createElement('span')
      inner.className = 'xw'
      inner.textContent = xm.rep
      e.appendChild(inner)
      tail.appendChild(e)
    }
    anchor.appendChild(tail)
    box.appendChild(anchor)
    const coda = doc.createElement('span')
    coda.className = 'xc'
    if (b < piece.length) coda.appendChild(doc.createTextNode(piece.slice(b)))
    box.appendChild(coda)
  }

  // lifetime: OK — setData replaces the container's children, so old line, word and dot elements and
  // their onclick closures are dropped per track
  function setData(data) {
    const prevKey = songKey
    const prep = prepare(data, opts.duet)
    lines = prep.lines
    hyphenate = prep.hyphenate
    songKey = data.key || ((data.title || '') + '|' + (data.artist || ''))
    songOnset = Number.isFinite(data.onset) ? data.onset : undefined
    refined = !!data.refined
    aligned = !!data.aligned
    measuredSong = data.measured === true
    alignState = typeof data.alignState === 'string' ? data.alignState : ''
    // genre-influenced text (genre-look.js): one genre-* class on the view, none when the genre is unknown
    const genre = /^[a-z]+$/.test(data.genre || '') ? 'genre-' + data.genre : ''
    if (genre !== genreClass) {
      if (genreClass) container.classList.remove(genreClass)
      if (genre) container.classList.add(genre)
      genreClass = genre
    }
    if (songKey !== prevKey) {
      // a new song: its lyrics wait for its own time, never drawn with the previous song's clock
      waiting = T.trackGate(clock, data.duration, performance.now())
      clock = null
    }
    shownTime = null
    shownLatest = -1
    notesEl = null
    xnoteEl = null
    lineEls = []
    interludes = []
    live = new Set()
    held = new Map()
    shownInterlude = -1
    shownNext = -1
    scrollTarget = null
    if (roomEl && opts.onRoom) opts.onRoom(null)
    roomEl = null
    roving = null
    stopFrames()
    endExpressions()
    xpend = null
    xdoc = data.expr && Array.isArray(data.expr.words) && (data.expr.words.length || (Array.isArray(data.expr.voc) && data.expr.voc.length)) ? data.expr : null
    ghostLayer = null
    if (sungEl) { sungEl = null; opts.onSung(null) }   // the old song's word goes with its lines
    if (data.lang) container.lang = data.lang
    else container.removeAttribute('lang')
    if (!lines.length) {
      wordTimed = false
      // emptyText(data): a string, or { text, info } (the longer explanation behind an ⓘ)
      const got = opts.emptyText ? opts.emptyText(data) : null
      const say = got && typeof got === 'object' ? got : { text: got || '', info: '' }
      container.innerHTML = ''
      if (say.text) {
        const empty = doc.createElement('div')
        empty.id = 'empty'
        if (say.kind) empty.className = say.kind   // 'instrumental': a state of the song, drawn large (lyrics.html)
        const span = doc.createElement('span')
        span.className = 'say'
        span.textContent = say.text
        empty.appendChild(span)
        if (say.info) createInfoTip(doc, empty).set(say.info)
        container.appendChild(empty)
      }
      return
    }
    wordTimed = prep.wordTimed
    // more than one singer (lyrics-lanes.js): by default one column, the sung colour per singer (voice);
    // with lanes on, each singer's own column and a name tag at each singer change
    const duet = prep.duet
    const tags = L.tagAt(duet.who)
    const labels = duet.lanes ? L.singerLabels(duet.singers, data.singers, data.artist) : null
    container.classList.toggle('lanes', duet.lanes > 1)
    if (duet.lanes > 1) container.style.setProperty('--lanes', String(duet.lanes)); else container.style.removeProperty('--lanes')
    laneCount = duet.lanes
    lineVoice = duet.voice || []
    fitLanes()
    // a line the lyrics mark as sung together (Apple's 'group' agent, in a song with two or more singers): both
    // singers' colours as a fringe on its words (lyrics-view.css .together); an unmarked line is not one
    const together = (i) => duet.duet && duet.voice[i] === 'singer-group' && prep.lines[i] && prep.lines[i].agent === 'group'
    const laneClass = (i) => (duet.voice[i] ? ' ' + duet.voice[i] : '') + (together(i) ? ' together' : '') + (duet.lane && duet.lane[i] >= 0 && duet.lanes > 1 ? ' lane' : '')
    const setLane = (el, i) => { if (duet.lane && duet.lane[i] >= 0 && duet.lanes > 1) el.style.setProperty('--lane', String(duet.lane[i])) }
    const gaps = prep.gaps
    let g = 0
    container.innerHTML = ''
    if (xdoc) {
      container.classList.add('xp')   // its own stacking context: the ghosts go behind the lines, never behind the window
    } else if (container.classList.contains('xp')) container.classList.remove('xp')
    // lyrics timed for another version, shown untimed (main.js data.version): the note says why, over the lines
    const vnote = opts.notes ? versionNote(data.version) : null
    if (vnote && vnote.text) {
      const lead = doc.createElement('div')
      lead.id = 'lead'
      const span = doc.createElement('span')
      span.className = 'say'
      span.textContent = vnote.text
      lead.appendChild(span)
      createInfoTip(doc, lead).set(vnote.info)
      container.appendChild(lead)
    }
    // song sections (lyrics-sections.js; the lyrics window and the Studio only: opts.sections): a quiet label
    // above each section's first line, laid out once with the lines (it never moves while the song plays)
    const sectionAt = new Map()
    if (opts.sections && data.showSections && Array.isArray(data.sections)) {
      // loop: NOT-WORTH — the song's sections, once per track
      for (const s of data.sections) if (s && s.label && Number.isInteger(s.start)) sectionAt.set(s.start, SEC.labelText(s))
    }
    // loop: NOT-WORTH — the song's lines (and the countdowns before them), once per track
    lines.forEach((line, i) => {
      if (sectionAt.has(i)) {
        const sec = doc.createElement('div')
        sec.className = 'sect'   // one place for every singer: the label is the song's, not a singer's
        sec.textContent = sectionAt.get(i)
        container.appendChild(sec)
      }
      while (g < gaps.length && gaps[g].index === i) {
        const dots = doc.createElement('div')
        dots.className = 'dots plainside' + laneClass(i)
        setLane(dots, i)
        const row = doc.createElement('div')
        row.className = 'row'
        row.innerHTML = '<i></i><i></i><i></i>'
        dots.appendChild(row)
        container.appendChild(dots)
        const gap = Object.assign({ el: dots, row, dots: [...row.children] }, gaps[g++])
        interludes.push(gap)
        holdGap(gap)
      }
      const el = doc.createElement('div')
      el.className = (line.t === null ? 'line plain' : 'line') + laneClass(i)
      setLane(el, i)
      // the singer's name tag (lanes on): drawn by lyrics-view.css .line.tagged::before, read by screen readers
      if (labels && tags[i]) { el.classList.add('tagged'); el.dataset.singer = labels[duet.who[i]] }
      const ly = doc.createElement('div')   // the line's content (the FLIP slide target in the stage)
      ly.className = 'ly'
      const entry = { el, ly, side: '', words: [], bg: [], pos: null, bgPos: null, bgKey: null, main: null, x: null, shown: null, bgShown: null, changed: null }
      if (line.words && line.words.length) {
        // Expressive words: the line's measured words (none: the plain karaoke, as before)
        const xl = xdoc && line.t !== null ? X.lineExpressions(xdoc, i, line.words, line.text != null ? T.wordGlue(line.text, line.words) : null, line.text) : []
        ly.appendChild(lineMain(entry, line, xl))
      }
      else ly.textContent = line.text
      if (line.bg && line.bg.length) {
        const bg = doc.createElement('div')
        bg.className = 'bgv'
        entry.bg = wordSpans(bg, line.bg)
        ly.appendChild(bg)
      }
      el.appendChild(ly)
      if (!stage && line.t !== null) {
        // the lyrics window crossfades the line's colour (lyrics.html): two plain copies (unsung and
        // hover colours) stacked with the karaoke layer; same words and widths, no bold copies
        ly.classList.add('ly-main')
        // loop: NOT-WORTH — two copies per timed line, once per track
        for (const cls of ['ly-dim', 'ly-hov']) {
          const copy = ly.cloneNode(true)
          copy.className = 'ly ' + cls
          copy.setAttribute('aria-hidden', 'true')
          // loop: NOT-WORTH — the copy's bold layers (one per word), once per track
          for (const b of copy.querySelectorAll('.b')) b.remove()
          el.appendChild(copy)   // after the karaoke layer: its words come first in the DOM (z-index stacks them)
        }
      }
      if (line.t !== null && opts.onSeek) {
        // lifetime: OK — one click handler per line, dropped with the line on the next setData
        el.onclick = () => {
          opts.onSeek(line.t)
          waiting = null
          clock = T.seekClock(clock, line.t, performance.now())
          seekHold = { epoch: masterEpoch, until: performance.now() + 1200 }   // main's next pushes may predate the seek
          render(line.t)
          updateFrames()
        }
        if (keys) {
          el.tabIndex = -1
          el.setAttribute('role', 'button')
          el.setAttribute('aria-label', line.text || '')
        }
      }
      container.appendChild(el)
      lineEls.push(entry)
    })
    // "Written by …" after the last line (the lyrics window; the visualizer's stage has no end to show it at)
    const by = opts.credits ? writtenBy(data.writers) : ''
    if (by) {
      const credits = doc.createElement('div')
      credits.id = 'credits'
      credits.textContent = by
      container.appendChild(credits)
    }
    if (keys) setRoving(lineEls.find((e, i) => lines[i].t !== null) || null)
    // the ghost vocalise layer: first in the list, sticky at its top, as tall as the list (lyrics-view.css .xg)
    xvoc = xdoc ? X.vocaliseExpressions(xdoc, lines).map((m, k) => ({ i: -1, k, m })) : []
    xvocStale = false
    if (xvoc.length || lineEls.some((e) => e.x && e.x.some((x) => x.m.ghost))) {
      ghostLayer = doc.createElement('div')
      ghostLayer.className = 'xg'
      ghostLayer.setAttribute('aria-hidden', 'true')
      container.insertBefore(ghostLayer, container.firstChild)
    }
    placeBacking()   // the lyrics window's lines are all laid out now; the stage's when they show
    notes = []
    if (opts.notes) {
      if (data.source === 'lrclib') notes.push('Lyrics from LRCLIB' + (lines[0].t === null ? ' (not time-synced)' : '') + (data.appleFailed ? ", as Apple Music's didn't load" : ''))
      if (lines.some((l) => l.estimated || l.aligned)) notes.push(null)   // word timing note, see showNotes
      showNotes()
      showXNote()
    }
    if (heard && heard.key !== songKey) heard = null
    duetMarked = !!prep.duet.duet
    applyHeard()
    if (clock) render(T.clockTime(clock, performance.now()))
  }

  // the singer of each line, heard (msg: { key, lines: { line: voice }, names }; voice 1 the main artist, 2.. the
  // featured names, 0 not sure): the sung colour per singer (singer 2 and on: --active-2, the duet colours) and the
  // singer's name above the line wherever the voice changes. Apple's own duet marks always win (none applied then).
  let duetMarked = false
  function singers(msg) {
    if (!msg || msg.key !== songKey || !msg.lines || typeof msg.lines !== 'object') return
    if (!heard || heard.key !== songKey) heard = { key: songKey, lines: {}, names: [] }
    Object.assign(heard.lines, msg.lines)
    if (Array.isArray(msg.names)) heard.names = msg.names.map((n) => String(n).slice(0, 80))
    applyHeard()
  }
  function applyHeard() {
    if (!heard || heard.key !== songKey || duetMarked) return
    let prev = 0
    // 0.15.126 (Marcy 2026-12-19, "You Gon' Learn": the colour kept flipping on one rapper): the voice heard by ear
    // changes only when the next heard line agrees; a lone line in another voice keeps the singer of the lines around it
    const raw = lineEls.map((_, i) => Number(heard.lines[i]) || 0)
    const kept = []
    let cur = 0
    // loop: NOT-WORTH — the song's lines (tens), once per singers message or re-layout
    for (let i = 0; i < raw.length; i++) {
      const v = raw[i]
      if (v > 0 && v !== cur) {
        let j = i + 1
        while (j < raw.length && !raw[j]) j++
        if (!cur || (j < raw.length && raw[j] === v)) cur = v
      }
      kept.push(v > 0 ? cur : 0)
    }
    // loop: NOT-WORTH — the song's lines (tens), once per singers message (a few per song) or re-layout
    for (let i = 0; i < lineEls.length; i++) {
      const e = lineEls[i]
      if (!e || !e.el) continue
      const v = kept[i]
      const voice = v >= 2 && (v - 1) % 2 ? 'singer-2' : ''
      e.el.classList.toggle('singer-2', voice === 'singer-2')
      lineVoice[i] = voice
      const tag = v > 0 && v !== prev
      e.el.classList.toggle('tagged', tag)
      if (tag) e.el.dataset.singer = heard.names[v - 1] || 'Singer ' + v
      else delete e.el.dataset.singer
      if (v > 0) prev = v
    }
  }

  // a line's words (the karaoke layer's main row) with its measured expression xl (lineExpressions; [] = none)
  // 0.15.84: a held word sung past its line's own end (lineMain lengthens it to its measured vowel) keeps the line
  // lit: the countdown after the line starts when the hold ends (it started at the line's lyrics end and dimmed the
  // line mid-hold); a hold that reaches the next line leaves no countdown
  function holdGap(g) {
    const prev = lines[g.index - 1]
    if (!prev || prev.t == null) return
    g.start = Math.max(g.start, Math.min(g.end, T.lineEnd(prev, lines[g.index])))
  }
  function lineMain(entry, line, xl) {
    const main = doc.createElement('div')
    entry.x = xl.length ? xl : null
    entry.xk = xKey(xl)
    // a held word stays lit while its measured vowel is sung (up to the next word's start): the lyrics' own
    // word time (Apple's) often ends first, and the stretch, drawn in the lit word, then never showed (0.15.57)
    // loop: NOT-WORTH — the line's measured words (0-3), once per line laid out
    for (const x of xl) {
      const w = line.words[x.i]
      const next = line.words[x.i + 1]
      const until = Math.min(x.m.ve, next && next.t != null ? next.t : Infinity)
      if (!(x.m.stretch || x.m.vb) || !(until > w.end)) continue
      // loop: NOT-WORTH — a held word's syllables (a handful), once per line laid out or swapped
      const syl = Array.isArray(w.syl) && w.syl.length ? w.syl.map((y, k) => (k === w.syl.length - 1 ? Object.assign({}, y, { end: until }) : y)) : w.syl
      line.words[x.i] = Object.assign({}, w, { end: until }, syl ? { syl } : {})
    }
    // loop: NOT-WORTH — a line's measured words (0-3), once per line laid out or swapped
    entry.words = wordSpans(main, line.words, line.text, xl.length ? new Map(xl.map((x) => [x.i, x.m])) : null)
    entry.main = main
    return main
  }

  // First play (0.15.66; main.js firstPlaySection): the song's expression measured section by section while it
  // plays ('lyrics-expr' { key, expr, final }), merged so far. It is applied at once to every line not lit, and
  // to the line being sung when only words not reached yet change and none of its expressions is playing
  // (look-ahead's line notes reach a line while it is sung: 2026-10-19, "Nutshell" showed no Expressive words
  // at all). A word's boxes are the written word's (expressLetters), so nothing moves under the line (master
  // clock rule, song-clock.js); a change to a word already reached waits for the next line boundary. `final` (the whole-song pass after the
  // song, replacing the sections' results): only lines off screen are swapped, the rest at later boundaries
  // once they are off screen, so nothing visible jumps.
  // Idle cost: none (no timer or listener): one pass over the lines per boundary while something waits.
  function express(msg) {
    if (!msg || msg.key !== songKey || !lines.length || lines[0].t === null) return
    const e = msg.expr && Array.isArray(msg.expr.words) ? msg.expr : { words: [], voc: [] }
    xpend = { expr: e, final: !!msg.final }
    applyExpr()
  }
  function onScreen(e) {
    if (stage) return e.el.classList.contains('active') || e.el.classList.contains('next')
    const r = e.el.getBoundingClientRect()
    const v = container.getBoundingClientRect()
    return r.bottom > v.top && r.top < v.bottom
  }
  function applyExpr() {
    const p = xpend
    if (!p) return
    const d = p.expr.words.length || (Array.isArray(p.expr.voc) && p.expr.voc.length) ? p.expr : null
    let left = 0
    // loop: NOT-WORTH — the song's lines (tens), once per line boundary while an expression waits (a few per song)
    for (let i = 0; i < lineEls.length; i++) {
      const e = lineEls[i]
      const line = lines[i]
      if (!e || !e.main || !line || line.t === null || !line.words || !line.words.length) continue
      const xl = d ? X.lineExpressions(d, i, line.words, line.text != null ? T.wordGlue(line.text, line.words) : null, line.text) : []
      if (xKey(xl) === (e.xk || '')) continue
      if (p.final && onScreen(e)) { left++; continue }
      if (live.has(i)) {
        // the line being sung: its words sung already keep what they drew (the rest at the next line boundary),
        // the word being sung and those still to come take theirs; the word being sung grows from now (lateFrom:
        // look-ahead's line notes reach a long held word only while it is sung, 2026-10-19 "Jesus Doesn't Want Me
        // for a Sunbeam" drew nothing at all). 0.15.84: word by word, also while some of its expressions play (it
        // waited for the next line, so a hold's expression arriving while an earlier word's played came after
        // the hold: Marcy 2026-10-20, "late" in "All Along the Watchtower"): a word whose expression plays keeps
        // its element and animations; the same hold measured further (an open hold, sameHold) is extended in place
        const now = litXl(e, xl)
        if (now.wait) left++
        // loop: HOT-PATH-OK — the expressions playing (≤ ~5), per line whose expression changed
        const playing = xlive.filter((x) => x.line === i && x.it && x.it.i >= 0)
        let out = now.xl
        if (playing.length) {
          // loop: NOT-WORTH — one line's measured words (0-12) x the expressions playing (≤ ~5)
          out = out.filter((x) => !playing.some((p) => p.it.i === x.i))
          const kept = new Set()
          // loop: NOT-WORTH — the expressions playing (≤ ~5)
          for (const p of playing) {
            const raw = xl.find((x) => x.i === p.it.i)   // loop: NOT-WORTH — one line's measured words
            // each playing expression (a word's stretch and its ghost share `it`) by its own end
            if (raw && X.sameHold(p.it.m, raw.m)) { if (raw.m.ve > p.ve + 0.02 || raw.m.open !== p.open) extendExpression(p, raw.m) }
            else if (xKey(raw ? [raw] : []) !== xKey([p.it])) left++
            if (!kept.has(p.it)) { kept.add(p.it); out.push(p.it) }
          }
          out.sort((a, b) => a.i - b.i)   // loop: NOT-WORTH — one line's measured words (0-12), per line boundary while an expression waits
        }
        if (xKey(out) !== (e.xk || '')) relayLine(e, line, out, playing)
        continue
      }
      relayLine(e, line, xl)
    }
    xdoc = d
    if (xdoc) container.classList.add('xp')
    // wordless vocalise: kept while one ghosts (its expression object stays the one playing), refreshed when it ends
    // loop: NOT-WORTH — xlive (≤ ~5) and the song's vocalise (a few), once per applyExpr (line boundary while one waits)
    if (!xlive.some((x) => x.it && x.it.i === -1)) refreshVoc()
    else xvocStale = true
    // loop: NOT-WORTH — the song's lines x their measured words (0-3), once per applyExpr, only until the layer exists
    if (!ghostLayer && (xvoc.length || lineEls.some((e) => e && e.x && e.x.some((x) => x.m.ghost)))) {
      ghostLayer = doc.createElement('div')
      ghostLayer.className = 'xg'
      ghostLayer.setAttribute('aria-hidden', 'true')
      container.insertBefore(ghostLayer, container.firstChild)
    }
    if (!left) xpend = null
  }
  // the wordless vocalise spans of the expression shown (xdoc)
  function refreshVoc() {
    // loop: NOT-WORTH — the song's vocalise spans (a few), once per applyExpr or when a ghost that held them ends
    xvoc = xdoc ? X.vocaliseExpressions(xdoc, lines).map((m, k) => ({ i: -1, k, m })) : []
    xvocStale = false
  }
  // the lit line's expression for now (applyExpr): the words still to come take xl's; the word being sung, and a
  // word sung already whose measured vowel still sounds and that drew nothing (the lyrics' word time often ends
  // before the held note does), take xl's from the song time shown (lateFrom); the other words sung keep their
  // drawn one (entry.x). wait: xl differs from that: the rest at the next line boundary.
  function litXl(e, xl) {
    const cur = e.pos ? (e.pos.now >= 0 ? e.pos.now : e.pos.k) : 0
    const now = shownTime
    // loop: NOT-WORTH — one line's measured words (0-12), per changed lit line
    const drew = new Map((e.x || []).map((x) => [x.i, x]))
    const out = []
    // loop: NOT-WORTH — as above
    for (const x of xl) {
      const was = drew.get(x.i)
      drew.delete(x.i)
      const sounding = now !== null && x.m.ve != null && x.m.ve - now >= X.LATE_MIN && !(was && X.shows(was.m))
      if (x.i > cur || (x.i === cur && now === null)) out.push(x)
      else if (x.i === cur || sounding) out.push({ i: x.i, m: X.lateFrom(x.m, now) })
      else if (was) out.push(was)
    }
    // loop: NOT-WORTH — the words that lost their expression (a few): a sung one keeps it until the boundary
    for (const [i, was] of drew) if (i < cur) out.push(was)
    out.sort((a, b) => a.i - b.i)
    return { xl: out, wait: xKey(out) !== xKey(xl) }
  }
  // one line's words again with new expression (no expression of it playing; a lit line's sung words keep theirs, litXl); the sung marks stay
  // playing: the expressions of this line playing now: a stretch's word keeps its element (and so its animations)
  function relayLine(e, line, xl, playing) {
    const old = e.words
    const was = e.main
    const main = lineMain(e, line, xl)
    const at = lineEls.indexOf(e)   // loop: NOT-WORTH — the song's lines, once per swapped line
    for (const g of interludes) if (g.index === at + 1) holdGap(g)   // loop: NOT-WORTH — the song's countdowns (a few)
    // loop: NOT-WORTH — one line's words (~5-12), once per swapped line
    old.forEach((sp, k) => {
      const n = e.words[k]
      if (!n) return
      for (const c of ['sung', 'now', 'hold', 'late']) n.classList.toggle(c, sp.classList.contains(c))
      // and each syllable's (0.15.110, Marcy 2026-12-19: words popped twice): a rebuilt lit line got its sung syllable's
      // "now" back only at the next frame, so its pop played again; set on the new element it never transitions
      // loop: NOT-WORTH — one word's syllables (1-4)
      if (sp.syl && n.syl && sp.syl.length === n.syl.length) sp.syl.forEach((o, j) => { for (const c of ['sung', 'now']) n.syl[j].classList.toggle(c, o.classList.contains(c)) })
    })
    // loop: NOT-WORTH — the expressions playing (≤ ~5), once per swapped line
    for (const p of playing || []) {
      if (p.kind !== 'stretch' || !p.span) continue
      const k = p.it.i
      const n = e.words[k]
      if (n && n !== p.span) { n.replaceWith(p.span); e.words[k] = p.span }
    }
    was.replaceWith(main)
    if (!stage) {
      // the lyrics window's two plain copies (unsung and hover colours) follow the karaoke layer
      // loop: NOT-WORTH — two copies, once per swapped line
      for (const cls of ['ly-dim', 'ly-hov']) {
        const prev = e.el.querySelector(':scope > .' + cls)
        if (!prev) continue
        const copy = e.ly.cloneNode(true)
        copy.className = 'ly ' + cls
        copy.setAttribute('aria-hidden', 'true')
        // loop: NOT-WORTH — the copy's bold layers (one per word), once per swapped line
        for (const b of copy.querySelectorAll('.b')) b.remove()
        prev.replaceWith(copy)
      }
    }
    e.pos = e.bgKey = null
  }

  function showNotes() {
    const text = notes.map((n) => n === null ? timingNote(lines, aligned, refined, alignState) : n).join(' · ')
    if (!text) return
    if (!notesEl) {
      notesEl = doc.createElement('div')
      notesEl.id = 'source'
      container.appendChild(notesEl)
    }
    notesEl.textContent = text
  }

  // Expressive words' line over the lyrics: why it doesn't draw yet, its ⓘ, and its one button
  // (Install / Show: Settings → Precise timing, through opts.onExpressive); nothing while it draws.
  // Idle cost: none (a text change per state change, a few per song)
  function showXNote() {
    if (xnoteEl) { xnoteEl.remove(); xnoteEl = null }
    if (!opts.notes || !xnote || !xnote.text || !lines.length) return
    xnoteEl = doc.createElement('div')
    xnoteEl.id = 'xnote'
    const span = doc.createElement('span')
    span.className = 'say'
    span.textContent = xnote.text
    xnoteEl.appendChild(span)
    if (xnote.info) createInfoTip(doc, xnoteEl).set(xnote.info)
    if (xnote.action && opts.onExpressive) {
      const b = doc.createElement('button')
      b.type = 'button'
      b.className = 'xact'
      b.textContent = xnote.action === 'install' ? 'Install' : 'Show'
      // lifetime: OK — released with the line (replaced on each state change and with the song's layout)
      b.onclick = (e) => { e.stopPropagation(); opts.onExpressive(xnote && xnote.action) }
      xnoteEl.appendChild(b)
    }
    // over the lines (after the version note), where it is seen when the song starts: under them it was
    // only seen at the song's end (checked on the isolated copy, 2026-10-19)
    let ref = container.firstChild
    // loop: NOT-WORTH — skips at most the ghost layer and the version note, per state change
    while (ref && (ref === ghostLayer || ref.id === 'lead')) ref = ref.nextSibling
    container.insertBefore(xnoteEl, ref || null)
  }
  function setXNote(n) {
    const next = n && typeof n === 'object' && typeof n.text === 'string' && n.text ? { text: n.text, info: String(n.info || ''), action: String(n.action || '') } : null
    if (JSON.stringify(next) === JSON.stringify(xnote)) return
    xnote = next
    showXNote()
  }

  // New timing for line i (aligned, refined, streamed or learned). A line being sung keeps the timing it
  // started with until it ends (0.15.59): results that arrive late on a processor-only PC re-timed the
  // line on screen, and its lit words jumped back and forth. -> true when it was taken now
  function retime(i, line, old, src) {
    if (live.has(i)) {
      held.set(i, line)
      if (old !== undefined) lines[i] = old
      return false
    }
    held.delete(i)
    lines[i] = line
    if (lineEls[i]) { lineEls[i].pos = lineEls[i].bgKey = null; lineEls[i].changed = { src, at: performance.now() } }
    return true
  }
  // the held timings of the lines no longer lit (render, after the lit set changed), once the new timing
  // wouldn't light the line again either (it ends by now, or starts later: a seek back)
  function takeHeld(time) {
    // loop: HOT-PATH-OK — the held lines (≤ 3, usually none) per rendered frame while one is held
    for (const [i, line] of held) {
      if (live.has(i)) continue
      if (line.t != null && time >= line.t && time < T.lineEnd(line, lines[i + 1])) continue
      held.delete(i)
      lines[i] = line
      if (lineEls[i]) { lineEls[i].pos = lineEls[i].bgKey = null; lineEls[i].changed = { src: 'held', at: performance.now() } }
    }
  }

  // refine by listening (Settings, experimental): main sends a line's new word timing once the line
  // has been sung; only that line's timing changes (same words, so the spans stay)
  function refine(msg) {
    const line = refinedLine(lines, msg, songKey)
    const entry = line && lineEls[msg.lineIndex]
    if (!entry) return
    retime(msg.lineIndex, S.lineWithSyllables(line, hyphenate), undefined, 'refine')
    relearn()
    placeBacking()
    if (!refined) { refined = true; if (opts.notes) showNotes() }
    if (clock) { render(T.clockTime(clock, performance.now())); updateFrames() }
  }

  // gaming guard (main.js): the timing note says when precise timing is paused; '' clears it
  function setAlignState(text) {
    const t = typeof text === 'string' ? text : ''
    if (t === alignState) return
    alignState = t
    if (opts.notes && notes.includes(null)) showNotes()
  }

  // precise word timing (Settings, experimental): main sends the aligned words when the alignment of
  // the song on screen finishes; only those lines' timing changes (same words, so the spans stay)
  function align(msg) {
    const got = alignedLines(lines, msg, songKey)
    if (!got) return
    const old = lines
    lines = got.lines
    // loop: NOT-WORTH — the aligned lines (at most the song's line count) · per 'lyrics-aligned' message
    for (const i of got.changed) retime(i, S.lineWithSyllables(lines[i], hyphenate), old[i], 'align')
    relearn()
    placeBacking()
    aligned = true
    if (opts.notes) showNotes()
    if (clock) { render(T.clockTime(clock, performance.now())); updateFrames() }
  }

  // look-ahead play: words committed while the song plays (streamedLines); a late word is lit without its pop
  function stream(msg) {
    const got = streamedLines(lines, msg, songKey)
    if (!got) return
    lines = got.lines
    // loop: NOT-WORTH — the changed lines (one or two per message) and their word spans
    for (const i of got.changed) {
      // a streamed line's words are committed as they're heard: the line being sung takes them (a late word
      // is lit without its pop), its earlier words keep their times (look-ahead streams only forward)
      lines[i] = S.lineWithSyllables(lines[i], hyphenate)
      held.delete(i)
      const e = lineEls[i]
      if (!e) continue
      e.pos = e.bgKey = null
      e.changed = { src: 'stream', at: performance.now() }
      // loop: NOT-WORTH — one streamed line's word spans (~5-12), per 'lyrics-stream' message
      lines[i].words.forEach((w, j) => { if (e.words[j]) e.words[j].classList.toggle('late', !!w.late) })
    }
    relearn()
    placeBacking()
    if (lines.some((l) => l.aligned)) aligned = true
    if (opts.notes) showNotes()
    if (clock) { render(T.clockTime(clock, performance.now())); updateFrames() }
  }

  // a line just refined or aligned (progressive alignment sends each section as it's done): the
  // song's later estimated lines take its pace and onset, and its repeats its timing, during this play
  function relearn() {
    const next = learnFrom(lines, songOnset)
    if (next === lines) return
    // loop: NOT-WORTH — one pass over the song's lines · per 'lyrics-refined' / 'lyrics-aligned' message
    for (let i = 0; i < next.length; i++) {
      if (next[i] === lines[i]) continue
      retime(i, S.lineWithSyllables(next[i], hyphenate), lines[i], 'relearn')
    }
  }

  // Backing vocals under the words they answer (backingAnchor/backingOffset): each backing row's side
  // paddings, set as --bgv-start/--bgv-end on its line (all three stacked copies take them). One batch:
  // the lines' measuring class on (.bgm: the row on one line, unpadded), one layout read for all, the
  // class off and the paddings written. Layout positions (offsetLeft/offsetWidth), so the pop, a
  // slide or the stage's rise (transforms) don't move it. Placed once per layout a line is shown in:
  // the lyrics window's lines when the lyrics load, a stage line when it shows as current or next
  // (its sizes differ), again after a resize or new word timing (bgKey null); never per frame.
  const xOf = (n) => { let x = 0; for (; n; n = n.offsetParent) x += n.offsetLeft; return x }   // loop: NOT-WORTH — a node's few offset parents
  const alignOf = (a) => a === 'right' || a === 'end' ? 'right' : a === 'center' || a === '-webkit-center' ? 'center' : 'left'
  // the ↳'s width with its gap (lyrics-view.css .bgv::before: absolute, translateX(-100% - 0.12em)), read with the batch's layout
  function arrowOf(row) {
    const cs = doc.defaultView.getComputedStyle(row, '::before')
    const w = parseFloat(cs.width)
    return Number.isFinite(w) && cs.content !== 'none' ? w + 0.12 * (parseFloat(cs.fontSize) || 0) : 0
  }
  function placeBacking(only) {
    const todo = []
    // loop: NOT-WORTH — the song's lines (or the stage's 1-3 shown ones) · when lyrics load, after a resize or new
    // timing, and per frame on the stage, where it only compares a key until a shown line's layout changes
    for (const i of only || lineEls.keys()) {
      const e = lineEls[i]
      if (!e || !e.bg.length || !e.words.length) continue
      const key = stage ? (e.el.classList.contains('active') ? 'a' : e.el.classList.contains('next') ? 'n' : '') : 's'
      if (key && key !== e.bgKey) todo.push({ i, e, key })
    }
    if (!todo.length) return
    for (const t of todo) t.e.el.classList.add('bgm')   // loop: NOT-WORTH — the lines to place (above)
    // loop: NOT-WORTH — the lines to place, each its words (~5-12): one layout read for the batch
    const got = todo.map(({ i, e }) => {
      const main = e.main || e.words[0].parentElement
      const row = e.bg[0].parentElement
      if (!main.offsetWidth) return null   // not laid out (a hidden window): placed when it is
      const base = xOf(main)
      return backingOffset({
        align: alignOf(getComputedStyle(row).textAlign),
        width: main.clientWidth,
        words: e.words.map((s) => { const l = xOf(s) - base; return { left: l, right: l + s.offsetWidth, top: s.offsetTop } }),
        anchor: backingAnchor(lines[i].words, lines[i].bg),
        lead: xOf(e.bg[0]) - xOf(row),
        bgWidth: row.offsetWidth,
        arrow: arrowOf(row)
      })
    })
    // loop: NOT-WORTH — the lines to place (above): class off, two style writes each
    todo.forEach(({ e, key }, k) => {
      e.el.classList.remove('bgm')
      const o = got[k]
      if (!o) return
      e.bgKey = key
      if (o.start) e.el.style.setProperty('--bgv-start', o.start + 'px'); else e.el.style.removeProperty('--bgv-start')
      if (o.end) e.el.style.setProperty('--bgv-end', o.end + 'px'); else e.el.style.removeProperty('--bgv-end')
    })
  }

  // scaled words at a row's edge grow inward, so they stay inside the window padding. The row edges
  // are read once per line (one layout read when it first lights) and kept until the window resizes.
  function edgeOrigin(spans, i, side) {
    if (side === 'center') return ''
    if (!spans.origins) {
      // loop: NOT-WORTH — one line's words (~5-12), once per line per layout (cached in spans.origins)
      const tops = spans.map((s) => s.offsetTop)
      // loop: NOT-WORTH — one line's words (~5-12), once per line per layout (cached in spans.origins)
      spans.origins = tops.map((top, k) => side === 'right'
        ? (k === tops.length - 1 || tops[k + 1] !== top ? '100% 65%' : '')
        : (k === 0 || tops[k - 1] !== top ? '0% 65%' : ''))
    }
    return spans.origins[i]
  }
  // lifetime: OK — one resize listener per view; views live as long as their window (the row edges change)
  doc.defaultView.addEventListener('resize', () => {
    fitLanes()
    // loop: NOT-WORTH — the song's lines, once per resize
    for (const e of lineEls) { delete e.words.origins; delete e.bg.origins; delete e.words.fit; delete e.bg.fit; e.bgKey = null }
    // the backing rows again, once per frame of a resize (rows wrap differently)
    // lifetime: OK — at most one pending frame (bgFrame), cleared when it runs
    if (!bgFrame) bgFrame = requestAnimationFrame(() => { bgFrame = 0; placeBacking() })
  })
  let bgFrame = 0
  // lanes too narrow for a line (a narrow window, the visualizer's stage): one column, name tags kept
  // (lyrics-lanes.js collapsed); read once per song laid out and per resize, never per frame
  let laneCount = 0
  let lineVoice = []   // cache: OK — key=this song's lines; invalidated=setData; bound=the song's lines (each line's singer colour class, '' for the first)
  function fitLanes() {
    container.classList.toggle('lane-one', laneCount > 1 && (stage || L.collapsed(container.clientWidth || 0, laneCount)))
  }

  // the popping syllable of a word at a row's edge grows inward too (first syllable at the left
  // edge, last at the right edge)
  function sylOrigin(span, j, origin) {
    if (origin === '0% 65%') return j === 0 ? origin : ''
    if (origin === '100% 65%') return j === span.syl.length - 1 ? origin : ''
    return ''
  }

  // The pop's room (popFit): each word's (or, with syllables, each syllable's) origin and scale cap, from
  // the row's layout, measured once when the line first lights and kept until the layout changes (a resize,
  // recenter, new lyrics: the same lifetime as the edge origins); never per frame. -> [{ word, syl: [] }]: the
  // origins paintWords sets (today's edge origins where the pop fits). The caps are written here, once, as
  // --pop-max on the element that scales: the word, or its syllables (never both: the property inherits).
  function popRoom(spans, side) {
    if (spans.fit) return spans.fit
    const row = spans[0].parentElement
    // not laid out (a hidden window): today's origins, measured when it is
    // loop: NOT-WORTH — one line's words, per word change only while its window has no layout
    if (!row.offsetWidth) return spans.map((sp, i) => { const edge = stage ? '' : edgeOrigin(spans, i, side); return { word: edge, syl: sp.syl ? sp.syl.map((_, j) => stage ? '' : sylOrigin(sp, j, edge)) : null } })
    const bgRow = row.classList.contains('bgv')
    const gap = POP_GAP * (parseFloat(doc.defaultView.getComputedStyle(row).fontSize) || 0)
    // loop: NOT-WORTH — one line's words (~5-12), once per line per layout (cached in spans.fit)
    const tops = spans.map((sp) => sp.offsetTop)
    // an element's [left, right] in px from the row's left edge, in layout px: from its rect (sub-pixel; whole-pixel
    // offsets put the gaps 1-2 px off) unless something scales it now (a pop, a held note), then from its offsets
    const base = row.getBoundingClientRect()
    const ra = row.offsetWidth ? base.width / row.offsetWidth : 1
    const rowX = xOf(row)
    const at = (el) => {
      const r = el.getBoundingClientRect()
      const w = el.offsetWidth
      if (w && Math.abs(r.width / ra / w - 1) < 0.01) return [(r.left - base.left) / ra, (r.right - base.left) / ra]
      const l = xOf(el) - rowX
      return [l, l + w]
    }
    // the sung bold copy's ink: the word's box, except a joined piece's (.gj/.gn: its copy is centred over a
    // narrower box), read from its text's rect in the copy's own scale
    const bold = (sp) => {
      if (!sp.classList.contains('gj') && !sp.classList.contains('gn')) return at(sp)
      const b = sp.children[1]
      const [bl, br] = at(b)
      const range = doc.createRange()
      range.selectNodeContents(b)
      const t = range.getBoundingClientRect()
      const box = b.getBoundingClientRect()
      const f = box.width ? (br - bl) / box.width : 1
      return [bl + (t.left - box.left) * f, bl + (t.right - box.left) * f]
    }
    const oxOf = (origin) => origin.startsWith('0%') ? 0 : origin.startsWith('100%') ? 1 : 0.5
    const rowW = base.width / ra || row.offsetWidth
    const pct = (ox, y) => +(ox * 100).toFixed(1) + '% ' + y
    const cap = (el, f) => { if (f && f.max) el.style.setProperty('--pop-max', String(f.max)); else el.style.removeProperty('--pop-max') }
    // loop: NOT-WORTH — one line's words (~5-12) and their syllables, once per line per layout
    spans.fit = spans.map((sp, i) => {
      const edge = stage ? '' : edgeOrigin(spans, i, side)
      // the neighbours' regular text (what they show); none at a row's edge or a hyphen joint (it touches as written)
      const prev = i > 0 && tops[i - 1] === tops[i] && !sp.classList.contains('gj') ? at(spans[i - 1].children[0])[1] : null
      const next = i + 1 < spans.length && tops[i + 1] === tops[i] && !sp.classList.contains('gn') ? at(spans[i + 1].children[0])[0] : null
      // Expressive words' stretch (lyrics-expressive.js): how far the popped word's ink may grow to its right and
      // still keep the gap to the next word (or stay inside the row): the extra letters only use that (free, px)
      const limit = next != null ? next - gap : rowW
      // mid-line holds nudge the row (Marcy 2026-10-19): the words after this one on its row may slide right by
      // up to `slide` px (what's left of the row after its last word), so a held vowel can stretch in place
      const after = []
      // loop: NOT-WORTH — the rest of one row's words (~5-12), once per line per layout
      for (let k = i + 1; k < spans.length && tops[k] === tops[i]; k++) after.push(k)
      const slide = after.length ? Math.max(0, rowW - at(spans[after[after.length - 1]].children[0])[1] - 2) : 0
      // room from the left (Marcy 2026-10-19: the words already sung move off the screen to the left): when
      // the right runs out, the words already sung on this row and the held word itself slide left, by up to
      // the held word's own left edge (its free space on the left in a centred or right-aligned (duet) row,
      // then the sung words go off the row's left edge; the held word always stays in view)
      const before = []
      // loop: NOT-WORTH — the row's words up to this one (~5-12), once per line per layout
      for (let k = i; k >= 0 && tops[k] === tops[i]; k--) before.unshift(k)
      const slideL = Math.max(0, at(sp)[0] - 2)
      const freeAfter = (inkR, o, sc) => Math.max(0, limit - (o + sc * (inkR - o)))
      if (!sp.syl) {
        const [inkL, inkR] = bold(sp)
        const [boxL, boxR] = at(sp)
        const scale = bgRow ? POP.bgWord : POP.word
        const f = popFit({ inkL, inkR, boxL, boxW: boxR - boxL, ox: oxOf(edge), scale, k: 1, prev, next, gap })
        cap(sp, f)
        const o = boxL + (f ? f.ox : oxOf(edge)) * (boxR - boxL)
        return { word: f ? pct(f.ox, '65%') : edge, syl: null, free: freeAfter(inkR, o, f && f.max ? f.max : scale), scale: f && f.max ? f.max : scale, after, slide, before, slideL }
      }
      // syllables: the first and last meet the neighbours; the ones inside a word grow into their own word, as today
      const last = sp.syl.length - 1
      const out = { word: edge, free: 0, scale: 1, after, slide, before, slideL }
      out.syl = sp.syl.map((el, j) => {
        const own = stage ? '' : sylOrigin(sp, j, edge)
        const [l, r] = at(el)
        const peak = 1 + ((bgRow ? POP.bgSyl : POP.syl) - 1) * SYL_OVERSHOOT
        const f = popFit({ inkL: l, inkR: r, boxL: l, boxW: r - l, ox: oxOf(own), scale: peak, k: SYL_OVERSHOOT, prev: j === 0 ? prev : null, next: j === last ? next : null, gap })
        cap(el, f)
        if (j === last) {
          const sc = f && f.max ? 1 + (f.max - 1) * SYL_OVERSHOOT : peak
          out.free = freeAfter(r, l + (f ? f.ox : oxOf(own)) * (r - l), sc)
          out.scale = sc
        }
        return f ? pct(f.ox, own ? '65%' : '80%') : own
      })
      return out
    })
    return spans.fit
  }

  // word and syllable classes for one line's words; only touches the DOM when the position changed
  function paintWords(spans, words, time, last, side, n) {
    const pos = wordState(words, time, n)
    if (last && last.k === pos.k && last.now === pos.now && last.syl === pos.syl && last.hold === pos.hold) return last
    // loop: HOT-PATH-OK — syllables to reset · the previous word's (a handful) per word/syllable change; the whole
    // line's only when it (re)lights (last null: a seek may have left one marked)
    if (!last) {
      for (const sp of spans) if (sp.syl) for (const s of sp.syl) s.classList.remove('now')
    } else if (last.now >= 0 && spans[last.now].syl && (last.now !== pos.now || last.syl !== pos.syl)) {
      for (const s of spans[last.now].syl) s.classList.remove('now')
    }
    if (pos.now >= 0) {
      const span = spans[pos.now]
      const fit = popRoom(spans, side)[pos.now]   // once per line per layout (cached)
      if (span.syl) {
        if (pos.syl >= 0) {
          span.syl[pos.syl].classList.add('now')
          span.syl[pos.syl].style.transformOrigin = fit.syl[pos.syl]
        }
      }
      else span.style.transformOrigin = fit.word
    }
    // loop: HOT-PATH-OK — one line's words (~5-12) per word/syllable change (returns above when nothing moved)
    for (let i = 0; i < spans.length; i++) {
      spans[i].classList.toggle('sung', i < pos.k && i !== pos.now)
      const was = spans[i].classList.contains('now')
      spans[i].classList.toggle('now', i === pos.now)
      spans[i].classList.toggle('hold', i === pos.now && pos.hold)
      if (i === pos.now && !was && spans[i].xm && spans[i].xm.look) lookMotion(spans[i])
    }
    return pos
  }

  // Exact words on a look-ahead play (0.15.98; Marcy 2026-12-18: a word lights exactly when it is sung, never on a
  // guess). While this song's words come measured (main's 'lyrics-measured': look-ahead streams them a few seconds
  // ahead of the listener), a line still on its estimate lights only its measured words (streamedLines measured);
  // the estimate lit words before they were sung, then the measured times put them out again (the flicker,
  // highlight-trace.js). Its backing row, never measured, waits too. undefined: every word may light (Apple's or
  // learned timing, look-ahead off, or its stream failed: the estimate, as before).
  function litWords(line) {
    if (!measuredSong || !line.estimated || line.aligned || line.refined) return undefined
    return line.measured || 0
  }
  // main: this song's words come measured from now on, or no longer (its stream failed)
  function measured(msg) {
    if (!msg || msg.key !== songKey || measuredSong === !!msg.on) return
    measuredSong = !!msg.on
    // loop: NOT-WORTH — the lit lines (1-3), once per change of the song's stream
    for (const i of live) { const e = lineEls[i]; if (e) e.pos = e.bgPos = e.shown = e.bgShown = null }
    if (clock) { render(T.clockTime(clock, performance.now())); updateFrames() }
  }

  // the highlight's direction check (highlight-trace.js, 0.15.96): a lit line's words going back while the song plays
  // on is reported (opts.onBack) with what moved it. `shown`: what this line lit at the last render; kept through
  // retime/stream (which clear e.pos), dropped when the line relights or the view jumps (a seek). Per line per render:
  // two comparisons; a row only on a move back (none expected).
  function traceBack(i, e, row, before, pos, same, time, lastTime) {
    if (same && opts.onBack && clock && clock.playing && HT.wentBack(before, pos)) {
      opts.onBack(HT.backRow({ key: songKey, line: i, text: lines[i].text, row, before, after: pos, time, lastTime, change: e.changed, nowMs: performance.now() }))
    }
    return before && before.k === pos.k && before.now === pos.now ? before : { k: pos.k, now: pos.now }
  }

  function render(time) {
    if (!lines.length || lines[0].t === null) return
    const gi = T.interludeAt(interludes, time)
    const { latest, live: liveNow } = T.liveLines(lines, time)
    const jump = shownTime === null || Math.abs(time - shownTime) > JUMP_S || Math.abs(latest - shownLatest) > JUMP_LINES
    const lastTime = shownTime
    shownTime = time
    shownLatest = latest
    // during an interlude nobody sings: the dots take the next line's place. A `quiet` line (its place from
    // the audio not found, align-session plainTimed) is never lit: un-highlighted rather than guessed
    // loop: HOT-PATH-OK — the live lines (1-3), per render (word changes + 2/s time pushes); one small Set
    const next = new Set(gi >= 0 ? [] : liveNow.filter((i) => !lines[i].quiet))
    // loop: HOT-PATH-OK — the live lines (1-3, a few in an overlap) per rendered frame
    for (const i of live) if (!next.has(i)) { lineEls[i].el.classList.remove('active'); if (keys) lineEls[i].el.removeAttribute('aria-current'); if (opts.onLineSung) opts.onLineSung(i, sungReport(i)) }
    for (const i of next) {
      const e = lineEls[i]
      const lit = live.has(i)
      if (!lit) { e.el.classList.add('active'); e.pos = e.bgPos = null; if (keys) e.el.setAttribute('aria-current', 'true') }
      const n = litWords(lines[i])
      if (e.words.length) { e.pos = paintWords(e.words, lines[i].words, time + WORD_LEAD, e.pos, e.side, n); e.shown = traceBack(i, e, 'words', e.shown, e.pos, lit && !jump, time, lastTime) }
      if (e.bg.length) { e.bgPos = paintWords(e.bg, lines[i].bg, time + WORD_LEAD, e.bgPos, e.side, n === undefined ? undefined : 0); e.bgShown = traceBack(i, e, 'bg', e.bgShown, e.bgPos, lit && !jump, time, lastTime) }
    }
    let boundary = next.size !== live.size
    // loop: HOT-PATH-OK — the live lines (1-3) per rendered frame, a set lookup each (no allocation)
    if (!boundary) for (const i of next) if (!live.has(i)) { boundary = true; break }
    live = next
    if (held.size) takeHeld(time)
    if (xpend && boundary) applyExpr()   // first play: a section's expression, at a line boundary (express)
    if (xdoc) syncExpressions(time)
    if (opts.onSung) sungNow(gi >= 0 ? -1 : latest)
    let slides = null
    if (stage) {
      // stage: only the live lines (.active), the dots and the next line (.next) are shown
      const nx = stageNext(lines.length, latest, gi >= 0 ? interludes[gi] : null)
      if (nx !== shownNext) {
        if (shownNext >= 0) lineEls[shownNext].el.classList.remove('next')
        if (nx >= 0) lineEls[nx].el.classList.add('next')
        shownNext = nx
      }
      // a backing row is placed for the size the stage shows its line at (current or next), when it shows
      placeBacking(nx >= 0 ? [...next, nx] : next)
    }
    if (gi !== shownInterlude) {
      // the dots row opens/closes at once (no height animation: that laid out every frame); what it
      // moves slides from where it was, on the compositor (FLIP), as the height transition looked
      const around = slideTargets(gi >= 0 ? interludes[gi] : interludes[shownInterlude])
      // loop: NOT-WORTH — the elements around a countdown (≤ the window's lines), per dots open/close only
      const before = around.map((a) => rect(a.measure))
      if (shownInterlude >= 0) closeDots(interludes[shownInterlude])
      if (gi >= 0) interludes[gi].el.classList.add('on')
      shownInterlude = gi
      // loop: NOT-WORTH — the elements around a countdown (≤ the window's lines), per dots open/close only
      slides = slideFrom(before, around.map((a) => rect(a.measure)), around.map((a) => a.centre)).map((s) => ({ el: around[s.i].move, dy: s.dy }))
    }
    if (gi >= 0) syncDots(interludes[gi], time)
    if (!stage) {
      const target = gi >= 0 ? interludes[gi].el : (latest >= 0 ? lineEls[latest].el : null)
      // the sheet notes' room above the sung line: moved before the scroll, so the scroll centres the line with its room
      const px = opts.room ? Math.max(0, Math.round(opts.room() || 0)) : 0
      const want = px > 0 ? target : null
      if (want !== roomEl || (want && px !== roomPx)) { slides = (slides || []).concat(moveRoom(want, px)); scrollTarget = null }
      // the keyboard is choosing a line: the list stays where the keyboard is (a mouse click's
      // focus isn't :focus-visible, so pointer users keep the follow-along scroll); asked only when
      // the target changes (per line, not per word)
      if (target !== scrollTarget && !(keys && container.querySelector('.line:focus-visible'))) {
        scrollTarget = target
        if (target) scrollToLine(target, 'center', jump)
      }
      // Tab into the list lands on the sung line, unless the keyboard is already in it
      if (keys && latest >= 0 && !container.contains(doc.activeElement)) setRoving(lineEls[latest])
    }
    // after the scroll target is taken (it reads positions with transforms); reduced motion: no slide
    // loop: NOT-WORTH — the elements a dots row moved (at most the window's lines), per open/close
    if (slides && !still() && !jump) for (const s of slides) s.el.animate([{ transform: 'translateY(' + s.dy + 'px)' }, { transform: 'none' }], { duration: 300, easing: 'ease' })
  }

  // the song report (song-report.js, through opts.onLineSung): when a line has been sung (it goes out, or the song
  // changes while it is lit), what its Expressive words drew against what the helper measured for it; a word the
  // view could draw but didn't got its expression only after it was sung ("came after it was sung"; look-ahead's
  // line notes come while the line is sung, so a report taken when it lit saw none). Once per line, not per frame.
  // the song report: the lines still lit when the song changes have been sung too (lyrics.html, before the new song's data)
  function reportLit() {
    // loop: NOT-WORTH — the live lines (1-3), once per song
    if (opts.onLineSung) for (const i of live) if (lineEls[i] && lines[i]) opts.onLineSung(i, sungReport(i))
  }
  function sungReport(i) {
    const e = lineEls[i]
    const line = lines[i]
    const d = xpend ? xpend.expr : xdoc
    const r = X.lineExprReport(d, i, line.words, line.text != null ? T.wordGlue(line.text, line.words) : null, line.text)
    // loop: NOT-WORTH — the line's drawn words (0-3), once per line sung
    const drawn = e && e.x ? e.x.filter((x) => X.shows(x.m)).length : 0
    const late = Math.max(0, r.drawable - drawn)
    if (late) r.skip['came after it was sung'] = (r.skip['came after it was sung'] || 0) + late
    return { m: r.measured, d: Math.min(drawn, r.measured), s: r.skip }
  }

  const rect = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, height: r.height } }

  // opts.onSung(el): the element being sung changed (the latest line's word, or its syllable being sung;
  // null between words, in an interlude and at the end): the HDR glow (hdr-glow.js) follows it. One compare
  // per rendered frame, a call only on a change.
  let sungEl = null
  function sungNow(latest) {
    const e = latest >= 0 ? lineEls[latest] : null
    const p = e && e.pos
    const span = p && p.now >= 0 ? e.words[p.now] : null
    const el = span ? (span.syl && p.syl >= 0 ? span.syl[p.syl] : span) : null
    if (el === sungEl) return
    sungEl = el
    opts.onSung(el)
  }

  // the room moves to `el` (or goes): one class and one custom property, measured before and after so the
  // lines in view slide (FLIP, slideFrom) instead of jumping; -> the slides (render plays them)
  function moveRoom(el, px) {
    const around = still() ? [] : slideTargets(null)
    // loop: NOT-WORTH — the lines in view, per room move (a sung-line change with sheet notes over the line)
    const before = around.map((a) => rect(a.measure))
    if (roomEl && roomEl !== el) roomEl.classList.remove('room')
    if (el) { el.style.setProperty('--room', px + 'px'); el.classList.add('room') }
    roomEl = el
    roomPx = px
    // loop: NOT-WORTH — the lines in view, per room move (a sung-line change with sheet notes over the line)
    const out = slideFrom(before, around.map((a) => rect(a.measure)), null).map((s) => ({ el: around[s.i].move, dy: s.dy }))
    if (opts.onRoom) opts.onRoom(el)
    return out
  }

  // what a dots row opening or closing moves: the stage's shown lines (their content, so the stage's
  // own lv-in animation keeps the line's transform), or the lyrics window's lines in view; and the
  // dots row itself (its centre: the old height animation grew it from its top)
  function slideTargets(g) {
    const out = []
    if (g) out.push({ measure: g.el, move: g.el, centre: true })
    const view = container.getBoundingClientRect()
    // loop: NOT-WORTH — one pass over the song's lines, per dots open/close (a few per song)
    for (const e of lineEls) {
      if (stage) {
        if (e.el.classList.contains('active') || e.el.classList.contains('next')) out.push({ measure: e.el, move: e.ly })
        continue
      }
      const r = e.el.getBoundingClientRect()
      if (r.bottom >= view.top - 80 && r.top <= view.bottom + 80) out.push({ measure: e.el, move: e.el })
    }
    return out
  }

  // the countdown on the compositor: one Web Animation per dot and one for the row, made when the
  // dots open, kept in step with the song clock (re-synced only when it drifts), paused with the song
  function syncDots(g, time) {
    if (!g.anims) {
      const k = dotKeyframes(g, still())
      const opts = { duration: k.duration * 1000, fill: 'both' }
      // loop: NOT-WORTH — 3 dots, once per interlude shown (only while g.anims is null)
      g.anims = g.dots.map((d, i) => d.animate(k.dots[i], opts)).concat([g.row.animate(k.row, opts)])
    }
    const at = (time - g.start) * 1000
    const playing = !!clock && clock.playing && doc.visibilityState === 'visible'
    // loop: NOT-WORTH — the 4 countdown animations, per render while the dots show
    for (const a of g.anims) {
      C.follow(a, at, C.rateAt(clock, performance.now()), masterEpoch, !playing)   // on the song clock, never a step back
      if (playing && a.playState !== 'running') a.play()
      else if (!playing && a.playState === 'running') a.pause()
    }
  }
  function closeDots(g) {
    g.el.classList.remove('on')
    if (g.anims) for (const a of g.anims) a.cancel()   // loop: NOT-WORTH — 4 animations
    g.anims = null
  }

  // --- Expressive words on the compositor (lyrics-expressive.js; lyrics-view.css "Expressive words") ---
  // Idle cost: nothing at all between held notes (no timer, no rAF, no listener of its own). During a held
  // vowel: one Web Animation per extra letter (≤ 8) and per vowel letter's wave, plus the coda and its
  // extender, all transform/opacity on the compositor; a ghost adds ≤ ~12 letters for its life (the hold +
  // ~2 s). They start, stay in step and end in render() (word changes and the 2/s time pushes), like the
  // countdown dots: paused with the song and while the window is hidden, cancelled on a new song. On the
  // CPU fallback the same few small layers are composited in software.
  const AOPTS = (t0, t1) => ({ duration: Math.max(1, (t1 - t0) * 1000), fill: 'both' })
  function syncExpressions(time) {
    const playing = !!clock && clock.playing && doc.visibilityState === 'visible'
    // start: the live lines' measured words whose moment this is (a seek into a hold starts it there)
    // loop: HOT-PATH-OK — the live lines (1-3) x their measured words (0-3), per render
    for (const i of live) {
      const e = lineEls[i]
      if (!e || !e.x) continue
      for (const it of e.x) {
        const m = it.m
        if (m.i0 < 0) continue
        const span = e.words[it.i]
        const lit = span && span.classList.contains('now')
        // the word lit, or its measured vowel still sounding after the lyrics' own word time ended (Apple's word
        // times often end before the held note does: the stretch went with the word's end and never grew, 0.15.57)
        const wt = lines[i] && lines[i].words && lines[i].words[it.i] ? lines[i].words[it.i].t : null
        const sounding = wt != null && time >= wt && time < m.ve
        // loop: HOT-PATH-OK — xlive (≤ ~5) per measured word (0-3) of the live lines (1-3), per render
        if ((m.stretch || m.vb) && (lit || sounding) && time <= m.ve + 0.3 && !xlive.some((x) => x.it === it && x.kind === 'stretch')) startStretch(e, it, time)
        // loop: HOT-PATH-OK — xlive (≤ ~5) per measured word (0-3) of the live lines (1-3), per render
        if (m.ghost && ghostLayer && time >= m.vt - X.GHOST_ENTER && time < m.ve && !xlive.some((x) => x.it === it && x.kind === 'ghost')) startGhost(it, i, time)
      }
    }
    // wordless vocalise (no lyric line is sung then): beside the last line sung, or in the middle
    // loop: HOT-PATH-OK — the song's wordless vocalise spans (a few), per render
    for (const it of xvoc) {
      if (ghostLayer && time >= it.m.vt - X.GHOST_ENTER && time < it.m.ve && !xlive.some((x) => x.it === it)) startGhost(it, shownLatest, time)
    }
    // keep in step, and end what is over (a stretch also ends when its word or line is no longer sung)
    const keep = []
    let vocEnded = false
    // loop: HOT-PATH-OK — the expressions playing (≤ 1-2 stretches + GHOST_MAX ghosts), per render
    for (const x of xlive) {
      // a stretch lasts while its word is sung, or while its measured vowel still sounds (x.ve) after the word's own time
      const over = time > x.t1 || time < x.t0 - 1 || (x.kind === 'stretch' && (!live.has(x.line) || (!x.span.classList.contains('now') && time > x.ve)))
      if (over) { endExpression(x); if (x.it && x.it.i === -1) vocEnded = true; continue }
      const at = (time - x.t0) * 1000
      // loop: HOT-PATH-OK — one expression's animations (≤ ~14), per render
      for (const a of x.anims) {
        C.follow(a, at, C.rateAt(clock, performance.now()), masterEpoch, !playing)   // on the song clock, never a step back
        if (playing && a.playState !== 'running') a.play()
        else if (!playing && a.playState === 'running') a.pause()
      }
      keep.push(x)
    }
    xlive = keep
    // loop: NOT-WORTH — xlive (≤ ~5), only when a vocalise ghost ended with a newer expression waiting
    if (vocEnded && xvocStale && !xlive.some((x) => x.it && x.it.i === -1)) refreshVoc()
  }

  // a held word's stretch: the extra letters born through the hold, the coda riding after the newest one,
  // the vowel letters waving at the measured vibrato. One layout read (a letter's width and the type size)
  // when it starts. Reduced motion: the stretched spelling at once, no wave (.xr).
  function startStretch(e, it, time) {
    const m = it.m
    const span = e.words[it.i]
    const lineIndex = lineEls.indexOf(e)
    const tl = X.stretchTimeline(m, lines[lineIndex].words[it.i].t - WORD_LEAD)
    const x = { kind: 'stretch', it, line: lineIndex, span, t0: tl.t0, t1: tl.t1, ve: m.ve, open: m.open, anims: [], reset: [] }
    xlive.push(x)
    const fontPx = parseFloat(doc.defaultView.getComputedStyle(span).fontSize) || 16
    // the extra letters that fit in the gap after the popped word (popRoom, once per layout): the rest stay
    // unborn (.xh), so the stretch never comes closer than the pop's gap to the next word
    const all = m.stretch ? [...span.querySelectorAll('.xe')] : []
    let extras = []
    let w = 0
    let squeeze = 1
    if (all.length) {
      const fit = popRoom(e.words, e.side)[it.i]
      w = all[0].offsetWidth || fontPx * 0.55
      // as many as the hold asks for: in the gap after the word, then what the rest of its row can slide right,
      // then what the words already sung (and the held word) can slide left (not with reduced motion: then
      // the row stays put); squeezed (down to SQUEEZE_MIN) only when even that is short
      const free = fit.free || 0
      const roomR = still() ? 0 : fit.slide || 0
      const roomL = still() ? 0 : fit.slideL || 0
      const plan = X.squeezePlan(all.length, free + roomR + roomL, w, fit.scale)
      const n = plan.n
      squeeze = plan.scale
      extras = all.slice(0, n)
      // what the letters need beyond the gap: first the later words slide right, then the sung ones left, once:
      // a CSS transition of `translate` on their two text layers (lyrics-view.css .xn); back when the hold ends
      const push = X.nudgePx(n, w, squeeze, fit.scale, free)
      const split = X.splitPush(push, roomR, roomL)
      const total = push + Math.max(0, free)
      const slide = (words, px, from, to, own) => {
        if (!px || still()) return
        // the slide keeps pace with the letters: it starts when they reach its share and ends with it (linear)
        const sl = X.nudgeTiming(m.vt, m.hold, from, total, time, to)
        // loop: NOT-WORTH — one row's words (~5-12), once per held word (startStretch)
        const moved = words.map((k) => e.words[k])
        // loop: NOT-WORTH — one row's words (~5-12), once per held word
        for (const el of moved) {
          // the held word is scaled by its pop: its layers move by px / scale to land px further in the row
          const d = el === span ? px / (own || 1) : px
          el.classList.add('xn')
          el.style.setProperty('--xn-t', sl.duration.toFixed(2) + 's linear ' + sl.delay.toFixed(2) + 's')
          el.style.setProperty('--xn', d.toFixed(1) + 'px')
        }
        // the hold ends: they glide back (0.3 s ease)
        // loop: NOT-WORTH — the same words
        x.reset.push(() => { for (const el of moved) { el.style.setProperty('--xn-t', '0.3s ease 0s'); el.style.setProperty('--xn', '0px') } })
      }
      slide(fit.after || [], split.right, free, free + split.right)
      slide(fit.before || [], -split.left, free + split.right, total, fit.scale)
      // the HDR glow (hdr-glow.js) is a still mask of the written word: over the stretched spelling it drew a
      // second "now," under "nooow," ("now,oow,", 0.15.64). It steps aside while the letters show (.xo)
      if (n) { span.classList.add('xo'); x.reset.push(() => span.classList.remove('xo')) }
      // loop: NOT-WORTH — the extra letters (≤ MAX_EXTRA), once per held word
      all.forEach((el, k) => el.classList.toggle('xh', k >= n))
      x.reset.push(() => { for (const el of all) el.classList.remove('xh') })   // loop: NOT-WORTH — ≤ MAX_EXTRA
    }
    if (still()) { if (extras.length) span.classList.add('xr'); x.reset.push(() => span.classList.remove('xr')); return }
    const o = AOPTS(tl.t0, tl.t1)
    if (extras.length) {
      const n = extras.length
      // loop: NOT-WORTH — the extra letters (≤ MAX_EXTRA), once per held word
      extras.forEach((el, k) => x.anims.push(el.animate(X.letterBirth(k, n, tl.t0, tl.t1, m.vt, m.hold, squeeze, k * w * (1 - squeeze)), o)))
      const coda = span.querySelector('.xc')
      if (coda) x.anims.push(coda.animate(X.codaRide(n * w * squeeze, tl.t0, tl.t1, m.vt, m.hold), o))
    }
    // the wave: the vowel letters, then the extra letters (each at the height the voice had when it was born);
    // built again over a longer timeline when the hold is measured further (extendExpression)
    const amp = fontPx * X.WAVE_EM
    const waving = [...span.querySelectorAll('.xv')]
    // loop: NOT-WORTH — the extra letters (≤ 5), once per held word (startStretch)
    const inner = extras.map((el) => el.firstChild)
    x.rewave = (mm, t1) => {
      const ow = AOPTS(tl.t0, t1)
      const made = []
      // loop: NOT-WORTH — the vowel and extra letters (≤ ~11), once per held word or per extension
      waving.concat(inner).forEach((el, j) => {
        const k = j - waving.length
        const base = k >= 0 && m.ct ? X.contourPx(m.ct, X.bornAt(k, inner.length, m.vt, m.hold), fontPx) : 0
        const kf = mm.vb ? X.waveKeyframes(mm.vb, tl.t0, t1, amp, j * 0.85, base) : null
        if (kf) made.push(el.animate(kf, ow))
        else if (base) made.push(el.animate(X.heldAt(base), ow))   // its height, held for the timeline
      })
      return made
    }
    x.waves = x.rewave(m, tl.t1)
    x.anims.push(...x.waves)
    syncOne(x, time)
  }

  // the same hold measured further (an open hold, 0.15.84): what is drawn stays (the letters born, the slide),
  // the expression lasts to the new end, and the wave (a stretch) or the ghost's breath and wave run on to it
  function extendExpression(x, m) {
    const it = x.it
    it.m = Object.assign({}, it.m, { ve: Math.max(it.m.ve, m.ve), hold: Math.max(it.m.hold, m.ve - it.m.vt), open: m.open, vb: m.vb || it.m.vb, env: m.env || it.m.env })
    x.ve = it.m.ve
    x.open = m.open
    const time = shownTime !== null ? shownTime : x.t0
    if (x.kind === 'stretch') {
      x.t1 = it.m.ve + 0.3
      if (!x.rewave) return
      // loop: NOT-WORTH — one stretch's wave animations (≤ ~11), per extension (a few per hold)
      for (const a of x.waves || []) a.cancel()
      const made = x.rewave(it.m, x.t1)
      x.anims = x.anims.filter((a) => !(x.waves || []).includes(a)).concat(made)   // loop: NOT-WORTH — ≤ ~14
      x.waves = made
    } else if (x.kind === 'ghost' && x.regrow) {
      x.regrow(it.m)
    }
    syncOne(x, time)
  }

  // a ghost: the held letters, large and translucent behind the lines, drifting, growing with the hold,
  // breathing with the loudness and wavering with the vibrato (lyrics-expressive.js ghostPlan)
  function startGhost(it, lineIndex, time) {
    const m = it.m
    // loop: NOT-WORTH — xlive (≤ ~5), once per ghost started
    if (xlive.filter((x) => x.kind === 'ghost').length >= X.GHOST_MAX) {
      // loop: NOT-WORTH — xlive (≤ ~5), once per ghost started while GHOST_MAX are shown
      const oldest = xlive.find((x) => x.kind === 'ghost')
      endExpression(oldest)
      // loop: NOT-WORTH — xlive (≤ ~5), once per ghost started while GHOST_MAX are shown
      xlive = xlive.filter((x) => x !== oldest)
    }
    const lineEl = lineIndex >= 0 && lineEls[lineIndex] ? lineEls[lineIndex] : null
    const ref = lineEl && it.i >= 0 ? lineEl.words[it.i] : (lineEl && lineEl.words[0]) || container
    const fontPx = parseFloat(doc.defaultView.getComputedStyle(ref).fontSize) || 16
    const plan = X.ghostPlan(m, '', still(), (container.clientWidth || 0) * 0.06)
    const el = doc.createElement('span')
    el.className = 'xgw'
    el.style.fontSize = (plan.size * fontPx).toFixed(1) + 'px'
    const o = AOPTS(plan.t0, plan.t1)
    const x = { kind: 'ghost', it, line: lineIndex, el, t0: plan.t0, t1: plan.t1, ve: m.ve, open: m.open, anims: [], reset: [] }
    const gPx = plan.size * fontPx
    const letterEls = []   // cache: OK — key=this ghost's letters; invalidated=never (the ghost's own); bound=its letters (≤ ~12), gone with the ghost
    const births = []
    // loop: NOT-WORTH — a ghost's letters (≤ ~12), once per ghost
    plan.letters.forEach((l) => {
      const s = doc.createElement('span')
      s.className = 'xgl'
      s.textContent = l.ch
      el.appendChild(s)
      letterEls.push(s)
      const birth = X.ghostLetterBirth(l.born, plan.t0, plan.t1)
      // lifetime: OK — cancelled with the ghost in endExpression (see above)
      if (birth) births.push(s.animate(birth, o))
    })
    // its breath, drift and wave, over [t0, t1]: built again to a later end when the hold is measured further
    // (extendExpression); the letters keep their births (born ones stay)
    let flow = []
    x.regrow = (mm) => {
      const p2 = mm === m ? plan : X.ghostPlan(mm, '', still(), (container.clientWidth || 0) * 0.06)
      // loop: NOT-WORTH — one ghost's flowing animations (≤ ~14), per extension
      for (const a of flow) a.cancel()
      x.t1 = p2.t1
      const o2 = AOPTS(x.t0, x.t1)
      // lifetime: OK — the ghost's animations (≤ ~14) are cancelled in endExpression, its node removed (song end, setData)
      flow = [el.animate(p2.opacity, o2)]
      if (p2.drift) flow.push(el.animate(p2.drift, o2))
      // loop: NOT-WORTH — a ghost's letters (≤ ~12), once per ghost or extension
      plan.letters.forEach((l, i) => {
        // each letter keeps the pitch it was born on: the ghost bends along the contour
        const base = m.ct ? X.contourPx(m.ct, l.born, gPx) * 1.2 : 0
        const wave = !still() && mm.vb ? X.waveKeyframes(mm.vb, x.t0, x.t1, gPx * 0.025, i * 0.7, base) : null
        if (wave) flow.push(letterEls[i].animate(wave, o2))
        else if (base) flow.push(letterEls[i].animate(X.heldAt(base), o2))
      })
      x.anims = births.concat(flow)
    }
    x.regrow(m)
    ghostLayer.appendChild(el)
    placeGhost(el, lineEl, plan.drift ? (container.clientWidth || 0) * 0.06 : 0)
    xlive.push(x)
    syncOne(x, time)
  }

  // a ghost's place (one batch of layout reads per ghost): centred across the lyrics, in the free space of the
  // lyric area (no line, countdown, note or credit there) nearest the sung line: centred in that space when
  // it's snug, else just beside the line's side of it; with no free space tall enough it sits centred on
  // the sung line, far behind it. Never over the source note or the credits.
  function placeGhost(el, lineEl, drift) {
    const box = container.getBoundingClientRect()
    const gw = el.offsetWidth
    const gh = el.offsetHeight
    const H = box.height
    const taken = []
    const take = (n) => { if (!n) return; const r = n.getBoundingClientRect(); if (r.height && r.bottom > box.top && r.top < box.bottom) taken.push([r.top - box.top, r.bottom - box.top]) }
    // loop: NOT-WORTH — the song's lines and countdowns (≤ ~150), once per ghost
    for (const e of lineEls) take(e.el)
    for (const g of interludes) if (g.el.classList.contains('on')) take(g.el)   // loop: NOT-WORTH — the countdowns (a few), once per ghost
    take(notesEl)
    take(container.querySelector('#credits'))
    take(container.querySelector('#lead'))
    // loop: NOT-WORTH — the taken spans in view (≤ ~30), once per ghost placed
    taken.sort((x, y) => x[0] - y[0])
    const gaps = []
    let y = 0
    // loop: NOT-WORTH — the taken spans just read, once per ghost
    for (const [t0, t1] of taken) { if (t0 > y) gaps.push([y, t0]); y = Math.max(y, t1) }
    if (y < H) gaps.push([y, H])
    const pad = 8
    let line = null
    if (lineEl) { const r = lineEl.el.getBoundingClientRect(); line = [r.top - box.top, r.bottom - box.top] }
    const mid = line ? (line[0] + line[1]) / 2 : H / 2
    // loop: NOT-WORTH — the free gaps (a few), once per ghost placed
    const fits = gaps.filter(([g0, g1]) => g1 - g0 >= gh + 2 * pad)
    let top
    if (fits.length) {
      const dist = ([g0, g1]) => (mid < g0 ? g0 - mid : mid > g1 ? mid - g1 : 0)
      // loop: NOT-WORTH — the free gaps (a few), once per ghost placed
      const [g0, g1] = fits.reduce((best, g) => (dist(g) < dist(best) ? g : best))
      if (g1 - g0 <= 2.5 * gh) top = (g0 + g1 - gh) / 2
      else top = mid <= g0 ? g0 + pad : mid >= g1 ? g1 - pad - gh : (g0 + g1 - gh) / 2
    } else top = mid - gh / 2
    // in the layer's own coordinates (it is stuck to the list's visible top, padding and all)
    const layer = ghostLayer.getBoundingClientRect()
    el.style.left = (Math.max(0, (box.width - gw - drift) / 2) + box.left - layer.left).toFixed(0) + 'px'
    el.style.top = (Math.max(0, Math.min(top, H - gh)) + box.top - layer.top).toFixed(0) + 'px'
  }

  function syncOne(x, time) {
    const playing = !!clock && clock.playing && doc.visibilityState === 'visible'
    const at = (time - x.t0) * 1000
    // loop: NOT-WORTH — one expression's animations (≤ ~14), once when it starts
    for (const a of x.anims) { a.currentTime = at; a.sonataEpoch = masterEpoch; if (playing) a.play(); else a.pause() }
  }
  function endExpression(x) {
    for (const a of x.anims) a.cancel()   // loop: NOT-WORTH — one expression's animations (≤ ~14)
    for (const f of x.reset) f()   // loop: NOT-WORTH — a few style resets
    if (x.el) x.el.remove()
  }
  // lifetime: OK — every expression's animations are cancelled and its ghost removed here (new song, setData)
  // or when it ends (syncExpressions); none outlives its song
  function endExpressions() {
    for (const x of xlive) endExpression(x)   // loop: NOT-WORTH — the expressions playing (≤ ~5), per song
    xlive = []
  }

  // loop: HOT-PATH-OK — lyrics word/line changes · requestAnimationFrame, woken by a setTimeout at the next word/line
  // change (never every frame: the countdown dots run as compositor animations, syncDots) · runs only
  // while this window is visible, the song is playing and the lyrics have word timing (or a countdown is
  // showing, to end it on time) · stops when hidden (visibilitychange), paused (isPlaying false or the
  // time stops moving), on a new track, or when no word timing/countdown is left · cost: one frame per
  // word change, DOM class writes only for what changed, no layout (docs/PERFORMANCE.md)
  function wantFrames() {
    return doc.visibilityState === 'visible' && !!clock && clock.playing &&
      lines.length > 0 && lines[0].t !== null && (wordTimed || shownInterlude >= 0)
  }
  // lifetime: OK — at most one rAF or one wake-up timeout pending (raf / wake); stopFrames cancels both on
  // every replan, a new track, hidden and pause
  function schedule(time) {
    const wait = T.nextChange(lines, time, WORD_LEAD)
    if (wait === Infinity) return                    // nothing left to change until the next push
    if (wait < 0.03) { raf = requestAnimationFrame(frame); return }
    wake = setTimeout(() => { wake = 0; raf = requestAnimationFrame(frame) }, (wait - 0.015) * 1000)
  }
  function frame() {
    raf = 0
    const time = T.clockTime(clock, performance.now())
    render(time)
    if (opts.onFrame) opts.onFrame(time)
    if (wantFrames()) schedule(time)
  }
  function stopFrames() {
    if (raf) cancelAnimationFrame(raf)
    if (wake) clearTimeout(wake)
    raf = wake = 0
  }
  function updateFrames() {
    stopFrames()
    if (wantFrames()) schedule(T.clockTime(clock, performance.now()))
  }

  // isPlaying is sent along since 0.15.10; older pushes (undefined) fall back to "time stopped moving".
  // key (since 0.15.42): the song the time is for (main's lyrics key); a push for another song (the
  // previous one's last, or the next one's before its lyrics arrive) is dropped. A new song's first
  // samples that still carry the previous song's position are dropped too (lyrics-timing trackSample).
  // readAt (0.15.59): when Apple's page read the time (epoch ms); the push's age is added (lyrics-timing freshTime)
  // setTime(snapshot): the song clock's (song-clock.js, main's master, 0.15.62): taken as is, moved to this
  // window's time base, so the words, the band and the stage show the same instant as every other view.
  // setTime(t, playing, key, readAt): a raw time (tests, no master), smoothed here the same way.
  function setTime(playbackTime, isPlaying, key, readAt) {
    if (playbackTime && typeof playbackTime === 'object') {
      const st = playbackTime
      if (typeof st.key === 'string' && st.key !== songKey) return
      if (seekHold && st.epoch <= seekHold.epoch && performance.now() < seekHold.until) return
      seekHold = null
      waiting = null
      masterEpoch = st.epoch
      clock = C.localize(st, Date.now(), performance.now())
    } else {
      if (typeof key === 'string' && key !== songKey) return
      playbackTime = T.freshTime(playbackTime, isPlaying, readAt, Date.now())
      if (waiting) {
        if (!T.trackSample(waiting, playbackTime, isPlaying, performance.now())) return
        waiting = null
      }
      clock = T.syncClock(clock, playbackTime, isPlaying, performance.now())
    }
    if (doc.visibilityState !== 'visible') {
      stopFrames()
      if (shownInterlude >= 0) syncDots(interludes[shownInterlude], T.clockTime(clock, performance.now()))   // pauses them
      if (xlive.length) syncExpressions(T.clockTime(clock, performance.now()))   // pauses them too
      return
    }
    render(T.clockTime(clock, performance.now()))
    updateFrames()   // re-plans the next wake-up from the resynced clock
  }

  // the one line with tabindex 0 (roving tabindex): two attribute writes when it moves, no layout
  function setRoving(entry) {
    if (!entry || entry === roving) return
    if (roving) roving.el.tabIndex = -1
    entry.el.tabIndex = 0
    roving = entry
  }
  if (keys) {
    // lifetime: OK — one keydown and one focusin listener on the list, released with its window
    container.addEventListener('focusin', (e) => {
      // loop: NOT-WORTH — one pass over the song's lines, per focus move inside the list
      const entry = lineEls.find((x) => x.el === e.target)
      if (entry) setRoving(entry)
    })
    container.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return
      // loop: NOT-WORTH — one pass over the song's lines, per key press in the list
      const timed = lineEls.filter((x, i) => lines[i] && lines[i].t !== null)
      const at = timed.findIndex((x) => x.el === doc.activeElement)
      if (at < 0) return
      let to = -1
      if (e.key === 'ArrowDown') to = Math.min(timed.length - 1, at + 1)
      else if (e.key === 'ArrowUp') to = Math.max(0, at - 1)
      else if (e.key === 'Home') to = 0
      else if (e.key === 'End') to = timed.length - 1
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); timed[at].el.click(); return }
      else return
      e.preventDefault()
      setRoving(timed[to])
      timed[to].el.focus({ focusVisible: true, preventScroll: true })
      scrollToLine(timed[to].el, 'nearest')
    })
  }

  // lifetime: OK — one listener per view, released with its window (views live as long as their window)
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible' && clock) render(T.clockTime(clock, performance.now()))
    updateFrames()
  })

  // the page's layout changed (the lyrics window grown into the stage or shrunk back, a band folded
  // away): scroll the sung line back to its anchor on the next render, and place the backing rows
  // again, as the page's font sizes changed (rows wrap differently)
  function recenter() {
    scrollTarget = null
    if (roomEl && opts.onRoom) opts.onRoom(roomEl)
    // loop: NOT-WORTH — the song's lines, once per layout change
    for (const e of lineEls) { delete e.words.origins; delete e.bg.origins; delete e.words.fit; delete e.bg.fit; e.bgKey = null }
    placeBacking()
    if (clock && lines.length) render(T.clockTime(clock, performance.now()))
  }

  return {
    setData,
    recenter,
    setTime,
    refine,
    align,
    alignState: setAlignState,
    exprNote: setXNote,
    express,
    // a line's singer colour class ('' the first singer, 'singer-2', 'singer-group'): the band's notes take it too
    voice: (i) => lineVoice[i] || '',
    reportLit,
    stream,
    measured,
    singers,
    time: () => T.clockTime(clock, performance.now()),
    // the clock's speed now (0 paused, 0.5-1.5 while it eases) and its discontinuity count: the band follows both
    rate: () => C.rateAt(clock, performance.now()),
    epoch: () => masterEpoch,
    // the song's timed lines ({ t, text }), for the Studio's ↑/↓ and the seek bar's hover (on demand, not per frame)
    // loop: NOT-WORTH — the song's lines (≤ ~150), once per key press or hover move
    timedLines: () => lines.filter((l) => l && l.t !== null && Number.isFinite(l.t) && !l.gap && l.text).map((l) => ({ t: l.t, text: String(l.text) })),
    get playing() { return !!clock && clock.playing }
  }
}

module.exports = { SUSTAIN_AFTER: T.SUSTAIN_AFTER, WORD_LEAD, POP, POP_GAP, SYL_OVERSHOOT, popFit, statusText, versionNote, prepare, backingAnchor, backingOffset, learnFrom, refinedLine, alignedLines, streamedLines, timingNote, writtenBy, wordState, stageNext, dotKeyframes, slideFrom, createLyricsView }
