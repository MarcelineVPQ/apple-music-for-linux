// The self-update feed, kept free of Electron so it can be tested with node --test.
//
// Same design as the DS5 app (electron/main/feedSignature.ts there): CI writes
// latest.json (Stable) and latest-dev.json (Development) on the releases repository's main, signs each
// file's exact bytes with an Ed25519 key that only exists as the
// SONATA_FEED_KEY Actions secret (tools/sign-feed.mjs), and commits the
// signature beside it as latest.json.sig (base64). The app refuses a feed no
// key in TRUSTED_KEYS signed, and a download whose size or SHA-512 differs
// from the signed feed. See docs/RELEASING.md.
const crypto = require('crypto')
const fs = require('fs')

// Where releases and feeds live (0.15.45-dev.1 on): a public release-only repository with
// the signed AppImages, latest.json / latest-dev.json (+ .sig) on main and each release's GPL source
// archive. Builds up to 0.15.18 / 0.15.44-dev.1 read LEGACY_REPO (the source repository, feeds on
// master); its Development feed stays frozen on the last bridge build, which reads REPO, and its Stable feed on
// 0.15.18 (no Stable bridge; docs/RELEASING.md, "Releases repository").
const REPO = 'MarcelineVPQ/sonata-releases'
const FEED_BRANCH = 'main'
const LEGACY_REPO = 'MarcelineVPQ/apple-music-for-linux'
const LEGACY_FEED_BRANCH = 'master'
const feedUrls = (repo, branch) => ({
  stable: `https://raw.githubusercontent.com/${repo}/${branch}/latest.json`,
  dev: `https://raw.githubusercontent.com/${repo}/${branch}/latest-dev.json`
})
const downloadPrefix = (repo) => `https://github.com/${repo}/releases/download/`
const FEED_URLS = feedUrls(REPO, FEED_BRANCH)
// electron-builder's feed, read by installs up to 0.15.12 (and by this app while
// the key below is still the placeholder). Unsigned: only GitHub's TLS vouches for it.
const LEGACY_FEED_URL = `https://github.com/${REPO}/releases/latest/download/latest-linux.yml`
const DOWNLOAD_PREFIX = downloadPrefix(REPO)

// PLACEHOLDER_KEY is kept for the tests and the fallback logic: while only the
// placeholder is listed, signingReady() is false and the updater falls back to the
// unsigned latest-linux.yml path. The real key is in TRUSTED_KEYS below.
const PLACEHOLDER_KEY = 'PLACEHOLDER-SONATA-FEED-PUBLIC-KEY'
// base64 SPKI DER (`openssl pkey -pubout -outform DER | base64`). A list so the
// key can be rotated: ship the new key in one release, start signing with it in the next.
const TRUSTED_KEYS = [
  'MCowBQYDK2VwAyEAVxFXyg3ED8cezVoKuB4w1n4lpaOx8au7hepDDg6R0WE=', // 2026-10, ~/.config/sonata-release on the developer's PC
]

const signingReady = (keys = TRUSTED_KEYS) => keys.some((k) => k !== PLACEHOLDER_KEY)

function feedSignedBy(text, signatureB64, keys) {
  const signature = Buffer.from(String(signatureB64 || '').trim(), 'base64')
  if (signature.length !== 64) return false
  // loop: NOT-WORTH — N = 1 trusted key (2 during a rotation)
  return keys.some((k) => {
    if (k === PLACEHOLDER_KEY) return false
    try {
      const key = crypto.createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' })
      return crypto.verify(null, Buffer.from(text, 'utf8'), key, signature)
    } catch (e) {
      // error: NOT-WORTH — a key that can't be read verifies nothing: the update is refused as unsigned, which the log/dialog says
      return false
    }
  })
}

// X.Y.Z or X.Y.Z-dev.N -> [X, Y, Z, N]; a release sorts after its dev builds
// (0.15.13-dev.2 < 0.15.13). Anything else -> null.
function versionKey(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-dev\.(\d+))?$/.exec(String(v || ''))
  return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? Infinity : +m[4]] : null
}
const isDevVersion = (v) => /-dev\.\d+$/.test(String(v || ''))
// What people see (0.15.43-dev.1 -> "0.15.43 Dev") is version-display.js; the -dev.N stays in the real
// version, tags and feeds, where the updater needs it

