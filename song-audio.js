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

module.exports = { KEEP, keep, fileName, wavHeader }
