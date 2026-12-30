import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

for (const kit of ['webgl2', 'webgpu']) {
  const root = path.join(repoRoot, 'export-kit', kit)
  const html = fs.readFileSync(path.join(root, 'kit/index.template.html'), 'utf8')
  const readme = fs.readFileSync(path.join(root, 'kit/README.template.md'), 'utf8')
  const config = JSON.parse(fs.readFileSync(path.join(root, 'kit.config.json'), 'utf8'))

  test(kit + ' declares every page token including the program and engine version', () => {
    const tokens = new Set(Array.from(html.matchAll(/\{\{(NM_\w+)\}\}/g), match => match[1]))
    assert.deepEqual(new Set(config.requiredTokens['index.template.html']), tokens)
    assert.ok(tokens.has('NM_DSL_JSON'))
    assert.ok(tokens.has('NM_ENGINE_VERSION_JSON'))
  })

  test(kit + ' resolves the manifest beside the engine, including a bare filename', () => {
    const setup = html.slice(html.indexOf('const ENGINE_URL'), html.indexOf('const LOOP_SECONDS'))
    for (const [file, expected] of [
      ['core.js', 'https://example.test/demo/effects/manifest.json'],
      ['./vendor/noisemaker/core.js', 'https://example.test/demo/vendor/noisemaker/effects/manifest.json'],
      ['/core.js', 'https://example.test/effects/manifest.json'],
      ['https://example.test/v/core.js?asset=a/b', 'https://example.test/v/effects/manifest.json'],
    ]) {
      const code = setup.replace(/const ENGINE_URL = .*?;/, 'const ENGINE_URL = ' + JSON.stringify(file) + ';')
      const baseURI = 'https://example.test/demo/index.html'
      const base = vm.runInNewContext(code + '\nBASE_PATH', { document: { baseURI }, URL })
      assert.ok(base)
      assert.equal(new URL(base + '/effects/manifest.json', baseURI).href, expected)
    }
  })

  test(kit + ' displays the engine version as footer text', () => {
    const footer = html.match(/<footer>[\s\S]*?<\/footer>/)[0]
    assert.doesNotMatch(footer, /\{\{NM_ENGINE_VERSION\}\}/)
    assert.match(footer, /id="backend-note"/)
    const version = '2.0.0-pre.1 & <preview>'
    const note = {}
    const context = { document: { getElementById: id => id === 'backend-note' ? note : null }, navigator: { gpu: {} } }
    const init = html.slice(html.indexOf('const PROGRAM_NAME'), html.indexOf('function setStatus'))
      .replace(/\{\{NM_(?:PROGRAM_NAME|DSL)_JSON\}\}/g, '""')
      .replaceAll('{{NM_ENGINE_VERSION_JSON}}', JSON.stringify(version))
    vm.runInNewContext(init, context)
    assert.equal(note.textContent, 'noisemaker ' + version + ' · ' + kit)
    if (kit === 'webgpu') {
      context.showWebGL2Fallback()
      assert.equal(note.textContent, 'noisemaker ' + version + ' · webgl2 fallback')
    }
  })

  test(kit + ' describes local runtime requests and online effects', () => {
    assert.doesNotMatch(readme, /fetches nothing at runtime/i)
    assert.match(readme, /manifest/)
    assert.match(readme, /CDN/)
  })
}

test('export-kit webgl2 and webgpu templates format null-prototype/Symbol errors and clamp non-finite measurements', () => {
  for (const kit of ['webgl2', 'webgpu']) {
    const html = fs.readFileSync(path.join(repoRoot, `export-kit/${kit}/kit/index.template.html`), 'utf8')
    const safeMatch = html.match(/function safeString\(v\) \{[\s\S]*?\n {2}\}/)
    const errMatch = html.match(/function errorText\(e\) \{[\s\S]*?\n {2}\}/)
    const measureMatch = html.match(/function measure\(\) \{[\s\S]*?\n {2}\}/)
    assert.ok(safeMatch && errMatch && measureMatch, `${kit}: expected helper functions`)

    const ctx = {
      canvas: { getBoundingClientRect: () => ({ width: Number.NaN, height: -5 }) },
      window: { devicePixelRatio: Number.NaN },
    }
    vm.runInNewContext(`${safeMatch[0]}\n${errMatch[0]}\n${measureMatch[0]}`, ctx)

    assert.equal(ctx.errorText(Object.create(null)), '[object Object]')
    assert.equal(ctx.errorText(Symbol('boom')), 'Symbol(boom)')
    assert.equal(ctx.errorText({ diagnostics: [Object.create(null), { message: 'bad pass' }] }), '[object Object]; bad pass')
    assert.equal(ctx.errorText({ diagnostics: [Symbol('d')] }), 'Symbol(d)')
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.measure())), { width: 64, height: 64 })

    ctx.canvas.getBoundingClientRect = () => ({ width: 320, height: 240 })
    ctx.window.devicePixelRatio = 2
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.measure())), { width: 640, height: 480 })
  }
})