// true when a is strictly newer than b; false when either can't be read
function isNewerVersion(a, b) {
  const x = versionKey(a), y = versionKey(b)
  if (!x || !y) return false
  // loop: NOT-WORTH — 4 fixed fields
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

const FILE_RE = /^sonata-\d+\.\d+\.\d+(?:-dev\.\d+)?-x86_64\.AppImage$/
// the version in an AppImage's file name (sonata-<version>-x86_64.AppImage), or null when it isn't that name
const fileVersion = (name) => (FILE_RE.test(name) ? name.split('-').slice(1, -1).join('-') : null)

// electron-builder's latest-linux.yml; top-level keys only (the indented per-file block is skipped)
function parseLegacyFeed(text) {
  const grab = (key) => {
    const m = text.match(new RegExp('^' + key + ':\\s*(.+)$', 'm'))
    return m ? m[1].trim().replace(/^'(.*)'$/, '$1') : ''
  }
  const version = grab('version'), file = grab('path'), sha512 = grab('sha512')
  if (!versionKey(version) || isDevVersion(version)) throw new Error('update feed (latest-linux.yml) has no usable version')
  if (!FILE_RE.test(file)) throw new Error('update feed (latest-linux.yml) names an unexpected file: ' + file)
  if (!/^[A-Za-z0-9+/]{86}==$/.test(sha512)) throw new Error('update feed (latest-linux.yml) has no SHA-512')
  return {
    version, file, url: `${DOWNLOAD_PREFIX}v${version}/${file}`,   // hardcode: OK — the release's download URL (its tag), never shown
    hash: { algo: 'sha512', encoding: 'base64', value: sha512 }, size: null, notes: '', signed: false
  }
}

// latest.json / latest-dev.json, after its signature checked out. Every field is
// validated: the download must be this repo's release file for this version,
// and the Stable feed may never carry a development build.
function parseSignedFeed(text, channel, prefix = DOWNLOAD_PREFIX) {
  let f
  // error: PASSES-ON — thrown as the refusal the Updates section shows
  try { f = JSON.parse(text) } catch (e) { throw new Error('update refused: the signed feed is not valid JSON') }
  const bad = (what) => new Error('update refused: the signed feed ' + what)
  if (!f || typeof f !== 'object') throw bad('is empty')
  if (f.channel !== channel) throw bad(`is for the ${f.channel} channel, not ${channel}`)
  if (!versionKey(f.version)) throw bad('has no valid version')
  if (channel === 'stable' && isDevVersion(f.version)) throw bad('offers a development build on Stable')
  // hardcode: OK — the feed's file and URL are checked against the raw version (its tag), never shown
  if (f.file !== `sonata-${f.version}-x86_64.AppImage`) throw bad('names an unexpected file')
  if (f.url !== `${prefix}v${f.version}/${f.file}`) throw bad('points outside this repository\'s releases')   // hardcode: OK — checked against the raw tag
  if (!/^[0-9a-f]{128}$/.test(f.sha512)) throw bad('has no SHA-512')
  if (!Number.isSafeInteger(f.size) || f.size <= 0) throw bad('has no size')
  return {
    version: f.version, file: f.file, url: f.url, size: f.size,
    hash: { algo: 'sha512', encoding: 'hex', value: f.sha512 },
    notes: typeof f.notes === 'string' ? f.notes : '', notesUrl: typeof f.notes_url === 'string' ? f.notes_url : '', date: f.date || '', signed: true
  }
}

// Test feed (0.15.32, as in the DS5 app): SONATA_UPDATE_FEED=http://127.0.0.1:8765/ points the updater
// at a server on this machine, so a whole update (signature, hash, swap, Back to stable) can be
// exercised before anything is published. Loopback http only, so nothing on the network can stand in
// for GitHub; downloads must then come from the same server. SONATA_UPDATE_PUBKEY (base64 SPKI) adds
// a test key, only together with such a feed, never for the real one. Development builds only (`version`, the
// running build's): a Stable build ignores both, so nothing that can set its environment can point it at another
// feed. -> null, or the feed's settings
function testFeed(env, version) {
  const raw = env && env.SONATA_UPDATE_FEED
  if (!raw || !isDevVersion(version)) return null
  let u
  try { u = new URL(raw) } catch (e) { return null }   // error: NOT-WORTH — not a URL: no test feed
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) return null
  const base = u.href.endsWith('/') ? u.href : u.href + '/'
  const key = typeof env.SONATA_UPDATE_PUBKEY === 'string' && /^[A-Za-z0-9+/=]{40,200}$/.test(env.SONATA_UPDATE_PUBKEY) ? [env.SONATA_UPDATE_PUBKEY] : []
  return { urls: { stable: base + 'latest.json', dev: base + 'latest-dev.json' }, prefix: base, keys: TRUSTED_KEYS.concat(key) }
}

