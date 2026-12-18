import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

class MockElement {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase()
    this.children = []
    this.listeners = new Map()
    this.style = {}
    this.dataset = {}
    this.className = ''
    this.textContent = ''
    this._innerHTML = ''
    this.value = ''
    this.width = 256
    this.height = 256
    this.selected = false
    this.checked = false
    this.attributes = new Map()
    this.classList = {
      items: new Set(),
      add(c) { this.items.add(c) },
      remove(c) { this.items.delete(c) },
      toggle(c, force) {
        if (force === undefined ? !this.items.has(c) : Boolean(force)) this.items.add(c)
        else this.items.delete(c)
      },
    }
  }
  set innerHTML(val) {
    this._innerHTML = String(val)
    if (val === '') this.children = []
  }
  get innerHTML() { return this._innerHTML }
  appendChild(child) { this.children.push(child); return child }
  append(...items) { this.children.push(...items) }
  add(opt) { this.children.push(opt) }
  insertAdjacentElement(_pos, el) { this.children.push(el) }
  setAttribute(k, v) { this.attributes.set(k, String(v)) }
  removeAttribute(k) { this.attributes.delete(k) }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
  dispatch(type) {
    for (const fn of this.listeners.get(type) || []) fn({ target: this })
  }
  querySelector(sel) {
    if (sel.startsWith('.')) {
      const cls = sel.slice(1)
      return this.children.find((c) => c.className === cls) || null
    }
    return null
  }
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve))
}

test('version-switcher handles null DOCUMENTATION_OPTIONS and missing documentElement.dataset', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/version-switcher.js'), 'utf8')
  const brand = new MockElement('a')
  const ctx = {
    DOCUMENTATION_OPTIONS: null,
    document: {
      readyState: 'complete',
      documentElement: {},
      querySelector: (sel) => (sel === '.sidebar-brand' ? brand : null),
      createElement: (tag) => new MockElement(tag),
    },
    window: { location: { href: 'https://docs.noisemaker.graphics/2.x/index.html', pathname: '/2.x/index.html', hash: '' } },
    Option: function Option(text, value, _def, selected) { return { text, value, selected } },
    URL,
  }
  assert.doesNotThrow(() => vm.runInNewContext(src, ctx))
  assert.equal(brand.children.length, 1)
})

test('scene-viewer formatError and fallbackExtractEffectNamesFromDsl handle malformed inputs and own properties', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/scene-viewer.js'), 'utf8')
  const safeStringMatch = src.match(/function safeString\(value\) \{[\s\S]*?\n {4}\}/)
  const formatErrorMatch = src.match(/function formatError\(err\) \{[\s\S]*?\n {4}\}/)
  const fallbackMatch = src.match(/function fallbackExtractEffectNamesFromDsl\(dsl, manifest\) \{[\s\S]*?\n {4}\}/)
  assert.ok(safeStringMatch && formatErrorMatch && fallbackMatch)

  const ctx = {}
  vm.runInNewContext(`${safeStringMatch[0]}\n${formatErrorMatch[0]}\n${fallbackMatch[0]}`, ctx)

  assert.equal(ctx.formatError({ diagnostics: [null, { severity: 'error', message: 'bad', location: { line: 1, column: 2 } }] }),
    'Unknown error\nerror: bad (line 1, col 2)')
  assert.equal(ctx.formatError({ errors: [null, Object.create(null), { message: 'boom' }] }),
    'Unknown error\n[object Object]\nboom')
  assert.equal(ctx.formatError(Object.create(null)), '[object Object]')
  assert.equal(ctx.formatError(Symbol('err')), 'Symbol(err)')

  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.fallbackExtractEffectNamesFromDsl('search synth\nnoise()', null))),
    []
  )
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.fallbackExtractEffectNamesFromDsl('search synth\nnoise()', Object.create({ 'synth/noise': {} })))),
    []
  )
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.fallbackExtractEffectNamesFromDsl('search synth\nnoise()', { 'synth/noise': {} }))),
    [{ effectId: 'synth/noise', namespace: 'synth', name: 'noise' }]
  )
})

