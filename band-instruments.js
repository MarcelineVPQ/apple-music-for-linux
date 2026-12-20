'use strict'
// The instruments in each band part (engine 0.2.38, instruments.py): the engine's windows
// [[t, end, part, family, name, p], ...] (part 0 guitar, 1 keys, 2 other; name an AudioSet id or -1), voted per song.
// A family is the part's only after VOTE_S s of windows it leads (a one-window guess never shows); its specific name
// only when one instrument leads NAME_SHARE of them (instrument groups are recognised far more reliably than single
// instruments).

const HOP_S = 2                // s of new sound per window (the engine's grid)
const VOTE_S = 8
const NAME_SHARE = 0.6
const FAMILY = ['Guitar', 'Keys', 'Organ', 'Synth pad', 'Strings', 'Brass', 'Winds', 'Bells']
const NAME = {
  141: 'Electric guitar', 143: 'Acoustic guitar', 144: 'Steel guitar', 147: 'Banjo', 148: 'Sitar', 149: 'Mandolin', 150: 'Zither',
  151: 'Ukulele', 153: 'Piano', 154: 'Electric piano', 160: 'Harpsichord', 155: 'Organ', 156: 'Electronic organ', 157: 'Hammond organ',
  186: 'French horn', 187: 'Trumpet', 188: 'Trombone', 190: 'Strings', 191: 'Violin', 193: 'Cello', 194: 'Double bass', 199: 'Harp',
  196: 'Flute', 197: 'Saxophone', 198: 'Clarinet', 208: 'Harmonica', 209: 'Accordion', 210: 'Bagpipes', 211: 'Didgeridoo',
  178: 'Tubular bells', 180: 'Marimba', 181: 'Glockenspiel', 182: 'Vibraphone', 183: 'Steelpan', 202: 'Jingle bells', 205: 'Chimes', 206: 'Wind chimes'
}

/** Per part, the families the song has: [{ family, label, seconds }] per part (0-2), most played first. */
function vote(windows) {
  const parts = [[], [], []]
  const count = [new Map(), new Map(), new Map()]
  // loop: NOT-WORTH — a song's windows (≤ ~3 per part per 2 s: a few hundred), once per strip build
  for (const w of windows || []) {
    if (!Array.isArray(w) || !(w[2] >= 0 && w[2] <= 2) || !(w[3] >= 0 && w[3] < FAMILY.length)) continue
    const m = count[w[2]]
    if (!m.has(w[3])) m.set(w[3], { n: 0, names: new Map() })
    const c = m.get(w[3])
    c.n++
    if (w[4] >= 0) c.names.set(w[4], (c.names.get(w[4]) || 0) + 1)
  }
  // loop: NOT-WORTH — three parts, eight families
  for (let p = 0; p < 3; p++) {
    for (const [f, c] of count[p]) {
      if (c.n * HOP_S < VOTE_S) continue
      let best = -1, bn = 0
      for (const [id, n] of c.names) if (n > bn) { best = id; bn = n }
      const label = best >= 0 && bn >= NAME_SHARE * c.n && NAME[best] ? NAME[best] : FAMILY[f]
      parts[p].push({ family: f, label, seconds: c.n * HOP_S })
    }
    // loop: NOT-WORTH — a part's few voted families (≤ 8), once per strip build
    parts[p].sort((a, b) => b.seconds - a.seconds)
  }
  return parts
}

/** The voted family of `part` playing at song time t (the window over t it leads most surely), or -1. */
function familyAt(windows, voted, part, t) {
  // loop: NOT-WORTH — the part's few voted families (≤ 8)
  const ok = new Set(voted[part].map((v) => v.family))
  let f = -1, p = 0
  // loop: NOT-WORTH — a song's windows, per note placed once per strip build (a few hundred x a few hundred)
  for (const w of windows || []) if (w[2] === part && w[0] <= t && t < w[1] && ok.has(w[3]) && w[5] > p) { f = w[3]; p = w[5] }
  return f
}