// One check: what the feed for `channel` offers. fetchText(url) -> Promise<string>.
// With only the placeholder key, the old unsigned latest-linux.yml path is used
// for both channels (it only ever lists Stable releases).
// A check the user asked for (Check for updates) reads the feed fresh. raw.githubusercontent.com serves it from its
// CDN for up to 5 minutes (cache-control max-age=300, x-cache HIT) and ignores query strings (measured 2026-10-19:
// a random ?x= still a HIT), so a check right after a release said "up to date". The same file through GitHub's
// contents API is read from the repository; main sends it with Cache-Control: no-cache (Chromium's own cache).
// The bytes are the same, so the signature check is unchanged. Automatic checks keep the CDN.
const RAW_RE = /^https:\/\/raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)\/([\w./-]+)$/
function freshUrl(url) {
  const m = RAW_RE.exec(String(url || ''))
  return m ? `https://api.github.com/repos/${m[1]}/${m[2]}/contents/${m[4]}?ref=${m[3]}` : url
}
async function fetchUpdate({ channel, fetchText, keys = TRUSTED_KEYS, log = () => {}, test = null, fresh = false }) {
  if (channel !== 'dev') channel = 'stable'
  if (test) keys = test.keys
  if (!signingReady(keys)) {
    log('update feed: no signing key in this build yet; using the unsigned latest-linux.yml (Stable only)')
    return parseLegacyFeed(await fetchText(LEGACY_FEED_URL))
  }
  const url = (test ? test.urls : FEED_URLS)[channel]
  // fresh: the API (raw bytes), and the CDN if the API refuses (its 60 requests an hour, an outage)
  // error: PASSES-ON — the CDN's own failure rejects to updater.js (shown); the API's is only the fallback's reason
  const get = !fresh || test ? fetchText : (u) => fetchText(freshUrl(u), { fresh: true }).catch((e) => { log('update feed: fresh read failed (' + e.message + '); the cached copy instead'); return fetchText(u) })
  const [text, sig] = await Promise.all([get(url), get(url + '.sig')])
  if (!feedSignedBy(text, sig, keys)) throw new Error(`update refused: ${url.split('/').pop()} is not signed by a trusted key`)
  return parseSignedFeed(text, channel, test ? test.prefix : DOWNLOAD_PREFIX)
}

// A small text file (a feed, its signature): its bytes are collected, joined and decoded once, so a character of
// several bytes that arrives split across two chunks stays whole (decoded chunk by chunk it was damaged, and the
// signature check then refused a good feed). Nothing bigger than FEED_MAX_BYTES is read.
// open(url) -> a request: Electron's net.request in the app, Node's http.request in the tests. o: { fresh }
const FEED_MAX_BYTES = 1024 * 1024
function fetchText(open, url, o) {
  return new Promise((resolve, reject) => {
    // lifetime: OK — one request per feed fetch; its listeners go with it at end, on error or when it is stopped
    const req = open(url)
    // a fresh read (a check the user asked for): GitHub's contents API as raw bytes, past Chromium's own cache
    if (o && o.fresh) { req.setHeader('Accept', 'application/vnd.github.raw'); req.setHeader('Cache-Control', 'no-cache') }
    req.on('response', (res) => {
      if (res.statusCode !== 200) { req.abort(); reject(new Error('HTTP ' + res.statusCode)); return }
      const chunks = []
      let got = 0
      // loop: NOT-WORTH — a feed's few chunks (≤ FEED_MAX_BYTES), once per check
      res.on('data', (chunk) => {
        got += chunk.length
        if (got > FEED_MAX_BYTES) { req.abort(); reject(new Error('refused: the file is bigger than ' + FEED_MAX_BYTES + ' bytes')); return }
        chunks.push(chunk)
      })
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      res.on('error', reject)   // lifetime: OK — the response's listeners go with it
    })
    req.on('error', reject)   // lifetime: OK — goes with the request
    req.end()
  })
}

