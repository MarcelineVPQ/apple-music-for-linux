'use strict'
// Every local file a packaged file loads is packaged too (0.15.142 shipped without band-instruments.js: the lyrics and
// studio window failed while loading).
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const files = require('../package.json').build.files
const globRe = (g) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$')
const inc = files.filter((f) => !f.startsWith('!')).map(globRe)
const exc = files.filter((f) => f.startsWith('!')).map((f) => globRe(f.slice(1)))
// package.json always ships (electron-builder adds it)
const packaged = (f) => f === 'package.json' || inc.some((r) => r.test(f)) && !exc.some((r) => r.test(f))

test('packaged files: every local require and script of a packaged file is packaged', () => {
  const missing = []
  // loop: NOT-WORTH — the repo's top-level files, once per test run
  for (const f of fs.readdirSync(ROOT).filter((x) => /\.(js|html)$/.test(x) && packaged(x))) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
    const refs = [...src.matchAll(/require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g), ...src.matchAll(/<script[^>]*\ssrc=["']\.?\/?([^"':]+)["']/g)].map((m) => m[1])
    for (const r of refs) {
      const name = /\.\w+$/.test(r) ? r : r + '.js'
      if (fs.existsSync(path.join(ROOT, name)) && !packaged(name)) missing.push(f + ' -> ' + name)
    }
  }
  assert.deepEqual(missing, [])
})
