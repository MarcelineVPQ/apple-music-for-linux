'use strict'
// Guitar and bass tab (0.15.151, Marcy 2026-12-20: play along and learn the song from it): the
// band pass's notes of a guitar or a bass, each on a string and fret a player would use. Standard tuning; the hand stays
// where it is (the fret nearest the last chord's), a chord's notes each on their own string, an open string when it is
// the near choice. Pure: the band draws what assign() gives (sheet-notes-ui.js).

const GUITAR = [40, 45, 50, 55, 59, 64]   // E2 A2 D3 G3 B3 E4, lowest string first
const BASS = [28, 33, 38, 43]             // E1 A1 D2 G2
const MAX_FRET = { 6: 22, 4: 20 }
const CHORD_S = 0.03
const STRETCH = 4   // frets one hand reaches in a chord                      // s: notes starting this close together are one chord

/** The tuning for a band-pass instrument label, or null (only guitars and the bass guitar get tab). */
function tuningFor(label) {
  const l = String(label || '')
  if (/(^|_)bass$/.test(l) && !/contrabass/.test(l)) return BASS
  if (/guitar/.test(l)) return GUITAR
  return null
}

/**
 * notes: [[onset s, offset s, midi, …]] -> [{ t, end, s, f, midi }] (s: string, 0 = the lowest; f: fret), in time order.
 * A note no string reaches (below the lowest open string, above the top fret) is left out.
 */
function assign(notes, tuning) {
  const max = MAX_FRET[tuning.length] || 22
  // loop: NOT-WORTH — one instrument's notes (≤ a few thousand), once per strip build (not per frame)
  const sorted = (notes || []).filter((n) => Array.isArray(n) && Number.isFinite(n[0]) && Number.isInteger(n[2])).slice().sort((a, b) => a[0] - b[0] || a[2] - b[2])
  const out = []
  let hand = null
  // loop: NOT-WORTH — one instrument's notes (≤ a few thousand), once per strip build
  for (let i = 0; i < sorted.length;) {
    const group = [sorted[i]]
    let j = i + 1
    while (j < sorted.length && sorted[j][0] - sorted[i][0] < CHORD_S) group.push(sorted[j++])
    i = j
    const used = new Set()
    const placed = []
    // the notes with the fewest strings that reach them first (a chord's lowest and highest notes)
    // loop: NOT-WORTH — one instrument's notes (≤ a few thousand), once per strip build (not per frame)
    const opts = (p) => tuning.map((open, s) => ({ s, f: p - open })).filter((o) => o.f >= 0 && o.f <= max)
    // loop: NOT-WORTH — one chord's notes (≤ 6)
    for (const n of group.map((n) => ({ n, o: opts(n[2]) })).sort((a, b) => a.o.length - b.o.length)) {
      // a chord stays in one hand's reach: within STRETCH frets of its other fretted notes (open strings anywhere); a note
      // that cannot be reached is left out, never put at fret 20 beside open strings (0.15.159)
      // loop: NOT-WORTH — a chord's ≤ 6 placed notes
      const fr = placed.filter((p) => p.f > 0).map((p) => p.f)
      // loop: NOT-WORTH — one note's ≤ 6 strings
      const free = n.o.filter((o) => !used.has(o.s) && (o.f === 0 || fr.every((f) => Math.abs(o.f - f) <= STRETCH)))
      if (!free.length) continue
      const cost = (o) => (hand == null ? o.f : o.f === 0 ? Math.min(Math.abs(hand), 2) : Math.abs(o.f - hand)) + o.f * 0.01
      // loop: NOT-WORTH — one instrument's notes (≤ a few thousand), once per strip build (not per frame)
      const best = free.reduce((a, b) => (cost(b) < cost(a) ? b : a))
      used.add(best.s)
      placed.push({ t: n.n[0], end: n.n[1], s: best.s, f: best.f, midi: n.n[2] })
    }
    // loop: NOT-WORTH — one instrument's notes (≤ a few thousand), once per strip build (not per frame)
    const fretted = placed.filter((p) => p.f > 0)
    // loop: NOT-WORTH — one instrument's notes (≤ a few thousand), once per strip build (not per frame)
    if (fretted.length) hand = fretted.reduce((a, p) => a + p.f, 0) / fretted.length
    // loop: NOT-WORTH — one instrument's notes (≤ a few thousand), once per strip build (not per frame)
    out.push(...placed.sort((a, b) => a.s - b.s))
  }
  return out
}

// 0.15.156: a chord heard on a first play (root pitch class, quality 0 major / 1 minor / 2 power) as the notes of its
// usual guitar shape: the E-shape or A-shape barre, whichever sits lower on the neck (E major open: 0 2 2 1 0 0)
const SHAPE = { E: [[0, 7, 12, 16, 19, 24], [0, 7, 12, 15, 19, 24], [0, 7, 12]], A: [[0, 7, 12, 16, 19], [0, 7, 12, 15, 19], [0, 7, 12]] }
function chordShape(root, quality) {
  const q = quality === 1 || quality === 2 ? quality : 0
  const e = 40 + ((root - 4 + 12) % 12), a = 45 + ((root - 9 + 12) % 12)
  const [base, iv] = e - 40 <= a - 45 ? [e, SHAPE.E[q]] : [a, SHAPE.A[q]]
  // loop: NOT-WORTH — a chord's ≤ 6 notes
  return iv.map((i) => base + i)
}

module.exports = { GUITAR, BASS, tuningFor, assign, chordShape }