// The update's download, streamed to `dest`. It stops the moment it is bigger than the signed feed says, fails when
// the server doesn't answer (CONNECT_TIMEOUT_MS) or stops sending (STALL_TIMEOUT_MS without data) instead of hanging,
// and deletes the partial file on every failure. The size and the hash of what arrived are verifyDownload's, next.
// open(url) -> a request, as fetchText. o: { size (the signed feed's; null with the old unsigned feed: no cap),
//   onProgress(got, total), connectMs, stallMs (tests) }
const CONNECT_TIMEOUT_MS = 20000
const STALL_TIMEOUT_MS = 60000
const TOO_BIG = 'update refused: the download is bigger than the signed feed says'
// error: PASSES-ON — every failure deletes the partial file and rejects; updater.js shows it
function downloadFile(open, url, dest, o) {
  const size = o && o.size != null ? o.size : null
  const connectMs = (o && o.connectMs) || CONNECT_TIMEOUT_MS
  const stallMs = (o && o.stallMs) || STALL_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    // lifetime: OK — the file stream ends with the response or is destroyed on failure; one request per download
    const file = fs.createWriteStream(dest)
    const req = open(url)
    let done = false
    let timer = null
    const finish = (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (!err) { resolve(); return }
      req.abort()
      // the partial file goes once the stream has let go of it (a stream still opening would make it again)
      const remove = () => fs.rm(dest, { force: true }, () => reject(err))
      if (file.closed) remove()
      else { file.once('close', remove); file.destroy() }   // lifetime: OK — fires once, when the destroyed stream closes
    }
    // lifetime: OK — one deadline at a time per download, replaced on every chunk, cleared when the download ends
    // loop: NOT-WORTH — one timer per download · re-armed per chunk · ends with the download [bounded: connectMs, then stallMs without data]
    const deadline = (ms, why) => { clearTimeout(timer); timer = setTimeout(() => finish(new Error(why)), ms) }
    deadline(connectMs, 'the download server didn\'t answer')
    file.on('error', finish)   // lifetime: OK — goes with the stream
    req.on('response', (res) => {
      if (res.statusCode !== 200) { finish(new Error('HTTP ' + res.statusCode)); return }
      const total = Number(res.headers['content-length']) || 0
      if (size != null && total > size) { finish(new Error(TOO_BIG)); return }
      const stalled = 'the download stopped (no data for ' + stallMs / 1000 + ' s)'
      let got = 0
      deadline(stallMs, stalled)
      // loop: NOT-WORTH — download stream · one chunk at a time (~16-64 KB) · once per update · ends at EOF, at the signed size or on a stall · progress ≤ 4/s (updater.js)
      res.on('data', (chunk) => {
        if (done) return
        got += chunk.length
        if (size != null && got > size) { finish(new Error(TOO_BIG)); return }
        deadline(stallMs, stalled)
        file.write(chunk)
        if (o && o.onProgress) o.onProgress(got, total)
      })
      // lifetime: OK — the response's listeners go with it
      res.on('end', () => { if (!done) file.end(() => finish()) })
      res.on('error', finish)   // lifetime: OK — as above
      res.on('aborted', () => finish(new Error('the download was cut off')))   // lifetime: OK — as above
    })
    req.on('error', finish)   // lifetime: OK — goes with the request
    req.end()
  })
}

// Throws unless the downloaded file matches the feed's size and hash.
async function verifyDownload(filePath, update) {
  const size = fs.statSync(filePath).size
  if (update.size != null && size !== update.size) {
    throw new Error(`update refused: download is ${size} bytes, the feed says ${update.size}`)
  }
  const h = crypto.createHash(update.hash.algo)
  // loop: SERIAL-REQUIRED — the hash is sequential; stream read of one AppImage (~125 MB) · 64 KB chunks · once per new version · ends at EOF
  // error: PASSES-ON — a read error rejects; the caller deletes the .part file and logs
  for await (const chunk of fs.createReadStream(filePath)) h.update(chunk)
  const digest = h.digest(update.hash.encoding)
  if (digest !== update.hash.value) throw new Error(`update refused: the download's ${update.hash.algo.toUpperCase()} does not match the feed`)
}

module.exports = {
  REPO, FEED_BRANCH, LEGACY_REPO, LEGACY_FEED_BRANCH, FEED_URLS, LEGACY_FEED_URL, DOWNLOAD_PREFIX, feedUrls, downloadPrefix,
  PLACEHOLDER_KEY, TRUSTED_KEYS, FILE_RE, fileVersion,
  signingReady, feedSignedBy, versionKey, isDevVersion, isNewerVersion,
  parseLegacyFeed, parseSignedFeed, fetchUpdate, verifyDownload, testFeed, freshUrl,
  FEED_MAX_BYTES, CONNECT_TIMEOUT_MS, STALL_TIMEOUT_MS, fetchText, downloadFile
}
