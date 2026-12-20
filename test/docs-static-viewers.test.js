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

test('effect-reference guards missing optional DOM nodes, prototype uniform/manifest keys, non-finite sliders, and null effect loads', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/effect-reference.js'), 'utf8')

  // 1. Missing #effect-ref-loading and #effect-ref-help-content must not reject when init fails
  {
    const select = new MockElement('select')
    const canvas = new MockElement('canvas')
    const win = {
      location: { pathname: '/shaders/effect-reference/' },
      NoisemakerShadersCore: {
        CanvasRenderer: class {
          async loadManifest() { throw new Error('manifest offline') }
        },
      },
    }
    const ctx = {
      window: win,
      document: {
        readyState: 'complete',
        getElementById: (id) => (id === 'effect-ref-select' ? select : id === 'effect-ref-canvas' ? canvas : null),
        createElement: (tag) => new MockElement(tag),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    assert.doesNotThrow(() => vm.runInNewContext(src, ctx))
    await flushMicrotasks()
    await flushMicrotasks()
  }

  // 2. Non-iterable getEffectsFromManifest, prototype-named parameter "toString", non-finite slider bounds/inputs,
  //    prototype manifest key in DSL deps, and null loadEffect result
  {
    const select = new MockElement('select')
    const canvas = new MockElement('canvas')
    const params = new MockElement('div')
    const help = new MockElement('div')
    const uniformCalls = []
    const loadedDeps = []
    let loadNull = false

    const win = {
      location: { pathname: '/shaders/effect-reference/' },
      NoisemakerShadersCore: {
        UIController: class {
          buildDslSource() { return 'search synth\nnoise().write(o0)\nrender(o0)' }
        },
        extractEffectNamesFromDsl: () => [{ effectId: 'toString' }, null],
        CanvasRenderer: class {
          constructor() {
            this.manifest = { 'synth/noise': {} }
            this.loadedEffects = new Set()
            this._pipeline = { setUniform: (k, v) => uniformCalls.push([k, v]) }
          }
          async loadManifest() {}
          getEffectsFromManifest(ns) { return ns === 'synth' ? ['noise'] : null }
          getEffectDescription() { return 'Noise' }
          async loadEffect() {
            if (loadNull) return null
            return {
              instance: {
                globals: {
                  toString: { type: 'float', min: Number.NaN, max: Number.POSITIVE_INFINITY, default: Number.NaN },
                  steps: { type: 'int', min: 1, max: 8, default: 3 },
                },
              },
            }
          }
          async dispose() {}
          async loadEffects(ids) { loadedDeps.push(...ids) }
          async compile() {}
          start() {}
        },
      },
    }
    const ctx = {
      window: win,
      document: {
        readyState: 'complete',
        getElementById: (id) => {
          if (id === 'effect-ref-select') return select
          if (id === 'effect-ref-canvas') return canvas
          if (id === 'effect-ref-params') return params
          if (id === 'effect-ref-help-content') return help
          return null
        },
        createElement: (tag) => new MockElement(tag),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    vm.runInNewContext(src, ctx)
    for (let i = 0; i < 8; i++) await flushMicrotasks()

    assert.deepEqual(loadedDeps, [])
    // Find the two range inputs created for toString and steps
    const rangeWrappers = params.children.map((w) => w.children[1])
    const floatInput = rangeWrappers[0].children[0]
    const floatDisplay = rangeWrappers[0].children[1]
    assert.equal(floatInput.min, 0)
    assert.equal(floatInput.max, 1)
    assert.equal(floatInput.step, 0.01)
    assert.equal(floatDisplay.textContent, '0.00')

    // Non-numeric input must not write NaN or update display to NaN
    floatInput.value = 'not-a-number'
    floatInput.dispatch('input')
    assert.equal(uniformCalls.length, 0)
    assert.equal(floatDisplay.textContent, '0.00')

    // Valid input on prototype-named parameter must pass string 'toString', never Object.prototype.toString
    floatInput.value = '0.5'
    floatInput.dispatch('input')
    assert.ok(uniformCalls.some(([k, v]) => k === 'toString' && v === 0.5))
    assert.ok(uniformCalls.every(([k]) => typeof k === 'string'))

    // Int input uses radix 10 and ignores non-numeric input
    const intInput = rangeWrappers[1].children[0]
    intInput.value = ''
    intInput.dispatch('input')
    assert.ok(uniformCalls.every(([, v]) => !Number.isNaN(v)))
    intInput.value = '08'
    intInput.dispatch('input')
    assert.ok(uniformCalls.some(([k, v]) => k === 'steps' && v === 8))

    // Null loadEffect result reports clean error in helpContentEl
    loadNull = true
    select.value = 'synth/noise'
    select.dispatch('change')
    for (let i = 0; i < 6; i++) await flushMicrotasks()
    assert.ok(help.innerHTML.includes('failed to load'), help.innerHTML)
  }
})

test('shader-viewer filters empty namespaces, handles prototype namespaces/uniforms, missing UIController, and non-finite sliders', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/shader-viewer.js'), 'utf8')
  const canvas = new MockElement('canvas'); canvas.className = 'shader-viewer-canvas'
  const select = new MockElement('select'); select.className = 'shader-viewer-select'
  const params = new MockElement('div'); params.className = 'shader-viewer-params'
  const container = new MockElement('div')
  container.className = 'shader-viewer-container'
  container.dataset.namespaces = 'toString, , '
  container.appendChild(canvas)
  container.appendChild(select)
  container.appendChild(params)

  const uniformCalls = []
  const queriedNamespaces = []
  const loadedDeps = []
  const win = {
    location: { pathname: '/shaders/' },
    NoisemakerShadersCore: {
      // Omit UIController intentionally to verify null guard
      extractEffectNamesFromDsl: () => [{ effectId: 'constructor' }],
      CanvasRenderer: class {
        constructor() {
          this.manifest = { 'toString/demo': {} }
          this.loadedEffects = new Set()
          this._pipeline = { setUniform: (k, v) => uniformCalls.push([k, v]) }
        }
        async loadManifest() {}
        getEffectsFromManifest(ns) {
          queriedNamespaces.push(ns)
          return ns === 'toString' ? ['demo'] : null
        }
        getEffectDescription() { return 'Proto ns effect' }
        async loadEffect() {
          return {
            instance: {
              globals: {
                constructor: { type: 'float', min: 5, max: 2, default: 'bad' },
              },
            },
          }
        }
        async dispose() {}
        async loadEffects(ids) { loadedDeps.push(...ids) }
        async compile() {}
        start() {}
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
  for (let i = 0; i < 8; i++) await flushMicrotasks()

  assert.deepEqual(queriedNamespaces, ['toString'])
  assert.deepEqual(loadedDeps, [])
  const rangeWrapper = params.children[0].children[1]
  const input = rangeWrapper.children[0]
  const display = rangeWrapper.children[1]
  assert.equal(input.min, 5)
  assert.equal(input.max, 5)
  assert.equal(input.step, 0.01)
  assert.equal(display.textContent, '5.00')

  input.value = 'NaN'
  input.dispatch('input')
  assert.equal(uniformCalls.length, 0)

  input.value = '5'
  input.dispatch('input')
  assert.deepEqual(uniformCalls, [['constructor', 5]])
})

test('scene-viewer guards throwing error getters, missing documentElement.style, and prototype manifest keys', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/scene-viewer.js'), 'utf8')
  const safeStringMatch = src.match(/function safeString\(value\) \{[\s\S]*?\n {4}\}/)
  const formatErrorMatch = src.match(/function formatError\(err\) \{[\s\S]*?\n {4}\}/)
  assert.ok(safeStringMatch && formatErrorMatch)

  const formatError = vm.runInNewContext(`${safeStringMatch[0]}\n${formatErrorMatch[0]}\nformatError`)
  const throwingErr = {
    get diagnostics() { throw new Error('diag boom') },
    get errors() { throw new Error('err boom') },
    get message() { throw new Error('msg boom') },
    get detail() { throw new Error('detail boom') },
    toString() { return 'fallback error' },
  }
  assert.equal(formatError(throwingErr), 'fallback error')
  assert.equal(formatError({ diagnostics: [{ get message() { throw new Error('item boom') }, toString() { return 'item fallback' } }] }), 'item fallback')

  const canvas = new MockElement('canvas'); canvas.className = 'scene-viewer-canvas'
  const select = new MockElement('select'); select.className = 'scene-viewer-select'
  const code = new MockElement('textarea'); code.className = 'scene-viewer-code'
  const status = new MockElement('div'); status.className = 'scene-viewer-status'
  const container = new MockElement('div')
  container.className = 'scene-viewer-container'
  container.appendChild(canvas)
  container.appendChild(select)
  container.appendChild(code)
  container.appendChild(status)

  const loadedDeps = []
  let compiledCount = 0
  const win = {
    location: { pathname: '/shaders/scene/' },
    addEventListener() {},
    NoisemakerShadersCore: {
      extractEffectNamesFromDsl: () => [{ effectId: 'toString' }, null],
      CanvasRenderer: class {
        constructor() {
          this.manifest = {}
          this.loadedEffects = null
        }
        async loadManifest() {}
        async loadEffects(ids) { loadedDeps.push(...ids) }
        async compile() { compiledCount++ }
        start() {}
        stop() {}
      },
    },
  }
  const ctx = {
    window: win,
    document: {
      readyState: 'complete',
      documentElement: {},
      querySelectorAll: (sel) => (sel === '.scene-viewer-container' ? [container] : []),
      createElement: (tag) => new MockElement(tag),
    },
    console: { error() {}, log() {}, warn() {} },
    setTimeout,
  }
  assert.doesNotThrow(() => vm.runInNewContext(src, ctx))
  for (let i = 0; i < 8; i++) await flushMicrotasks()
  assert.equal(compiledCount, 1)
  assert.deepEqual(loadedDeps, [])
  assert.equal(container.dataset.ready, 'true')
})

test('effect-reference and shader-viewer initialize range slider labels from the snapped input.value', async () => {
  class SnappingInput extends MockElement {
    constructor() {
      super('input')
      this._rawValue = ''
      this.min = 0
      this.max = 1
      this.step = 1
    }
    set value(v) {
      const n = Number(v)
      const min = Number(this.min)
      const step = Number(this.step)
      if (this.type === 'range' && Number.isFinite(n) && Number.isFinite(min) && Number.isFinite(step) && step > 0) {
        const snapped = min + Math.round((n - min) / step) * step
        this._rawValue = String(Number(snapped.toFixed(6)))
      } else {
        this._rawValue = String(v)
      }
    }
    get value() { return this._rawValue }
  }

  // Matches filter/bloom intensity (min 0, max 3, step 0.03, default 1 -> snaps to 0.99)
  const bloomGlobals = {
    intensity: { type: 'float', min: 0, max: 3, default: 1 },
  }

  // 1. effect-reference.js
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/effect-reference.js'), 'utf8')
    const select = new MockElement('select')
    const canvas = new MockElement('canvas')
    const params = new MockElement('div')
    const ctx = {
      window: {
        location: { pathname: '/shaders/effect-reference/' },
        NoisemakerShadersCore: {
          UIController: class { buildDslSource() { return 'search filter\nbloom().write(o0)\nrender(o0)' } },
          extractEffectNamesFromDsl: () => [],
          CanvasRenderer: class {
            constructor() { this.manifest = { 'filter/bloom': {} }; this.loadedEffects = new Set() }
            async loadManifest() {}
            getEffectsFromManifest(ns) { return ns === 'filter' ? ['bloom'] : [] }
            getEffectDescription() { return 'Bloom' }
            async loadEffect() { return { instance: { globals: bloomGlobals } } }
            async dispose() {}
            async compile() {}
            start() {}
          },
        },
      },
      document: {
        readyState: 'complete',
        getElementById: (id) => (id === 'effect-ref-select' ? select : id === 'effect-ref-canvas' ? canvas : id === 'effect-ref-params' ? params : null),
        createElement: (tag) => (tag === 'input' ? new SnappingInput() : new MockElement(tag)),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    vm.runInNewContext(src, ctx)
    for (let i = 0; i < 8; i++) await flushMicrotasks()
    const display = params.children[0].children[1].children[1]
    assert.equal(display.textContent, '0.99')
  }

  // 2. shader-viewer.js
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/shader-viewer.js'), 'utf8')
    const canvas = new MockElement('canvas'); canvas.className = 'shader-viewer-canvas'
    const select = new MockElement('select'); select.className = 'shader-viewer-select'
    const params = new MockElement('div'); params.className = 'shader-viewer-params'
    const container = new MockElement('div')
    container.className = 'shader-viewer-container'
    container.dataset.namespaces = 'filter'
    container.appendChild(canvas)
    container.appendChild(select)
    container.appendChild(params)
    const ctx = {
      window: {
        location: { pathname: '/shaders/' },
        NoisemakerShadersCore: {
          UIController: class { buildDslSource() { return 'search filter\nbloom().write(o0)\nrender(o0)' } },
          extractEffectNamesFromDsl: () => [],
          CanvasRenderer: class {
            constructor() { this.manifest = { 'filter/bloom': {} }; this.loadedEffects = new Set() }
            async loadManifest() {}
            getEffectsFromManifest(ns) { return ns === 'filter' ? ['bloom'] : [] }
            getEffectDescription() { return 'Bloom' }
            async loadEffect() { return { instance: { globals: bloomGlobals } } }
            async dispose() {}
            async compile() {}
            start() {}
          },
        },
      },
      document: {
        readyState: 'complete',
        querySelectorAll: (sel) => (sel === '.shader-viewer-container' ? [container] : []),
        createElement: (tag) => (tag === 'input' ? new SnappingInput() : new MockElement(tag)),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    vm.runInNewContext(src, ctx)
    for (let i = 0; i < 8; i++) await flushMicrotasks()
    const display = params.children[0].children[1].children[1]
    assert.equal(display.textContent, '0.99')
  }
})

test('GAP-646: docs/_static viewers guard null-prototype versions, bad content_root, empty/throwing diagnostics, missing pathnames, and non-string help/globals', async () => {
  // 1. version-switcher.js: null-prototype/throwing VERSION + malformed data-content_root
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/version-switcher.js'), 'utf8')
    const throwingOpts = {}
    Object.defineProperty(throwingOpts, 'VERSION', { get() { throw new Error('ver boom') } })
    for (const opts of [{ VERSION: Object.create(null) }, throwingOpts]) {
      let navigated = null
      let selectEl = null
      const ctx = {
        DOCUMENTATION_OPTIONS: opts,
        document: {
          readyState: 'complete',
          documentElement: { dataset: { content_root: 'http://[' } },
          querySelector: () => ({ insertAdjacentElement() {} }),
          createElement: (tag) => {
            const el = new MockElement(tag)
            el.append = (...nodes) => nodes.forEach((n) => el.children.push(n))
            el.add = (opt) => el.children.push(opt)
            if (tag === 'select') selectEl = el
            return el
          },
        },
        window: {
          location: {
            get href() { return navigated || 'https://docs.noisemaker.graphics/1.x/index.html' },
            set href(v) { navigated = v },
            pathname: undefined,
            hash: '',
          },
        },
        Option: class { constructor(label, value) { this.label = label; this.value = value } },
        URL,
        fetch: async () => ({ ok: true }),
      }
      assert.doesNotThrow(() => vm.runInNewContext(src, ctx))
      selectEl.value = '2.x'
      assert.doesNotThrow(() => selectEl.dispatch('change'))
      await flushMicrotasks()
      await flushMicrotasks()
      assert.equal(navigated, '/2.x/')
    }
  }

  // 2. scene-viewer.js: missing pathname, empty diagnostics/errors fallback, throwing diagnostic element, null keydown event
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/scene-viewer.js'), 'utf8')
    const baseMatch = src.match(/function getBasePath\(\) \{[\s\S]*?\n {4}\}/)
    const fmtMatch = src.match(/function safeString\(value\) \{[\s\S]*?function formatError\(err\) \{[\s\S]*?\n {4}\}/)
    const ctx = { window: { location: {} } }
    vm.runInNewContext(`${baseMatch[0]}\n${fmtMatch[0]}`, ctx)
    assert.equal(ctx.getBasePath(), '/_static')
    assert.equal(ctx.formatError({ diagnostics: [], message: 'compile failed' }), 'compile failed')
    assert.equal(ctx.formatError({ errors: [], message: 'err failed' }), 'err failed')

    const badArr = []
    Object.defineProperty(badArr, 0, { enumerable: true, get() { throw new Error('elem boom') } })
    badArr[1] = { message: 'valid diag' }
    assert.equal(ctx.formatError({ diagnostics: badArr, message: 'fallback' }), '[unformattable error]\nerror: valid diag')
  }

  // 3. shader-viewer.js and effect-reference.js: escapeHtml(nullProto/Symbol), missing pathname, non-object globals, non-string help
  for (const file of ['docs/_static/shader-viewer.js', 'docs/_static/effect-reference.js']) {
    const src = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    const baseMatch = src.match(/function getBasePath\(\) \{[\s\S]*?\n {4}\}/)
    const escMatch = src.match(/function escapeHtml\(str\) \{[\s\S]*?\n {4}\}/)
    const ctx = { window: { location: {} } }
    vm.runInNewContext(`${baseMatch[0]}\n${escMatch[0]}`, ctx)
    assert.equal(ctx.getBasePath(), '/_static')
    assert.equal(ctx.escapeHtml(Object.create(null)), '[object Object]')
    assert.equal(ctx.escapeHtml(Symbol('<tag>')), 'Symbol(&lt;tag&gt;)')
    assert.match(src, /typeof effect\.globals !== 'object'/)
  }

  const refSrc = fs.readFileSync(path.join(repoRoot, 'docs/_static/effect-reference.js'), 'utf8')
  const escRef = refSrc.match(/function escapeHtml\(str\) \{[\s\S]*?\n {4}\}/)
  const helpRef = refSrc.match(/function renderHelp\(markdown\) \{[\s\S]*?\n {4}\}/)
  const helpCtx = { window: { marked: { parse() { throw new Error('should not be called on non-string') } } } }
  vm.runInNewContext(`${escRef[0]}\n${helpRef[0]}`, helpCtx)
  assert.match(helpCtx.renderHelp({ bad: true }), /No documentation available/)
})

test('GAP-664: docs/_static viewers prevent protocol-relative version redirects, preserve Symbol diagnostic messages, drop stale offscreen renders, and guard marked/manifest/dataset/input values', async () => {
  // 1. version-switcher.js normalizes content_root without trailing slash and ignores stale HEAD responses
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/version-switcher.js'), 'utf8')
    const fetchedTargets = []
    let navigated = null
    let selectEl = null
    const pendingFetches = []
    const ctx = {
      DOCUMENTATION_OPTIONS: { VERSION: '2.0.0' },
      document: {
        readyState: 'complete',
        documentElement: { dataset: { content_root: '/2.x' } },
        querySelector: () => ({ insertAdjacentElement() {} }),
        createElement: (tag) => {
          const el = new MockElement(tag)
          el.append = (...nodes) => nodes.forEach((n) => el.children.push(n))
          el.add = (opt) => el.children.push(opt)
          if (tag === 'select') selectEl = el
          return el
        },
      },
      window: {
        location: {
          get href() { return navigated || 'https://docs.noisemaker.graphics/2.x/shaders/scene/' },
          set href(v) { navigated = v },
          pathname: '/2.x/shaders/scene/',
          hash: '#top',
        },
      },
      Option: class { constructor(label, value) { this.label = label; this.value = value } },
      URL,
      fetch: (target) => {
        fetchedTargets.push(target)
        return new Promise((resolve) => pendingFetches.push(resolve))
      },
    }
    vm.runInNewContext(src, ctx)
    selectEl.value = '1.x'
    selectEl.dispatch('change')
    assert.equal(fetchedTargets[0], '/shaders/scene/')
    assert.ok(!fetchedTargets[0].startsWith('//'), `must not emit protocol-relative URL: ${fetchedTargets[0]}`)

    // Trigger a second open before the first resolves; stale resolution must not navigate
    selectEl.dispatch('change')
    pendingFetches[1]({ ok: false })
    await flushMicrotasks()
    await flushMicrotasks()
    assert.equal(navigated, '/')
    pendingFetches[0]({ ok: true })
    await flushMicrotasks()
    await flushMicrotasks()
    assert.equal(navigated, '/')
  }

  // 2. scene-viewer.js preserves message on Symbol/null-proto diagnostic fields and guards offscreen stale render + missing container.dataset
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/scene-viewer.js'), 'utf8')
    const safeMatch = src.match(/function safeString\(value\) \{[\s\S]*?\n {4}\}/)
    const fmtMatch = src.match(/function formatError\(err\) \{[\s\S]*?\n {4}\}/)
    const ctx = {}
    vm.runInNewContext(`${safeMatch[0]}\n${fmtMatch[0]}`, ctx)
    assert.equal(
      ctx.formatError({ diagnostics: [{ severity: 'error', code: Symbol('S1'), message: 'real msg', location: { line: Symbol('1'), column: 2 } }] }),
      'error Symbol(S1): real msg (line Symbol(1), col 2)'
    )
    assert.equal(
      ctx.formatError({ diagnostics: [{ severity: Object.create(null), message: 'keep msg' }] }),
      '[object Object]: keep msg'
    )

    // Offscreen stale render completion must not overwrite status with superseded scene label
    const container = new MockElement('div')
    delete container.dataset
    const canvas = new MockElement('canvas'); canvas.className = 'scene-viewer-canvas'
    const select = new MockElement('select'); select.className = 'scene-viewer-select'
    const code = new MockElement('textarea'); code.className = 'scene-viewer-code'
    const status = new MockElement('div'); status.className = 'scene-viewer-status'
    const loading = new MockElement('div'); loading.className = 'scene-viewer-loading'
    container.appendChild(canvas); container.appendChild(select); container.appendChild(code)
    container.appendChild(status); container.appendChild(loading)

    const pendingRenders = []
    let observerCb = null
    const win = {
      location: { pathname: '/shaders/scene/' },
      addEventListener() {},
      NoisemakerShadersCore: {
        extractEffectNamesFromDsl: () => [],
        CanvasRenderer: class {
          constructor() { this.manifest = {}; this.loadedEffects = new Set() }
          async loadManifest() {}
          async compile() {}
          start() {}
          stop() {}
          render() { return new Promise((resolve) => pendingRenders.push(resolve)) }
        },
      },
    }
    const viewerCtx = {
      window: win,
      document: {
        readyState: 'complete',
        documentElement: { style: {} },
        querySelectorAll: (sel) => (sel === '.scene-viewer-container' ? [container] : []),
        createElement: (tag) => new MockElement(tag),
      },
      IntersectionObserver: class {
        constructor(cb) { observerCb = cb }
        observe() { observerCb([{ isIntersecting: false }]) }
      },
      navigator: { platform: 'Linux' },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    vm.runInNewContext(src, viewerCtx)
    for (let i = 0; i < 6; i++) await flushMicrotasks()
    assert.equal(pendingRenders.length, 1)

    // Trigger second run while first offscreen render is still pending
    select.value = 'quick-start'
    select.dispatch('change')
    for (let i = 0; i < 6; i++) await flushMicrotasks()
    assert.equal(pendingRenders.length, 2)

    pendingRenders[1]()
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    assert.match(status.textContent, /Quick start/)

    pendingRenders[0]()
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    assert.match(status.textContent, /Quick start/)
  }

  // 3. effect-reference.js guards non-function/throwing marked.parse, non-string manifest names, Symbol control values, and missing setUniform
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/effect-reference.js'), 'utf8')
    const escMatch = src.match(/function escapeHtml\(str\) \{[\s\S]*?\n {4}\}/)
    const helpMatch = src.match(/function renderHelp\(markdown\) \{[\s\S]*?\n {4}\}/)
    const nonFnCtx = { window: { marked: { parse: true } } }
    vm.runInNewContext(`${escMatch[0]}\n${helpMatch[0]}`, nonFnCtx)
    assert.equal(nonFnCtx.renderHelp('<b>hi</b>'), '<pre>&lt;b&gt;hi&lt;/b&gt;</pre>')

    const throwingCtx = { window: { marked: { parse() { throw new Error('marked boom') } } } }
    vm.runInNewContext(`${escMatch[0]}\n${helpMatch[0]}`, throwingCtx)
    assert.equal(throwingCtx.renderHelp('# title'), '<pre># title</pre>')

    const els = new Map([
      ['effect-ref-select', new MockElement('select')],
      ['effect-ref-canvas', new MockElement('canvas')],
      ['effect-ref-loading', new MockElement('div')],
      ['effect-ref-help-content', new MockElement('div')],
      ['effect-ref-params', new MockElement('div')],
    ])
    const refWin = {
      location: { pathname: '/shaders/effect-reference/' },
      NoisemakerShadersCore: {
        UIController: { prototype: { buildDslSource: () => 'search synth\nnoise().write(o0)\nrender(o0)' } },
        extractEffectNamesFromDsl: () => [],
        CanvasRenderer: class {
          constructor() {
            this.manifest = { 'synth/noise': {} }
            this.loadedEffects = new Set()
            this._pipeline = {}
          }
          async loadManifest() {}
          getEffectsFromManifest(ns) { return ns === 'synth' ? [null, 42, Symbol('bad'), 'noise'] : [] }
          getEffectDescription() { return 'desc' }
          async loadEffect() {
            return {
              instance: {
                globals: {
                  mode: { type: 'string', default: 'a', choices: { A: 'a' } },
                  gain: { type: 'float', min: 0, max: 1, default: 0.5 },
                },
              },
            }
          }
          async dispose() {}
          async loadEffects() {}
          async compile() {}
          start() {}
        },
      },
    }
    const refCtx = {
      window: refWin,
      document: {
        readyState: 'complete',
        getElementById: (id) => els.get(id) || null,
        createElement: (tag) => new MockElement(tag),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    vm.runInNewContext(src, refCtx)
    for (let i = 0; i < 8; i++) await flushMicrotasks()
    const selectCtrl = els.get('effect-ref-params').children[0].children.find((c) => c.tagName === 'SELECT')
    const rangeCtrl = els.get('effect-ref-params').children[1].children[1].children[0]
    selectCtrl.value = Symbol('bad')
    rangeCtrl.value = Symbol('bad')
    assert.doesNotThrow(() => selectCtrl.dispatch('change'))
    assert.doesNotThrow(() => rangeCtrl.dispatch('input'))
  }

  // 4. shader-viewer.js guards missing container.dataset, non-string manifest names, Symbol control values, and missing setUniform
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/shader-viewer.js'), 'utf8')
    const container = new MockElement('div')
    delete container.dataset
    const canvas = new MockElement('canvas'); canvas.className = 'shader-viewer-canvas'
    const select = new MockElement('select'); select.className = 'shader-viewer-select'
    const params = new MockElement('div'); params.className = 'shader-viewer-params'
    container.appendChild(canvas); container.appendChild(select); container.appendChild(params)

    const svWin = {
      location: { pathname: '/shaders/' },
      NoisemakerShadersCore: {
        UIController: { prototype: { buildDslSource: () => 'search synth\nnoise().write(o0)\nrender(o0)' } },
        extractEffectNamesFromDsl: () => [],
        CanvasRenderer: class {
          constructor() {
            this.manifest = { 'synth/noise': {} }
            this.loadedEffects = new Set()
            this._pipeline = {}
          }
          async loadManifest() {}
          getEffectsFromManifest(ns) { return ns === 'synth' ? [null, Symbol('bad'), 'noise'] : [] }
          getEffectDescription() { return 'Noise' }
          async loadEffect() {
            return {
              instance: {
                globals: {
                  mode: { type: 'string', default: 'a', choices: { A: 'a' } },
                  gain: { type: 'float', min: 0, max: 1, default: 0.5 },
                },
              },
            }
          }
          async dispose() {}
          async loadEffects() {}
          async compile() {}
          start() {}
        },
      },
    }
    const svCtx = {
      window: svWin,
      document: {
        readyState: 'complete',
        querySelectorAll: (sel) => (sel === '.shader-viewer-container' ? [container] : []),
        createElement: (tag) => new MockElement(tag),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
    }
    vm.runInNewContext(src, svCtx)
    for (let i = 0; i < 8; i++) await flushMicrotasks()
    const selectCtrl = params.children[0].children.find((c) => c.tagName === 'SELECT')
    const rangeCtrl = params.children[1].children[1].children[0]
    selectCtrl.value = Symbol('bad')
    rangeCtrl.value = Symbol('bad')
    assert.doesNotThrow(() => selectCtrl.dispatch('change'))
    assert.doesNotThrow(() => rangeCtrl.dispatch('input'))
  }
})

test('docs/_static viewers enforce own-property, non-array, and constructor guards across version-switcher, effect-reference, shader-viewer, and scene-viewer', async () => {
  // 1. version-switcher.js: inherited/non-finite/array VERSION, cross-origin content_root, missing fetch
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/version-switcher.js'), 'utf8')
    const cases = [
      Object.create({ VERSION: '2.0.0' }),
      { VERSION: Number.NaN },
      Object.assign([], { VERSION: '2.0.0' }),
    ]
    for (const opts of cases) {
      let selectEl = null
      const ctx = {
        DOCUMENTATION_OPTIONS: opts,
        document: {
          readyState: 'complete',
          documentElement: { dataset: { content_root: './' } },
          querySelector: () => ({ insertAdjacentElement() {} }),
          createElement: (tag) => {
            const el = new MockElement(tag)
            el.append = (...nodes) => nodes.forEach((n) => el.children.push(n))
            el.add = (opt) => el.children.push(opt)
            if (tag === 'select') selectEl = el
            return el
          },
        },
        window: { location: { href: 'https://docs.noisemaker.graphics/index.html', pathname: '/index.html', hash: '' } },
        Option: function Option(label, value, _def, selected) { return { label, value, selected } },
        URL,
      }
      vm.runInNewContext(src, ctx)
      const selectedOpt = selectEl.children.find((o) => o.selected)
      assert.equal(selectedOpt?.label, '1.x')
    }

    // Cross-origin content_root must not match pathname; missing fetch falls back to version.root
    {
      let navigated = null
      let selectEl = null
      const fetched = []
      const ctx = {
        DOCUMENTATION_OPTIONS: { VERSION: '2.0.0' },
        document: {
          readyState: 'complete',
          documentElement: { dataset: { content_root: 'https://evil.example/' } },
          querySelector: () => ({ insertAdjacentElement() {} }),
          createElement: (tag) => {
            const el = new MockElement(tag)
            el.append = (...nodes) => nodes.forEach((n) => el.children.push(n))
            el.add = (opt) => el.children.push(opt)
            if (tag === 'select') selectEl = el
            return el
          },
        },
        window: {
          location: {
            get href() { return navigated || 'https://docs.noisemaker.graphics/2.x/shaders/scene/' },
            set href(v) { navigated = v },
            pathname: '/2.x/shaders/scene/',
            hash: '#sec',
          },
        },
        Option: function Option(label, value, _def, selected) { return { label, value, selected } },
        URL,
        fetch: async (target) => { fetched.push(target); return { ok: true } },
      }
      vm.runInNewContext(src, ctx)
      selectEl.value = '1.x'
      selectEl.dispatch('change')
      await flushMicrotasks()
      await flushMicrotasks()
      assert.deepEqual(fetched, ['/'])
      assert.equal(navigated, '/#sec')
    }
    {
      let navigated = null
      let selectEl = null
      const ctx = {
        DOCUMENTATION_OPTIONS: { VERSION: '2.0.0' },
        document: {
          readyState: 'complete',
          documentElement: { dataset: { content_root: '/2.x/' } },
          querySelector: () => ({ insertAdjacentElement() {} }),
          createElement: (tag) => {
            const el = new MockElement(tag)
            el.append = (...nodes) => nodes.forEach((n) => el.children.push(n))
            el.add = (opt) => el.children.push(opt)
            if (tag === 'select') selectEl = el
            return el
          },
        },
        window: {
          location: {
            get href() { return navigated || 'https://docs.noisemaker.graphics/2.x/index.html' },
            set href(v) { navigated = v },
            pathname: '/2.x/index.html',
            hash: '',
          },
        },
        Option: function Option(label, value, _def, selected) { return { label, value, selected } },
        URL,
      }
      vm.runInNewContext(src, ctx)
      selectEl.value = '1.x'
      assert.doesNotThrow(() => selectEl.dispatch('change'))
      await flushMicrotasks()
      assert.equal(navigated, '/')
    }
  }

  // 2. effect-reference.js: non-function CanvasRenderer, inherited spec/instance/help/description/effectId, array globals/choices/manifest
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/effect-reference.js'), 'utf8')

    // 2a. Non-function CanvasRenderer reports unavailable
    {
      const select = new MockElement('select')
      const canvas = new MockElement('canvas')
      const help = new MockElement('div')
      const ctx = {
        window: { location: { pathname: '/shaders/effect-reference/' }, NoisemakerShadersCore: { CanvasRenderer: {} } },
        document: {
          readyState: 'complete',
          getElementById: (id) => (id === 'effect-ref-select' ? select : id === 'effect-ref-canvas' ? canvas : id === 'effect-ref-help-content' ? help : null),
          createElement: (tag) => new MockElement(tag),
        },
        console: { error() {}, log() {}, warn() {} },
        setTimeout,
      }
      vm.runInNewContext(src, ctx)
      for (let i = 0; i < 4; i++) await flushMicrotasks()
      assert.match(help.innerHTML, /CanvasRenderer not available/)
    }

    // 2b. Inherited spec fields, array choices, inherited help/description/effectId, array globals, inherited loadedEffect.instance
    {
      const select = new MockElement('select')
      const canvas = new MockElement('canvas')
      const params = new MockElement('div')
      const help = new MockElement('div')
      const descEl = new MockElement('p')
      const uniformCalls = []
      const loadedDeps = []
      let loadMode = 'inheritedSpec'

      const pollutedSpec = Object.create({
        ui: { control: false },
        choices: { Polluted: 'bad' },
        type: 'boolean',
        min: 10,
        max: 20,
        default: 15,
        uniform: 'pollutedUniform',
      })
      const arrayChoiceSpec = { type: 'float', min: 0, max: 1, default: 0.25, choices: ['a', 'b'] }
      const inheritedMetaInstance = Object.create({ help: '<p>polluted help</p>', description: 'polluted desc' })
      inheritedMetaInstance.globals = { gain: pollutedSpec, mix: arrayChoiceSpec }

      const arrayGlobalsInstance = { globals: [{ type: 'float', default: 0.5 }] }

      const ctx = {
        window: {
          location: { pathname: '/shaders/effect-reference/' },
          NoisemakerShadersCore: {
            UIController: class { buildDslSource() { return 'search synth\nnoise().write(o0)\nrender(o0)' } },
            extractEffectNamesFromDsl: () => [Object.create({ effectId: 'synth/dep' })],
            CanvasRenderer: class {
              constructor() {
                this.manifest = { 'synth/noise': {}, 'synth/dep': {} }
                this.loadedEffects = new Set()
                this._pipeline = { setUniform: (k, v) => uniformCalls.push([k, v]) }
              }
              async loadManifest() {}
              getEffectsFromManifest(ns) { return ns === 'synth' ? ['noise'] : [] }
              getEffectDescription() { return 'own manifest desc' }
              async loadEffect() {
                if (loadMode === 'inheritedSpec') return { instance: inheritedMetaInstance }
                if (loadMode === 'arrayGlobals') return { instance: arrayGlobalsInstance }
                return Object.create({ instance: { globals: {} } })
              }
              async dispose() {}
              async loadEffects(ids) { loadedDeps.push(...ids) }
              async compile() {}
              start() {}
            },
          },
        },
        document: {
          readyState: 'complete',
          getElementById: (id) => {
            if (id === 'effect-ref-select') return select
            if (id === 'effect-ref-canvas') return canvas
            if (id === 'effect-ref-params') return params
            if (id === 'effect-ref-help-content') return help
            if (id === 'effect-ref-description') return descEl
            return null
          },
          createElement: (tag) => new MockElement(tag),
        },
        console: { error() {}, log() {}, warn() {} },
        setTimeout,
      }
      vm.runInNewContext(src, ctx)
      for (let i = 0; i < 8; i++) await flushMicrotasks()

      assert.deepEqual(loadedDeps, [])
      assert.equal(descEl.textContent, 'own manifest desc')
      assert.match(help.innerHTML, /No documentation available/)
      // Both controls rendered as float range sliders (neither skipped by inherited ui.control:false nor converted to select by inherited/array choices)
      assert.equal(params.children.length, 2)
      const gainInput = params.children[0].children[1].children[0]
      assert.equal(gainInput.type, 'range')
      assert.equal(gainInput.min, 0)
      assert.equal(gainInput.max, 1)
      gainInput.value = '0.4'
      gainInput.dispatch('input')
      assert.ok(uniformCalls.some(([k, v]) => k === 'gain' && v === 0.4))
      assert.ok(uniformCalls.every(([k]) => k !== 'pollutedUniform'))
      const mixInput = params.children[1].children[1].children[0]
      assert.equal(mixInput.type, 'range')

      // Array globals must be rejected
      loadMode = 'arrayGlobals'
      select.value = 'synth/noise'
      select.dispatch('change')
      for (let i = 0; i < 8; i++) await flushMicrotasks()
      assert.equal(params.children.length, 1)
      assert.equal(params.children[0].className, 'no-params-message')

      // Inherited loadedEffect.instance must be rejected
      loadMode = 'inheritedInstance'
      select.value = 'synth/noise'
      select.dispatch('change')
      for (let i = 0; i < 8; i++) await flushMicrotasks()
      assert.match(help.innerHTML, /failed to load/)
    }
  }

  // 3. shader-viewer.js: non-function CanvasRenderer, inherited spec/effectId/points viewMode, array globals/choices
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/shader-viewer.js'), 'utf8')

    // 3a. Non-function CanvasRenderer reports unavailable
    {
      const container = new MockElement('div')
      const canvas = new MockElement('canvas'); canvas.className = 'shader-viewer-canvas'
      const select = new MockElement('select'); select.className = 'shader-viewer-select'
      const params = new MockElement('div'); params.className = 'shader-viewer-params'
      container.appendChild(canvas); container.appendChild(select); container.appendChild(params)
      const ctx = {
        window: { location: { pathname: '/shaders/' }, NoisemakerShadersCore: { CanvasRenderer: {} } },
        document: {
          readyState: 'complete',
          querySelectorAll: (sel) => (sel === '.shader-viewer-container' ? [container] : []),
          createElement: (tag) => new MockElement(tag),
        },
        console: { error() {}, log() {}, warn() {} },
        setTimeout,
      }
      vm.runInNewContext(src, ctx)
      for (let i = 0; i < 4; i++) await flushMicrotasks()
      assert.match(params.innerHTML, /CanvasRenderer not available/)
    }

    // 3b. Points namespace ignores inherited effectId for billboard selection and inherited viewMode/default
    {
      const container = new MockElement('div')
      container.dataset.namespaces = 'points'
      const canvas = new MockElement('canvas'); canvas.className = 'shader-viewer-canvas'
      const select = new MockElement('select'); select.className = 'shader-viewer-select'
      const params = new MockElement('div'); params.className = 'shader-viewer-params'
      container.appendChild(canvas); container.appendChild(select); container.appendChild(params)

      const loadedEffects = []
      const loadedDeps = []
      const uniformCalls = []
      const behaviorGlobals = Object.create({ viewMode: { default: 'polluted' } })
      behaviorGlobals.speed = Object.create({
        ui: { control: false },
        choices: { Bad: 'bad' },
        uniform: 'pollutedSpeed',
        min: 9,
        max: 10,
        default: 9.5,
      })

      const ctx = {
        window: {
          location: { pathname: '/shaders/' },
          NoisemakerShadersCore: {
            UIController: class { buildDslSource() { return 'search points, render\npointsEmit().swarm().pointsRender().write(o0)\nrender(o0)' } },
            extractEffectNamesFromDsl: () => [
              Object.create({ effectId: 'render/pointsBillboardRender' }),
              Object.create({ effectId: 'synth/dep' }),
            ],
            CanvasRenderer: class {
              constructor() {
                this.manifest = { 'points/swarm': {}, 'synth/dep': {} }
                this.loadedEffects = new Set()
                this._pipeline = { setUniform: (k, v) => uniformCalls.push([k, v]) }
              }
              async loadManifest() {}
              getEffectsFromManifest(ns) { return ns === 'points' ? ['swarm'] : [] }
              getEffectDescription() { return 'Swarm' }
              async loadEffect(id) {
                loadedEffects.push(id)
                if (id === 'points/swarm') return { instance: { globals: behaviorGlobals } }
                if (id === 'render/pointsEmit') return { instance: { globals: [{ type: 'float', default: 1 }] } }
                return {
                  instance: {
                    globals: {
                      viewMode: { type: 'string', default: 'ortho', choices: { Ortho: 'ortho', Polluted: 'polluted' } },
                    },
                  },
                }
              }
              async dispose() {}
              async loadEffects(ids) { loadedDeps.push(...ids) }
              async compile() {}
              start() {}
            },
          },
        },
        document: {
          readyState: 'complete',
          querySelectorAll: (sel) => (sel === '.shader-viewer-container' ? [container] : []),
          createElement: (tag) => new MockElement(tag),
        },
        console: { error() {}, log() {}, warn() {} },
        setTimeout,
      }
      vm.runInNewContext(src, ctx)
      for (let i = 0; i < 12; i++) await flushMicrotasks()

      assert.ok(loadedEffects.includes('render/pointsRender'))
      assert.ok(!loadedEffects.includes('render/pointsBillboardRender'))
      assert.deepEqual(loadedDeps, [])
      assert.equal(params.children[0].children[0].className, 'no-params-message')

      // Points render viewMode kept its own default 'ortho', not inherited 'polluted'
      const renderSection = params.children[2]
      const viewModeSelect = renderSection.children[0].children.find((c) => c.tagName === 'SELECT')
      const selectedOption = viewModeSelect.children.find((o) => o.selected)
      assert.equal(selectedOption?.textContent, 'Ortho')

      // Behavior speed ignored inherited ui/choices/uniform/min/max/default
      const behaviorSection = params.children[1]
      const speedInput = behaviorSection.children[0].children[1].children[0]
      assert.equal(speedInput.type, 'range')
      assert.equal(speedInput.min, 0)
      speedInput.value = '0.6'
      speedInput.dispatch('input')
      assert.ok(uniformCalls.some(([k, v]) => k === 'speed' && v === 0.6))
      assert.ok(uniformCalls.every(([k]) => k !== 'pollutedSpeed'))
    }
  }

  // 4. scene-viewer.js: own-property formatError, sparse array prototype isolation, non-array manifest, non-function CanvasRenderer
  {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/scene-viewer.js'), 'utf8')
    const safeMatch = src.match(/function safeString\(value\) \{[\s\S]*?\n {4}\}/)
    const fmtMatch = src.match(/function formatError\(err\) \{[\s\S]*?\n {4}\}/)
    const fallbackMatch = src.match(/function fallbackExtractEffectNamesFromDsl\(dsl, manifest\) \{[\s\S]*?\n {4}\}/)
    assert.ok(safeMatch && fmtMatch && fallbackMatch)

    const ctx = { DOMException }
    vm.runInNewContext(`${safeMatch[0]}\n${fmtMatch[0]}\n${fallbackMatch[0]}`, ctx)

    assert.equal(ctx.formatError(Object.create({ diagnostics: [{ message: 'proto diag' }] })), '[object Object]')
    assert.equal(ctx.formatError(Object.create({ errors: ['proto err'] })), '[object Object]')
    assert.equal(ctx.formatError(Object.create({ message: 'proto msg' })), '[object Object]')
    assert.equal(ctx.formatError(Object.create({ detail: 'proto detail' })), '[object Object]')
    assert.equal(ctx.formatError(new Error('cross-realm err')), 'cross-realm err')
    assert.equal(ctx.formatError(new DOMException('dom err', 'AbortError')), 'dom err')
    assert.equal(
      ctx.formatError({ diagnostics: [Object.create({ severity: 'warn', code: 'E1', message: 'proto', location: { line: 9, column: 9 } })] }),
      'error: Unknown error'
    )
    assert.equal(
      ctx.formatError({ diagnostics: [{ message: 'bad', location: Object.create({ line: 9, column: 9 }) }] }),
      'error: bad (line undefined, col undefined)'
    )
    assert.equal(
      ctx.formatError({ diagnostics: [['raw-arr']] }),
      'raw-arr'
    )

    // Sparse arrays inside an isolated VM realm with polluted Array.prototype[0]
    const sparseRes = vm.runInNewContext(`
      ${safeMatch[0]}
      ${fmtMatch[0]}
      Array.prototype[0] = { message: 'polluted slot' };
      const sparseDiag = new Array(1);
      const sparseErr = new Array(1);
      [formatError({ diagnostics: sparseDiag }), formatError({ errors: sparseErr })];
    `, {})
    assert.deepEqual(JSON.parse(JSON.stringify(sparseRes)), ['Unknown error', 'Unknown error'])

    // Array manifest with expando property is rejected
    assert.deepEqual(
      JSON.parse(JSON.stringify(ctx.fallbackExtractEffectNamesFromDsl('search synth\nnoise()', Object.assign([], { 'synth/noise': {} })))),
      []
    )

    // initSceneViewer rejects non-function CanvasRenderer
    {
      const container = new MockElement('div')
      const canvas = new MockElement('canvas'); canvas.className = 'scene-viewer-canvas'
      const select = new MockElement('select'); select.className = 'scene-viewer-select'
      const code = new MockElement('textarea'); code.className = 'scene-viewer-code'
      const status = new MockElement('div'); status.className = 'scene-viewer-status'
      container.appendChild(canvas); container.appendChild(select); container.appendChild(code); container.appendChild(status)
      const initCtx = {
        window: { location: { pathname: '/shaders/scene/' }, addEventListener() {}, NoisemakerShadersCore: { CanvasRenderer: {} } },
        document: {
          readyState: 'complete',
          documentElement: {},
          querySelectorAll: (sel) => (sel === '.scene-viewer-container' ? [container] : []),
          createElement: (tag) => new MockElement(tag),
        },
        console: { error() {}, log() {}, warn() {} },
        setTimeout,
      }
      vm.runInNewContext(src, initCtx)
      for (let i = 0; i < 4; i++) await flushMicrotasks()
      assert.match(status.textContent, /CanvasRenderer not available/)
    }
  }
})
