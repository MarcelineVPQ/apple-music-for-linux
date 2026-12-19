// A stand-in DOM: just what createLyricsView (lyrics-view.js) touches, so the real lyrics view runs in Node
// (tools/replay-view.js, tests). Taken from test/lyrics-race.test.js's stand-in. Rows are LINE_H px, the list 400 px.
'use strict'

const LINE_H = 40
class El {
  constructor(doc, tag) {
    this.ownerDocument = doc
    this.tagName = tag
    this.children = []
    this.parentElement = null
    this.className = ''
    this.dataset = {}
    this.style = { setProperty() {}, removeProperty() {}, transformOrigin: '' }
    this.attrs = {}
    this._text = ''
    this.scrollTop = 0
    this.tabIndex = -1
    this.onclick = null
    this.lang = ''
    const self = this
    this.classList = {
      add(c) { if (!self.has(c)) self.className = (self.className + ' ' + c).trim() },
      remove(c) { self.className = self.className.split(/\s+/).filter((x) => x && x !== c).join(' ') },
      toggle(c, on) { if (on === undefined ? !self.has(c) : on) this.add(c); else this.remove(c) },
      contains(c) { return self.has(c) }
    }
  }
  has(c) { return this.className.split(/\s+/).includes(c) }
  appendChild(c) { if (c instanceof El) { c.parentElement = this; this.children.push(c) } return c }
  insertBefore(c, ref) { if (!ref) return this.appendChild(c); c.parentElement = this; this.children.splice(this.children.indexOf(ref), 0, c); return c }
  get firstChild() { return this.children[0] || null }
  get nextSibling() { const p = this.parentElement; return p ? p.children[p.children.indexOf(this) + 1] || null : null }
  append(...cs) { for (const c of cs) this.appendChild(c) }   // loop: NOT-WORTH — a stand-in's few children
  remove() { const p = this.parentElement; if (p) p.children.splice(p.children.indexOf(this), 1); this.parentElement = null }
  replaceWith(c) { const p = this.parentElement; if (!p) return; c.parentElement = p; p.children.splice(p.children.indexOf(this), 1, c); this.parentElement = null }
  set innerHTML(v) { this.children = []; if (/<i>/.test(v)) for (let i = 0; i < 3; i++) this.appendChild(new El(this.ownerDocument, 'i')) }   // loop: NOT-WORTH — three dots
  set textContent(v) { this.children = []; this._text = String(v) }
  get textContent() { return this._text }
  cloneNode() {
    const c = new El(this.ownerDocument, this.tagName)
    c.className = this.className
    for (const k of this.children) c.appendChild(k.cloneNode())   // loop: NOT-WORTH — a stand-in's few children
    return c
  }
  all() { return this.children.flatMap((c) => [c, ...c.all()]) }
  querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return this.all().filter((e) => e.has(cls)) }
  querySelector(sel) { if (sel.includes(':focus-visible')) return null; if (sel[0] === '#') return null; return this.querySelectorAll(sel)[0] || null }
  setAttribute(k, v) { this.attrs[k] = String(v) }
  removeAttribute(k) { delete this.attrs[k] }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null }
  contains(x) { return x === this || this.all().includes(x) }
  focus() {}
  addEventListener() {}
  click() { if (this.onclick) this.onclick() }
  animate() { return { cancel() {}, play() {}, pause() {}, finish() {}, playState: 'paused', currentTime: 0 } }
  get offsetWidth() { return 0 }
  get offsetTop() { return 0 }
  get offsetLeft() { return 0 }
  get offsetParent() { return null }
  getBoundingClientRect() {
    if (this.isList) return { top: 0, bottom: 400, height: 400, left: 0, right: 400, width: 400 }
    const list = this.parentElement
    if (!list) return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 }
    const top = list.children.indexOf(this) * LINE_H - list.scrollTop
    return { top, bottom: top + LINE_H, height: LINE_H, left: 0, right: 400, width: 400 }
  }
  scrollTo(o) { this.scrollTop = o && Number.isFinite(o.top) ? o.top : this.scrollTop }
}

function makeDoc() {
  const doc = {
    visibilityState: 'visible',
    activeElement: null,
    createElement: (tag) => new El(doc, tag),
    createTextNode: (t) => ({ text: t }),
    addEventListener() {},
    defaultView: { matchMedia: () => ({ matches: false }), addEventListener() {} }
  }
  return doc
}

/** A lyrics list (the view's container) in a fresh stand-in document. */
function makeList() {
  const list = new El(makeDoc(), 'div')
  list.isList = true
  return list
}

module.exports = { El, makeDoc, makeList, LINE_H }
