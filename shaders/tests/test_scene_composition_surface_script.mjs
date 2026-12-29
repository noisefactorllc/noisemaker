import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runSceneCompositionSurfaceCheck } from '../scripts/check-scene-composition-surface.mjs'

const script = fileURLToPath(new URL('../scripts/check-scene-composition-surface.mjs', import.meta.url))
const features = {
  transparency: {
    modules: ['rendering/forward-shaders.js'],
    fixtures: ['transparency-alpha', 'transparency-add'],
    invalid: 'transparency-errors'
  },
  nonSolid: {
    modules: ['geometry/non-solid.js'],
    fixtures: ['non-solid-billboard', 'non-solid-ribbon', 'non-solid-wireframe'],
    invalid: 'non-solid-errors'
  },
  deform: {
    modules: ['rendering/deform-shaders.js'],
    fixtures: ['deform-twist', 'deform-wave', 'deform-noise'],
    invalid: 'deform-errors'
  },
  echo: {
    modules: ['scene/echo.js'],
    fixtures: ['echo-trail', 'echo-clamp'],
    invalid: 'echo-errors'
  },
  scatter: {
    modules: ['scene/scatter.js', 'scene/scatter-weighted.js', 'scene/scatter-stream.js', 'scene/scatter-birth.js'],
    fixtures: ['scatter-grid', 'scatter-ring', 'scatter-filter'],
    invalid: 'scatter-errors'
  },
  statefulSignals: {
    modules: ['scene/stateful-signals.js'],
    fixtures: ['signals-stateful', 'signals-smooth-filter'],
    invalid: 'signals-stateful-errors'
  }
}

function run(...args) {
  const { error, signal, status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
  assert.ifError(error)
  assert.equal(signal, null)
  return { status, stdout, stderr }
}

function report(feature, ports = 'maintained', kits = 'universal') {
  const result = run('--feature', feature, '--ports', ports, '--kits', kits)
  assert.equal(result.status, 0, result.stderr)
  const data = JSON.parse(result.stdout)
  assert.equal(data.feature, feature)
  assert.equal(data.portsScope, ports)
  assert.equal(data.kitsScope, kits)
  return data
}

test('aggregate and individual scene reports agree on modules, fixtures and stability', () => {
  const all = report('all')
  assert.ok(all.maintainedPorts.includes('noisemaker-for-cpp'))
  assert.ok(all.universalKits.includes('web-esm'))
  for (const [name, expected] of Object.entries(features)) {
    const entry = all.features[name]
    assert.equal(entry.stabilityId, 'scene.' + name)
    assert.equal(entry.stability, 'experimental')
    assert.deepEqual(entry.modules, expected.modules.map(path => 'shaders/src/' + path))
    const good = entry.fixtures.filter(f => !f.expectedError)
    assert.deepEqual(good.map(f => f.fixture), expected.fixtures.map(f => f + '.dsl'))
    const bad = entry.fixtures.filter(f => f.expectedError)
    assert.deepEqual(bad.map(f => f.fixture), [expected.invalid + '.dsl'])
    assert.match(bad[0].diagnostic, /at line \d+ col \d+/)
    assert.deepEqual(report(name).features, { [name]: entry })
  }
})

test('surface checks reject unknown selectors when called directly', () => {
  for (const key of ['ports', 'kits']) {
    assert.throws(() => runSceneCompositionSurfaceCheck({ feature: 'echo', [key]: 'unknown' }), /Unknown (port|kit) selector/)
  }
})

test('individual port and kit names narrow the report', () => {
  const result = report('echo', 'noisemaker-for-godot', 'godot-shader')
  assert.deepEqual(result.maintainedPorts, ['noisemaker-for-godot'])
  assert.deepEqual(result.universalKits, ['godot-shader'])
})

for (const [args, status, diagnostic] of [
  [['--feature', 'unknown'], 1, /Unknown feature selector 'unknown'/],
  [['--feature', 'echo', '--ports', 'unknown'], 2, /Unknown port selector 'unknown'/],
  [['--feature', 'echo', '--kits', 'unknown'], 2, /Unknown kit selector 'unknown'/],
  [['--features', 'echo'], 2, /Unknown or incomplete argument: --features/],
  [['--feature', 'echo', '--port', 'maintained'], 2, /Unknown or incomplete argument: --port/],
  [['--feature', 'echo', '--kit', 'universal'], 2, /Unknown or incomplete argument: --kit/]
]) {
  test('rejects ' + args.join(' ') + ' consistently', () => {
    const result = run(...args)
    assert.equal(result.status, status)
    assert.match(result.stderr, diagnostic)
    assert.deepEqual(run(...args), result)
  })
}
