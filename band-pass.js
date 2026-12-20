'use strict'
// The band pass (0.15.145, engine 0.2.41): each song's whole band written out by instrument (MuScriptor large) in the
// helper's background, once per song, from the song's kept recording (song-audio.js); kept per song like the drum
// hits, drawn by the band one row per instrument. The model is gated on Hugging Face: the user downloads
// model.safetensors and config.json once; Sonata copies them (never moves: the downloads stay the user's) into the
// helper's models folder, checking the weights' size and SHA-256 first.

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const MODEL_DIR = 'muscriptor-large'
const WEIGHTS = 'model.safetensors'
const WEIGHTS_BYTES = 5465642136
const WEIGHTS_SHA256 = 'ac4eb6ea87dfc26b6ca6b954c6b967ab87ad4c7d08e078b25214f13ed051f397'

function installed(home) {
  const d = path.join(home, 'models', MODEL_DIR)
  try { return fs.statSync(path.join(d, WEIGHTS)).size === WEIGHTS_BYTES && fs.existsSync(path.join(d, 'config.json')) } catch (e) { return false }   // error: NOT-WORTH — not there: not installed
}

/** The user's downloaded copy (dir, e.g. ~/Downloads): its two files when the weights have the right size, else null. */
function downloaded(dir) {
  const w = path.join(dir, WEIGHTS), c = path.join(dir, 'config.json')
  try {
    if (fs.statSync(w).size !== WEIGHTS_BYTES) return null
    const cfg = JSON.parse(fs.readFileSync(c, 'utf8'))
    return cfg && cfg.variant === 'large' ? { weights: w, config: c } : null
  } catch (e) { return null }   // error: NOT-WORTH — no download there
}

/** Copies the download into <home>/models/muscriptor-large (hash checked while copying; renamed in place only when it
 * matches). cb(error or null). The user's files are only read. */
function install(home, from, cb, sha = WEIGHTS_SHA256) {
  const d = path.join(home, 'models', MODEL_DIR)
  const tmp = path.join(d, WEIGHTS + '.part')
  // error: PASSES-ON — a failed copy reaches cb (logged; tried again next start)
  try { fs.mkdirSync(d, { recursive: true }) } catch (e) { cb(e); return }
  const h = crypto.createHash('sha256')
  // lifetime: OK — one copy at a time (main's bandInstalling); both streams end with the copy or are destroyed by fail()
  const rd = fs.createReadStream(from.weights)
  // lifetime: OK — the same copy's writer
  const wr = fs.createWriteStream(tmp)
  let failed = false
  const fail = (e) => { if (failed) return; failed = true; rd.destroy(); wr.destroy(); fs.rm(tmp, { force: true }, () => cb(e)) }
  // lifetime: OK — listeners on this copy's own streams, gone with them
  rd.on('data', (b) => h.update(b))
  // lifetime: OK — the same
  rd.on('error', fail)
  // lifetime: OK — the same
  wr.on('error', fail)
  // lifetime: OK — the same
  wr.on('finish', () => {
    if (failed) return
    if (h.digest('hex') !== sha) { fail(new Error('the downloaded model is not the expected file (SHA-256 differs)')); return }
    try {
      fs.copyFileSync(from.config, path.join(d, 'config.json'))
      fs.renameSync(tmp, path.join(d, WEIGHTS))
      cb(null)
    } catch (e) { fail(e) }   // error: PASSES-ON — cb gets it (main logs it; tried again next song)
  })
  rd.pipe(wr)
}

module.exports = { MODEL_DIR, WEIGHTS, WEIGHTS_BYTES, WEIGHTS_SHA256, installed, downloaded, install }
