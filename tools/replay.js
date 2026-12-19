#!/usr/bin/env node
// Replays a recorded play (play-log.js: <userData>/play-log/*.json, Development builds) through THIS checkout's song
// clock, song report and Expressive words view model, and prints the song report it gets, beside the one recorded;
// then through the real lyrics view (tools/replay-view.js): every move back of a lit word, with its cause (the flicker
// check, highlight-trace.js). Exit code 1 when a lit word went back.
//   node tools/replay.js <file.json> [--clock]     --clock: also the clock's per-minute correction lines
'use strict'
const fs = require('fs')
const { replay } = require('../play-log')
const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--'))
if (!file) { console.error('usage: node tools/replay.js <play-log file> [--clock]'); process.exit(2) }
const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
const r = replay(doc)
console.log('recorded (Sonata ' + (doc.sonata || '?') + '):\n' + (doc.report || '(no report)') + '\n')
console.log('replayed (this checkout):\n' + r.report)
console.log('  view model: expr drawable ' + r.view.drawable + '/' + r.view.measured + ' measured words on ' + r.view.lines + ' sung lines with a document')
if (args.includes('--clock')) for (const l of r.clockLines) console.log('  ' + l)   // loop: NOT-WORTH — a tool's output lines
const v = require('./replay-view').replayView(doc)
const { backLine } = require('../highlight-trace')
console.log('\nhighlight (this checkout\'s lyrics view, ' + v.frames + ' frames): ' + (v.backs.length ? v.backs.length + ' moves back' : 'no move back'))
for (const b of v.backs) console.log('  ' + backLine(b))   // loop: NOT-WORTH — a tool's output lines
process.exitCode = v.backs.length ? 1 : 0
