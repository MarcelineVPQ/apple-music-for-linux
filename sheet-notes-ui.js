// Sheet notes in the Studio: the band above the lyrics (lyrics.html #band, stage-ui.js setBand). It only
// draws: what to show comes from sheet-notes-model.js (mode, gate, layout), the notes and the pitch line
// from main ('lyrics-sheet'), the time from the lyrics view's clock.
//
// Render path (docs/PERFORMANCE.md "Sheet notes"): the whole song is drawn once into one wide strip (SVG
// for the notes and the pitch line, HTML spans for the syllables); playing moves the strip with ONE Web
// Animation of its transform (translateX, linear to the song's end), which the compositor runs without
// the page: no script and no style or layout per frame. It is re-synced only when it drifts (> 60 ms)
// on the 2/s time pushes, paused with the song, and paused while the window is hidden. The note being
// sung gets its class at the note's start and end only (one timeout to the next change, like the lyrics'
// words). Paused or hidden: no animation running, no timer, 0 frames. Reduced motion: no scrolling; the
// staff turns a page at a time (no animation) and the playhead steps on the time pushes.
'use strict'
const M = require('./sheet-notes-model')
const BI = require('./band-instruments')
const TAB = require('./tab')
const { createInfoTip } = require('./info-tip')
const { GLYPHS, SPACE } = require('./sheet-notes-glyphs')

const SVG = 'http://www.w3.org/2000/svg'
const H = 6                    // half a staff space, px (a staff space is 12 px)
const BASE = 92                // y of the staff's bottom line in the band's staff box, px
const SYL_Y = 120              // the syllables' baseline (lyrics.html .sn-syls .s: top 108 px, 12 px type)
const PLACES = [['band', 'Band on top', 'The staff in a band above the lyrics'], ['over', 'Over the sung line', 'The staff rides just above the line being sung']]
const SYL_EM = 7.4             // px per letter of a syllable (12 px semibold) where no canvas can measure it
const SYL_GAP = 6              // px at least between two syllables
// the rhythm-game lanes under the staff (0.15.131, the band's first player): kick, snare, cymbals, each LANE_H px,
// starting LANES_Y px down the staff box; gems ride the strip, the pads at the playhead burst on each hit
const LANE_H = 14
const LANES_Y = 136
const LANE_NAMES = ['kick', 'snare', 'cymbals']
// the lanes scroll faster than the staff, like a rhythm game: a 16th note at 140 bpm still has ~17 px between gems
const LANE_PPS = 160
// a lane's row from the top: cymbals, snare, kick (drum notation and rhythm games put the kick at the bottom)
// 0.15.135, the band's second player: the bass lane under the kick, BASS_H px; each note a bar as long as it rings,
// its height in the lane its pitch (the song's lowest bass note at the bottom, its highest at the top)
const BASS_H = 26
// 0.15.139: the guitar and keys lanes under the bass, CHORD_H px each: each chord a block as long as it is played, its
// name on it (G, Em, F#m)
const CHORD_H = 22
const TAB_GAP = 11            // px between a tab row's strings (its fret numbers 10 px, readable)
const CHORD_NAME_EVERY = 240  // px (1.5 s): a long chord's name again
const TAB_HOLD_S = 0.4         // s: a tab note held longer draws how long it rings
// lead vs rhythm (Marcy 2026-12-19): the guitar's single-note lines in their own row under its chords (Rhythm / Lead);
// a keys melody sits in the keys row with its chords. Each note a bar placed by pitch, like the bass
// 0.15.140: the lanes are the song's own band (Marcy 2026-12-20): only the rows a song uses are drawn, top to bottom in
// this order, and the band's height follows them. 'other' = what is neither vocals, drums, bass, guitar nor piano
// (flute, horns, strings, sax), its chords and its lines in one row
const ROWS = [['cymbals', 'Cymbals', LANE_H], ['snare', 'Snare', LANE_H], ['kick', 'Kick', LANE_H], ['bass', 'Bass', 26],
  ['guitar', 'Rhythm', CHORD_H], ['guitarL', 'Lead', CHORD_H], ['keys', 'Keys', CHORD_H], ['other', 'Other', CHORD_H]]
const PARTS = ['guitar', 'keys', 'other']
const PITCH = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
const STAFF_H = 132            // the staff box's height (the 18 px label row is above it; the band is 150 px)
// px per second: the staff; the first play's wider view of what was heard (its pitch line); the first play's notes
// (0.15.70: at the staff's 110 px/s with the playhead at 30 % a part that arrived after it was sung was already
// off the band's left edge, so the band looked empty while its notes were there)
const PPS = { notes: 110, line: 36, first: 60 }
const HEAD_AT = { notes: 0.3, line: 0.86, first: 0.72 }  // where the playhead sits across the band (share of its width)

function el(doc, tag, cls, parent) {
  const e = doc.createElement(tag)
  if (cls) e.className = cls
  if (parent) parent.appendChild(e)
  return e
}
function sv(doc, tag, attrs, parent) {
  const e = doc.createElementNS(SVG, tag)
  // loop: NOT-WORTH — a few attributes per element, at build time only
  for (const k in attrs) e.setAttribute(k, attrs[k])
  if (parent) parent.appendChild(e)
  return e
}
const yOf = (pos) => BASE - pos * H
// the small arrow where the pitch line or a note runs past the staff box's room (M.roomRuns): above the stroke
// at y, pointing up (dir 1) or down onto it (dir -1), `off` px clear of it
const markPath = (x, y, dir, off) => {
  const base = dir > 0 ? y - off : y - off - 6
  const tip = dir > 0 ? base - 6 : base + 6
  return 'M' + r1(x - 4) + ' ' + r1(base) + 'L' + r1(x + 4) + ' ' + r1(base) + 'L' + r1(x) + ' ' + r1(tip) + 'Z'
}
const r1 = (v) => Math.round(v * 10) / 10

// Noto Music's staff space is 244 units (its staff lines at 12…988); clefs at that size, accidentals a
// little smaller (2.5 staff spaces for a sharp, as engravers set them beside a note)
const K = (2 * H) / (SPACE - 6)
const ACC_K = K * 0.74
// a glyph from sheet-notes-glyphs.js at (x, y of its origin), scaled
function glyph(doc, name, x, y, parent, cls, k = K) {
  return sv(doc, 'path', { d: GLYPHS[name].d, class: cls || 'gl', transform: 'translate(' + r1(x) + ' ' + r1(y) + ') scale(' + k.toFixed(5) + ')' }, parent)
}
// an accidental centred on the line or space at y (a flat's bowl, not its stem, sits there), its right
// edge at x -> its width
function accidentalAt(doc, name, x, y, parent, cls) {
  const g = GLYPHS[name]
  const centre = name === 'flat' || name === 'dflat' ? g.bottom + (g.top - g.bottom) * 0.26 : (g.top + g.bottom) / 2
  const w = g.w * ACC_K
  glyph(doc, name, x - w, y - centre * ACC_K, parent, cls, ACC_K)
  return w
}
const ACC_NAME = { [M.SHARP]: 'sharp', [M.FLAT]: 'flat', '♮': 'natural', '𝄪': 'dsharp', '𝄫': 'dflat' }

/**
 * createSheetBand({ doc, time() (the lyrics clock, s), rate() / epoch() (its speed and discontinuity count), playing() , reducedMotion() , onLayout() })
 * -> { el, setState(st), setTime(), hasContent, mode }
 * st: main's 'lyrics-sheet' (on, installed, precise, key, wordSynced, timed, aligned, paused, error, entry?, pitch?)
 */
