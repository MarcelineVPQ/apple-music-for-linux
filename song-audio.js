// Development builds: the songs heard whole, kept as WAV for the singer research (who sings each line, measured by
// ear). Written once per song when its sheet notes are asked (align-session.js keepAudio), newest KEEP kept, in
// <userData>/song-audio. Never on Stable (main passes no keepAudio there). Local files only; nothing leaves the PC.
'use strict'
const fs = require('fs')
const path = require('path')

const KEEP = 12              // songs kept (about 30 MB each at 22.05 kHz stereo, 6 minutes)

function wavHeader(bytes, rate, channels) {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVE', 8); h.write('fmt ', 12)
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34)
  h.write('data', 36); h.writeUInt32LE(bytes, 40)
  return h
}

function fileName(key) { return String(key || 'song').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) + '.wav' }

/** Writes the song's s16le stereo PCM as <dir>/<key>.wav (+ .json: key, title, rate) and keeps the newest KEEP. */
function keep(dir, meta, pcm, log = () => {}) {
  if (!pcm || !pcm.length || !meta) return null
  // error: LOGGED-OK — a song not kept costs the research one song; playback never notices
  try {
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, fileName(meta.key))
    fs.writeFileSync(file, Buffer.concat([wavHeader(pcm.length, meta.rate, 2), pcm]))
    fs.writeFileSync(file.replace(/\.wav$/, '.json'), JSON.stringify({ key: meta.key, title: meta.title, rate: meta.rate, at: new Date().toISOString() }))
    // loop: NOT-WORTH — the kept songs (≤ KEEP + 1), once per song kept
    const old = fs.readdirSync(dir).filter((n) => n.endsWith('.wav')).map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t).slice(KEEP)
    // loop: NOT-WORTH — at most one or two old songs, once per song kept
    for (const o of old) { fs.rmSync(path.join(dir, o.n), { force: true }); fs.rmSync(path.join(dir, o.n.replace(/\.wav$/, '.json')), { force: true }) }
    log('kept "' + (meta.title || meta.key) + '" (' + Math.round(pcm.length / 1048576) + ' MB)')
    return file
  } catch (e) { // error: LOGGED-OK — one log line; the song is simply not kept
    log('could not keep "' + (meta.title || meta.key) + '": ' + e.message)
    return null
  }
}

// Voice training data (Development builds, Marcy 2026-12-19: a voice model that tells singers apart, trained on
// songs whose lyrics say who sings each line). A song Apple marks with two or more singers is kept in
// <userData>/voice-data as mono WAV + its lines (time, end, text, singer; words when timed). These are not rotated
// (each one is a training example): new ones stop once the folder holds VOICE_MAX bytes. Local only.
const VOICE_MAX = 4 * 1024 * 1024 * 1024

/** The song's lines with their singers, when the lyrics name two or more singers (else null). */
function voiceLabels(lines) {
  if (!Array.isArray(lines)) return null
  // loop: NOT-WORTH — the song's lines, once per song kept
  const singers = new Set(lines.map((l) => l && l.agent).filter((a) => a && a !== 'group'))
  if (singers.size < 2) return null
  // loop: NOT-WORTH — the song's lines, once per song kept
  return lines.filter((l) => l && l.t != null && l.agent).map((l) => {
    const o = { t: l.t, end: l.end, text: l.text, agent: l.agent }
    if (Array.isArray(l.words) && l.words.length) o.words = l.words.map((w) => ({ t: w.t, end: w.end, text: w.text }))
    return o
  })
}

function dirBytes(dir) {
  // loop: NOT-WORTH — the kept songs, once per song kept
  return fs.readdirSync(dir).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0)
}

/** Keeps a song with two or more marked singers as <dir>/<key>.wav (mono s16le) + .json (its lines); null otherwise. */
function keepVoices(dir, meta, pcm, data, log = () => {}, max = VOICE_MAX) {
  if (!pcm || !pcm.length || !meta || !data) return null
  const lines = voiceLabels(data.lines)
  if (!lines) return null
  // error: LOGGED-OK — a song not kept costs the training one example; playback never notices
  try {
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, fileName(meta.key))
    const frames = pcm.length >> 2
    const mono = Buffer.alloc(frames * 2)
    // loop: HOT-PATH-OK — one pass over the song's samples, once per song kept (a few million, ~10 ms)
    for (let i = 0; i < frames; i++) mono.writeInt16LE((pcm.readInt16LE(i * 4) + pcm.readInt16LE(i * 4 + 2)) >> 1, i * 2)
    if (!fs.existsSync(file) && dirBytes(dir) + mono.length > max) { log('voice data full (' + Math.round(max / 1073741824) + ' GB): "' + (meta.title || meta.key) + '" not kept'); return null }
    fs.writeFileSync(file, Buffer.concat([wavHeader(mono.length, meta.rate, 1), mono]))
    fs.writeFileSync(file.replace(/\.wav$/, '.json'), JSON.stringify({ key: meta.key, title: meta.title, artist: data.artist || '', rate: meta.rate, at: new Date().toISOString(), lines }))
    // loop: NOT-WORTH — the song's lines, once per song kept
    log('voice data: kept "' + (meta.title || meta.key) + '" (' + new Set(lines.map((l) => l.agent)).size + ' singers, ' + lines.length + ' lines)')
    return file
  } catch (e) { // error: LOGGED-OK — one log line; the song is simply not kept
    log('voice data: could not keep "' + (meta.title || meta.key) + '": ' + e.message)
    return null
  }
}

// 0.15.154: the song's kept recording, when one is there and is this song's (its .json names the key): a band pass cut
// short (the helper restarted for an update) is redone from it when the song plays again, without waiting for its end
function kept(dir, key) {
  const file = path.join(dir, fileName(key))
  // error: NOT-WORTH — no kept recording (or an unreadable one) means none; the song is kept again at its end
  try { return JSON.parse(fs.readFileSync(file.replace(/\.wav$/, '.json'), 'utf8')).key === key && fs.statSync(file).size > 44 ? file : null } catch { return null }
}

module.exports = { KEEP, keep, kept, fileName, wavHeader, VOICE_MAX, voiceLabels, keepVoices }
