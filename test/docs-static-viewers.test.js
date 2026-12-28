import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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

test('viewer assets follow the docs version root and ignore ordinary two-letter paths', () => {
  for (const file of ['effect-reference', 'shader-viewer', 'scene-viewer', 'preset-viewer', 'noisemaker-live']) {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static', file + '.js'), 'utf8')
    const fn = src.match(/function getBasePath\(\) \{[\s\S]*?\n {4}\}/)
    assert.ok(fn, file)
    for (const [pathname, expected] of [
      ['/2.x/guide/', '/2.x/_static'], ['/2.x', '/2.x/_static'],
      ['/js/presets/', '/_static'], ['/en/latest/guide/', '/en/latest/_static'],
    ]) {
      assert.equal(vm.runInNewContext(fn[0] + '\ngetBasePath()', { window: { location: { pathname } } }), expected, file)
    }
  }
})

test('published viewer assets use the configured release URL ahead of the local version root', () => {
  const fallback = "return '/_static';"
  const release = 'https://example.test/releases/preview'
  for (const file of ['effect-reference', 'shader-viewer', 'scene-viewer']) {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static', file + '.js'), 'utf8')
    assert.equal(src.split(fallback).length - 1, 1, file)
    const fn = src.match(/function getBasePath\(\) \{[\s\S]*?\n {4}\}/)[0]
    const evaluate = code => vm.runInNewContext(code + '\ngetBasePath()', { window: { location: { pathname: '/2.x/shaders/' } } })
    assert.equal(evaluate(fn), '/2.x/_static')
    assert.equal(evaluate(fn.replace(fallback, "return '/2.x/_static';")), '/2.x/_static')
    assert.equal(evaluate(fn.replace(fallback, "return '" + release + "';")), release)
  }
})

test('version switch for a bare version prefix can be cancelled by selecting the current version', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/version-switcher.js'), 'utf8')
  let select
  let resolveHead
  const requested = []
  const location = { pathname: '/2.x', href: 'https://docs.noisemaker.graphics/2.x' }
  vm.runInNewContext(src, {
    DOCUMENTATION_OPTIONS: { VERSION: 'v2.0' },
    document: {
      readyState: 'complete',
      documentElement: { dataset: { content_root: '/' } },
      querySelector: () => new MockElement(),
      createElement: tag => {
        const el = new MockElement(tag)
        if (tag === 'select') select = el
        return el
      },
    },
    window: { location }, URL,
    Option: function Option(text, value, _def, selected) { return { text, value, selected } },
    fetch: target => { requested.push(target); return new Promise(resolve => { resolveHead = resolve }) },
  })
  assert.equal(select.children.find(opt => opt.selected).value, '2.x')
  select.value = '1.x'
  select.dispatch('change')
  assert.deepEqual(requested, ['/'])
  select.value = '2.x'
  select.dispatch('change')
  resolveHead({ ok: true })
  await flushMicrotasks()
  assert.equal(location.href, 'https://docs.noisemaker.graphics/2.x')
})

test('viewer controls report only globals that have an interactive control', () => {
  for (const file of ['effect-reference', 'shader-viewer']) {
    const src = fs.readFileSync(path.join(repoRoot, 'docs/_static', file + '.js'), 'utf8')
    const ctx = { document: { createElement: tag => new MockElement(tag) } }
    for (const name of ['isPlainRecord', 'ownProp', 'camelToSpaceCase', 'createControl', 'buildControlsForEffect']) {
      const start = src.indexOf('function ' + name + '(')
      vm.runInNewContext(src.slice(start, src.indexOf('\n    }', start) + 6), ctx)
    }
    const container = new MockElement()
    const heading = new MockElement('h4')
    if (file === 'shader-viewer') container.appendChild(heading)
    const result = ctx.buildControlsForEffect(container, { globals: {
      rgb: { type: 'color', default: [1, 0, 0] }, dir: { type: 'vec3', default: [0, 1, 0] },
    } })
    assert.deepEqual(Object.keys(result.values), [])
    assert.deepEqual(Object.keys(result.uniformMap), [])
    if (file === 'shader-viewer') assert.equal(container.children[0], heading)
    assert.equal(container.children.at(-1).textContent, 'No adjustable parameters')
  }
})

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
  const calls = ctx.fallbackExtractEffectNamesFromDsl(
    'search synth // source\nnoise().write(o0) // other()\nfrom(filter, blur())',
    { 'synth/noise': {}, 'synth/other': {}, 'synth/blur': {}, 'filter/blur': {} })
  assert.deepEqual(Array.from(calls, e => e.effectId), ['synth/noise', 'filter/blur'])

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