test('demo/shaders/index.html guards needsMidi/needsAudio regex/null entries, setPaused wrap/duration, and backend tab sync', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'demo/shaders/index.html'), 'utf8')
  const escapeMatch = html.match(/function escapeRegExp\(str\) \{[\s\S]*?\n {8}\}/)
  const needsMatch = html.match(/function needsMidi\(dsl\) \{[\s\S]*?function needsAudio\(dsl\) \{[\s\S]*?\n {8}\}/)
  const setPausedMatch = html.match(/function setPaused\(paused\) \{[\s\S]*?\n {8}\}/)
  assert.ok(escapeMatch && needsMatch && setPausedMatch)

  const syncedTimes = []
  const ctx = {
    renderer: {
      manifest: {
        'synth/nullEntry': null,
        'synth/foo[bar': { tags: ['midi'] },
        'synth/aud+fx': { tags: ['audio'] },
      },
      _loopStartTime: 5000,
      _loopDuration: 0,
      syncTime(t) { syncedTimes.push(t) },
      stop() {},
      start() {},
    },
    isPaused: false,
    pausedNormalizedTime: 0,
    pausePlayBtn: { textContent: '', classList: { toggle() {} } },
    performance: { now: () => 2000 },
  }
  vm.runInNewContext(`${escapeMatch[0]}\n${needsMatch[0]}\n${setPausedMatch[0]}`, ctx)

  // Regex metacharacters and null manifest entries do not throw
  assert.equal(ctx.needsMidi('noise()'), false)
  assert.equal(ctx.needsAudio('noise()'), false)
  assert.equal(ctx.needsMidi('foo[bar()'), true)
  assert.equal(ctx.needsAudio('aud+fx()'), true)
  assert.equal(ctx.needsMidi(null), false)
  assert.equal(ctx.needsAudio(undefined), false)
  assert.equal(ctx.needsMidi('noise() // midi()'), false)
  assert.equal(ctx.needsAudio('/* audio() */ noise()'), false)
  assert.equal(ctx.needsAudio('audio() // active'), true)

  // Non-positive loopDuration defaults pausedNormalizedTime cleanly to 0 instead of NaN
  ctx.setPaused(true)
  assert.equal(ctx.pausedNormalizedTime, 0)
  assert.equal(syncedTimes.at(-1), 0)

  // Negative elapsed time wraps into [0, 1) instead of producing negative normalized time
  ctx.isPaused = false
  ctx.renderer._loopDuration = 10
  ctx.renderer._loopStartTime = 5000
  ctx.performance.now = () => 2000 // -3 seconds -> wrapped 7 / 10 = 0.7
  ctx.setPaused(true)
  assert.ok(Math.abs(ctx.pausedNormalizedTime - 0.7) < 1e-9, `expected 0.7, got ${ctx.pausedNormalizedTime}`)

  // URL ?backend= initialization syncs tabs against active renderer.backend via syncBackendTabs()
  const initSection = html.slice(html.indexOf('const urlBackend = getBackendFromURL()'), html.indexOf("if (params.has('package'))"))
  assert.ok(initSection.includes('syncBackendTabs()'), initSection)
  assert.ok(!initSection.includes('t.dataset.backend === urlBackend'), initSection)
  const manifestLookups = html.match(/Object\.hasOwn\(renderer\.manifest,\s*id\)/g) || []
  assert.equal(manifestLookups.length, 2, 'both pipeline loaders must use Object.hasOwn on renderer.manifest')
})