function createSheetBand(opts) {
  const doc = opts.doc
  const root = el(doc, 'div', 'sn')
  const top = el(doc, 'div', 'sn-top', root)
  const exp = el(doc, 'span', 'sn-exp', top)
  exp.textContent = 'Experimental'
  // "Listening and learning" (first play, the part at the playhead still to come: M.listening): a small dot
  // in the label row and one on the staff at the playhead, blinking softly by a CSS opacity animation
  // (lyrics.html .sn-live). Idle cost: none while hidden (display: none, no animation), paused with the song
  // or the window hidden (.still: animation-play-state paused), steady with reduced motion; playing, one
  // composited opacity layer of 8 px on the frames the strip's own animation already makes. No timer.
  const liveDot = el(doc, 'span', 'sn-live', top)
  liveDot.setAttribute('aria-hidden', 'true')
  liveDot.hidden = true
  const label = el(doc, 'span', 'sn-label', top)
  const msg = el(doc, 'span', 'sn-msg', top)
  // the ⓘ (the DS5 app's rule for long text, info-tip.js): the longer explanation behind a small button beside the message
  const info = createInfoTip(doc, top)
  // the graphics card meter (Marcy 2026-12-19, mock-up B): two thin bars, card use and graphics memory. Sonata's
  // own share in the level's colour (ok, warn, error tokens), other programs' in the soft grey; red when other
  // programs crowd precise timing off the card. Widths only (no animation); hidden without figures (not NVIDIA).
  const gpu = el(doc, 'span', 'sn-gpu', top)
  gpu.hidden = true
  const gpuBar = (name) => {
    const row = el(doc, 'span', 'sn-gbar', gpu)
    el(doc, 'span', 'sn-gname', row).textContent = name
    const track = el(doc, 'span', 'sn-gtrack', row)
    const own = el(doc, 'span', 'sn-gown', track)
    const other = el(doc, 'span', 'sn-gother', track)
    const val = el(doc, 'span', 'sn-gval', row)
    return { own, other, val }
  }
  const gpuUse = gpuBar('GPU')
  const gpuMem = gpuBar('VRAM')
  // where the staff sits (Settings → Lyrics & Studio → Placement, remembered): two buttons,
  // shown while there is something to draw
  const placeSeg = el(doc, 'span', 'sn-place', top)
  placeSeg.setAttribute('role', 'group')
  placeSeg.setAttribute('aria-label', 'Staff placement')
  const placeBtns = PLACES.map(([value, text, tip]) => {
    const b = el(doc, 'button', '', placeSeg)
    b.type = 'button'
    b.textContent = text
    b.title = tip
    b.dataset.place = value
    // lifetime: OK — two click handlers, set once with the band, released with the window
    b.onclick = () => { if (st.place !== value && opts.onPlace) opts.onPlace(value) }
    return b
  })
  const box = el(doc, 'div', 'sn-staff', root)
  box.setAttribute('aria-hidden', 'true')           // the drawing; what it shows is in the band's aria-label
  const fixed = sv(doc, 'svg', { class: 'sn-fixed', height: STAFF_H }, box)
  const view = el(doc, 'div', 'sn-view', box)
  const strip = el(doc, 'div', 'sn-strip', view)
  const head = el(doc, 'div', 'sn-head', box)
  const headDot = el(doc, 'span', 'sn-live', head)
  headDot.hidden = true
  // the lanes' rows (fixed) and, at the playhead, one pad per lane that bursts on each hit
  const lanesBg = el(doc, 'div', 'sn-lanes', box)
  // the row labels: rebuilt per song from the rows it uses (layoutRows)
  const labels = el(doc, 'div', 'sn-labels', lanesBg)
  // the lanes' own strip (LANE_PPS), in its own window right of the clef's gutter, moved by its own Web Animation
  const laneView = el(doc, 'div', 'sn-lview', lanesBg)
  const lstrip = el(doc, 'div', 'sn-lstrip', laneView)
  // the hit line and, on it, one pad per lane that bursts on each hit
  const laneHead = el(doc, 'div', 'sn-lhead', lanesBg)
  const pads = LANE_NAMES.map((n) => el(doc, 'span', 'sn-pad ' + n, laneHead))
  // cache: OK — key=row id; invalidated=every strip build (layoutRows); bound=eight rows
  let rowY = {}             // the rows this song uses: id -> top px in the lanes' box

  let st = { on: false }
  let entry = null          // the cached notes (main's entry), as sent
  let pieces = []           // the first play's pitch pieces
  let doc2 = null           // expand(entry)
  let gated = null          // gate(doc2)
  let lay = null            // layout(doc2, gated)
  let m = { band: 'off' }   // mode()
  // a syllable label's width in its font (12 px semibold, the page's family), from one canvas kept for the band's life
  let measure = null
  function sylWidth(text) {
    if (measure === null) {
      // error: NOT-WORTH — no canvas (a test page): the per-letter estimate keeps the labels apart
      try {
        const c = doc.createElement('canvas').getContext('2d')
        const fam = doc.defaultView && doc.body ? doc.defaultView.getComputedStyle(doc.body).fontFamily : ''
        c.font = '600 12px ' + (fam || 'sans-serif')
        measure = c && typeof c.measureText === 'function' ? c : false
      } catch (e) { measure = false }
    }
    return measure ? Math.max(measure.measureText(text).width, 1) : text.length * SYL_EM
  }
  let built = ''            // what the strip holds ('notes:<key>' | 'line:<n>')
  let gutter = 60
  let anim = null           // the strip's Web Animation
  let animFrom = 0          // the song time the animation started at
  let animEpoch = 0         // the song clock's discontinuity count the strip last followed
  let wake = 0              // the timeout to the next note change
  let drums = []            // the song's drum hits [[t, lane], ...], sorted (main's 'lyrics-drums')
  let drumsKey = null       // the song they belong to
  let gems = null           // the strip's lanes SVG (rebuilt with the strip)
  // cache: OK — key=the song's hits; invalidated=drawGems (a new song, a rebuild); bound=one element per hit
  let gemEls = []           // one per drum hit, in drums' order
  let bass = []             // the song's bass notes [[t, end, midi], ...], sorted (main's 'lyrics-bass')
  let bassKey = ''
  const chordsOf = { guitar: [], keys: [], other: [] }   // the song's chords per part [[t, end, root, minor], ...] (main's 'lyrics-guitar'/'-keys')
  const chordsKey = { guitar: '', keys: '', other: '' }
  const leadOf = { guitar: [], keys: [], other: [] }     // the single-note lines per part [[t, end, midi], ...]
  const leadKey = { guitar: '', keys: '', other: '' }
  let instrOf = []            // the song's instrument windows [[t, end, part, family, name, p], ...] (main's 'lyrics-instruments')
  let instrKey = ''
  // the parts' chords and notes moved to the row of the instrument playing them (layoutRows; a row id 'fam:<family>')
  // cache: OK — key=a chord or note array of this song; invalidated=each layoutRows; bound=the song's part items
  let rowOf = new Map()
  // 0.15.145: the song's whole band by instrument (main's 'lyrics-band', the band pass) and its rows (one per instrument)
  let bandOf = []
  let bandKey = ''
  let bandRowsNow = []
  // cache: OK — key=bandOf (the song's band notes, replaced whole by setBand); invalidated=a new bandOf; bound=one song's rows
  let bandRowsOf = null, bandRowsAll = []
  // cache: OK — key=the live bass / lead list (replaced whole on each hop's notes); invalidated=a new list; bound=two rows
  const liveTabOf = { bass: null, guitarL: null }, liveTabAll = { bass: [], guitarL: [] }, liveTab = { bass: null, guitarL: null }
  let drumWake = 0          // the timeout to the next hit
  let drumAt = -1           // the last hit that burst
  let lanim = null          // the lanes strip's Web Animation
  let lanimFrom = 0
  let items = []            // [{ g, syl, i }] per drawn note
  // cache: OK — key=the build; invalidated=every buildNotes (rebuilt); bound=the song's syllables (hundreds)
  let lineSyls = []         // [{ syl, t, end, cls }] words placed along the pitch line (no notes there)
  let sylNow = -2
  let nowIdx = -2
  let page = -1             // reduced motion: the page shown
  let duration = 0
  let live = null           // M.listening() while "Listening and learning" is up, else null
  let sung = []             // the lyric lines' sung spans (main's M.lyricSpans), per song
  let spans = null          // M.staffSpans(): what the staff can show (drawn notes, pitch line, singing), per build
  let drawn = null          // { notes, runs } the notes build drew (null: no notes build on the strip)
  let boxW = 600            // the staff box's width, read in place() (no layout read on the note-change timeout)

  const geom = () => (m.band === 'line' ? 'line' : m.first ? 'first' : 'notes')
  const pps = () => PPS[geom()]
  const headAt = () => HEAD_AT[geom()]

  // --- the fixed part: staff lines, clef, key signature ---
  function drawFixed(clef, fifths) {
    fixed.replaceChildren()
    // loop: NOT-WORTH — five staff lines, per build
    for (let p = 0; p <= 8; p += 2) sv(doc, 'line', { x1: 0, x2: '100%', y1: yOf(p), y2: yOf(p), class: 'sl' }, fixed)
    const k = (2 * H) / (SPACE - 6)
    // the clefs' origins: Noto Music's staff has its bottom line 12 units over the baseline
    const baseY = BASE + 12 * k
    glyph(doc, clef === 'bass' ? 'bass' : 'treble', 4, baseY, fixed, 'gl clef')
    let x = clef === 'bass' ? 42 : 36
    if (clef === 'treble8') { const t = sv(doc, 'text', { x: 14, y: yOf(-4) + 2, class: 'clef8' }, fixed); t.textContent = '8' }
    // loop: NOT-WORTH — at most 7 key-signature signs, per build
    for (const s of M.keySignature(fifths, clef)) {
      const name = s.glyph === M.SHARP ? 'sharp' : 'flat'
      x += accidentalAt(doc, name, x + GLYPHS[name].w * ACC_K, yOf(s.pos), fixed, 'gl key') + 2
    }
    gutter = x + 10
    view.style.left = gutter + 'px'
  }

  // --- the moving part: the whole song once ---
  function buildNotes() {
    const clef = lay.clef
    drawFixed(clef, lay.fifths)
    const W = Math.ceil((duration || (lay.notes.length ? lay.notes[lay.notes.length - 1].end + 4 : 10)) * pps()) + 40
    strip.replaceChildren()
    strip.style.width = W + 'px'
    const svg = sv(doc, 'svg', { class: 'sn-svg', width: W, height: STAFF_H }, strip)
    const syls = el(doc, 'div', 'sn-syls', strip)
    const x = (t) => r1(t * pps())
    // bar lines, when the beats are known (the helper has no beat model yet: none today)
    // loop: NOT-WORTH — the song's bars (≤ ~150), per build
    for (const b of lay.bars) sv(doc, 'line', { x1: x(b), x2: x(b), y1: yOf(8), y2: yOf(0), class: 'bar' }, svg)
    // the pitch line where the notes are unsure (the gate's 'line' stretches)
    const lineSpans = gated.regions.filter((r) => r.show === 'line')
    const runs = M.pitchRuns(doc2.pitch, clef, lay.fifths, gated.song === 'line' ? null : lineSpans)
    drawRuns(svg, runs, x, 'pl')
    drawn = { notes: gated.song === 'line' ? [] : lay.notes.filter((n) => n.show === 'notes'), runs }
    respan()
    items = []
    let sylRight = -1e9
    // loop: NOT-WORTH — the song's notes (hundreds), once per build (a new song, new notes, a form change)
    lay.notes.forEach((n, i) => {
      if (n.show !== 'notes' || gated.song === 'line') return
      // fill: a note the word timing placed (M.fillNotes), not heard as a note start: drawn faded (lyrics.html .n.fill)
      // the note's singer: the same colour class as its lyric line (lyrics-view.js voice), so a second singer's
      // notes light in that singer's colour as their words do (Marcy 2026-10-19: the colours match)
      const v = opts.voice && n.line != null ? opts.voice(n.line) : ''
      const g = sv(doc, 'g', { class: 'n' + (v ? ' ' + v : '') + (n.loose ? ' loose' : '') + (n.fill ? ' fill' : '') }, svg)
      const x0 = x(n.t)
      const x1 = Math.max(x0 + 2 * H, x(n.end))
      // a note beyond the box's room sits on its edge, marked (as the pitch line: M.roomRuns), its ledgers up to there
      const out = n.pos > M.ROOM.hi ? 1 : n.pos < M.ROOM.lo ? -1 : 0
      const y = yOf(Math.max(M.ROOM.lo, Math.min(M.ROOM.hi, n.pos)))
      // loop: NOT-WORTH — a note's few ledger lines
      for (const p of n.ledgers) if (p <= M.ROOM.hi && p >= M.ROOM.lo) sv(doc, 'line', { x1: x0 - 9, x2: x0 + 9, y1: yOf(p), y2: yOf(p), class: 'ledger' }, g)
      if (out) sv(doc, 'path', { d: markPath(x0, y, out, 8), class: 'pl-mark' }, g)
      sv(doc, 'rect', { x: x0, y: y - H * 0.5, width: r1(x1 - x0), height: H, rx: H * 0.5, class: 'held' }, g)
      sv(doc, 'ellipse', { cx: x0, cy: y, rx: H * 1.2, ry: H * 0.85, transform: 'rotate(-20 ' + x0 + ' ' + y + ')', class: 'head' }, g)
      if (n.acc) accidentalAt(doc, ACC_NAME[n.acc], x0 - H * 1.4, y, g, 'gl acc')
      let syl = null
      if (n.syl) {
        // under its note; a syllable sung right after the last one moves along so the two don't touch
        // (widths estimated from the letters: no layout read while building)
        // (widths measured on a canvas in the label's font, no layout read; the estimate was ~15 % short on wide
        // letters, so "maybe" and "the" ran together: Marcy 2026-10-19, "maybethe"; quote-ok: text on screen)
        const sx = Math.max(x0 - 4, sylRight + SYL_GAP)
        syl = el(doc, 'span', 's' + (v ? ' ' + v : ''), syls)
        syl.textContent = n.syl
        syl.style.transform = 'translateX(' + r1(sx) + 'px)'
        sylRight = sx + sylWidth(n.syl)
      } else if (n.ext && x1 - 2 > sylRight + 3) sv(doc, 'line', { x1: Math.max(x0 - 8, sylRight + 3), x2: x1, y1: SYL_Y + 3, y2: SYL_Y + 3, class: 'ext' }, svg)
      items.push({ g, syl, i, cls: g.getAttribute('class'), sylCls: syl ? syl.className : '' })
    })
    // the words along the pitch line where the notes are unsure (rap, speech: Marcy 2026-12-19, a learned Sure Shot
    // showed the line without its words, while its first play had them): each sung syllable at its time
    lineSyls = []
    sylNow = -2
    sylRight = -1e9
    const inLine = (t) => gated.song === 'line' || lineSpans.some((r) => t >= r.t0 && t < r.t1)
    // loop: NOT-WORTH — the song's syllables (hundreds), once per build
    for (const sy of (doc2.syllables || [])) {
      if (!sy.text || !inLine(sy.t)) continue
      const v = opts.voice && sy.line != null ? opts.voice(sy.line) : ''
      const sx = Math.max(x(sy.t), sylRight + SYL_GAP)
      const span = el(doc, 'span', 's' + (v ? ' ' + v : ''), syls)
      span.textContent = sy.text
      span.style.transform = 'translateX(' + r1(sx) + 'px)'
      sylRight = sx + sylWidth(sy.text)
      lineSyls.push({ syl: span, t: sy.t, end: sy.end, cls: span.className })
    }
    built = 'notes:' + (st.key || '') + ':' + (entry && entry.created)
    drawGems()
  }

  function respan() { spans = drawn && doc2 ? M.staffSpans(drawn.notes, drawn.runs, doc2.syllables, sung) : null }

  // the pitch line inside the staff box (M.roomRuns): ledger lines where it runs above or below the staff, and
  // beyond the box's room it runs along the edge, dashed, with a small arrow where it leaves (never cut off
  // silently, never into the label row)
  function drawRuns(svg, runs, x, cls) {
    const fitted = M.roomRuns(runs)
    // loop: NOT-WORTH — the line's ledger stretches, once per build or new piece
    for (const l of fitted.ledgers) sv(doc, 'line', { x1: r1(x(l.t0) - 5), x2: r1(x(l.t1) + 5), y1: yOf(l.pos), y2: yOf(l.pos), class: 'ledger' }, svg)
    // loop: NOT-WORTH — the line's voiced runs (hundreds), once per build or new piece
    for (const run of fitted.runs) {
      let d = ''
      // loop: NOT-WORTH — a run's points
      for (let k = 0; k < run.pts.length; k++) d += (k ? 'L' : 'M') + x(run.pts[k][0]) + ' ' + r1(yOf(run.pts[k][1])) + ' '
      sv(doc, 'path', { d, class: cls + (run.out ? ' out' : '') }, svg)
    }
    // loop: NOT-WORTH — where the line leaves the room (a few per song)
    for (const mk of fitted.marks) {
      const mx = x(mk.t)
      sv(doc, 'path', { d: markPath(mx, yOf(mk.pos), mk.dir, 4), class: 'pl-mark' + (cls.includes('first') ? ' first' : '') }, svg)
    }
  }

  // first play: the pitch line of every piece heard so far, on a treble-8 staff (a voice is placed by
  // its own median once enough of it is there), redrawn when a piece arrives
  function buildLine() {
    const line = M.mergePitch(pieces)
    const clef = M.clefFor(line ? line.v.map((v, i) => ({ midi: Math.round(v / 10), t: i, end: v > 0 ? i + 1 : i })) : [])
    drawFixed(clef, 0)
    const W = Math.ceil((duration || (line ? line.t0 + line.v.length * line.hop + 4 : 10)) * pps()) + 40
    strip.replaceChildren()
    strip.style.width = W + 'px'
    const svg = sv(doc, 'svg', { class: 'sn-svg', width: W, height: STAFF_H }, strip)
    drawRuns(svg, M.pitchRuns(line, clef, 0, null), (t) => r1(t * pps()), 'pl first')
    drawn = null
    spans = null
    items = []
    built = 'line:' + pieces.length + ':' + (st.key || '')
    drawGems()
  }

  // --- the rhythm-game lanes: the song's drum hits as gems on the strip (same animation as the notes) ---
  const partOn = (p) => (chordsOf[p].length > 0 && chordsKey[p] === st.key) || (leadOf[p].length > 0 && leadKey[p] === st.key)
  const lanesOn = () => ((drums.length > 0 && drumsKey === st.key) || (bass.length > 0 && bassKey === st.key) || PARTS.some(partOn) || (bandOf.length > 0 && bandKey === st.key)) && m.band !== 'off' && !root.classList.contains('over')   // (a song with no lyrics: its band shows under an empty staff, 2026-12-20)
  // the rows this song uses, top to bottom; their labels, the pads, the lanes' and the band's height follow them
  function layoutRows() {
    // cache: OK — key=row id; invalidated=each layoutRows (a local); bound=the song's rows
    const used = new Set()
    if (drumsKey === st.key) for (const h of drums) used.add(LANE_NAMES[h[1]])   // loop: NOT-WORTH — once per strip build
    if (bassKey === st.key && bass.length) used.add('bass')
    // 0.15.142: the instruments the song's parts hold (engine 0.2.38, voted per song: band-instruments.js). 0.15.144: every
    // part's chords and notes go to the row of the instrument playing at their time, when that instrument is not the
    // part's own kind (an orchestra's cellos land in the separator's guitar part, a horn in its piano part): one row per
    // such instrument, shared by the parts. A part's own kind (guitar; piano, organ, synth pad) stays in its row; what no
    // instrument was heard over stays where it is ('Other' for the other part)
    // 0.15.145: the song written out by instrument (the band pass): one row per instrument it plays, named, in place of
    // the parts' estimated rows and the bass row; the drum lanes stay
    // the rows (with their tab and chords) worked out once per song's notes, not on every redraw (a stream redraws each hop)
    if (bandRowsOf !== bandOf) { bandRowsOf = bandOf; bandRowsAll = bandOf.length ? BI.bandRows(bandOf) : [] }
    bandRowsNow = bandKey === st.key ? bandRowsAll : []
    // loop: NOT-WORTH — the song's instruments (a handful), once per strip build
    for (const r of bandRowsNow) used.add('band:' + r.label)
    const voted = !bandRowsNow.length && instrKey === st.key && instrOf.length ? BI.vote(instrOf) : [[], [], []]
    rowOf = new Map()
    // cache: OK — key=family; invalidated=each layoutRows (a local); bound=eight families
    const famSecs = new Map(), famLabel = new Map()
    // loop: NOT-WORTH — three parts' few voted instruments, once per strip build
    voted.forEach((vs) => vs.forEach((v) => { if ((famSecs.get(v.family) || 0) < v.seconds) { famSecs.set(v.family, v.seconds); famLabel.set(v.family, v.label) } }))
    const OWN = [[0], [1, 2, 3], []]
    // loop: NOT-WORTH — the three parts' chords and notes, once per strip build
    if (bandRowsNow.length) used.delete('bass')
    if (!bandRowsNow.length) PARTS.forEach((p, k) => {
      const ch = chordsKey[p] === st.key ? chordsOf[p] : [], ld = leadKey[p] === st.key ? leadOf[p] : []
      for (const [items, home] of [[ch, p], [ld, p === 'guitar' ? 'guitarL' : p]]) {
        for (const c of items) {
          const f = voted[k].length ? BI.familyAt(instrOf, voted, k, (c[0] + c[1]) / 2) : -1
          const id = f >= 0 && !OWN[k].includes(f) ? 'fam:' + f : home
          if (id !== home) rowOf.set(c, id)
          used.add(id)
        }
      }
    })
    // a part's name only from the families that part can hold (a chorused guitar can read as bells: the guitar rows
    // take guitar names only; the keys row piano, organ or synth pad)
    // loop: NOT-WORTH — a part's few voted instruments, twice per strip build
    const nameOf = (part) => { const v = voted[part].find((x) => OWN[part].includes(x.family)); return v ? v.label : '' }
    // 0.15.155 (Marcy 2026-12-20: tab on the first play too): the live bass and the guitar's lead lines (heard ahead by the
    // look-ahead) drawn as tab as they come in, before the song's whole band is written out; worked out once per new list
    liveTab.bass = null; liveTab.guitarL = null
    if (!bandRowsNow.length && bassKey === st.key && bass.length) {
      if (liveTabOf.bass !== bass) { liveTabOf.bass = bass; liveTabAll.bass = TAB.assign(bass, TAB.BASS) }
      liveTab.bass = liveTabAll.bass
    }
    const lg = !bandRowsNow.length && leadKey.guitar === st.key ? leadOf.guitar : []
    if (lg.length) {
      // loop: NOT-WORTH — the guitar's lead notes, once per new list (cached below)
      if (liveTabOf.guitarL !== lg) { liveTabOf.guitarL = lg; liveTabAll.guitarL = TAB.assign(lg.filter((n) => !rowOf.get(n)), TAB.GUITAR) }
      liveTab.guitarL = liveTabAll.guitarL.length ? liveTabAll.guitarL : null
    }
    const rows = []
    // loop: NOT-WORTH — eight rows (and the song's few instruments), once per strip build
    for (const r0 of ROWS) {
      const r = liveTab[r0[0]] ? [r0[0], r0[1], (r0[0] === 'bass' ? 4 : 6) * TAB_GAP + 6, r0[0] + ' tab'] : r0
      // loop: NOT-WORTH — the song's instruments (a handful), once per strip build
      if (r[0] === 'bass') for (const b of bandRowsNow) rows.push(['band:' + b.label, b.name, b.tab ? b.strings * TAB_GAP + 6 : CHORD_H, 'band' + (b.tab ? ' tab' : ''), b.full])
      if (r[0] === 'other') for (const f of [...famSecs.keys()].sort((a, b) => famSecs.get(b) - famSecs.get(a))) rows.push(['fam:' + f, famLabel.get(f), CHORD_H, 'other'])
      rows.push(r)
    }
    rowY = {}
    labels.textContent = ''
    let y = 0
    // loop: NOT-WORTH — the song's rows, once per strip build
    for (const [id, label, h, cls, full] of rows) {
      if (!used.has(id)) continue
      rowY[id] = y
      const d = el(doc, 'div', 'sn-lane ' + (cls || id) + (h === CHORD_H ? ' chords' : ''), labels)
      const named = id === 'keys' ? nameOf(1) : (id === 'guitar' || id === 'guitarL') ? nameOf(0) : ''
      d.textContent = id === 'keys' && named ? named : label
      if (named) d.title = named
      if (full) d.title = full
      d.style.height = d.style.lineHeight = h + 'px'
      y += h
    }
    // loop: NOT-WORTH — three pads, once per strip build
    LANE_NAMES.forEach((n, i) => { pads[i].hidden = !(n in rowY); if (n in rowY) pads[i].style.top = (rowY[n] + 2) + 'px' })
    lanesBg.style.height = y + 'px'
    box.style.height = y ? (LANES_Y + y + 4) + 'px' : ''
    return y
  }
  // the bass notes' pitch range on this song (its lowest at the lane's bottom)
  let bassLo = 28, bassHi = 52
  function bassBar(n) {
    const y = rowY.bass + 3 + (1 - (n[2] - bassLo) / Math.max(1, bassHi - bassLo)) * (BASS_H - 10)
    return sv(doc, 'rect', { x: r1(n[0] * LANE_PPS), y: r1(y), width: r1(Math.max(4, (n[1] - n[0]) * LANE_PPS - 2)), height: 4, rx: 2, class: 'gem bass' }, gems)
  }
  function leadBar(part, n, lo, hi) {
    const y = rowY[rowOf.get(n) || (part === 'guitar' ? 'guitarL' : part)] + 2 + (1 - (n[2] - lo) / Math.max(1, hi - lo)) * (CHORD_H - 8)
    return sv(doc, 'rect', { x: r1(n[0] * LANE_PPS), y: r1(y), width: r1(Math.max(4, (n[1] - n[0]) * LANE_PPS - 2)), height: 3, rx: 1.5, class: 'gem lead ' + part }, gems)
  }
  // a band-pass note in its instrument's row, high notes higher (the row spans the instrument's range on this song)
  function bandBar(b, n) {
    const y = rowY['band:' + b.label] + 2 + (1 - (n[2] - b.lo) / Math.max(1, b.hi - b.lo)) * (CHORD_H - 8)
    return sv(doc, 'rect', { x: r1(n[0] * LANE_PPS), y: r1(Math.max(rowY['band:' + b.label] + 1, Math.min(rowY['band:' + b.label] + CHORD_H - 4, y))), width: r1(Math.max(3, (n[1] - n[0]) * LANE_PPS - 1)), height: 3, rx: 1.5, class: 'gem lead band' }, gems)
  }
  // 0.15.151: a guitar or the bass as tab: its strings (the highest on top, as tab is read) and each note's fret on its
  // string where it starts; a note held past TAB_HOLD_S s draws a faint line for as long as it rings
  function tabRow(b, W) { tabAt(rowY['band:' + b.label], b.strings, b.tab, W) }
  function tabAt(rowTop, strings, tab, W) {
    const top = rowTop + 3 + TAB_GAP / 2
    const yOf = (s) => top + (strings - 1 - s) * TAB_GAP
    // loop: NOT-WORTH — four or six strings, once per strip build
    for (let s = 0; s < strings; s++) sv(doc, 'rect', { x: 0, y: r1(yOf(s) - 0.5), width: W, height: 1, class: 'tabline' }, gems)
    // loop: NOT-WORTH — the instrument's notes (≤ a few thousand), once per strip build
    for (const n of tab) {
      const x = r1(n.t * LANE_PPS), w = 5 + 6 * String(n.f).length
      if (n.end - n.t > TAB_HOLD_S) sv(doc, 'rect', { x: r1(x + w), y: r1(yOf(n.s) - 0.75), width: r1(Math.max(2, (n.end - n.t) * LANE_PPS - w - 1)), height: 1.5, class: 'tabhold' }, gems)
      // the number on its own backing: the string line stops at it, as in printed tab
      sv(doc, 'rect', { x, y: r1(yOf(n.s) - 5.5), width: w, height: 11, rx: 3, class: 'tabpill' }, gems)
      sv(doc, 'text', { x: r1(x + w / 2), y: r1(yOf(n.s) + 3.5), class: 'tabnum' }, gems).textContent = String(n.f)
    }
  }
  // 0.15.153: a pad, strings or keys that play chords: one block per chord, named (chord-name.js), as a player reads them
  function bandChord(b, c) {
    const x = r1(c[0] * LANE_PPS), w = r1(Math.max(6, (c[1] - c[0]) * LANE_PPS - 2)), y = rowY['band:' + b.label] + 2
    sv(doc, 'rect', { x, y, width: w, height: CHORD_H - 4, rx: 3, class: 'gem chord band' }, gems)
    // the name at the start and again every CHORD_NAME_EVERY px of a long chord: the chord under the playhead always shows its name
    // loop: NOT-WORTH — a chord's few repeats (≤ its length / 1.5 s), once per strip build
    for (let dx = 5; dx + 12 < w; dx += CHORD_NAME_EVERY) sv(doc, 'text', { x: r1(x + dx), y: y + CHORD_H - 9, class: 'chord-name' + (dx > 5 ? ' again' : '') }, gems).textContent = c[2]
  }
  function chordBlock(part, c) {
    const x = r1(c[0] * LANE_PPS), w = r1(Math.max(6, (c[1] - c[0]) * LANE_PPS - 2)), y = rowY[rowOf.get(c) || part] + 2
    sv(doc, 'rect', { x, y, width: w, height: CHORD_H - 4, rx: 3, class: 'gem chord ' + part }, gems)
    if (w >= 16) sv(doc, 'text', { x: r1(x + 4), y: y + CHORD_H - 9, class: 'chord-name' }, gems).textContent = PITCH[c[2]] + ['', 'm', '5'][c[3]]
  }
  function gem(h) {
    const x = r1(h[0] * LANE_PPS)
    return sv(doc, 'rect', { x: r1(x - 5), y: rowY[LANE_NAMES[h[1]]] + 2, width: 10, height: LANE_H - 4, rx: 3, class: 'gem ' + LANE_NAMES[h[1]] }, gems)
  }
  function drawGems() {
    if (gems) { gems.remove(); gems = null }
    if (lanim) { lanim.cancel(); lanim = null }
    gemEls = []
    drumAt = -1
    root.classList.toggle('drums', lanesOn())
    if (!lanesOn()) { box.style.height = ''; return }
    const rowsH = layoutRows()
    const dr = drumsKey === st.key ? drums : []
    const bs = bassKey === st.key ? bass : []
    const lastT = Math.max(dr.length ? dr[dr.length - 1][0] : 0, bs.length ? bs[bs.length - 1][1] : 0)
    const W = Math.ceil(Math.max(duration, lastT + 4) * LANE_PPS) + 40
    lstrip.style.width = W + 'px'
    gems = sv(doc, 'svg', { class: 'sn-gems', width: W, height: rowsH }, lstrip)
    // loop: NOT-WORTH — the song's instruments and their notes (≤ a few thousand), once per strip build
    // loop: NOT-WORTH — the song's instruments (a handful) and their chords or notes, once per strip build
    for (const b of bandRowsNow) { if (b.tab) tabRow(b, W); else if (b.chords) for (const c of b.chords) bandChord(b, c); else for (const n of b.notes) bandBar(b, n) }
    // loop: NOT-WORTH — the song's chords per part (≤ a few hundred), once per strip build
    if (!bandRowsNow.length) for (const part of PARTS) {
      if (chordsKey[part] === st.key) for (const c of chordsOf[part]) chordBlock(part, c)
      if (leadKey[part] === st.key && leadOf[part].length) {
        // loop: NOT-WORTH — the part's lead notes, once per strip build
        const ms = leadOf[part].map((n) => n[2]).sort((a, b) => a - b)
        const lo = ms[Math.floor(ms.length * 0.02)], hi = Math.max(lo + 5, ms[Math.ceil(ms.length * 0.98) - 1])
        // (the guitar's own lead lines as tab, 0.15.155; a line moved to another instrument's row stays a bar)
        for (const n of leadOf[part]) if (!(part === 'guitar' && liveTab.guitarL && !rowOf.get(n))) leadBar(part, n, lo, hi)
        if (part === 'guitar' && liveTab.guitarL) tabAt(rowY.guitarL, 6, liveTab.guitarL, W)
      }
    }
    // loop: NOT-WORTH — the song's hits (≤ a few thousand), once per strip build
    gemEls = dr.map(gem)
    if (liveTab.bass) tabAt(rowY.bass, 4, liveTab.bass, W)
    else if (bs.length && !bandRowsNow.length) {
      // loop: NOT-WORTH — the song's bass notes (≤ a few thousand), once per strip build
      const ms = bs.map((n) => n[2]).sort((a, b) => a - b)
      bassLo = ms[Math.floor(ms.length * 0.02)]
      bassHi = Math.max(bassLo + 5, ms[Math.ceil(ms.length * 0.98) - 1])
      // loop: NOT-WORTH — the song's bass notes, once per strip build
      bs.forEach(bassBar)
    }
  }
  // a hop's new hits on a first play: into the sorted list, their gems added (a rebuild only when one lands before the last)
  function addDrums(fresh) {
    if (!fresh.length) return
    const last = drums.length ? drums[drums.length - 1][0] : -1
    drums = drums.concat(fresh).sort((a, b) => a[0] - b[0])
    if (!gems || fresh.some((h) => h[0] < last)) { drawGems(); return }
    // loop: NOT-WORTH — one hop's hits (a few)
    for (const h of fresh) gemEls.push(gem(h))
  }
  // the hits at the playhead: each lane's pad bursts and its gem dims; one timeout to the next hit while playing
  function drumTick(t) {
    if (drumWake) { clearTimeout(drumWake); drumWake = 0 }
    if (!gemEls.length || !lanesOn()) return
    let at = -1
    // loop: NOT-WORTH — binary search over the hits, per hit
    for (let lo = 0, hi = drums.length - 1; lo <= hi;) { const mid = (lo + hi) >> 1; if (drums[mid][0] <= t) { at = mid; lo = mid + 1 } else hi = mid - 1 }
    if (at !== drumAt) {
      // loop: NOT-WORTH — the hits passed since the last tick (one or a few; a seek re-marks without bursting)
      for (let i = Math.max(0, Math.min(drumAt, at) + 1); i <= Math.max(drumAt, at); i++) {
        const passed = i <= at
        if (gemEls[i]) gemEls[i].classList.toggle('past', passed)
        // lifetime: OK — a 180 ms one-shot per hit (transform and opacity: compositor), finished on its own
        if (passed && i > drumAt && t - drums[i][0] < 0.12 && !reduced()) pads[drums[i][1]].animate([{ transform: 'scale(1.9)', opacity: 1 }, { transform: 'scale(1)', opacity: 0.35 }], { duration: 180, easing: 'ease-out' })
      }
      drumAt = at
    }
    if (!opts.playing() || doc.visibilityState !== 'visible' || at + 1 >= drums.length) return
    // loop: NOT-WORTH — one-shot at the next hit, re-planned from the clock each time
    // lifetime: OK — at most one pending (drumWake); cleared on every re-plan, pause, hide and a new song
    drumWake = setTimeout(() => { drumWake = 0; drumTick(opts.time()) }, Math.max(8, (drums[at + 1][0] - t) * 1000))
  }

  // --- moving: one compositor animation; re-synced only when it drifts ---
  function stripX(t) { return (box.clientWidth || 600) * headAt() - gutter - t * pps() }
  // the song time the staff shows at t (M.viewWindow), from the width place() last read
  const reduced = () => !!(opts.reducedMotion && opts.reducedMotion())
  const windowAt = (t) => M.viewWindow(t, { width: boxW, gutter, pps: pps(), headAt: headAt(), paged: reduced() })
  function place(t) {
    const w = box.clientWidth || 600
    boxW = w
    head.style.transform = 'translateX(' + r1(w * headAt()) + 'px)'
    if (opts.reducedMotion && opts.reducedMotion()) {
      // pages: the strip stays put until the playhead reaches the page's end; the playhead steps
      const span = Math.max(1, (w - gutter) / pps())
      const p = Math.floor(t / span)
      if (anim) { anim.cancel(); anim = null }
      if (p !== page) { page = p; strip.style.transform = 'translateX(' + r1(-p * span * pps()) + 'px)' }
      head.style.transform = 'translateX(' + r1(gutter + (t - p * span) * pps()) + 'px)'
      placeLanes(t, false, null)
      return
    }
    page = -1
    const playing = opts.playing() && doc.visibilityState === 'visible'
    const end = Math.max(t + 1, duration || t + 600)
    if (!anim) {
      // lifetime: OK — one Web Animation at a time (stopAnim cancels it on a rebuild, a relayout, the band off or reduced motion)
      animFrom = t
      animEpoch = opts.epoch ? opts.epoch() : 0
      anim = strip.animate([{ transform: 'translateX(' + r1(stripX(t)) + 'px)' }, { transform: 'translateX(' + r1(stripX(end)) + 'px)' }],
        { duration: (end - t) * 1000, easing: 'linear', fill: 'both' })
      if (!playing) anim.pause()
      placeLanes(t, playing, null)
      return
    }
    // on the song clock (0.15.62): the strip runs at the clock's own speed and eases any drift in, so it
    // never steps back while the clock eases (it snapped back up to 2x a second before); it jumps only
    // on the clock's discontinuity (a seek, a new song) or a drift no easing would close
    const want = (t - animFrom) * 1000
    const ep = opts.epoch ? opts.epoch() : 0
    const fit = M.followRate((anim.currentTime || 0) / 1000, want / 1000, opts.rate ? opts.rate() : 1, ep !== animEpoch || !playing)
    animEpoch = ep
    if (fit.snap) anim.currentTime = want
    if (anim.playbackRate !== fit.rate) anim.playbackRate = fit.rate
    if (playing && anim.playState !== 'running') anim.play()
    else if (!playing && anim.playState === 'running') anim.pause()
    placeLanes(t, playing, fit)
  }
  function stopAnim() { if (anim) { anim.cancel(); anim = null } if (lanim) { lanim.cancel(); lanim = null } }
  // the lanes' strip: like the staff's, at LANE_PPS, on the same clock (snaps with it, eases at the same rate)
  function placeLanes(t, playing, fit) {
    laneView.style.left = gutter + 'px'
    // one hit line for the whole band: the lanes' head sits exactly under the staff's (same x, same moment)
    laneHead.style.transform = 'translateX(' + r1(boxW * headAt()) + 'px)'
    if (!gems) return
    const lx = (u) => r1(boxW * headAt() - gutter - u * LANE_PPS)
    if (reduced()) { if (lanim) { lanim.cancel(); lanim = null } lstrip.style.transform = 'translateX(' + lx(t) + 'px)'; return }
    const end = Math.max(t + 1, duration || t + 600)
    if (!lanim) {
      // lifetime: OK — one Web Animation at a time (stopAnim / drawGems cancel it)
      lanimFrom = t
      lanim = lstrip.animate([{ transform: 'translateX(' + lx(t) + 'px)' }, { transform: 'translateX(' + lx(end) + 'px)' }], { duration: (end - t) * 1000, easing: 'linear', fill: 'both' })
      if (!playing) lanim.pause()
      return
    }
    if (!fit || fit.snap) lanim.currentTime = (t - lanimFrom) * 1000
    const rate = fit ? fit.rate : 1
    if (lanim.playbackRate !== rate) lanim.playbackRate = rate
    if (playing && lanim.playState !== 'running') lanim.play()
    else if (!playing && lanim.playState === 'running') lanim.pause()
  }

  // the note being sung: its class at its start and end; one timeout to the next change while playing
  function mark(t) {
    if (!lay || m.band !== 'notes') return
    if (lineSyls.length) {
      // the word sung now along the pitch line, the ones before it past (class writes only on a change)
      let at = -1
      // loop: NOT-WORTH — binary search over the placed words, per frame
      for (let lo = 0, hi = lineSyls.length - 1; lo <= hi;) { const mid = (lo + hi) >> 1; if (lineSyls[mid].t <= t) { at = mid; lo = mid + 1 } else hi = mid - 1 }
      if (at !== sylNow) {
        sylNow = at
        // loop: NOT-WORTH — the placed words, on a word change only
        for (let i = 0; i < lineSyls.length; i++) {
          const it = lineSyls[i]
          const c = it.cls + (i === at && t < it.end + 0.15 ? ' now' : i <= at ? ' past' : '')
          if (it.syl.className !== c) it.syl.className = c
        }
      }
    }
    const at = M.noteAt(lay, t)
    if (at !== nowIdx) {
      nowIdx = at
      // loop: NOT-WORTH — the drawn notes, on a note change only (a few per second at most), class writes only for the ones whose state changed
      for (const it of items) {
        const state = it.i === at ? ' now' : lay.notes[it.i].end <= t ? ' past' : ''
        const c = it.cls + state
        if (it.g.getAttribute('class') !== c) { it.g.setAttribute('class', c); if (it.syl) it.syl.className = it.sylCls + state }
      }
    }
    // the label says what the staff shows (M.labelAt): "no singing here" over an empty window, the
    // pitch-line clause only with a run in view; its ⓘ explains the quiet one (the mode's own ⓘ comes first)
    const seen = spans ? M.seenIn(spans, windowAt(t)) : null
    const lab = M.labelAt(m, M.regionAt(gated && gated.regions, t), seen)
    // (first play's notes: "Listening and learning" keeps the label while the part at the playhead has none yet)
    if (!live && label.textContent !== lab) {
      label.textContent = lab
      label.hidden = !lab
      info.set(m.info || (seen && !seen.sung ? M.QUIET.info : ''))
    }
  }
  function schedule(t) {
    if (wake) { clearTimeout(wake); wake = 0 }
    if (!lay || m.band !== 'notes' || !opts.playing() || doc.visibilityState !== 'visible') return
    const next = Math.min(M.nextChange(lay, gated && gated.regions, t + 0.005), spans ? M.nextSeen(spans, t + 0.005, windowAt(t + 0.005), reduced()) : Infinity)
    if (next === Infinity) return
    // loop: NOT-WORTH — one-shot at the next note start or end, re-planned from the clock each time
    // lifetime: OK — at most one pending (wake); cleared on every re-plan, pause, hide and a new song
    wake = setTimeout(() => { wake = 0; const now = opts.time(); mark(now); schedule(now) }, Math.max(10, (next - t) * 1000))
  }

  function setTime() {
    if (m.band !== 'notes' && m.band !== 'line') return
    if (root.offsetParent === null) { stopAnim(); if (wake) { clearTimeout(wake); wake = 0 } if (drumWake) { clearTimeout(drumWake); drumWake = 0 } return }   // folded away or hidden
    const t = opts.time()
    place(t)
    mark(t)
    schedule(t)
    drumTick(t)
    listenNote(t)
  }

  // first play: "Listening and learning" while the part at the playhead has no line yet (M.listening): it
  // takes the label's place and the ⓘ, the dots show; the dots hold still while the song is paused or the
  // window hidden. Re-checked on the 2/s time pushes and on every state push (a piece arrived: off).
  function listenNote(t) {
    const L = M.listening(m, pieces, t, Number(st.end) || 0, entry && entry.partial ? entry.covered : null)
    root.classList.toggle('still', !(opts.playing() && doc.visibilityState === 'visible'))
    if (L === live) return
    live = L
    root.classList.toggle('listening', !!L)
    liveDot.hidden = headDot.hidden = !L
    label.textContent = L ? L.label : m.label
    label.hidden = !label.textContent
    const inf = L ? L.info : (m.info || '')
    info.set(inf)
  }

  // --- state from main ---
  function setState(next) {
    const s = next || { on: false }
    if ('entry' in s) entry = s.entry || null
    if ('pitch' in s) pieces = Array.isArray(s.pitch) ? s.pitch.slice() : []
    // main's new pieces of the same song, appended where they go (a stale delta for another count is dropped)
    else if (Array.isArray(s.pitchAdd) && s.key === st.key && s.pitchFrom === pieces.length) pieces = pieces.concat(s.pitchAdd)
    if ('sung' in s) sung = Array.isArray(s.sung) ? s.sung : []
    if (s.key !== st.key) { nowIdx = -2 }
    st = s
    duration = Number(opts.duration ? opts.duration() : 0) || 0
    // every timed sung syllable represented where its pitch was heard (M.fillNotes: split / pitch notes, drawn faded)
    doc2 = entry ? M.fillNotes(M.expand(entry)) : null
    gated = doc2 ? M.gate(doc2) : null
    lay = doc2 ? M.layout(doc2, gated) : null
    m = M.mode(Object.assign({}, s, { doc: doc2, gate: gated, pitch: pieces }))
    root.dataset.mode = m.band
    const showsStaff = m.band === 'notes' || m.band === 'line'
    const place = s.place === 'over' ? 'over' : 'band'
    root.classList.toggle('over', showsStaff && place === 'over')
    // the placement buttons and the staff always show while Sheet notes is on (Marcy 2026-10-18: never hidden
    // arbitrarily): a song with nothing to draw gets an empty staff and its message
    placeSeg.hidden = false
    // loop: NOT-WORTH — two buttons, per state push
    for (const b of placeBtns) b.setAttribute('aria-pressed', String(b.dataset.place === place))
    label.textContent = m.label
    label.hidden = !m.label
    msg.textContent = m.text
    msg.hidden = !m.text
    live = null
    liveDot.hidden = headDot.hidden = true
    root.classList.remove('listening')
    info.set(m.info || '')
    box.hidden = m.band === 'off'
    const want = m.band === 'notes' ? 'notes:' + (s.key || '') + ':' + (entry && entry.created) : m.band === 'line' ? 'line:' + pieces.length + ':' + (s.key || '') : ''
    if (want && want !== built) {
      stopAnim()
      if (m.band === 'notes') buildNotes()
      else buildLine()
      nowIdx = -2
    } else if ('sung' in s && m.band === 'notes') respan()
    if (!want) { drawn = null; spans = null; stopAnim(); if (built !== 'empty' && m.band !== 'off') { drawFixed('treble8', 0); strip.replaceChildren() } built = m.band === 'off' ? '' : 'empty'; drawGems() }
    if (lanesOn() !== root.classList.contains('drums')) drawGems()
    if (opts.onLayout) opts.onLayout()
    setTime()
  }

  // lifetime: OK — one visibilitychange listener for the band's life (the window's)
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState !== 'visible') { if (anim && anim.playState === 'running') anim.pause(); if (lanim && lanim.playState === 'running') lanim.pause(); if (wake) { clearTimeout(wake); wake = 0 } if (drumWake) { clearTimeout(drumWake); drumWake = 0 } root.classList.add('still') }
    else setTime()
  })

  return {
    el: root,
    setState,
    // the meter's figures (game-guard.js parseMeter), or null to hide it
    setGpu(g) {
      gpu.hidden = !g
      if (!g) return
      const pct = (v, of) => Math.max(0, Math.min(100, of > 0 ? 100 * v / of : 0)).toFixed(1) + '%'
      gpu.dataset.level = g.level
      gpuUse.own.style.width = pct(g.ownSm, 100)
      gpuUse.other.style.width = pct(g.otherSm, 100)
      gpuUse.val.textContent = Math.round(g.util) + '%'
      gpuMem.own.style.width = pct(g.ownMb, g.totalMb)
      gpuMem.other.style.width = pct(g.otherMb, g.totalMb)
      gpuMem.val.textContent = (g.usedMb / 1024).toFixed(1) + ' GB'
      const why = g.level === 'taken' ? 'Another program is using the graphics card: precise timing waits for it. ' : g.level === 'tight' ? 'The graphics card is busy: words may arrive late. ' : 'Plenty of room on the graphics card. '
      gpu.title = why + 'Card ' + Math.round(g.util) + '% (Sonata ' + Math.round(g.ownSm) + '%, other programs ' + Math.round(g.otherSm) + '%) · memory ' + (g.usedMb / 1024).toFixed(1) + ' of ' + (g.totalMb / 1024).toFixed(1) + ' GB (Sonata ' + (g.ownMb / 1024).toFixed(1) + ' GB)'
      gpu.setAttribute('aria-label', 'Graphics card: ' + gpu.title)
    },
    setTime,
    // the instruments in the song's parts (main's 'lyrics-instruments': a song's on a new song, a play's new ones as heard)
    setInstruments(d) {
      if (!d || !Array.isArray(d.windows)) return
      // loop: NOT-WORTH — the windows sent (a song's, once; a hop's few), checked once
      const ok = d.windows.filter((w) => Array.isArray(w) && Number.isFinite(w[0]) && Number.isFinite(w[1]) && Number.isInteger(w[2]) && Number.isInteger(w[3]))
      if (!d.add) { instrKey = d.key; instrOf = ok } else if (d.key === instrKey) instrOf = instrOf.concat(ok); else return   // a late add of an older song: dropped
      drawGems()
      setTime()
    },
    // the song's whole band by instrument (main's 'lyrics-band': the song's notes on a new song, all of them once its band pass ends)
    setBand(d) {
      if (!d || !Array.isArray(d.notes)) return
      bandKey = d.key
      // loop: NOT-WORTH — the song's notes, checked once when they come
      bandOf = d.notes.filter((n) => Array.isArray(n) && Number.isFinite(n[0]) && Number.isFinite(n[1]) && Number.isInteger(n[2]) && typeof n[3] === 'string')
      drawGems()
      setTime()
    },
    // the song's guitar or keys single-note lines (main's 'lyrics-guitar-lead' / 'lyrics-keys-lead')
    setLead(part, d) {
      if (!d || !Array.isArray(d.notes) || !(part in leadOf)) return
      // loop: NOT-WORTH — the notes sent (a song's, once; a hop's few), checked once
      const ok = d.notes.filter((n) => Array.isArray(n) && Number.isFinite(n[0]) && Number.isFinite(n[1]) && Number.isInteger(n[2]))
      if (d.add && d.key !== leadKey[part]) return   // a late add of an older song: dropped (main sends each song's lanes whole first)
      if (!d.add) { leadKey[part] = d.key; leadOf[part] = ok.slice().sort((a, b) => a[0] - b[0]) } else { leadOf[part] = leadOf[part].concat(ok).sort((a, b) => a[0] - b[0]) }
      drawGems()
      setTime()
    },
    // the song's guitar or keys chords (main's 'lyrics-guitar' / 'lyrics-keys'), like the bass
    setChords(part, d) {
      if (!d || !Array.isArray(d.chords) || !(part in chordsOf)) return
      // loop: NOT-WORTH — the chords sent (a song's, once; a hop's few), checked once
      const ok = d.chords.filter((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Number.isInteger(c[2]))
      if (d.add && d.key !== chordsKey[part]) return   // a late add of an older song: dropped
      if (!d.add) { chordsKey[part] = d.key; chordsOf[part] = ok.slice().sort((a, b) => a[0] - b[0]) } else { chordsOf[part] = chordsOf[part].concat(ok).sort((a, b) => a[0] - b[0]) }
      drawGems()
      setTime()
    },
    // the song's bass notes (main's 'lyrics-bass': all of a song's on a new song, a first play's new ones as heard)
    setBass(d) {
      if (!d || !Array.isArray(d.notes)) return
      // loop: NOT-WORTH — the notes sent (a song's, once; a hop's few), checked once
      const ok = d.notes.filter((n) => Array.isArray(n) && Number.isFinite(n[0]) && Number.isFinite(n[1]) && Number.isInteger(n[2]))
      if (d.add && d.key !== bassKey) return   // a late add of an older song: dropped
      if (!d.add) { bassKey = d.key; bass = ok.slice().sort((a, b) => a[0] - b[0]) } else { bass = bass.concat(ok).sort((a, b) => a[0] - b[0]) }
      drawGems()
      setTime()
    },
    // the song's drum hits (main's 'lyrics-drums': all of a song's on a new song, a first play's new ones as heard)
    setDrums(d) {
      if (!d || !Array.isArray(d.hits)) return
      // loop: NOT-WORTH — the hits sent (a song's, once; a hop's few), checked once
      const ok = d.hits.filter((h) => Array.isArray(h) && Number.isFinite(h[0]) && h[1] >= 0 && h[1] <= 2)
      if (d.add && d.key !== drumsKey) return   // a late add of an older song: dropped
      if (!d.add) { drumsKey = d.key; drums = d.add ? ok.slice() : ok.slice().sort((a, b) => a[0] - b[0]); drawGems() } else addDrums(ok)
      setTime()
    },
    // the layout changed (window resize, the band shown): the playhead and the strip from the clock again
    relayout() { stopAnim(); page = -1; setTime() },
    get mode() { return m.band },
    // the room the sung line opens for the staff: only "Over the sung line" with something to draw
    get room() { return M.placement(st, m.band, true).room },
    get on() { return !!st.on },
    // the song report (song-report.js): whether the staff draws notes for this line now (the caller checks the Studio shows)
    // loop: NOT-WORTH — the song's notes (hundreds), once per line lit (every few seconds), stops at the first
    hasNotes(line) { return m.band === 'notes' && !!doc2 && Array.isArray(doc2.notes) && doc2.notes.some((n) => n && n.line === line) },
    // for the UI checker: what is drawn and running
    debug() { return { drums: drums.length, gems: gemEls.length, mode: m.band, place: root.classList.contains('over') ? 'over' : 'band', label: label.textContent, msg: msg.textContent, info: info.info, listening: !!live, notes: items.length, paths: strip.querySelectorAll('path.pl').length, anim: anim ? anim.playState : 'none', wake: !!wake, gate: gated ? gated.song : null, clef: lay ? lay.clef : null } }
  }
}

module.exports = { createSheetBand, PPS, HEAD_AT, BASE, H, PLACES }
