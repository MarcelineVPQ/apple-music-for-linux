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

module.exports = { vote, familyAt, FAMILY, NAME }