test('backend switches serialize and redraw paused frames after restoring media', async () => {
  const html = fs.readFileSync(path.join(repoRoot, 'demo/shaders/index.html'), 'utf8')
  const dialog = html.slice(html.indexOf('<dialog id="loading-dialog"'), html.indexOf('</dialog>'))
  assert.equal(dialog.match(/<div\b/g).length, dialog.match(/<\/div>/g).length)
  const actions = []
  let click, release
  const tab = {
    dataset: { backend: 'wgsl' }, classList: { remove() {}, add() {} },
    addEventListener(_, handler) { click = handler },
  }
  const ctx = {
    document: { querySelectorAll: () => [tab], getElementById: () => ({}) },
    renderer: {
      backend: 'glsl', pipeline: {},
      switchBackend: () => {
        actions.push('switch')
        return new Promise(resolve => { release = resolve })
      },
      render: time => actions.push(time),
    },
    ui: { getDsl: () => 'search synth', reuploadAllMediaTextures: () => actions.push('media'), showStatus() {} },
    rebuildPipelineFromDsl: async () => actions.push('compile'),
    isPaused: true, pausedNormalizedTime: 0.25, syncBackendTabs: () => actions.push('tabs'),
  }
  const render = html.match(/function renderSingleFrameIfPaused\(\) \{[\s\S]*?\n {8}\}/)
  const tabs = html.slice(html.indexOf('// Backend selector (pill tabs)'), html.indexOf('// Duration input'))
  vm.runInNewContext(render[0] + '\n' + tabs, ctx)
  const first = click()
  const duplicate = click()
  assert.deepEqual(actions, ['switch'])
  release()
  await Promise.all([first, duplicate])
  assert.deepEqual(actions, ['switch', 'compile', 'media', 0.25, 'tabs'])
})

test('demo/shaders/index.html guards computeCanvasSize unset padding, selectEffect async races, OBJ null results, and backend tab error sync', async () => {
  const html = fs.readFileSync(path.join(repoRoot, 'demo/shaders/index.html'), 'utf8')
  const safeStart = html.indexOf('function safeErrorMessage(err)')
  const safeEnd = html.indexOf('// Initialize with computed size')
  const selectStart = html.indexOf('let activeSelectToken = 0;')
  const selectEnd = html.indexOf('// =====================================================================\n        // Pipeline Building')

  let clientW = 800
  let clientH = 600
  const pendingLoads = []
  const rebuildCalls = []
  const statuses = []
  const win = {}
  const renderer = {
    currentEffect: null,
    async dispose() {},
  }
  const vmCtx = vm.createContext({
    canvasContainer: {
      get clientWidth() { return clientW },
      get clientHeight() { return clientH },
    },
    getComputedStyle: () => ({ paddingLeft: '', paddingRight: '', paddingTop: '', paddingBottom: '' }),
    window: win,
    renderer,
    ui: {
      showStatus(msg, kind) { statuses.push({ msg, kind }) },
      initParameterValues() {},
    },
    console: { error() {} },
    loadEffectsOnDemand: (ids) => new Promise((resolve, reject) => pendingLoads.push({ ids, resolve, reject })),
    rebuildPipeline: async () => { rebuildCalls.push(renderer.currentEffect?.name) },
  })
  vm.runInContext(
    `${html.slice(safeStart, safeEnd)}\n${html.slice(selectStart, selectEnd)}\nthis.computeCanvasSize = computeCanvasSize; this.safeErrorMessage = safeErrorMessage; this.selectEffect = selectEffect;`,
    vmCtx
  )

  // computeCanvasSize treats unset padding as 0 and falls back to 1024 on non-finite/non-positive dimensions
  assert.equal(vmCtx.computeCanvasSize(), 600)
  clientW = NaN
  assert.equal(vmCtx.computeCanvasSize(), 1024)
  clientW = 0
  assert.equal(vmCtx.computeCanvasSize(), 1024)

  // safeErrorMessage handles null, Symbol, and null-prototype inputs
  assert.equal(vmCtx.safeErrorMessage(Symbol('e')), 'Symbol(e)')
  assert.equal(vmCtx.safeErrorMessage(Object.create(null)), '[object Object]')

  // selectEffect rejects non-string/non-array inputs cleanly and suppresses stale async resolutions
  await vmCtx.selectEffect(null, null)
  assert.equal(statuses.at(-1).msg, 'invalid effect selection')

  const allEffects = [
    { namespace: 'synth', name: 'first' },
    { namespace: 'synth', name: 'second' },
  ]
  const firstPromise = vmCtx.selectEffect('synth/first', allEffects)
  const secondPromise = vmCtx.selectEffect('synth/second', allEffects)
  assert.equal(pendingLoads.length, 2)

  // Second selection completes first; stale first selection must not overwrite it
  pendingLoads[1].resolve([{ instance: { id: 'second' } }])
  await secondPromise
  assert.equal(renderer.currentEffect.name, 'second')
  assert.deepEqual(rebuildCalls, ['second'])

  pendingLoads[0].resolve([{ instance: { id: 'first' } }])
  await firstPromise
  assert.equal(renderer.currentEffect.name, 'second')
  assert.deepEqual(rebuildCalls, ['second'])

  // Backend tab click handler reconciles tabs in finally on switch errors without adding a new status banner
  const tabSection = html.slice(html.indexOf('// Backend selector (pill tabs)'), html.indexOf('// Duration input'))
  assert.match(tabSection, /finally\s*\{\s*switchingBackend = false;\s*syncBackendTabs\(\);\s*\}/)
  assert.ok(!tabSection.includes('backend switch failed:'), tabSection)
})

