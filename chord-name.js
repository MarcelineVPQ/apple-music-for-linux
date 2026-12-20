'use strict'
// The chords an instrument plays (0.15.153): a pad, strings or keys hold several notes at once; the band shows the chord
// they make (Cm, Ab, Eb7) and where it changes, as a keyboard player reads it, instead of the notes stacked into a bar.
// Pure: the band draws what runs() gives (sheet-notes-ui.js).

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
// 0.15.162: the engine's chord qualities (BTC's vocabulary) as the suffix players read
const QUALITY = { maj: '', min: 'm', 7: '7', maj7: 'maj7', min7: 'm7', sus4: 'sus4', sus2: 'sus2', dim: 'dim', aug: 'aug', hdim7: 'm7b5', dim7: 'dim7', min6: 'm6', maj6: '6', 9: '9', maj9: 'maj9', min9: 'm9', 5: '5', minmaj7: 'm(maj7)', 11: '11', 13: '13' }
const suffixOf = (q) => (Object.prototype.hasOwnProperty.call(QUALITY, q) ? QUALITY[q] : null)
// chord shapes over their root: the simplest that explains what sounds wins (a triad before a seventh)
const SHAPES = [['', [0, 4, 7]], ['m', [0, 3, 7]], ['5', [0, 7]], ['7', [0, 4, 7, 10]], ['m7', [0, 3, 7, 10]],
  ['maj7', [0, 4, 7, 11]], ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]], ['dim', [0, 3, 6]]]
const STEP = 0.25        // s: the chord is read this often
const MIN_RUN = 0.5      // s: a chord shorter than this is a passing moment, joined to the one before
const POLY_SHARE = 0.4   // an instrument with this share of its notes sounding together with another plays chords

/** The chord name for pitch-class weights (12 numbers: how long each sounded), or '' for too little to name. */
function nameOf(w) {
  // loop: NOT-WORTH — one instrument's notes or one chord's twelve weights, once per song's band notes (cached by the band)
  const total = w.reduce((a, b) => a + b, 0)
  // loop: NOT-WORTH — one instrument's notes or one chord's twelve weights, once per song's band notes (cached by the band)
  if (total <= 0 || w.filter((x) => x > 0.05 * total).length < 2) return ''
  let best = null
  // loop: NOT-WORTH — 12 roots × 9 shapes, once per STEP of a chord instrument, once per strip build
  for (let r = 0; r < 12; r++) {
    for (const [suffix, iv] of SHAPES) {
      // loop: NOT-WORTH — one instrument's notes or one chord's twelve weights, once per song's band notes (cached by the band)
      const pcs = iv.map((i) => (r + i) % 12)
      if (w[r] <= 0) continue
      // loop: NOT-WORTH — one instrument's notes or one chord's twelve weights, once per song's band notes (cached by the band)
      const hit = pcs.reduce((a, p) => a + w[p], 0)
      const score = hit - 0.6 * (total - hit) - 0.08 * total * (iv.length - 2)
      if (!best || score > best.score) best = { score, name: NAMES[r] + suffix }
    }
  }
  return best && best.score > 0.4 * total ? best.name : ''
}

/** Whether an instrument's notes are mostly chords (several sounding at once). */
function playsChords(notes) {
  // loop: NOT-WORTH — one instrument's notes or one chord's twelve weights, once per song's band notes (cached by the band)
  const ns = (notes || []).slice().sort((a, b) => a[0] - b[0])
  let together = 0
  // loop: NOT-WORTH — one instrument's notes (≤ a few thousand), once per strip build
  for (let i = 0; i < ns.length; i++) if ((i > 0 && ns[i - 1][1] > ns[i][0] + 0.05) || (i + 1 < ns.length && ns[i + 1][0] < ns[i][1] - 0.05)) together++
  return ns.length > 0 && together >= POLY_SHARE * ns.length
}

/** notes: [[onset, offset, midi, …]] -> [[start, end, name]]: the chord sounding, one run per chord, in time order. */
function runs(notes) {
  // loop: NOT-WORTH — one instrument's notes or one chord's twelve weights, once per song's band notes (cached by the band)
  const ns = (notes || []).filter((n) => Array.isArray(n) && n[1] > n[0] && Number.isInteger(n[2]))
  if (!ns.length) return []
  // loop: NOT-WORTH — one instrument's notes or one chord's twelve weights, once per song's band notes (cached by the band)
  const end = Math.max(...ns.map((n) => n[1]))
  const steps = Math.ceil(end / STEP)
  const w = Array.from({ length: steps }, () => new Array(12).fill(0))
  // loop: NOT-WORTH — one instrument's notes, each over its few steps, once per strip build
  for (const n of ns) for (let k = Math.floor(n[0] / STEP); k < Math.min(steps, Math.ceil(n[1] / STEP)); k++) w[k][n[2] % 12] += Math.min(n[1], (k + 1) * STEP) - Math.max(n[0], k * STEP)
  const out = []
  // loop: NOT-WORTH — the song's length in quarter seconds (≤ ~1,000), once per strip build
  for (let k = 0; k < steps; k++) {
    const name = nameOf(w[k])
    const last = out[out.length - 1]
    if (last && last[2] === name && Math.abs(last[1] - k * STEP) < 1e-6) last[1] = (k + 1) * STEP
    else out.push([k * STEP, (k + 1) * STEP, name])
  }
  // a passing moment joins the chord before it; the silences ('') go
  const merged = []
  // loop: NOT-WORTH — the runs found (≤ a few hundred), once per strip build
  for (const r of out) {
    const last = merged[merged.length - 1]
    if (r[2] && r[1] - r[0] < MIN_RUN && last && last[2] && Math.abs(last[1] - r[0]) < 1e-6) last[1] = r[1]
    else if (last && last[2] === r[2] && Math.abs(last[1] - r[0]) < 1e-6) last[1] = r[1]
    else merged.push(r.slice())
  }
  // loop: NOT-WORTH — one instrument's notes or one chord's twelve weights, once per song's band notes (cached by the band)
  return spell(merged.filter((r) => r[2]))
}

// sharps or flats as the song's chords call for: a song in sharp keys (B, F#, C#) reads D#m, not Ebm
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
function spell(rs) {
  const root = (n) => NAMES.indexOf((/^[A-G][#b]?/.exec(n) || [''])[0])
  // loop: NOT-WORTH — the runs (≤ a few hundred), once per strip build
  const sharpish = rs.filter((r) => [1, 4, 6, 9, 11, 2].includes(root(r[2])) && !/m/.test(r[2].replace('maj', ''))).length
  const flattish = rs.filter((r) => [3, 5, 8, 10].includes(root(r[2])) && !/m/.test(r[2].replace('maj', ''))).length
  if (sharpish <= flattish) return rs
  // loop: NOT-WORTH — the same runs
  return rs.map((r) => { const i = root(r[2]); return [r[0], r[1], SHARP[i] + r[2].slice(NAMES[i].length)] })
}

module.exports = { nameOf, playsChords, runs, spell, NAMES, suffixOf }