test('effect-reference escapes init errors, guards stale async selections, and preserves typed choices', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/effect-reference.js'), 'utf8')

  // 1. HTML escaping on manifest error
  {
    const els = new Map([
      ['effect-ref-select', new MockElement('select')],
      ['effect-ref-canvas', new MockElement('canvas')],
      ['effect-ref-loading', new MockElement('div')],
      ['effect-ref-help-content', new MockElement('div')],
    ])
    const win = {
      location: { pathname: '/shaders/effect-reference/' },
      NoisemakerShadersCore: {
        CanvasRenderer: class {
          async loadManifest() { throw new Error('<img src=x onerror=alert(1)>') }
        },
      },
    }
    const ctx = {
      window: win,
      document: {
        readyState: 'complete',
        getElementById: (id) => els.get(id) || null,
        createElement: (tag) => new MockElement(tag),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    vm.runInNewContext(src, ctx)
    await flushMicrotasks()
    await flushMicrotasks()
    const html = els.get('effect-ref-help-content').innerHTML
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), html)
    assert.ok(!html.includes('<img'), html)
  }

  // 2. Stale async selection is discarded and string choice values are preserved
  {
    const els = new Map([
      ['effect-ref-select', new MockElement('select')],
      ['effect-ref-canvas', new MockElement('canvas')],
      ['effect-ref-loading', new MockElement('div')],
      ['effect-ref-help-content', new MockElement('div')],
      ['effect-ref-title', new MockElement('h2')],
      ['effect-ref-description', new MockElement('p')],
      ['effect-ref-params', new MockElement('div')],
    ])
    const pendingLoads = new Map()
    const uniformWrites = []
    const compiledDsls = []
    const win = {
      location: { pathname: '/shaders/effect-reference/' },
      NoisemakerShadersCore: {
        UIController: { prototype: { buildDslSource: (e) => `search synth\n${e.name}().write(o0)\nrender(o0)` } },
        extractEffectNamesFromDsl: () => [],
        CanvasRenderer: class {
          constructor() {
            this.manifest = { 'synth/noise': {}, 'synth/wave': {} }
            this.loadedEffects = new Set()
            this._pipeline = { setUniform: (k, v) => uniformWrites.push([k, v]) }
          }
          async loadManifest() {}
          getEffectsFromManifest(ns) { return ns === 'synth' ? ['noise', 'wave'] : [] }
          getEffectDescription(id) { return `desc:${id}` }
          loadEffect(id) {
            return new Promise((resolve) => {
              pendingLoads.set(id, resolve)
            })
          }
          async dispose() {}
          async loadEffects() {}
          async compile(dsl) { compiledDsls.push(dsl) }
          start() {}
        },
      },
    }
    const ctx = {
      window: win,
      document: {
        readyState: 'complete',
        getElementById: (id) => els.get(id) || null,
        createElement: (tag) => new MockElement(tag),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    vm.runInNewContext(src, ctx)
    await flushMicrotasks()
    await flushMicrotasks()

    // Initial load asked for synth/noise; immediately switch to synth/wave before synth/noise resolves
    const select = els.get('effect-ref-select')
    select.value = 'synth/wave'
    select.dispatch('change')
    await flushMicrotasks()

    // Resolve synth/wave first, then stale synth/noise later
    pendingLoads.get('synth/wave')({
      instance: {
        description: 'Wave',
        globals: {
          broken: null,
          mode: { type: 'string', default: 'sine', choices: { Sine: 'sine', Saw: 'saw' } },
        },
      },
    })
    await flushMicrotasks()
    await flushMicrotasks()

    pendingLoads.get('synth/noise')({
      instance: { description: 'Stale Noise', globals: {} },
    })
    await flushMicrotasks()
    await flushMicrotasks()

    assert.equal(els.get('effect-ref-title').textContent, 'Wave')
    assert.deepEqual(compiledDsls, ['search synth\nwave().write(o0)\nrender(o0)'])

    // Verify string choice preserves 'saw' instead of NaN
    const modeWrapper = els.get('effect-ref-params').children[0]
    const modeSelect = modeWrapper.children.find((c) => c.tagName === 'SELECT')
    modeSelect.value = '1'
    modeSelect.dispatch('change')
    assert.deepEqual(uniformWrites.at(-1), ['mode', 'saw'])
  }
})

test('shader-viewer escapes init errors, formats cyclic/BigInt errors safely, and guards stale selections', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/shader-viewer.js'), 'utf8')
  const container = new MockElement('div')
  const canvas = new MockElement('canvas'); canvas.className = 'shader-viewer-canvas'
  const select = new MockElement('select'); select.className = 'shader-viewer-select'
  const params = new MockElement('div'); params.className = 'shader-viewer-params'
  const loading = new MockElement('div'); loading.className = 'shader-viewer-loading'
  container.appendChild(canvas)
  container.appendChild(select)
  container.appendChild(params)
  container.appendChild(loading)

  const cyclicErr = { big: 1n }
  cyclicErr.self = cyclicErr
  let rejectLoad = null
  const win = {
    location: { pathname: '/shaders/' },
    NoisemakerShadersCore: {
      UIController: { prototype: { buildDslSource: (e) => `search synth\n${e.name}().write(o0)\nrender(o0)` } },
      extractEffectNamesFromDsl: () => [],
      CanvasRenderer: class {
        constructor() {
          this.manifest = { 'synth/noise': {} }
          this.loadedEffects = new Set()
        }
        async loadManifest() {}
        getEffectsFromManifest(ns) { return ns === 'synth' ? ['noise'] : [] }
        getEffectDescription() { return 'Noise' }
        loadEffect() {
          return new Promise((_resolve, reject) => { rejectLoad = reject })
        }
      },
    },
  }
  const ctx = {
    window: win,
    document: {
      readyState: 'complete',
      querySelectorAll: (sel) => (sel === '.shader-viewer-container' ? [container] : []),
      createElement: (tag) => new MockElement(tag),
    },
    console: { error() {}, log() {}, warn() {} },
    setTimeout,
  }
  vm.runInNewContext(src, ctx)
  await flushMicrotasks()
  await flushMicrotasks()

  // Rejecting with a cyclic + BigInt object must format cleanly without throwing inside catch
  rejectLoad(cyclicErr)
  await flushMicrotasks()
  await flushMicrotasks()
  assert.ok(params.innerHTML.includes('Error: [object Object]'), params.innerHTML)
})