test('export-kit webgl2 and webgpu templates guard throwing error getters and non-array extractEffectNamesFromDsl results', () => {
  for (const backend of ['webgl2', 'webgpu']) {
    const html = fs.readFileSync(
      path.join(repoRoot, `export-kit/${backend}/kit/index.template.html`),
      'utf8'
    )
    const safeStrMatch = html.match(/function safeString\(v\) \{[\s\S]*?\n {2}\}/)
    const errTextMatch = html.match(/function errorText\(e\) \{[\s\S]*?\n {2}\}/)
    assert.ok(safeStrMatch && errTextMatch, `missing helpers in ${backend} template`)

    const errorText = vm.runInNewContext(`${safeStrMatch[0]}\n${errTextMatch[0]}\nerrorText`)
    const throwingObj = {
      get diagnostics() { throw new Error('diag boom') },
      get errors() { throw new Error('err boom') },
      get detail() { throw new Error('detail boom') },
      get message() { throw new Error('msg boom') },
      get code() { throw new Error('code boom') },
      toString() { return 'safe fallback' },
    }
    assert.equal(errorText(throwingObj), 'safe fallback')

    const throwingDiag = {
      diagnostics: [{
        get message() { throw new Error('item msg boom') },
        toString() { return 'diag item fallback' },
      }],
    }
    assert.equal(errorText(throwingDiag), 'diag item fallback')

    const throwingErrorResult = vm.runInNewContext(`${safeStrMatch[0]}\n${errTextMatch[0]}\n(() => {
      const e = new Error('real err');
      Object.defineProperty(e, 'stack', { get() { throw new Error('stack boom'); } });
      return errorText(e);
    })()`)
    assert.equal(throwingErrorResult, 'Error: real err')

    assert.match(html, /Array\.isArray\(extracted\)/)
  }
})

