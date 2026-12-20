// Sonata's one theme system (pure: no DOM, no Electron). Every Sonata-owned window (the rail, the
// side panel, toasts, the lyrics window, the mini player, the visualizer's chrome) takes its colours
// from the tokens computed here, as --s-* CSS custom properties. theme.css holds the same tokens'
// first-paint defaults (light and dark, no album colour) and the Glass material; nothing else in
// Sonata's CSS writes a literal colour (test/theme.test.js checks).
//
// Inputs: light or dark, the album palette (palette.js: accent, bg) or none, and the Glass look.
// Glass (Settings → Appearance, on by default): a separate view can't blur Apple's page behind it,
// so each surface draws its own backdrop, a blurred, saturated copy of the album artwork (made once
// per track change in the main process: makeBackdrop below), under the album tint, a specular edge
// and a fine noise. The backdrop's lightness is squeezed into a band (dark: deep, light: pale), so
// the tint over it can stay translucent and the words still reach 4.5:1 over its darkest and
// lightest pixel; the alpha is raised (never lowered) until they do.
// Used by main.js (makeBackdrop), theme-apply.js in every page, rail-model.js and the UI checker.
;(function (root) {
  'use strict'

  // --- colour maths ---
  const hexRgb = (h) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(h || ''))
    if (!m) return null
    const n = parseInt(m[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  // loop: NOT-WORTH — 3 channels, per themeTokens call: only when render()'s key changes (track/theme)
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
  const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
  function contrast(a, b) {
    const la = lum(a); const lb = lum(b)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
  }
  // translucent layers ([rgb, alpha], bottom first) over a backdrop colour
  // loop: NOT-WORTH — 1-3 layers, per contrast step in themeTokens (on a track/theme change only)
  const stack = (backdrop, layers) => layers.reduce((acc, l) => acc.map((v, i) => l[0][i] * l[1] + v * (1 - l[1])), backdrop)
  const WHITE = [255, 255, 255]
  const BLACK = [0, 0, 0]
  // the grey whose relative luminance is L (to stand in for a backdrop's darkest / lightest pixel)
  const greyOf = (L) => {
    const c = L <= 0.03928 / 12.92 ? L * 12.92 : 1.055 * Math.pow(Math.max(0, L), 1 / 2.4) - 0.055
    const v = Math.round(Math.max(0, Math.min(1, c)) * 255)
    return [v, v, v]
  }
  // the lowest contrast `text` reaches on these layers over any of the backdrops (default: anything,
  // whose extremes are white and black)
  function worstContrast(text, layers, backdrops) {
    // loop: NOT-WORTH — 2 backdrops (the extremes)
    return Math.min(...(backdrops || [WHITE, BLACK]).map((b) => contrast(text, stack(b, layers))))
  }
  // loop: NOT-WORTH — per token when the theme is computed (render key changed), N = 3-4 channels
  const css = (rgb, a) => 'rgba(' + rgb.map((v) => Math.round(v)).join(',') + ',' + (a === undefined ? 1 : +a.toFixed(3)) + ')'

  // --- colour-vision safety (duets, 2026-10-19): the singers' colours must stay apart for everyone ---
  // Simulated protanopia, deuteranopia and tritanopia (Machado, Oliveira & Fernandes 2009, severity 1,
  // on linear RGB) and the CIEDE2000 difference of the results. cvdDistance(a, b): the smallest ΔE00 of
  // a and b for normal vision and the three. Pure maths, a few µs per pair.
  const CVD = {
    protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
    deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
    tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]]
  }
  const VISIONS = ['normal', 'protan', 'deutan', 'tritan']
  const unit = (v) => Math.max(0, Math.min(1, v))
  function seenAs(rgb, kind) {
    const l = rgb.map(lin)
    const m = CVD[kind]
    // loop: NOT-WORTH — 3 rows
    return m ? m.map((r) => unit(r[0] * l[0] + r[1] * l[1] + r[2] * l[2])) : l
  }
  function labOf(l) {
    const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116)
    const X = f((0.4124 * l[0] + 0.3576 * l[1] + 0.1805 * l[2]) / 0.95047)
    const Y = f(0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2])
    const Z = f((0.0193 * l[0] + 0.1192 * l[1] + 0.9505 * l[2]) / 1.08883)
    return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)]
  }
  function deltaE00(p, q) {
    const rad = Math.PI / 180
    const c7 = (c) => Math.sqrt(Math.pow(c, 7) / (Math.pow(c, 7) + 6103515625))   // 25^7
    const G = 0.5 * (1 - c7((Math.hypot(p[1], p[2]) + Math.hypot(q[1], q[2])) / 2))
    const a1 = p[1] * (1 + G); const a2 = q[1] * (1 + G)
    const C1 = Math.hypot(a1, p[2]); const C2 = Math.hypot(a2, q[2])
    const hue = (a, b) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) / rad + 360) % 360)
    const h1 = hue(a1, p[2]); const h2 = hue(a2, q[2])
    let dh = 0
    if (C1 * C2 !== 0) { dh = h2 - h1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360 }
    const dL = q[0] - p[0]; const dC = C2 - C1; const dH = 2 * Math.sqrt(C1 * C2) * Math.sin(dh / 2 * rad)
    const L = (p[0] + q[0]) / 2; const C = (C1 + C2) / 2
    let H = h1 + h2
    if (C1 * C2 !== 0) { if (Math.abs(h1 - h2) > 180) H += H < 360 ? 360 : -360; H /= 2 }
    const T = 1 - 0.17 * Math.cos((H - 30) * rad) + 0.24 * Math.cos(2 * H * rad) + 0.32 * Math.cos((3 * H + 6) * rad) - 0.2 * Math.cos((4 * H - 63) * rad)
    const Sl = 1 + 0.015 * (L - 50) * (L - 50) / Math.sqrt(20 + (L - 50) * (L - 50)); const Sc = 1 + 0.045 * C; const Sh = 1 + 0.015 * C * T
    const Rt = -Math.sin(60 * Math.exp(-Math.pow((H - 275) / 25, 2)) * rad) * 2 * c7(C)
    return Math.sqrt(Math.pow(dL / Sl, 2) + Math.pow(dC / Sc, 2) + Math.pow(dH / Sh, 2) + Rt * (dC / Sc) * (dH / Sh))
  }
  const cvdDistances = (a, b) => VISIONS.map((k) => deltaE00(labOf(seenAs(a, k)), labOf(seenAs(b, k))))   // loop: NOT-WORTH — 4 visions
  const cvdDistance = (a, b) => Math.min(...cvdDistances(a, b))
  // the targets (ΔE00, the smallest over the four visions): singer 1 and singer 2's words, and the lines
  // sung together against either singer. 20 reads as "another colour" at lyric size; the blend sits
  // between the two, so its target is lower. DUET_FLOOR: what every theme, album colour and Glass
  // backdrop reaches at least (measured over the whole hue wheel, test/duet-colours.test.js): light
  // themes darken every lyric colour to 4.5:1, which leaves less room (worst 15.1, light Glass, a
  // magenta accent); dark themes and the visualizer reach 20.
  const DUET_MIN = 20
  const DUET_MIX_MIN = 9
  const DUET_FLOOR = 15
  // The duet's colours, distinct for every vision: singer 1 stays the album accent; singer 2 starts at its
  // own accent (from the art), then, only when the pair is too close for some vision, the nearest hue turn
  // (±20° steps) and/or a lightness step toward the text colour (lightness reads for every vision) that
  // clears both floors; when nothing clears them, the candidate that comes closest. fit: the 4.5:1 fit
  // of the surface (fitText, stageText). -> { a2, mix, pair, mixGap }
  const TURNS = [0, 20, -20, 40, -40, 60, -60, 80, -80, 100, -100, 120, -120, 140, -140, 160, -160, 180]
  const PUSH = [0, 0.18, 0.36, 0.54]
  // candidates around a colour, nearest first: hue turns, then lightness steps toward the text colour
  // (lightness reads for every vision); fitted to 4.5:1. pick(c) -> its distance; the first at `floor`
  // wins, else the farthest.
  function nearestApart(base, fit, toward, floor, gap) {
    const [h, sat, l] = rgbToHsl(base[0], base[1], base[2])
    let best = null
    // loop: NOT-WORTH — at most 4 lightness steps × 18 turns, each a 4.5:1 fit; stops at the first that clears; once per track/theme
    for (const push of PUSH) {
      for (const t of TURNS) {
        const c = t === 0 ? base : hslToRgb((h + t / 360 + 1) % 1, sat, l)
        const f = push ? fit(mix(fit(c), toward, push)) : fit(c)
        const d = gap(f)
        if (!best || d > best.d) best = { f, c, d }
        if (d >= floor) return best
      }
    }
    return best
  }
  function duetColours(accent1, accent2, a1Text, fit, toward) {
    // singer 2: its own accent, else the nearest candidate that clears DUET_MIN from singer 1
    const two = nearestApart(accent2, fit, toward, DUET_MIN, (f) => cvdDistance(a1Text, f))
    // the lines sung together: the two accents' halfway hue, else the nearest candidate that clears
    // DUET_MIX_MIN from both singers
    const both = nearestApart(hueBlend(accent1, two.c), fit, toward, DUET_MIX_MIN, (f) => Math.min(cvdDistance(f, a1Text), cvdDistance(f, two.f)))
    return { a2: two.f, mix: both.f, pair: two.d, mixGap: both.d }
  }

  // --- the base palette (the only literal colours in Sonata's own UI, with theme.css's first-paint copy) ---
  const BASE = {
    dark: { surface: [30, 30, 34], text: [245, 245, 247], soft: 0.18, tint: 0.16, overPage: 0.9, glass: 0.42, ok: [31, 143, 78], live: [48, 209, 88], warn: [242, 179, 61], error: [255, 150, 140] },
    light: { surface: [248, 248, 250], text: [29, 29, 31], soft: 0.20, tint: 0.10, overPage: 0.9, glass: 0.5, ok: [24, 128, 68], live: [36, 138, 61], warn: [242, 179, 61], error: [150, 16, 28] }
  }
  // Apple Music's red, when there's no album colour (the rail had it; the mini player and Settings
  // had near copies, now this one)
  const DEFAULT_ACCENT = [250, 45, 72]
  const TARGET = 4.5

  // -> { vars: {--s-*: css}, contrast: {...}, alpha: {...} }
  // opts: dark, palette ({ accent } or null), glass (bool), backdrop ({ lumMin, lumMax } of the
  // current artwork backdrop, or null: no artwork yet -> a plain surface even with Glass on)
  function themeTokens(opts) {
    const o = opts || {}
    const dark = !!o.dark
    const b = dark ? BASE.dark : BASE.light
    const palette = o.palette || null
    const accent = (palette && hexRgb(palette.accent)) || DEFAULT_ACCENT
    const surface = mix(b.surface, accent, b.tint)
    // the words: whichever of the two text colours reads better on THIS surface (never the colour
    // scheme alone: a dark tint gets light words even if the scheme says light, and the reverse)
    const text = contrast(BASE.dark.text, surface) >= contrast(BASE.light.text, surface) ? BASE.dark.text : BASE.light.text
    const soft = mix(text, surface, b.soft)   // secondary words: text mixed toward the surface
    // over Apple's page (the rail open over it): nearly opaque, raised until labels reach 4.5:1 over anything
    let over = b.overPage
    const overLayers = () => [[surface, over]]
    // loop: NOT-WORTH — at most 5 steps of 0.02
    while (over < 0.98 && (worstContrast(text, overLayers()) < TARGET || worstContrast(soft, overLayers()) < TARGET)) over += 0.02
    // over the desktop blurred by the compositor (KWin blur-behind, the mini player): as translucent as
    // the words allow over anything (the blur's result can be any colour)
    let blurA = dark ? 0.62 : 0.56
    const blurLayers = () => [[surface, blurA]]
    // loop: NOT-WORTH — at most ~20 steps of 0.02
    while (blurA < 0.98 && (worstContrast(text, blurLayers()) < TARGET + 0.1 || worstContrast(soft, blurLayers()) < TARGET + 0.1)) blurA += 0.02
    // the panel / card material: Glass over the artwork backdrop, else solid
    // the backdrop's darkest and lightest pixel, in colour when known (makeBackdrop's lo / hi: a
    // coloured pixel under a coloured word matters, 0.15.33), else greys of those luminances
    // loop: NOT-WORTH — 3 channels, once per themeTokens call (track/theme change)
    const okRgb = (c) => Array.isArray(c) && c.length === 3 && c.every((v) => Number.isFinite(v))
    const bd = o.glass && o.backdrop && Number.isFinite(o.backdrop.lumMin) && Number.isFinite(o.backdrop.lumMax)
      ? (okRgb(o.backdrop.lo) && okRgb(o.backdrop.hi) ? [o.backdrop.lo, o.backdrop.hi, greyOf(o.backdrop.lumMin), greyOf(o.backdrop.lumMax)] : [greyOf(o.backdrop.lumMin), greyOf(o.backdrop.lumMax)]) : null
    let glassA = bd ? b.glass : 1
    const matLayers = () => [[surface, glassA]]
    // a small margin over 4.5: the backdrop's own colour (hue) shifts the mix a little
    // loop: NOT-WORTH — at most ~30 steps of 0.02
    while (bd && glassA < 0.98 && (worstContrast(text, matLayers(), bd) < TARGET + 0.15 || worstContrast(soft, matLayers(), bd) < TARGET + 0.15)) glassA += 0.02
    const matBackdrops = bd || [WHITE, BLACK]
    // active row / pressed control: an accent layer, as strong as the words on it allow
    let activeA = dark ? 0.34 : 0.22
    // loop: NOT-WORTH — at most ~15 steps
    while (activeA > 0.04 && worstContrast(text, matLayers().concat([[accent, activeA]]), matBackdrops) < TARGET) activeA -= 0.02
    // over Apple's page, the same check (the rail's active row)
    // loop: NOT-WORTH — at most ~15 steps
    while (activeA > 0.04 && worstContrast(text, overLayers().concat([[accent, activeA]])) < TARGET) activeA -= 0.02
    const hoverA = dark ? 0.10 : 0.07
    // the focus ring, the active bar, switches and links: the accent pushed toward the text until 3:1 (non-text)
    let ring = accent
    // loop: NOT-WORTH — at most 20 steps
    for (let i = 0; i < 20 && Math.min(worstContrast(ring, overLayers()), worstContrast(ring, matLayers(), matBackdrops)) < 3; i++) ring = mix(ring, text, 0.12)
    // "live" (a status, not the album's colour: the Studio band's "Listening and learning" dot): the theme's
    // green pushed toward the text until 3:1 (non-text) on the card, plain or Glass, over anything
    let live = b.live
    // loop: NOT-WORTH — at most 20 steps
    for (let i = 0; i < 20 && Math.min(worstContrast(live, overLayers()), worstContrast(live, matLayers(), matBackdrops)) < 3; i++) live = mix(live, text, 0.12)
    // the album accent as words (the sung lyric line): pushed toward the text colour until 4.5:1 on
    // the card (plain or Glass) over anything. Duets (0.15.33): the second singer's accent and the
    // group lines' blend of the two, fitted the same way.
    const accentOk = (c) => Math.min(worstContrast(c, overLayers()), worstContrast(c, matLayers(), matBackdrops)) >= TARGET + 0.15
    const fitText = (c0) => {
      let c = c0
      // loop: NOT-WORTH — at most 25 steps
      for (let i = 0; i < 25 && !accentOk(c); i++) c = mix(c, text, 0.08)
      return c
    }
    const accentText = fitText(accent)
    const accent2 = (palette && hexRgb(palette.accent2)) || null
    // singer 2 and the together-blend, kept apart from singer 1 for every colour vision (duetColours)
    const duet = accent2 ? duetColours(accent, accent2, accentText, fitText, text) : null
    const accent2Text = duet ? duet.a2 : accentText
    const mixText = duet ? duet.mix : accentText
    // backing vocals (Marcy 2026-12-19: the chorus singers in their own colour): the accent's opposite hue, else the
    // nearest candidate that clears DUET_MIN from singer 1, singer 2 and the together-blend for every colour vision
    const [bh, bs, bl] = rgbToHsl(accent[0], accent[1], accent[2])
    const bgv = nearestApart(hslToRgb((bh + 0.5) % 1, bs, bl), fitText, text, DUET_MIN,
      (f) => Math.min(cvdDistance(f, accentText), duet ? Math.min(cvdDistance(f, accent2Text), cvdDistance(f, mixText)) : Infinity))
    const bgvText = bgv.f
    // the accent as words on a field (--s-field's tint over the card: the About hero card's eyebrow): the
    // accent text pushed further toward the text colour until 4.5:1 with the field too (0.15.42: it was
    // 3.84:1 dark / 4.32:1 light with album colour and Glass)
    const fieldA = dark ? 0.08 : 0.06
    const fieldOk = (c) => Math.min(worstContrast(c, overLayers().concat([[text, fieldA]])), worstContrast(c, matLayers().concat([[text, fieldA]]), matBackdrops)) >= TARGET + 0.15
    let accentFieldText = accentText
    // loop: NOT-WORTH — at most 25 steps
    for (let i = 0; i < 25 && !fieldOk(accentFieldText); i++) accentFieldText = mix(accentFieldText, text, 0.08)
    // words over a stack of layers on the card (plain or Glass, and over Apple's page), over anything:
    // 4.5:1 with the accent text's margin
    const onStack = (c, extra) => Math.min(worstContrast(c, overLayers().concat(extra)), worstContrast(c, matLayers().concat(extra), matBackdrops))
    const field = [text, fieldA]
    // the quiet words on a field inside a section (--s-field twice: About → Coming soon's cards and
    // count badges): --s-soft pushed toward the text colour until 4.5:1 with both fields (was 4.47:1 light Glass)
    let softFieldText = soft
    // loop: NOT-WORTH — at most 25 steps
    for (let i = 0; i < 25 && onStack(softFieldText, [field, field]) < TARGET + 0.15; i++) softFieldText = mix(softFieldText, text, 0.08)
    // dim words (lyric lines not being sung): the text, faded only as far as 3:1 allows
    let dimA = 0.35
    const dimOk = (a) => Math.min(worstContrast(mix(surface, text, a), overLayers()), worstContrast(mix(surface, text, a), matLayers(), matBackdrops)) >= 3
    // loop: NOT-WORTH — at most ~30 steps
    while (dimA < 1 && !dimOk(dimA)) dimA += 0.02
    const dim = mix(surface, text, dimA)
    // the sung line's words not reached yet (0.15.37): faded like the dim lines, but they are read now,
    // so only as far as 4.5:1 allows (with the accent text's margin), on the card plain or Glass
    let upA = dimA
    const upOk = (a) => Math.min(worstContrast(mix(surface, text, a), overLayers()), worstContrast(mix(surface, text, a), matLayers(), matBackdrops)) >= TARGET + 0.15
    // loop: NOT-WORTH — at most ~30 steps
    while (upA < 1 && !upOk(upA)) upA += 0.02
    const upcoming = mix(surface, text, Math.min(1, upA))
    // a button filled with the accent: white words on it, the fill darkened until 4.5:1 (or black
    // words on a lightened fill, for a pale accent, whichever moves the colour less)
    const fitFill = (words, toward) => {
      let f = accent; let n = 0
      // loop: NOT-WORTH — at most 20 steps
      for (; n < 20 && contrast(words, f) < TARGET; n++) f = mix(f, toward, 0.08)
      return { f, n }
    }
    const onWhite = fitFill(WHITE, BLACK)
    const onBlack = fitFill(BLACK, WHITE)
    const onBtn = onWhite.n <= onBlack.n + 2 ? WHITE : BLACK
    const fill = onBtn === WHITE ? onWhite.f : onBlack.f
    // notices: a warm (task/info) or red (error) wash over the material, words in the text colour
    // A notice sits in a section (--s-field) and holds buttons (--s-field again): each wash is lightened
    // until the words on its buttons reach 4.5:1 (+ margin) over that whole stack, plain or Glass (dark
    // Glass with some artworks was 4.23:1)
    const fitWash = (c, a0) => {
      let a = a0
      // loop: NOT-WORTH — at most ~8 steps of 0.02
      while (a > 0.04 && onStack(text, [field, [c, a], field]) < TARGET + 0.15) a -= 0.02
      return [c, a]
    }
    const warnWash = fitWash(b.warn, dark ? 0.16 : 0.22)
    const errWash = fitWash(b.error, dark ? 0.18 : 0.12)
    // a notice's detail line: --s-soft pushed toward the text colour until 4.5:1 over the section's
    // field and either wash (dark Glass with some artworks was 3.62:1)
    let noticeSoftText = soft
    // loop: NOT-WORTH — at most 25 steps
    for (let i = 0; i < 25 && Math.min(onStack(noticeSoftText, [field, warnWash]), onStack(noticeSoftText, [field, errWash])) < TARGET + 0.15; i++) noticeSoftText = mix(noticeSoftText, text, 0.08)
    const errText = b.error
    const vars = {
      '--s-accent': css(accent),
      '--s-surface': css(surface),
      '--s-over-page': css(surface, over),
      '--s-blur-tint': css(surface, blurA),
      '--s-material': css(surface, glassA),
      '--s-text': css(text),
      '--s-soft': css(soft),
      '--s-accent-text': css(accentText),
      // Expressive words' ghost vocalise (lyrics-view.css .xgw): the sung line's ink, drawn at 7-18 % behind the lines
      '--s-ghost': css(accentText),
      '--s-accent-2-text': css(accent2Text),
      '--s-accent-mix-text': css(mixText),
      '--s-accent-bgv-text': css(bgvText),
      '--s-accent-field-text': css(accentFieldText),
      '--s-soft-field-text': css(softFieldText),
      '--s-notice-soft-text': css(noticeSoftText),
      '--s-dim': css(dim),
      '--s-upcoming': css(upcoming),
      '--s-active': css(accent, activeA),
      '--s-hover': css(text, hoverA),
      '--s-ring': css(ring),
      '--s-fill': css(fill),
      '--s-on-fill': css(onBtn),
      '--s-field': css(text, fieldA),
      '--s-track': css(text, dark ? 0.22 : 0.24),
      '--s-knob': css(WHITE),
      '--s-edge': dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)',
      '--s-specular': dark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.55)',
      '--s-shadow': dark ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.18)',
      '--s-live': css(live),
      '--s-ok': css(b.ok),
      '--s-on-ok': css(WHITE),
      '--s-warn': css(b.warn),
      '--s-on-warn': css([29, 29, 31]),
      '--s-error-text': css(errText),
      '--s-notice': css(warnWash[0], warnWash[1]),
      '--s-notice-bd': css(b.warn, dark ? 0.45 : 0.6),
      '--s-notice-error': css(errWash[0], errWash[1]),
      '--s-notice-error-bd': css(b.error, 0.55),
      '--s-glass-on': bd ? '1' : '0'
    }
    const matPlusRow = (layer) => matLayers().concat(layer ? [layer] : [])
    return {
      vars,
      alpha: { overPage: over, material: glassA, active: activeA, blur: blurA },
      contrast: {
        label: worstContrast(text, overLayers()),
        blurLabel: worstContrast(text, blurLayers()),
        blurSoft: worstContrast(soft, blurLayers()),
        soft: worstContrast(soft, overLayers()),
        materialLabel: worstContrast(text, matLayers(), matBackdrops),
        materialSoft: worstContrast(soft, matLayers(), matBackdrops),
        active: Math.min(worstContrast(text, overLayers().concat([[accent, activeA]])), worstContrast(text, matPlusRow([accent, activeA]), matBackdrops)),
        hover: worstContrast(text, matPlusRow([text, hoverA]), matBackdrops),
        notice: worstContrast(text, matPlusRow(warnWash), matBackdrops),
        noticeError: worstContrast(text, matPlusRow(errWash), matBackdrops),
        softField: onStack(softFieldText, [field, field]),
        noticeSoft: Math.min(onStack(noticeSoftText, [field, warnWash]), onStack(noticeSoftText, [field, errWash])),
        noticeButton: Math.min(onStack(text, [field, warnWash, field]), onStack(text, [field, errWash, field])),
        errorText: worstContrast(errText, matLayers(), matBackdrops),
        ring: Math.min(worstContrast(ring, overLayers()), worstContrast(ring, matLayers(), matBackdrops)),
        live: Math.min(worstContrast(live, overLayers()), worstContrast(live, matLayers(), matBackdrops)),
        accentText: Math.min(worstContrast(accentText, overLayers()), worstContrast(accentText, matLayers(), matBackdrops)),
        accent2Text: Math.min(worstContrast(accent2Text, overLayers()), worstContrast(accent2Text, matLayers(), matBackdrops)),
        mixText: Math.min(worstContrast(mixText, overLayers()), worstContrast(mixText, matLayers(), matBackdrops)),
        bgvText: Math.min(worstContrast(bgvText, overLayers()), worstContrast(bgvText, matLayers(), matBackdrops)),
        // backing vocals' smallest ΔE00 from the singers' colours over every colour vision
        bgvGap: bgv.d,
        // the duet colours' smallest ΔE00 over normal, protan, deutan and tritan vision (duetColours)
        duetPair: duet ? duet.pair : null,
        duetMix: duet ? duet.mixGap : null,
        dim: Math.min(worstContrast(dim, overLayers()), worstContrast(dim, matLayers(), matBackdrops)),
        upcoming: Math.min(worstContrast(upcoming, overLayers()), worstContrast(upcoming, matLayers(), matBackdrops)),
        fill: contrast(onBtn, fill)
      }
    }
  }

  // --- the Glass backdrop: the album artwork, blurred, saturated, its lightness squeezed into a band ---
  // pixels: a small bitmap (main.js: the artwork resized to 40×40), 4 bytes per pixel, BGRA (Electron's
  // nativeImage) unless opts.rgba. -> { data (BGRA, same size), width, height, lumMin, lumMax }
  // Runs once per track change and theme (dark / light), in the main process.
  // loop: HOT-PATH-OK — 40×40 = 1,600 pixels × (1 colour pass + 3 blur passes × 2 axes + 1 band pass) once per track
  const BAND = { dark: [0.05, 0.30], light: [0.74, 0.95] }   // HSL lightness range of the backdrop
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255
    const max = Math.max(r, g, b); const min = Math.min(r, g, b)
    let h = 0; let s = 0; const l = (max + min) / 2
    if (max !== min) {
      const d = max - min
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
      else if (max === g) h = (b - r) / d + 2
      else h = (r - g) / d + 4
      h /= 6
    }
    return [h, s, l]
  }
  function hslToRgb(h, s, l) {
    if (s === 0) return [l * 255, l * 255, l * 255]
    const f = (p, q, t) => {
      if (t < 0) t += 1
      if (t > 1) t -= 1
      if (t < 1 / 6) return p + (q - p) * 6 * t
      if (t < 1 / 2) return q
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
      return p
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    return [f(p, q, h + 1 / 3) * 255, f(p, q, h) * 255, f(p, q, h - 1 / 3) * 255]
  }
  // loop: HOT-PATH-OK — (2r+1) × 1,600 pixels per axis, 3 passes, once per track change (~1-3 ms)
  function boxBlur(src, w, h, r) {
    // one horizontal + one vertical pass of a box of radius r (edges clamped), 3 channels in a Float32Array
    const tmp = new Float32Array(src.length)
    const out = new Float32Array(src.length)
    const n = 2 * r + 1
    // loop: HOT-PATH-OK — the horizontal pass (see boxBlur's verdict)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s0 = 0; let s1 = 0; let s2 = 0
        for (let k = -r; k <= r; k++) {
          const i = (y * w + Math.min(w - 1, Math.max(0, x + k))) * 3
          s0 += src[i]; s1 += src[i + 1]; s2 += src[i + 2]
        }
        const o = (y * w + x) * 3
        tmp[o] = s0 / n; tmp[o + 1] = s1 / n; tmp[o + 2] = s2 / n
      }
    }
    // loop: HOT-PATH-OK — the vertical pass (see boxBlur's verdict)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s0 = 0; let s1 = 0; let s2 = 0
        for (let k = -r; k <= r; k++) {
          const i = (Math.min(h - 1, Math.max(0, y + k)) * w + x) * 3
          s0 += tmp[i]; s1 += tmp[i + 1]; s2 += tmp[i + 2]
        }
        const o = (y * w + x) * 3
        out[o] = s0 / n; out[o + 1] = s1 / n; out[o + 2] = s2 / n
      }
    }
    return out
  }
  function makeBackdrop(pixels, width, height, opts) {
    const o = opts || {}
    const w = width | 0; const h = height | 0
    if (!pixels || w <= 0 || h <= 0 || pixels.length < w * h * 4) return null
    const R = o.rgba ? 0 : 2; const B = o.rgba ? 2 : 0
    let px = new Float32Array(w * h * 3)
    // loop: HOT-PATH-OK — 1,600 pixels, once per track change
    for (let i = 0; i < w * h; i++) {
      // saturate (Apple's now-playing backdrops are vivid): HSL saturation × 1.5
      const [hh, s, l] = rgbToHsl(pixels[i * 4 + R], pixels[i * 4 + 1], pixels[i * 4 + B])
      const c = hslToRgb(hh, Math.min(1, s * 1.5), l)
      px[i * 3] = c[0]; px[i * 3 + 1] = c[1]; px[i * 3 + 2] = c[2]
    }
    const radius = Math.max(1, Math.round(Math.min(w, h) / 10))
    // loop: NOT-WORTH — 3 passes
    for (let p = 0; p < 3; p++) px = boxBlur(px, w, h, radius)   // 3 box passes ~ a Gaussian
    const band = o.dark ? BAND.dark : BAND.light
    const data = new Uint8ClampedArray(w * h * 4)
    let lumMin = 1; let lumMax = 0; let lo = null; let hi = null
    // loop: HOT-PATH-OK — 1,600 pixels, once per track change
    for (let i = 0; i < w * h; i++) {
      const [hh, s, l] = rgbToHsl(px[i * 3], px[i * 3 + 1], px[i * 3 + 2])
      // loop: NOT-WORTH — 3 channels per pixel (1,600 px x 2 modes), once per track change in main (~3-6 ms)
      const c = hslToRgb(hh, Math.min(1, s), band[0] + l * (band[1] - band[0])).map((v) => Math.round(Math.max(0, Math.min(255, v))))
      const L = lum(c)
      if (L < lumMin) { lumMin = L; lo = c }
      if (L > lumMax) { lumMax = L; hi = c }
      data[i * 4 + R] = c[0]; data[i * 4 + 1] = c[1]; data[i * 4 + B] = c[2]; data[i * 4 + 3] = 255
    }
    return { data, width: w, height: h, lumMin, lumMax, lo, hi }
  }

  // the halfway colour of two accents around the colour wheel (shortest way), not through grey:
  // red and blue give purple, so a group line reads as both singers
  function hueBlend(a, b) {
    const [h1, s1, l1] = rgbToHsl(a[0], a[1], a[2])
    const [h2, s2, l2] = rgbToHsl(b[0], b[1], b[2])
    let d = h2 - h1
    if (d > 0.5) d -= 1
    if (d < -0.5) d += 1
    return hslToRgb((h1 + d / 2 + 1) % 1, (s1 + s2) / 2, (l1 + l2) / 2)
  }
  // the visualizer's sung word (always on its dark stage): the accent lifted toward white until 4.5:1 on black
  function stageText(hex) {
    let c = hexRgb(hex)
    if (!c) return null
    // loop: NOT-WORTH — at most 20 steps
    for (let i = 0; i < 20 && contrast(c, BLACK) < TARGET + 0.5; i++) c = mix(c, WHITE, 0.08)
    return '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
  }
  // the visualizer's three sung colours (singer 1, singer 2, together) on its dark stage, the duet pair
  // kept apart for every colour vision as in the themes (duetColours). -> ['#rrggbb' ×3] or null
  function stageDuet(hex1, hex2) {
    const a = hexRgb(hex1)
    if (!a) return null
    const lift = (c) => hexRgb(stageText(toHex(c)))
    const one = lift(a)
    const b = hexRgb(hex2)
    if (!b) return [toHex(one), toHex(one), toHex(one)]
    const d = duetColours(a, b, one, lift, WHITE)
    return [toHex(one), toHex(d.a2), toHex(d.mix)]
  }
  const toHex = (c) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')

  const api = { stageText, stageDuet, hueBlend, cvdDistance, cvdDistances, DUET_MIN, DUET_MIX_MIN, DUET_FLOOR, BASE, DEFAULT_ACCENT, BAND, hexRgb, mix, lum, contrast, worstContrast, greyOf, stack, themeTokens, makeBackdrop }
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.SonataTheme = Object.freeze(api)
})(typeof globalThis !== 'undefined' ? globalThis : this)
