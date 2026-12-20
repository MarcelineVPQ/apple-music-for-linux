'use strict'
const test = require('node:test')
const assert = require('node:assert')
const G = require('../genre-look')

test('genre look: Apple genre names map to the eight looks', () => {
  assert.strictEqual(G.lookFor(['Punk', 'Music']), 'punk')
  assert.strictEqual(G.lookFor(['Hip-Hop/Rap']), 'hiphop')
  assert.strictEqual(G.lookFor(['Hard Rock', 'Metal']), 'rock')
  assert.strictEqual(G.lookFor(['Metal']), 'metal')
  assert.strictEqual(G.lookFor(['Alternative']), 'rock')
  assert.strictEqual(G.lookFor(['Pop']), 'pop')
  assert.strictEqual(G.lookFor(['R&B/Soul']), 'soul')
  assert.strictEqual(G.lookFor(['Electronic']), 'electronic')
  assert.strictEqual(G.lookFor(['Dance']), 'electronic')
  assert.strictEqual(G.lookFor(['Country']), 'folk')
  assert.strictEqual(G.lookFor(['Singer/Songwriter']), 'folk')
})

test('genre look: any player\'s names (Spotify artist genres), unknown and empty', () => {
  assert.strictEqual(G.lookFor(['pop punk', 'emo']), 'punk')
  assert.strictEqual(G.lookFor(['synthpop']), 'electronic')
  assert.strictEqual(G.lookFor(['neo soul']), 'soul')
  assert.strictEqual(G.lookFor(['Soundtrack']), '')
  assert.strictEqual(G.lookFor([]), '')
  assert.strictEqual(G.lookFor(undefined), '')
  assert.ok(G.LOOKS.every((l) => /^[a-z]+$/.test(l)))
})