test('demo/shaders/index.html guards null canvasContainer, null pausePlayBtn, throwing load errors, and zero-height divider drags', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'demo/shaders/index.html'), 'utf8')
  const safeStart = html.indexOf('function safeErrorMessage(err)')
  const safeEnd = html.indexOf('// Initialize with computed size')
  const setPausedMatch = html.match(/function setPaused\(paused\) \{[\s\S]*?\n {8}\}/)
  const dividerSection = html.slice(html.indexOf('// Mobile divider drag'), html.lastIndexOf('</script>'))
  assert.ok(safeStart >= 0 && safeEnd > safeStart && setPausedMatch && dividerSection)

  const ctx = {
    canvasContainer: null,
    getComputedStyle() { throw new Error('must not be called when canvasContainer is null') },
    renderer: { _loopDuration: 10, _loopStartTime: 0, syncTime() {}, stop() {}, start() {} },
    isPaused: false,
    pausedNormalizedTime: 0,
    pausePlayBtn: null,
    performance: { now: () => 1000 },
  }
  vm.runInNewContext(`${html.slice(safeStart, safeEnd)}\n${setPausedMatch[0]}`, ctx)
  assert.equal(ctx.computeCanvasSize(), 1024)
  assert.doesNotThrow(() => ctx.setPaused(true))
  assert.equal(ctx.isPaused, true)

  // rebuildPipelineFromDsl uses safeErrorMessage(err) rather than raw err.message
  const fromDslSection = html.slice(html.indexOf('async function rebuildPipelineFromDsl'), html.indexOf('// Event Handlers'))
  assert.ok(fromDslSection.includes('safeErrorMessage(err)'), fromDslSection)
  assert.ok(!fromDslSection.includes('${err.message}'), fromDslSection)

  // Mobile divider drag guards non-finite clientY and non-positive window.innerHeight
  const setProps = []
  const pointerHandlers = new Map()
  const divCtx = {
    document: {
      getElementById: () => ({
        setPointerCapture() {},
        addEventListener(type, fn) { pointerHandlers.set(type, fn) },
      }),
      documentElement: {
        style: { setProperty(k, v) { setProps.push([k, v]) } },
      },
    },
    window: { innerHeight: 0 },
    handleResize() {},
  }
  vm.runInNewContext(dividerSection, divCtx)
  pointerHandlers.get('pointerdown')({ pointerId: 1 })
  pointerHandlers.get('pointermove')({ clientY: 100 })
  divCtx.window.innerHeight = 1000
  pointerHandlers.get('pointermove')({ clientY: Number.NaN })
  assert.deepEqual(setProps, [])
  pointerHandlers.get('pointermove')({ clientY: 500 })
  assert.deepEqual(setProps, [['--mobile-canvas-fraction', 0.5]])
})

test('export-kit webgl2 and webgpu templates guard missing DOM nodes and throwing diagnostic array elements', () => {
  for (const kit of ['webgl2', 'webgpu']) {
    const html = fs.readFileSync(path.join(repoRoot, `export-kit/${kit}/kit/index.template.html`), 'utf8')
    const safeMatch = html.match(/function safeString\(v\) \{[\s\S]*?\n {2}\}/)
    const errMatch = html.match(/function errorText\(e\) \{[\s\S]*?\n {2}\}/)
    const statusMatch = html.match(/function setStatus\(text, state\) \{[\s\S]*?\n {2}\}/)
    const showErrMatch = html.match(/function showError\(e\) \{[\s\S]*?\n {2}\}/)
    const measureMatch = html.match(/function measure\(\) \{[\s\S]*?\n {2}\}/)
    assert.ok(safeMatch && errMatch && statusMatch && showErrMatch && measureMatch, `${kit}: missing helper functions`)

    const logged = []
    const ctx = {
      canvas: null,
      statusEl: null,
      errEl: null,
      window: { devicePixelRatio: 1 },
      document: { createElement: () => ({}), createTextNode: () => ({}) },
      console: { error(...args) { logged.push(args) } },
    }
    vm.runInNewContext(
      `${safeMatch[0]}\n${errMatch[0]}\n${statusMatch[0]}\n${showErrMatch[0]}\n${measureMatch[0]}`,
      ctx
    )

    assert.deepEqual(JSON.parse(JSON.stringify(ctx.measure())), { width: 64, height: 64 })
    assert.doesNotThrow(() => ctx.setStatus('loading', 'is-warn'))
    assert.doesNotThrow(() => ctx.showError(new Error('boot failed')))
    assert.equal(logged.length, 1)

    const throwingArr = []
    Object.defineProperty(throwingArr, 0, {
      enumerable: true,
      get() { throw new Error('elem boom') },
    })
    throwingArr[1] = { message: 'second diagnostic' }
    assert.equal(ctx.errorText({ diagnostics: throwingArr }), '[unformattable error]; second diagnostic')

    assert.match(html, /if \(nameEl\) nameEl\.textContent = PROGRAM_NAME;/)
    assert.match(html, /if \(!canvas\) \{/)
    if (kit === 'webgpu') {
      assert.match(html, /if \(backendEl\) backendEl\.textContent =/)
    }
  }
})

test('GAP-645: demo/shaders/index.html guards null canvas resize, non-string escapeRegExp, non-finite paused time, and null divider pointer events', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'demo/shaders/index.html'), 'utf8')
  const escMatch = html.match(/function escapeRegExp\(str\) \{[\s\S]*?\n {8}\}/)
  const resizeMatch = html.match(/function handleResize\(\) \{[\s\S]*?\n {8}\}/)
  const setPausedTimeMatch = html.match(/window\.__noisemakerSetPausedTime = \(t\) => \{[\s\S]*?\n {8}\};/)
  const dividerSection = html.slice(html.indexOf('// Mobile divider drag'), html.lastIndexOf('</script>'))
  assert.ok(escMatch && resizeMatch && setPausedTimeMatch && dividerSection)

  const synced = []
  const ctx = {
    canvas: null,
    computeCanvasSize: () => 512,
    window: {},
    pausedNormalizedTime: 0.25,
    renderer: { syncTime(t) { synced.push(t) } },
  }
  vm.runInNewContext(`${escMatch[0]}\n${resizeMatch[0]}\n${setPausedTimeMatch[0]}`, ctx)

  assert.doesNotThrow(() => ctx.handleResize())
  assert.equal(ctx.escapeRegExp(Object.create(null)), '')
  assert.equal(ctx.escapeRegExp(Symbol('x')), '')
  assert.equal(ctx.escapeRegExp('a+b'), 'a\\+b')

  ctx.window.__noisemakerSetPausedTime(Number.NaN)
  ctx.window.__noisemakerSetPausedTime(Number.POSITIVE_INFINITY)
  assert.equal(ctx.pausedNormalizedTime, 0.25)
  assert.deepEqual(synced, [])
  ctx.window.__noisemakerSetPausedTime(0.75)
  assert.equal(ctx.pausedNormalizedTime, 0.75)
  assert.deepEqual(synced, [0.75])

  // Null pointer events on mobile divider do not throw even without setPointerCapture
  const handlers = new Map()
  const divCtx = {
    document: {
      getElementById: () => ({ addEventListener(t, fn) { handlers.set(t, fn) } }),
      documentElement: { style: { setProperty() {} } },
    },
    window: { innerHeight: 1000 },
    handleResize() {},
  }
  vm.runInNewContext(dividerSection, divCtx)
  assert.doesNotThrow(() => handlers.get('pointerdown')(null))
  assert.doesNotThrow(() => handlers.get('pointerdown')({ pointerId: 1 }))
  assert.doesNotThrow(() => handlers.get('pointermove')(null))

  // Pipeline rebuilders guard non-array extractEffectNamesFromDsl results and optional DOM nodes
  assert.equal((html.match(/Array\.isArray\(effectsInDsl\)/g) || []).length, 2)
  assert.match(html, /if \(loadingEl\)/)
})