test('scene-viewer skips sparse dependency/observer holes and guards optional DOM methods', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/scene-viewer.js'), 'utf8')
  const container = new MockElement('div')
  const canvas = { width: 320, height: 240 } // headless canvas without style or setAttribute
  const select = new MockElement('select')
  const codeInput = { value: '', addEventListener() {} } // minimal input without setAttribute/removeAttribute
  const statusEl = { textContent: '' } // minimal status without classList
  const loadingEl = { textContent: '' } // minimal indicator without style
  container.querySelector = (sel) => {
    if (sel === '.scene-viewer-canvas') return canvas
    if (sel === '.scene-viewer-select') return select
    if (sel === '.scene-viewer-code') return codeInput
    if (sel === '.scene-viewer-status') return statusEl
    if (sel === '.scene-viewer-loading') return loadingEl
    return null
  }
  const loadedDeps = []
  let stopCalls = 0
  let startCalls = 0
  let observerCb = null

  const sandbox = {
    window: {
      location: { pathname: '/shaders/scene/' },
      NoisemakerShadersCore: {
        extractEffectNamesFromDsl: () => vm.runInContext('[, { effectId: "synth/realDep" }]', vmCtx),
        CanvasRenderer: class {
          constructor() {
            this.manifest = { 'synth/realDep': {}, 'synth/pollutedDep': {} }
            this.loadedEffects = new Set()
          }
          async loadManifest() {}
          async loadEffects(ids) { loadedDeps.push(...ids) }
          async compile() {}
          start() { startCalls++ }
          stop() { stopCalls++ }
          async render() {}
        },
      },
    },
    IntersectionObserver: class {
      constructor(cb) { observerCb = cb }
      observe() {}
    },
    document: {
      readyState: 'complete',
      documentElement: {},
      querySelectorAll: (sel) => (sel === '.scene-viewer-container' ? [container] : []),
      createElement: (tag) => new MockElement(tag),
    },
    console: { error() {}, log() {}, warn() {} },
    setTimeout,
  }
  const vmCtx = vm.createContext(sandbox)
  vm.runInContext('Object.defineProperty(Array.prototype, 0, { value: { effectId: "synth/pollutedDep", isIntersecting: false }, configurable: true, writable: true })', vmCtx)

  vm.runInContext(src, vmCtx)
  for (let i = 0; i < 8; i++) await flushMicrotasks()

  // 1. Sparse effectsInDsl skipped polluted index 0 and only loaded realDep; headless DOM did not throw
  assert.deepEqual(loadedDeps, ['synth/realDep'])
  assert.equal(startCalls, 1)
  assert.equal(container.dataset.ready, 'true')

  // 2. Sparse IntersectionObserver entries must skip polluted index 0 (which has isIntersecting: false)
  assert.equal(typeof observerCb, 'function')
  const sparseEntries = vm.runInContext('[, { isIntersecting: true }]', vmCtx)
  observerCb(sparseEntries)
  assert.equal(stopCalls, 0)
  assert.equal(startCalls, 2)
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
            this.manifest = { 'synth/noise': {}, 'synth/wave': {}, 'nano/abaloneFault': {} }
            this.loadedEffects = new Set()
            this._pipeline = { setUniform: (k, v) => uniformWrites.push([k, v]) }
          }
          async loadManifest() {}
          getEffectsFromManifest(ns) { return ns === 'synth' ? ['noise', 'wave'] : ns === 'nano' ? ['abaloneFault'] : [] }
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
    assert.ok(select.children.some(group => group.children.some(option => option.value === 'nano/abaloneFault')))
    select.value = 'synth/wave'
    select.dispatch('change')
    await flushMicrotasks()

    // Resolve synth/wave first, then stale synth/noise later
    pendingLoads.get('synth/wave')({
      instance: {
        description: 'Wave',
        defaultProgram: 'wave() // <sample>',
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
    assert.match(els.get('effect-ref-help-content').innerHTML, /wave\(\) \/\/ &lt;sample&gt;/)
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
          this.manifest = { 'synth/noise': {}, 'flows/apertureInk': {} }
          this.loadedEffects = new Set()
        }
        async loadManifest() {}
        getEffectsFromManifest(ns) { return ns === 'synth' ? ['noise'] : ns === 'flows' ? ['apertureInk'] : [] }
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

  assert.ok(select.children.some(group => group.children.some(option => option.value === 'flows/apertureInk')))
  assert.ok(select.value)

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

test('shader-viewer enforces strict choice/slider parsing, own globals, and sparse array guards', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/shader-viewer.js'), 'utf8')
  const container = new MockElement('div')
  const canvas = new MockElement('canvas')
  const select = new MockElement('select')
  const params = new MockElement('div')
  container.querySelector = (sel) => {
    if (sel === '.shader-viewer-canvas') return canvas
    if (sel === '.shader-viewer-select') return select
    if (sel === '.shader-viewer-params') return params
    return null
  }
  const uniformCalls = []
  const loadedDeps = []
  let loadMode = 'strictControls'

  const strictInstance = {
    globals: {
      mode: { type: 'int', choices: { First: 10, Second: 20 }, default: 10 },
      steps: { type: 'int', min: 0, max: 10, default: 2 },
      amount: { type: 'float', min: 0, max: 1, default: 0.5 },
    },
  }
  const inheritedGlobalsInstance = Object.create({
    globals: { leaked: { type: 'float', min: 0, max: 1, default: 0.5 } },
  })

  const sandbox = {
    window: {
      location: { pathname: '/shaders/demo/' },
      NoisemakerShadersCore: {
        UIController: class { buildDslSource() { return 'search synth\nnoise().write(o0)\nrender(o0)' } },
        extractEffectNamesFromDsl: () => vm.runInContext('[, { effectId: "synth/realDep" }]', vmCtx),
        CanvasRenderer: class {
          constructor() {
            this.manifest = { 'synth/noise': {}, 'synth/realDep': {}, 'synth/pollutedDep': {}, 'synth/pollutedEff': {} }
            this.loadedEffects = new Set()
            this._pipeline = { setUniform: (k, v) => uniformCalls.push([k, v]) }
          }
          async loadManifest() {}
          getEffectsFromManifest(ns) {
            return ns === 'synth' ? vm.runInContext('[, , "noise"]', vmCtx) : []
          }
          getEffectDescription() { return 'desc' }
          async loadEffect() {
            return { instance: loadMode === 'strictControls' ? strictInstance : inheritedGlobalsInstance }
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
  const vmCtx = vm.createContext(sandbox)
  vm.runInContext('Object.defineProperty(Array.prototype, 0, { value: { effectId: "synth/pollutedDep" }, configurable: true, writable: true })', vmCtx)
  vm.runInContext('Object.defineProperty(Array.prototype, 1, { value: "pollutedEff", configurable: true, writable: true })', vmCtx)

  vm.runInContext(src, vmCtx)
  for (let i = 0; i < 8; i++) await flushMicrotasks()

  // 1. Sparse effectsInDsl and getEffectsFromManifest skipped polluted indices
  assert.deepEqual(loadedDeps, ['synth/realDep'])
  const optValues = select.children.flatMap((g) => g.children.map((o) => o.value))
  assert.deepEqual(optValues, ['synth/noise'])

  // 2. Strict choice select rejects trailing garbage ('1abc') and fractional numbers (1.9) while accepting '1'
  const modeSelect = params.children[0].children[1]
  uniformCalls.length = 0
  modeSelect.value = '1abc'
  modeSelect.dispatch('change')
  modeSelect.value = 1.9
  modeSelect.dispatch('change')
  assert.equal(uniformCalls.length, 0)
  modeSelect.value = '1'
  modeSelect.dispatch('change')
  assert.ok(uniformCalls.some(([k, v]) => k === 'mode' && v === 20))

  // 3. Strict int/float sliders reject trailing garbage ('4abc', '0.7px') and non-integer int values ('2.9', 2.9)
  const stepsInput = params.children[1].children[1].children[0]
  const amountInput = params.children[2].children[1].children[0]
  uniformCalls.length = 0
  stepsInput.value = '4abc'
  stepsInput.dispatch('input')
  stepsInput.value = '2.9'
  stepsInput.dispatch('input')
  stepsInput.value = 2.9
  stepsInput.dispatch('input')
  amountInput.value = '0.7px'
  amountInput.dispatch('input')
  assert.equal(uniformCalls.length, 0)
  stepsInput.value = '4'
  stepsInput.dispatch('input')
  amountInput.value = '0.75'
  amountInput.dispatch('input')
  assert.ok(uniformCalls.some(([k, v]) => k === 'steps' && v === 4))
  assert.ok(uniformCalls.some(([k, v]) => k === 'amount' && v === 0.75))

  // 4. Inherited effect.globals must be ignored by buildControlsForEffect
  loadMode = 'inheritedGlobals'
  select.value = 'synth/noise'
  select.dispatch('change')
  for (let i = 0; i < 8; i++) await flushMicrotasks()
  assert.equal(params.children.length, 1)
  assert.equal(params.children[0].className, 'no-params-message')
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
    for (const namespace of ['points', 'flows']) {
      const container = new MockElement('div')
      container.dataset.namespaces = namespace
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
            UIController: class { buildDslSource() { return `search ${namespace}, render\npointsEmit().swarm().pointsRender().write(o0)\nrender(o0)` } },
            extractEffectNamesFromDsl: () => [
              Object.create({ effectId: 'render/pointsBillboardRender' }),
              Object.create({ effectId: 'synth/dep' }),
            ],
            CanvasRenderer: class {
              constructor() {
                this.manifest = { [`${namespace}/swarm`]: {}, 'synth/dep': {} }
                this.loadedEffects = new Set()
                this._pipeline = { setUniform: (k, v) => uniformCalls.push([k, v]) }
              }
              async loadManifest() {}
              getEffectsFromManifest(ns) { return ns === namespace ? ['swarm'] : [] }
              getEffectDescription() { return 'Swarm' }
              async loadEffect(id) {
                loadedEffects.push(id)
                if (id === `${namespace}/swarm`) return { instance: { globals: behaviorGlobals } }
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

      assert.ok(loadedEffects.includes('render/pointsEmit'))
      assert.ok(loadedEffects.includes('render/pointsRender'))
      assert.ok(!loadedEffects.includes('render/pointsBillboardRender'))
      assert.deepEqual(loadedDeps, [])
      assert.deepEqual(params.children.map(section => section.children[0].tagName), ['H4', 'H4', 'H4'])
      assert.equal(params.children[0].children[1].className, 'no-params-message')

      // Points render viewMode kept its own default 'ortho', not inherited 'polluted'
      const renderSection = params.children[2]
      const viewModeSelect = renderSection.children[1].children.find((c) => c.tagName === 'SELECT')
      const selectedOption = viewModeSelect.children.find((o) => o.selected)
      assert.equal(selectedOption?.textContent, 'Ortho')

      // Behavior speed ignored inherited ui/choices/uniform/min/max/default
      const behaviorSection = params.children[1]
      const speedInput = behaviorSection.children[1].children[1].children[0]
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

test('noisemaker_live.py escapes HTML attributes, captions, and sanitizes custom data-* keys', () => {
  const pyPath = path.join(repoRoot, 'docs/_ext/noisemaker_live.py')
  const script = `
import importlib.util, json, sys, types

docutils = types.ModuleType('docutils')
nodes = types.ModuleType('docutils.nodes')
class RawNode:
    def __init__(self, rawsource, text, format=''):
        self.text = text
        self.format = format
class ContainerNode:
    def __init__(self, **attrs):
        self.attrs = attrs
        self.children = []
    def __iadd__(self, child):
        self.children.append(child)
        return self
nodes.raw = RawNode
nodes.container = ContainerNode

parsers = types.ModuleType('docutils.parsers')
rst = types.ModuleType('docutils.parsers.rst')
class Directive:
    def error(self, msg):
        raise RuntimeError(msg)
class directives:
    unchanged = staticmethod(lambda x: x)
    nonnegative_int = staticmethod(lambda x: int(x))
    flag = staticmethod(lambda x: None)
rst.Directive = Directive
rst.directives = directives

sphinx = types.ModuleType('sphinx')
sphinx_app = types.ModuleType('sphinx.application')
sphinx_app.Sphinx = object

sys.modules['docutils'] = docutils
sys.modules['docutils.nodes'] = nodes
sys.modules['docutils.parsers'] = parsers
sys.modules['docutils.parsers.rst'] = rst
sys.modules['sphinx'] = sphinx
sys.modules['sphinx.application'] = sphinx_app

spec = importlib.util.spec_from_file_location('noisemaker_live', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def render_node(opts):
    d = mod.NoisemakerLiveDirective.__new__(mod.NoisemakerLiveDirective)
    d.options = opts
    return d.run()[0]

def render(opts):
    return render_node(opts).children[0].text

def rejects(opts):
    try:
        render(opts)
    except RuntimeError:
        return True
    return False

def custom_option():
    try:
        return mod.NoisemakerLiveDirective.option_spec['hue-rotation']('0.5')
    except KeyError:
        return None

out = {
    'preset': render({
        'preset': 'acid" onload="x()',
        'seed': 0,
        'width': 256,
        'height': 256,
        'time': '0.0" onclick="y()',
        'frame': '<1>',
        'caption': '<script>alert(1)</script> & "q"',
        'bad" key="z': 'v" <b>&</b>',
        '!!!': 'ignored',
        'hue_rotation': '0.5',
    }),
    'effect': render({
        'effect': 'blur" onfocus="a()',
        'input': 'basic" onmouseover="b()',
    }),
    'generator': render({
        'generator': 'basic" autofocus="c()',
    }),
    'container': render_node({'preset': 'acid'}).attrs,
    'conflicting': rejects({'preset': 'acid', 'effect': 'blur'}),
    'empty': rejects({}),
    'custom': custom_option(),
}
print(json.dumps(out))
`
  const res = spawnSync('python3', ['-c', script, pyPath], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  const out = JSON.parse(res.stdout)

  assert.ok(out.preset.includes('data-preset="acid&quot; onload=&quot;x()"'), out.preset)
  assert.ok(!out.preset.includes('onload="x()"'), out.preset)
  assert.ok(out.preset.includes('data-time="0.0&quot; onclick=&quot;y()"'), out.preset)
  assert.ok(out.preset.includes('data-frame="&lt;1&gt;"'), out.preset)
  assert.ok(out.preset.includes('<p class="noisemaker-live-caption">&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;</p>'), out.preset)
  assert.ok(!out.preset.includes('<script>'), out.preset)
  assert.ok(out.preset.includes('data-bad-key-z="v&quot; &lt;b&gt;&amp;&lt;/b&gt;"'), out.preset)
  assert.ok(!out.preset.includes('key="z'), out.preset)
  assert.ok(!out.preset.includes('data-="ignored"'), out.preset)
  assert.ok(out.preset.includes('data-hue-rotation="0.5"'), out.preset)
  assert.equal(out.conflicting, true)
  assert.equal(out.empty, true)
  assert.equal(out.custom, '0.5')
  assert.deepEqual(out.container.classes, ['noisemaker-live-container'])
  assert.doesNotMatch(out.generator, /class="noisemaker-live-container"/)
  assert.match(out.generator, /data-width="384"/)

  assert.ok(out.effect.includes('data-effect="blur&quot; onfocus=&quot;a()"'), out.effect)
  assert.ok(out.effect.includes('data-input="basic&quot; onmouseover=&quot;b()"'), out.effect)
  assert.ok(out.generator.includes('data-generator="basic&quot; autofocus=&quot;c()"'), out.generator)
})

test('docs config checks the registered bundle and leaves loaded packages alone', () => {
  const script = `
import contextlib, io, os, runpy, sys, types
from unittest.mock import patch
sys.modules['noisemaker_live'] = types.ModuleType('noisemaker_live')
numpy = sys.modules['numpy'] = types.ModuleType('numpy')
tensorflow = sys.modules['tensorflow'] = types.ModuleType('tensorflow')
config = runpy.run_path(sys.argv[1])
assert sys.modules['numpy'] is numpy
assert sys.modules['tensorflow'] is tensorflow and not hasattr(tensorflow, 'Tensor')
assert 'noisemaker.min.js' in config['html_js_files']
with patch.object(os.path, 'isfile', lambda file: file.endswith('noisemaker.min.js')):
    log = io.StringIO()
    with contextlib.redirect_stdout(log):
        config['setup'](None)
    assert not log.getvalue(), log.getvalue()
with patch.object(os.path, 'isfile', return_value=False):
    config['setup'](None)
`
  const result = spawnSync('python3', ['-B', '-c', script, path.join(repoRoot, 'docs/conf.py')], { encoding: 'utf8', timeout: 10000 })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /noisemaker\.min\.js/)
})

test('preset source keeps comments and ignores their braces and quoted keys', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/preset-viewer.js'), 'utf8')
  const fn = src.match(/function extractPresetSource\(source, name\) \{[\s\S]*?\n {16}\}/)
  const ctx = {}
  vm.runInNewContext(fn[0], ctx)
  const entry = '"sky": {\n// }\n"cloud": "/* {", /* } */ "blue": {}\n}'
  assert.equal(ctx.extractPresetSource('{\n// "sky": {}\n' + entry + '\n}', 'sky'), entry)
})

test('marked help uses the sanitized output or escaped markdown when no sanitizer is available', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/effect-reference.js'), 'utf8')
  const escape = src.match(/function escapeHtml\(str\) \{[\s\S]*?\n {4}\}/)
  const render = src.match(/function renderHelp\(markdown\) \{[\s\S]*?\n {4}\}/)
  const ctx = { window: { marked: { parse: () => '<p>help</p>' } } }
  vm.runInNewContext(escape[0] + '\n' + render[0], ctx)
  assert.equal(ctx.renderHelp('help'), '<pre>help</pre>')
  ctx.document = { createElement: () => ({ setHTML(html) { this.innerHTML = html.replace('help', 'checked') } }) }
  assert.equal(ctx.renderHelp('help'), '<p>checked</p>')
})

test('preset-viewer handles cyclic/BigInt/Symbol formatPreset, null serializePreset/toSnakeKeys, cache eviction, own-property lookups, non-finite progress, stale renders, and non-Error failures', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/preset-viewer.js'), 'utf8')

  // 1. Helpers: formatPreset, toSnakeKeys, serializePreset, fetchPresetDslFromBundle
  {
    const fmtMatch = src.match(/function formatPreset\([\s\S]*?\n {4}\}/)
    const snakeMatch = src.match(/function toSnake\(str\) \{[\s\S]*?\n {4}\}/)
    const snakeKeysMatch = src.match(/function toSnakeKeys\(obj\) \{[\s\S]*?\n {4}\}/)
    const serializeMatch = src.match(/function serializePreset\([\s\S]*?\n {4}\}/)
    const fetchMatch = src.match(/async function fetchPresetDslFromBundle\(bundleUrl\) \{[\s\S]*?\n {4}\}/)
    assert.ok(fmtMatch && snakeMatch && snakeKeysMatch && serializeMatch && fetchMatch)

    let fetchCount = 0
    const ctx = {
      bundleDslCache: new Map(),
      console: { error() {}, warn() {}, log() {} },
      fetch: async () => {
        fetchCount++
        if (fetchCount === 1) return { ok: false, status: 503, text: async () => '' }
        if (fetchCount === 2) throw new Error('network down')
        return { ok: true, status: 200, text: async () => 'var a = `{\n  "acid": {}\n}\n`;function f(){}' }
      },
    }
    vm.runInNewContext(`${fmtMatch[0]}\n${snakeMatch[0]}\n${snakeKeysMatch[0]}\n${serializeMatch[0]}\n${fetchMatch[0]}`, ctx)

    const cyclic = { name: 'loop' }
    cyclic.self = cyclic
    const formattedCyclic = ctx.formatPreset(cyclic)
    assert.match(formattedCyclic, /\[Circular\]/)

    // Shared non-cyclic reference should still be expanded both times
    const shared = { val: 7 }
    const formattedDag = ctx.formatPreset([shared, shared])
    assert.equal((formattedDag.match(/"val": 7/g) || []).length, 2, formattedDag)

    assert.equal(ctx.formatPreset(1n), '1n')
    assert.equal(ctx.formatPreset(Symbol('tag')), 'Symbol(tag)')

    assert.deepEqual(JSON.parse(JSON.stringify(ctx.toSnakeKeys(null))), {})
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.toSnakeKeys(undefined))), {})
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.toSnakeKeys('str'))), {})
    assert.equal(ctx.serializePreset(null), null)
    assert.equal(ctx.serializePreset(undefined), null)
    assert.equal(ctx.serializePreset({ name: 'ok', generator: null, octaves: null }).name, 'ok')

    // Failed fetches must be evicted from bundleDslCache so retries succeed
    assert.equal(await ctx.fetchPresetDslFromBundle('/_static/b.js'), '')
    assert.equal(ctx.bundleDslCache.size, 0)
    assert.equal(await ctx.fetchPresetDslFromBundle('/_static/b.js'), '')
    assert.equal(ctx.bundleDslCache.size, 0)
    const dsl = await ctx.fetchPresetDslFromBundle('/_static/b.js')
    assert.match(dsl, /"acid"/)
    assert.equal(fetchCount, 3)
  }

  // 2. initPresetViewer: own-property lookups, non-finite progress, stale render cancellation, non-Error failures
  {
    const container = new MockElement('div')
    const canvas = new MockElement('canvas'); canvas.className = 'preset-viewer-canvas'
    canvas.renderedLabel = null
    canvas.getContext = () => ({
      putImageData(img) { canvas.renderedLabel = img.label },
      clearRect() { canvas.renderedLabel = null },
      drawImage(srcCanvas) { canvas.renderedLabel = srcCanvas.renderedLabel },
    })
    const select = new MockElement('select'); select.className = 'preset-viewer-select'
    const codeArea = new MockElement('pre'); codeArea.className = 'preset-viewer-code'
    const loading = new MockElement('div'); loading.className = 'preset-viewer-loading'
    container.appendChild(canvas)
    container.appendChild(select)
    container.appendChild(codeArea)
    container.appendChild(loading)

    const pendingRenders = []
    let renderCall = 0
    const win = {
      Noisemaker: {
        Preset: class {
          constructor(name) { this.name = name }
          is_generator() { return true }
          is_effect() { return false }
        },
        PRESETS: () => ({ alpha: {}, beta: {} }),
        Context: class {
          constructor(c) { this.canvas = c }
        },
        rng: { setSeed() {} },
        render: (preset, _seed, opts) => {
          const idx = renderCall++
          return new Promise((resolve, reject) => {
            pendingRenders.push({ idx, name: preset.name, opts, resolve, reject })
          })
        },
      },
    }
    const ctx = {
      window: win,
      document: {
        readyState: 'complete',
        querySelector: () => ({ src: '/_static/noisemaker.js' }),
        querySelectorAll: (sel) => (sel === '.preset-viewer-container' ? [container] : []),
        createElement: (tag) => {
          const el = new MockElement(tag)
          if (tag === 'canvas') {
            el.renderedLabel = null
            el.getContext = () => ({
              putImageData(img) { el.renderedLabel = img.label },
              clearRect() { el.renderedLabel = null },
              drawImage(srcCanvas) { el.renderedLabel = srcCanvas.renderedLabel },
            })
          }
          return el
        },
      },
      fetch: async () => ({
        ok: true,
        text: async () => 'var p = `{\n  "alpha": {\n    "a": 1\n  },\n  "beta": {\n    "b": 2\n  }\n}\n`;function init(){}',
      }),
      console: { error() {}, warn() {}, log() {} },
      setTimeout,
      performance: { now: () => 0 },
    }

    vm.runInNewContext(src, ctx)
    for (let i = 0; i < 8; i++) await flushMicrotasks()
    assert.equal(pendingRenders.length, 1)

    // Non-finite progress must not render NaN%
    pendingRenders[0].opts.progressCallback(Number.NaN)
    assert.equal(loading.textContent, 'Rendering...')
    pendingRenders[0].opts.progressCallback(Number.POSITIVE_INFINITY)
    assert.equal(loading.textContent, 'Rendering...')

    // Start beta while alpha is still pending; beta draws and resolves first, stale alpha draws and resolves later
    select.value = 'beta'
    select.dispatch('change')
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    assert.equal(pendingRenders.length, 2)

    pendingRenders[1].opts.ctx.canvas.getContext('2d').putImageData({ label: 'beta' })
    pendingRenders[1].resolve()
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    assert.match(codeArea.textContent, /"beta"/)
    assert.equal(canvas.renderedLabel, 'beta')
    assert.equal(loading.style.display, 'none')

    // Stale alpha drawing before resolving must not overwrite beta on either codeArea or the visible canvas
    pendingRenders[0].opts.ctx.canvas.getContext('2d').putImageData({ label: 'alpha' })
    pendingRenders[0].resolve()
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    assert.match(codeArea.textContent, /"beta"/)
    assert.equal(canvas.renderedLabel, 'beta')

    // Prototype-named preset must not match Object.prototype
    select.value = 'toString'
    select.dispatch('change')
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    assert.match(codeArea.textContent, /Preset "toString" not found/)

    // Non-Error failure (null) and throwing message getter must format cleanly
    select.value = 'alpha'
    select.dispatch('change')
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    pendingRenders[2].reject(null)
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    assert.match(codeArea.textContent, /Error rendering preset:\nnull/)
    assert.equal(canvas.style.opacity, '1')

    select.value = 'alpha'
    select.dispatch('change')
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    pendingRenders[3].reject({ get message() { throw new Error('getter boom') }, toString() { return 'bad-err' } })
    for (let i = 0; i < 4; i++) await flushMicrotasks()
    assert.match(codeArea.textContent, /Error rendering preset:\nbad-err/)
  }

  // 3. presetSource prototype key 'toString' falls back cleanly without throwing split error
  {
    const container = new MockElement('div')
    const canvas = new MockElement('canvas'); canvas.className = 'preset-viewer-canvas'
    const select = new MockElement('select'); select.className = 'preset-viewer-select'
    const codeArea = new MockElement('pre'); codeArea.className = 'preset-viewer-code'
    container.appendChild(canvas)
    container.appendChild(select)
    container.appendChild(codeArea)

    const win = {
      Noisemaker: {
        Preset: class {
          constructor(name) { this.name = name }
          is_generator() { return true }
          is_effect() { return false }
        },
        PRESETS: () => ({ toString: {} }),
        Context: class {},
        rng: { setSeed() {} },
        render: async () => {},
      },
    }
    const ctx = {
      window: win,
      document: {
        readyState: 'complete',
        querySelector: () => null,
        querySelectorAll: (sel) => (sel === '.preset-viewer-container' ? [container] : []),
        createElement: (tag) => new MockElement(tag),
      },
      console: { error() {}, warn() {}, log() {} },
      setTimeout,
    }
    vm.runInNewContext(src, ctx)
    for (let i = 0; i < 8; i++) await flushMicrotasks()
    assert.equal(codeArea.textContent, '// Source not available')
  }
})

test('noisemaker-live preserves zero seed/time, rejects non-positive dimensions, guards ENUM_PARAM_MAP, IntersectionObserver, document.head, null 2D context, and non-Error failures', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/noisemaker-live.js'), 'utf8')

  // 1. Missing document.head falls back cleanly (rejects when no mount node exists)
  {
    const scriptEl = new MockElement('script')
    const errDiv = new MockElement('div')
    const ctx = {
      window: {},
      document: {
        readyState: 'complete',
        head: null,
        body: null,
        documentElement: null,
        createElement: () => scriptEl,
        querySelectorAll: () => [],
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout: (fn) => { fn(); return 0 },
      performance: { now: () => 0 },
    }
    assert.doesNotThrow(() => vm.runInNewContext(src, ctx))
    for (let i = 0; i < 6; i++) await flushMicrotasks()
    assert.ok(errDiv)
  }

  // 2. Main runtime tests with missing IntersectionObserver
  {
    const observedRenders = []
    let capturedSeed = null
    let capturedOpts = null
    let failWith = null
    let returnNullCtx = false

    const wrapper = new MockElement('div'); wrapper.className = 'noisemaker-live-canvas-wrapper'
    const canvas = new MockElement('canvas'); canvas.className = 'noisemaker-live-canvas'
    canvas.dataset = { preset: 'demo', seed: '0', time: '0.0', width: '4', height: '4', lazy: 'true' }
    const loading = new MockElement('div'); loading.className = 'noisemaker-live-loading'
    const errorDiv = new MockElement('div'); errorDiv.className = 'noisemaker-live-error'
    wrapper.appendChild(canvas)
    wrapper.appendChild(loading)
    wrapper.appendChild(errorDiv)
    canvas.closest = (sel) => (sel === '.noisemaker-live-canvas-wrapper' ? wrapper : null)
    canvas.getContext = () => {
      if (returnNullCtx) return null
      return {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() { observedRenders.push('drawn') },
        fillRect() {},
        fillText() {},
      }
    }

    const win = {
      Noisemaker: {
        Preset: class {
          constructor(_name, _table, _overrides, seed) { capturedSeed = seed }
          async render(seed, opts) {
            if (failWith !== null) {
              const err = failWith
              failWith = null
              throw err
            }
            capturedSeed = seed
            capturedOpts = opts
            return {
              shape: [opts.height, opts.width, 3],
              read: () => new Float32Array(opts.width * opts.height * 3),
            }
          }
        },
        PRESETS: () => ({ demo: {} }),
        render: async () => {},
      },
    }
    const ctx = {
      window: win,
      document: {
        readyState: 'complete',
        head: { appendChild() {} },
        querySelector: () => null,
        querySelectorAll: (sel) => (sel === '.noisemaker-live-canvas' ? [canvas] : []),
        createElement: (tag) => new MockElement(tag),
      },
      console: { error() {}, log() {}, warn() {} },
      setTimeout,
      performance: { now: () => 0 },
    }

    vm.runInNewContext(src, ctx)
    for (let i = 0; i < 10; i++) await flushMicrotasks()

    // Missing IntersectionObserver fell back to immediate render, preserving seed=0 and time=0.0
    assert.equal(observedRenders.length, 1)
    assert.equal(capturedSeed, 0)
    assert.equal(capturedOpts.time, 0)
    assert.deepEqual([canvas.width, canvas.height], [4, 4])

    // Non-positive width/height rejected cleanly
    canvas.dataset.width = '0'
    await win.renderNoisemakerCanvas(canvas)
    assert.match(errorDiv.textContent, /Invalid canvas dimensions/)

    canvas.dataset.width = '4'
    canvas.dataset.height = '-2'
    await win.renderNoisemakerCanvas(canvas)
    assert.match(errorDiv.textContent, /Invalid canvas dimensions/)

    // Null 2D context guarded on both render and error paths
    canvas.dataset.height = '4'
    returnNullCtx = true
    await assert.doesNotReject(() => win.renderNoisemakerCanvas(canvas))
    assert.match(errorDiv.textContent, /2D canvas context/)

    // Non-Error failure formatted cleanly even with null 2D context
    failWith = { get message() { throw new Error('boom') }, toString() { return 'non-error-obj' } }
    await assert.doesNotReject(() => win.renderNoisemakerCanvas(canvas))
    assert.match(errorDiv.textContent, /non-error-obj/)

    failWith = 'plain string failure'
    returnNullCtx = false
    await assert.doesNotReject(() => win.renderNoisemakerCanvas(canvas))
    assert.match(errorDiv.textContent, /plain string failure/)
    await win.renderNoisemakerCanvas(canvas)
    assert.equal(errorDiv.style.display, 'none')
    assert.equal(errorDiv.textContent, '')
    const first = win.renderNoisemakerCanvas(canvas)
    const second = win.renderNoisemakerCanvas(canvas)
    const before = observedRenders.length
    await Promise.all([first, second])
    assert.equal(observedRenders.length, before + 1)
  }

  // 3. ENUM_PARAM_MAP own-property guard
  {
    const enumMapMatch = src.match(/const ENUM_PARAM_MAP = \{[\s\S]*?\n {4}\};/)
    const hasOwnMatch = src.match(/function hasOwn\([\s\S]*?\n {4}\}/)
    const getEnumMatch = src.match(/function getEnumForParam\([\s\S]*?\n {4}\}/)
    assert.ok(enumMapMatch && getEnumMatch)
    const ctx = { window: { Noisemaker: {} } }
    vm.runInNewContext(`${hasOwnMatch ? hasOwnMatch[0] : ''}\n${enumMapMatch[0]}\n${getEnumMatch[0]}`, ctx)
    assert.equal(ctx.getEnumForParam('toString', 'blur', 0), null)
    assert.equal(ctx.getEnumForParam('constructor', 'blur', 0), null)
    assert.equal(ctx.getEnumForParam('distMetric', 'voronoi', 0), 'DistanceMetric')
  }
})

test('effect-reference enforces strict choice/slider parsing, own globals, and sparse array guards', async () => {
  const src = fs.readFileSync(path.join(repoRoot, 'docs/_static/effect-reference.js'), 'utf8')
  const select = new MockElement('select')
  const canvas = new MockElement('canvas')
  const params = new MockElement('div')
  const help = new MockElement('div')
  const uniformCalls = []
  const loadedDeps = []
  let loadMode = 'strictControls'

  const strictInstance = {
    globals: {
      mode: { type: 'int', choices: { First: 10, Second: 20 }, default: 10 },
      steps: { type: 'int', min: 0, max: 10, default: 2 },
      amount: { type: 'float', min: 0, max: 1, default: 0.5 },
    },
  }
  const inheritedGlobalsInstance = Object.create({
    globals: { leaked: { type: 'float', min: 0, max: 1, default: 0.5 } },
  })

  // Create a VM context and pollute its realm Array.prototype[0] to verify sparse-hole guards
  const sandbox = {
    window: {
      location: { pathname: '/shaders/effect-reference/' },
      NoisemakerShadersCore: {
        UIController: class { buildDslSource() { return 'search synth\nnoise().write(o0)\nrender(o0)' } },
        extractEffectNamesFromDsl: () => {
          const sparse = vm.runInContext('[, { effectId: "synth/realDep" }]', vmCtx)
          return sparse
        },
        CanvasRenderer: class {
          constructor() {
            this.manifest = { 'synth/noise': {}, 'synth/realDep': {}, 'synth/pollutedDep': {}, 'synth/pollutedEff': {} }
            this.loadedEffects = new Set()
            this._pipeline = { setUniform: (k, v) => uniformCalls.push([k, v]) }
          }
          async loadManifest() {}
          getEffectsFromManifest(ns) {
            return ns === 'synth' ? vm.runInContext('[, , "noise"]', vmCtx) : []
          }
          getEffectDescription() { return 'desc' }
          async loadEffect() {
            return { instance: loadMode === 'strictControls' ? strictInstance : inheritedGlobalsInstance }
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
        return null
      },
      createElement: (tag) => new MockElement(tag),
    },
    console: { error() {}, log() {}, warn() {} },
    setTimeout,
  }
  const vmCtx = vm.createContext(sandbox)
  // Pollute index 0 and 1 on the VM realm's Array.prototype with valid-looking dep and effect entries
  vm.runInContext('Object.defineProperty(Array.prototype, 0, { value: { effectId: "synth/pollutedDep" }, configurable: true, writable: true })', vmCtx)
  vm.runInContext('Object.defineProperty(Array.prototype, 1, { value: "pollutedEff", configurable: true, writable: true })', vmCtx)

  vm.runInContext(src, vmCtx)
  for (let i = 0; i < 8; i++) await flushMicrotasks()

  // 1. Sparse effectsInDsl and getEffectsFromManifest skipped polluted indices
  assert.deepEqual(loadedDeps, ['synth/realDep'])
  const optValues = select.children.flatMap((g) => g.children.map((o) => o.value))
  assert.deepEqual(optValues, ['synth/noise'])

  // 2. Strict choice select rejects trailing garbage ('1abc') and fractional numbers (1.9) while accepting '1'
  const modeSelect = params.children[0].children[1]
  uniformCalls.length = 0
  modeSelect.value = '1abc'
  modeSelect.dispatch('change')
  modeSelect.value = 1.9
  modeSelect.dispatch('change')
  assert.equal(uniformCalls.length, 0)
  modeSelect.value = '1'
  modeSelect.dispatch('change')
  assert.ok(uniformCalls.some(([k, v]) => k === 'mode' && v === 20))

  // 3. Strict int/float sliders reject trailing garbage ('4abc', '0.7px') and non-integer int values ('2.9', 2.9)
  const stepsInput = params.children[1].children[1].children[0]
  const amountInput = params.children[2].children[1].children[0]
  uniformCalls.length = 0
  stepsInput.value = '4abc'
  stepsInput.dispatch('input')
  stepsInput.value = '2.9'
  stepsInput.dispatch('input')
  stepsInput.value = 2.9
  stepsInput.dispatch('input')
  amountInput.value = '0.7px'
  amountInput.dispatch('input')
  assert.equal(uniformCalls.length, 0)
  stepsInput.value = '4'
  stepsInput.dispatch('input')
  amountInput.value = '0.75'
  amountInput.dispatch('input')
  assert.ok(uniformCalls.some(([k, v]) => k === 'steps' && v === 4))
  assert.ok(uniformCalls.some(([k, v]) => k === 'amount' && v === 0.75))

  // 4. Inherited effect.globals must be ignored by buildControlsForEffect
  loadMode = 'inheritedGlobals'
  select.value = 'synth/noise'
  select.dispatch('change')
  for (let i = 0; i < 8; i++) await flushMicrotasks()
  assert.equal(params.children.length, 1)
  assert.equal(params.children[0].className, 'no-params-message')
})
