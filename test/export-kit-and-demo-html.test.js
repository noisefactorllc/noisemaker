import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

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