test('demo/js/index.html safely formats cyclic presets, BigInt/Symbol/null errors, progress, and own presetSource', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'demo/js/index.html'), 'utf8')

  const safeMatch = html.match(/function safeFormatValue\(value\) \{[\s\S]*?\n {4}\}/)
  const errDetailMatch = html.match(/function formatErrorDetail\(err\) \{[\s\S]*?\n {4}\}/)
  const toSnakeMatch = html.match(/function toSnake\(str\) \{[\s\S]*?\n {4}\}/)
  const isPlainMatch = html.match(/function isPlainObject\(value\) \{[\s\S]*?\n {4}\}/)
  const toSnakeKeysMatch = html.match(/function toSnakeKeys\(value[\s\S]*?\n {4}\}/)
  const formatMatch = html.match(/function formatPreset\(obj[\s\S]*?\n {4}\}/)
  const serializeMatch = html.match(/function serializePreset\(preset, seed\) \{[\s\S]*?\n {4}\}/)
  const progressMatch = html.match(/function updateRenderProgress\(percent\) \{[\s\S]*?\n {4}\}/)
  const errorHookStart = html.indexOf('function showError(')
  const errorHookEnd = html.indexOf('let canvas = document.getElementById')
  assert.ok(safeMatch && errDetailMatch, 'expected safeFormatValue and formatErrorDetail helpers')
  assert.ok(toSnakeMatch && isPlainMatch && toSnakeKeysMatch && formatMatch && serializeMatch && progressMatch)
  assert.ok(errorHookStart > 0 && errorHookEnd > errorHookStart)

  const banner = { style: { display: 'none' }, textContent: '' }
  const loadingText = { textContent: '' }
  const statusEl = { innerHTML: '' }
  const listeners = new Map()
  const logged = []
  const ctx = {
    ColorSpace: { hsv: 11 },
    errorBannerEl: banner,
    loadingText,
    statusEl,
    renderProgress: 0,
    console: {
      error(...args) { logged.push(['error', ...args]) },
      warn(...args) { logged.push(['warn', ...args]) },
    },
    window: {
      addEventListener(type, fn) { listeners.set(type, fn) },
    },
  }
  vm.runInNewContext(
    `${safeMatch[0]}\n${errDetailMatch[0]}\n${html.slice(errorHookStart, errorHookEnd)}\n${toSnakeMatch[0]}\n${isPlainMatch[0]}\n${toSnakeKeysMatch[0]}\n${formatMatch[0]}\n${serializeMatch[0]}\n${progressMatch[0]}`,
    ctx,
  )

  // console.error / console.warn / error / unhandledrejection survive Symbol, null-proto, null
  assert.doesNotThrow(() => ctx.console.error(Symbol('err'), Object.create(null), 12n))
  assert.doesNotThrow(() => ctx.console.warn(Symbol('warn'), Object.create(null)))
  assert.doesNotThrow(() => listeners.get('error')(null))
  assert.doesNotThrow(() => listeners.get('error')({ message: Symbol('m'), error: Object.create(null) }))
  assert.doesNotThrow(() => listeners.get('unhandledrejection')({ reason: Symbol('rej') }))
  assert.doesNotThrow(() => listeners.get('unhandledrejection')({ reason: Object.create(null) }))
  assert.doesNotThrow(() => listeners.get('unhandledrejection')(null))
  assert.equal(ctx.formatErrorDetail(null), 'null')
  assert.equal(ctx.formatErrorDetail(Symbol('boom')), 'Symbol(boom)')
  assert.equal(ctx.formatErrorDetail(Object.create(null)), '[object Object]')

  // formatPreset handles cyclic objects, cyclic arrays, cyclic functions, BigInt, Symbol
  const cyclicObj = { a: 1 }
  cyclicObj.self = cyclicObj
  const cyclicObjText = ctx.formatPreset(cyclicObj)
  assert.match(cyclicObjText, /\[Circular\]/)

  const cyclicArr = [1]
  cyclicArr.push(cyclicArr)
  const cyclicArrText = ctx.formatPreset(cyclicArr)
  assert.match(cyclicArrText, /\[Circular\]/)

  const cyclicFn = () => cyclicFn
  assert.doesNotThrow(() => ctx.formatPreset(cyclicFn))
  assert.equal(ctx.formatPreset(42n), '42n')
  assert.match(ctx.formatPreset(Symbol('tag')), /Symbol\(tag\)/)

  // serializePreset handles null preset, missing arrays, and null/primitive effect entries
  const nullSerialized = ctx.serializePreset(null, 7)
  assert.equal(nullSerialized.settings.seed, 7)
  assert.deepEqual(Array.from(nullSerialized.octaves), [])
  assert.deepEqual(Array.from(nullSerialized.post), [])
  assert.deepEqual(Array.from(nullSerialized.final), [])

  const cyclicParam = { x: 1 }
  cyclicParam.loop = cyclicParam
  const fnWithParams = Object.assign(() => {}, { __effectName: 'glow', __params: cyclicParam })
  const sparseSerialized = ctx.serializePreset({
    settings: null,
    generator: null,
    octave_effects: [null, undefined, 42, fnWithParams],
    post_effects: 'not-an-array',
    final_effects: [null],
  }, 3)
  assert.equal(sparseSerialized.octaves.length, 1)
  assert.equal(sparseSerialized.octaves[0].effect, 'glow')
  assert.equal(sparseSerialized.octaves[0].loop, '[Circular]')
  assert.equal(sparseSerialized.post.length, 0)
  assert.equal(sparseSerialized.final.length, 0)

  // updateRenderProgress clamps non-finite values without emitting NaN%
  ctx.updateRenderProgress(Number.NaN)
  assert.equal(loadingText.textContent, 'Rendering (0%)')
  assert.doesNotMatch(statusEl.innerHTML, /NaN/)
  ctx.updateRenderProgress(Number.POSITIVE_INFINITY)
  assert.equal(loadingText.textContent, 'Rendering (0%)')
  ctx.updateRenderProgress(150)
  assert.equal(loadingText.textContent, 'Rendering (100%)')

  // draw catch block uses formatErrorDetail and presetSource uses own-property lookup
  assert.match(html, /formatErrorDetail\(e\)/)
  assert.match(html, /Object\.hasOwn\(presetSource,\s*presetName\)/)
})