// 0.15.145: the band pass's notes (band-pass.js, engine 0.2.41: [[t, end, midi, label], ...], the whole song by instrument).
// Not drawn as band rows: the drums have their own lanes; the singing is the lyrics
const BAND_SKIP = new Set(['drums', 'voice'])
const BAND_MIN_NOTES = 8      // an instrument with fewer notes in the whole song is a stray guess, not a row
const DUP_SHARE = 0.8          // an instrument with this share of its notes (same start, same pitch) in another's is that one
const TAB = require('./tab')
const CHORDS = require('./chord-name')
// names that fit the band's label column (the full name shows on hover)
const SHORT = { clean_electric_guitar: 'Clean guitar', distorted_electric_guitar: 'Distorted guitar', acoustic_guitar: 'Acoustic guitar', electric_bass: 'Bass', acoustic_bass: 'Upright bass', string_ensemble: 'Strings', electric_piano: 'Electric piano', synth_pad: 'Synth pad', synth_lead: 'Synth lead', french_horn: 'French horn', brass_section: 'Brass', contrabass: 'Double bass' }
const nice = (label) => {
  if (SHORT[label]) return SHORT[label]
  const s = String(label).replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1) }

/** The band rows of a song's notes ([[t, end, midi, label], ...]): one per instrument (not drums or voice, at least
 * BAND_MIN_NOTES), highest first (a score's order: violins above cellos), each with its notes' pitch range.
 * -> [{ label, name, notes, lo, hi }] */
function bandRows(notes) {
  // cache: OK — key=label; invalidated=each call (a local); bound=the song's instruments
  const by = new Map()
  // loop: NOT-WORTH — the song's notes (≤ a few thousand), once per strip build
  for (const n of notes || []) {
    if (!Array.isArray(n) || BAND_SKIP.has(n[3])) continue
    if (!by.has(n[3])) by.set(n[3], [])
    by.get(n[3]).push(n)
  }
  // 2026-12-20: an instrument that only repeats another's notes (the model wrote one synth out as both "synth pad" and
  // "synth strings": 785 of 790 notes the same) is folded into the one with more notes: one row, not two identical rows
  const sig = (n) => Math.round(n[0] * 10) + ':' + n[2]
  // loop: NOT-WORTH — the song's instruments (a handful) and their notes, once per strip build
  const big = [...by.entries()].sort((a, b) => b[1].length - a[1].length)
  for (let i = 0; i < big.length; i++) {
    const have = new Set(big[i][1].map(sig))
    for (let j = i + 1; j < big.length; j++) {
      const ns = big[j][1]
      // loop: NOT-WORTH — one instrument's notes against another's, the song's few instruments, once per strip build
      if (ns.length && ns.filter((n) => have.has(sig(n))).length >= DUP_SHARE * ns.length) { by.delete(big[j][0]); big.splice(j--, 1) }
    }
  }
  const out = []
  // loop: NOT-WORTH — the song's instruments (a handful), once per strip build
  for (const [label, ns] of by) {
    if (ns.length < BAND_MIN_NOTES) continue
    const tuning = TAB.tuningFor(label)
    // loop: NOT-WORTH — one instrument's notes, sorted once per strip build
    const ms = ns.map((n) => n[2]).sort((a, b) => a - b)
    const lo = ms[Math.floor(ms.length * 0.02)], hi = Math.max(lo + 5, ms[Math.ceil(ms.length * 0.98) - 1])
    // a guitar or the bass: its notes as tab (tab.js), on the strings and frets a player would use
    out.push({ label, name: nice(label), full: String(label).replace(/_/g, ' '), notes: ns, lo, hi, mid: ms[ms.length >> 1], tab: tuning ? TAB.assign(ns, tuning) : null, strings: tuning ? tuning.length : 0, ...((c) => ({ chords: c, bars: tuning || c ? [] : ns }))(!tuning && CHORDS.playsChords(ns) ? CHORDS.runs(ns) : null) })
  }
  // loop: NOT-WORTH — the song's instruments (a handful), once per strip build
  return out.sort((a, b) => b.mid - a.mid)
}


