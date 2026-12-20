'use strict'
// Who sings for an artist (0.15.132): the name above the sung lines, from what every player gives (the artist's
// name), never from one player's own data, so it works on any source. A person is their own singer; for a band,
// MusicBrainz's members with "lead vocals" (then "vocals"), and Wikidata's members who sing when MusicBrainz names
// none. Kept on disk per artist (<userData>/singer-names.json), so each band is looked up once.
// Fetching goes through liner-notes-sources.js createGetJson (one request at a time per host, its gaps, backoff).

const fs = require('fs')

const MB = 'https://musicbrainz.org/ws/2/'
const WD = 'https://www.wikidata.org/wiki/Special:EntityData/'
const MAX_ARTISTS = 2000
const FOUND_DAYS = 90          // a found singer is looked up again after this
const NONE_DAYS = 7            // so is an artist with no singer found (the databases grow)
const VOICE = 'Q17172850'      // Wikidata: "voice" as an instrument (P1303)
const SINGER = 'Q177220'       // Wikidata: "singer" as an occupation (P106)

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** The MusicBrainz artist whose name is the artist's (score 100, same name), or null. */
async function findArtist(getJson, artist) {
  const q = encodeURIComponent('artist:"' + String(artist).replace(/"/g, '') + '"')
  const j = await getJson(MB + 'artist/?query=' + q + '&fmt=json&limit=5')
  const want = norm(artist)
  // loop: NOT-WORTH — the search's few hits, once per artist
  return ((j && j.artists) || []).find((a) => a.score >= 90 && norm(a.name) === want) || null
}

/** A band's members from its relations: [{ name, roles, current }] (MusicBrainz 'member of band', backward). */
function membersOf(rels) {
  // loop: NOT-WORTH — one artist's relations (tens), once per artist
  return (rels || []).filter((r) => r && r.type === 'member of band' && r.direction === 'backward' && r.artist)
    .map((r) => ({ name: r.artist.name, roles: (r.attributes || []).map(String), current: !r.ended }))
}

/** The singers among a band's members: lead vocals first (current members first), then vocals. */
function singersFrom(members) {
  const pick = (re) => {
    // loop: NOT-WORTH — the band's members (≤ ~20), once per artist
    const m = members.filter((x) => x.roles.some((r) => re.test(r)))
    const now = m.filter((x) => x.current)
    // loop: NOT-WORTH — the singing members (one or two), once per artist
    return (now.length ? now : m).map((x) => x.name)
  }
  const lead = pick(/^lead vocals$/i)
  if (lead.length) return lead
  return pick(/^(vocals|lead vocals|background vocals)$/i).slice(0, 2)
}

/** Wikidata's members of the band (P527) who sing (instrument voice, or occupation singer). */
async function wikidataSingers(getJson, qid) {
  const ent = (j, id) => (j && j.entities && j.entities[id]) || null
  // loop: NOT-WORTH — one property's few claims, once per member read (a lookup runs once per artist, not per tick)
  const claims = (e, p) => ((e && e.claims && e.claims[p]) || []).map((c) => c && c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value).filter(Boolean)
  const band = ent(await getJson(WD + qid + '.json', { missingOk: true }), qid)
  if (!band) return []
  const out = []
  // loop: SERIAL-REQUIRED — the band's members (≤ ~8 read), one request each through the host's lane, once per artist
  for (const v of claims(band, 'P527').slice(0, 8)) {
    const id = v && v.id
    if (!/^Q\d+$/.test(String(id))) continue
    const m = ent(await getJson(WD + id + '.json', { missingOk: true }), id)
    if (!m) continue
    // loop: NOT-WORTH — a member's few instruments and occupations, once per member per artist
    const sings = claims(m, 'P1303').some((x) => x.id === VOICE) || claims(m, 'P106').some((x) => x.id === SINGER)
    const label = m.labels && (m.labels.en || Object.values(m.labels)[0])
    if (sings && label && label.value) out.push(label.value)
  }
  return out.slice(0, 2)
}

/** The singers of an artist: { singers: [names], via } ('' via when none found). */
async function lookup(getJson, artist) {
  const a = await findArtist(getJson, artist)
  if (!a) return { singers: [], via: '' }
  if (a.type === 'Person') return { singers: [a.name], via: 'musicbrainz' }
  const j = await getJson(MB + 'artist/' + a.id + '?inc=artist-rels+url-rels&fmt=json')
  const mb = singersFrom(membersOf(j && j.relations))
  if (mb.length) return { singers: mb, via: 'musicbrainz' }
  // loop: NOT-WORTH — the artist's links (tens), once per artist
  const wd = ((j && j.relations) || []).map((r) => r && r.type === 'wikidata' && r.url && String(r.url.resource).match(/(Q\d+)$/)).find(Boolean)
  const w = wd ? await wikidataSingers(getJson, wd[1]) : []
  return { singers: w, via: w.length ? 'wikidata' : '' }
}

/** The store: singer(artist) -> Promise<names[]>, looked up once per artist and kept on disk. */
function createSingerNames(file, getJson, now = Date.now) {
  let data = null
  // cache: OK — key=artist name; invalidated=FOUND_DAYS / NONE_DAYS; bound=MAX_ARTISTS (oldest dropped on save)
  const pending = new Map()
  function load() {
    if (data) return data
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { data = {} }   // error: NOT-WORTH — no file yet: nothing known
    if (!data || typeof data !== 'object') data = {}
    return data
  }
  function save() {
    const keys = Object.keys(data)
    // loop: NOT-WORTH — the kept artists (≤ MAX_ARTISTS + 1), once per new artist
    if (keys.length > MAX_ARTISTS) keys.sort((x, y) => data[x].at - data[y].at).slice(0, keys.length - MAX_ARTISTS).forEach((k) => delete data[k])
    try { fs.writeFileSync(file, JSON.stringify(data)) } catch (e) { console.error('singer names: not saved:', e.message) }   // error: LOGGED-OK — looked up again next time
  }
  function singer(artist) {
    const k = norm(artist)
    if (!k) return Promise.resolve([])
    const d = load()[k]
    if (d && now() - d.at < (d.singers.length ? FOUND_DAYS : NONE_DAYS) * 86400000) return Promise.resolve(d.singers)
    if (pending.has(k)) return pending.get(k)
    // error: LOGGED-OK — the second handler below logs and answers what was known (offline or busy)
    const p = lookup(getJson, artist).then((r) => {
      data[k] = { singers: r.singers, via: r.via, at: now() }
      save()
      return r.singers
    }, (e) => { console.log('singer names: "' + artist + '": ' + ((e && e.message) || e)); return d ? d.singers : [] })   // error: LOGGED-OK — offline or busy: no name this play, asked again next song
      .finally(() => pending.delete(k))
    pending.set(k, p)
    return p
  }
  // what is already known for artist, without looking it up: [] when nothing yet (the engine's voice prints learn under it)
  singer.known = (artist) => { const d = load()[norm(artist)]; return d && Array.isArray(d.singers) ? d.singers : [] }
  return singer
}

module.exports = { createSingerNames, lookup, singersFrom, membersOf, norm, MAX_ARTISTS }
