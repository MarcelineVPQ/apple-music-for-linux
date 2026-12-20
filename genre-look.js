'use strict'
// Genre-influenced text (0.15.128): the song's genre sets the lyrics' type (weight, case, spacing, face and the
// sung word's accent); the emotion looks still go on each word, the theme and singer colours stay. Platform-free:
// any player's genre names (Apple Music's genreNames now; Spotify's artist genres later; a by-ear guess where a
// player has none) map to one of eight looks. lifetime: OK — pure functions, no state.

const LOOKS = ['punk', 'hiphop', 'metal', 'rock', 'pop', 'soul', 'electronic', 'folk']

// first match wins, most specific first (pop-punk is punk, synth-pop is electronic, alternative is rock)
const RULES = [
  ['punk', /punk|hardcore|emo\b|grunge|riot/],
  ['metal', /metal|metalcore|djent|thrash|doom|deathcore/],
  ['hiphop', /hip[\s-]?hop|rap\b|trap\b|drill|grime/],
  ['electronic', /electro|edm|house|techno|trance|dubstep|drum ?(&|and|n) ?bass|dance|synth|idm|ambient|downtempo|garage\b|hyperpop/],
  ['soul', /r&b|r ?and ?b|soul|funk|gospel|jazz|blues|ballad|neo[\s-]?soul|quiet storm/],
  ['folk', /folk|country|americana|bluegrass|singer[\s/-]?songwriter|acoustic|celtic/],
  ['rock', /rock|alternative|indie|britpop|shoegaze|post-|garage rock|psych/],
  ['pop', /pop|k-pop|j-pop|latin|reggaeton|disco|teen/],
]

/** genre names (any player) -> one of LOOKS, or '' when none matches. */
function lookFor(genres) {
  // loop: HOT-PATH-OK — reached from the lyrics feed's interval, but only when a song's lyrics data is built (once per song); ≤ 4 names
  const list = (Array.isArray(genres) ? genres : [genres]).filter((g) => typeof g === 'string' && g && g !== 'Music')
  // loop: NOT-WORTH — a song's few genre names against eight rules, once per song
  for (const g of list) {
    const s = g.toLowerCase()
    for (const [look, re] of RULES) if (re.test(s)) return look
  }
  return ''
}

module.exports = { LOOKS, lookFor }