// 0.15.156 (Marcy 2026-12-20: one band, drawn one way): a first play's band, from what the look-ahead hears (the
// separator's parts: their chords and lines, the bass, the instruments voted over them), as the same rows bandRows gives
// for the written-out band: the bass as tab; a guitar, keys and other instruments as the chords they are heard playing,
// named, and their lines (0.15.160, Marcy 2026-12-20: a chord name drawn as a textbook shape is not what the guitar
// plays; its tab comes with its real notes, the written-out band); a part's chords and lines go to the row of the
// instrument heard playing them.
// live: { bass: [[t, end, midi]], chords: { guitar, keys, other: [[t, end, root, quality]] }, lead: { …: [[t, end, midi]] },
// instr: the instrument windows (vote) }
const PARTS = ['guitar', 'keys', 'other']
const OWN = [[0], [1, 2, 3], []]          // the families a part's own row holds (guitar; piano, organ, synth pad)
const SUFFIX = ['', 'm', '5']
function liveRows(live) {
  const voted = live.instr && live.instr.length ? vote(live.instr) : [[], [], []]
  // cache: OK — key=row id; invalidated=each call (a local); bound=the song's few instruments
  const rows = new Map()
  const row = (id, name) => { if (!rows.has(id)) rows.set(id, { label: 'live-' + id, name, full: '', notes: [], chordsIn: [], kind: id }); return rows.get(id) }
  // loop: NOT-WORTH — a part's few voted instruments, per part
  const nameOf = (k) => { const v = voted[k].find((x) => OWN[k].includes(x.family)); return v ? v.label : '' }
  // loop: NOT-WORTH — the parts' chords and lines (≤ a few thousand), once per new live data
  PARTS.forEach((p, k) => {
    const home = p === 'guitar' ? ['guitar', nameOf(0) || 'Guitar'] : p === 'keys' ? ['keys', nameOf(1) || 'Keys'] : ['other', 'Other']
    for (const [items, isChord] of [[(live.chords && live.chords[p]) || [], true], [(live.lead && live.lead[p]) || [], false]]) {
      for (const c of items) {
        const f = voted[k].length ? familyAt(live.instr, voted, k, (c[0] + c[1]) / 2) : -1
        // loop: NOT-WORTH — the parts' few voted instruments (≤ 8), per chord or line placed
        const [id, name] = f >= 0 && !OWN[k].includes(f) ? ['fam' + f, (voted.flat().find((v) => v.family === f) || {}).label || FAMILY[f]] : home
        const r = row(id, name)
        if (isChord) r.chordsIn.push(c); else r.notes.push(c)
      }
    }
  })
  if (live.bass && live.bass.length) row('bass', 'Bass').notes.push(...live.bass)
  const out = []
  // loop: NOT-WORTH — the song's few rows, once per new live data
  for (const r of rows.values()) {
    const tuning = r.kind === 'bass' ? TAB.BASS : null
    // loop: NOT-WORTH — a row's notes, sorted once per new live data (cached by the band)
    const ns = r.notes.slice().sort((a, b) => a[0] - b[0])
    // loop: NOT-WORTH — a row's notes, sorted once per new live data
    const ms = (ns.length ? ns.map((n) => n[2]) : r.chordsIn.map((c) => 60 + c[2])).sort((a, b) => a - b)
    if (!ms.length) continue
    const lo = ms[Math.floor(ms.length * 0.02)], hi = Math.max(lo + 5, ms[Math.ceil(ms.length * 0.98) - 1])
    // loop: NOT-WORTH — a row's chords, once per new live data
    const chords = !tuning && r.chordsIn.length ? CHORDS.spell(r.chordsIn.map((c) => [c[0], c[1], CHORDS.NAMES[c[2]] + (CHORDS.suffixOf(c[4]) ?? SUFFIX[c[3]])])) : null
    out.push({ label: r.label, name: r.name, full: r.full, notes: ns, bars: tuning ? [] : r.notes, lo, hi, mid: ms[ms.length >> 1], tab: tuning ? TAB.assign(ns, tuning) : null, strings: tuning ? tuning.length : 0, chords })
  }
  // loop: NOT-WORTH — the song's few rows
  return out.sort((a, b) => b.mid - a.mid)
}

module.exports = { vote, familyAt, FAMILY, NAME, bandRows, liveRows, nice, BAND_SKIP, BAND_MIN_NOTES }
