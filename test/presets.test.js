import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getSeed } from '../js/noisemaker/util.js'
import assert from 'assert'
import { PRESETS, setSeed, random_member, setPresetsPath } from '../js/noisemaker/presets.js'
import { Preset } from '../js/noisemaker/composer.js'
import { Context } from '../js/noisemaker/context.js'

const DEBUG = false // Set true to diagnose shader issues.

function sanitize(obj) {
  return JSON.parse(JSON.stringify(obj, (k, v) => (typeof v === 'function' ? null : v)))
}

assert.strictEqual(typeof PRESETS, 'function')

setSeed(123)
const presets = PRESETS()
assert('basic' in presets)
assert('1976' in presets)
assert('aberration' in presets)
assert('acid' in presets)
assert('grain' in presets)
assert('vignette-bright' in presets)
assert('vignette-dark' in presets)

setSeed(123)
const settings1 = PRESETS().basic.settings()
setSeed(123)
const settings2 = PRESETS().basic.settings()
assert.deepStrictEqual(sanitize(settings1), sanitize(settings2))
assert.ok('color_space' in settings1)

setSeed(456)
const acid1 = PRESETS().acid.settings()
setSeed(456)
const acid2 = PRESETS().acid.settings()
assert.deepStrictEqual(sanitize(acid1), sanitize(acid2))

setSeed(789)
const aberr1 = PRESETS().aberration.settings()
setSeed(789)
const aberr2 = PRESETS().aberration.settings()
assert.deepStrictEqual(sanitize(aberr1), sanitize(aberr2))

setSeed(321)
const grain1 = PRESETS().grain.settings()
setSeed(321)
const grain2 = PRESETS().grain.settings()
assert.deepStrictEqual(sanitize(grain1), sanitize(grain2))

setSeed(654)
const vb1 = PRESETS()['vignette-bright'].settings()
setSeed(654)
const vb2 = PRESETS()['vignette-bright'].settings()
assert.deepStrictEqual(sanitize(vb1), sanitize(vb2))

setSeed(987)
const vd1 = PRESETS()['vignette-dark'].settings()
setSeed(987)
const vd2 = PRESETS()['vignette-dark'].settings()
assert.deepStrictEqual(sanitize(vd1), sanitize(vd2))

const ctx = new Context(null, DEBUG)
const basic = new Preset('basic', presets)
await basic.render(0, { ctx, width: 1, height: 1 })

const preset1976 = new Preset('1976', presets)
await preset1976.render(0, { ctx, width: 1, height: 1 })

const acidPreset = new Preset('acid', presets)
await acidPreset.render(0, { ctx, width: 1, height: 1 })

const aberrPreset = new Preset('aberration', presets)
await aberrPreset.render(0, { ctx, width: 1, height: 1 })

const grainPreset = new Preset('grain', presets)
await grainPreset.render(0, { ctx, width: 1, height: 1 })

const vbPreset = new Preset('vignette-bright', presets)
await vbPreset.render(0, { ctx, width: 1, height: 1 })

const vdPreset = new Preset('vignette-dark', presets)
await vdPreset.render(0, { ctx, width: 1, height: 1 })

// random_member samples Set iterables and sorts null-prototype / Symbol / toxic values safely
setSeed(1)
const setPick = random_member(new Set([1, 2, 3]))
assert.ok([1, 2, 3].includes(setPick), `expected member of Set, got ${setPick}`)
const npA = Object.create(null)
const npB = Object.create(null)
const npPick = random_member([npA, npB])
assert.ok(npPick === npA || npPick === npB)
const symA = Symbol('a')
const symB = Symbol('b')
const symPick = random_member([symA, symB])
assert.ok(symPick === symA || symPick === symB)

console.log('presets tests passed')


test('enum_range refuses non-finite bounds without an unbounded loop', () => {
  const moduleUrl = new URL('../js/noisemaker/presets.js', import.meta.url).href
  const script = `import assert from 'node:assert/strict';const {enum_range}=await import(${JSON.stringify(moduleUrl)});for(const value of [NaN,Infinity,-Infinity]){assert.throws(()=>enum_range(0,value),RangeError);assert.throws(()=>enum_range(value,3),RangeError)};assert.deepEqual([...enum_range(1,3)],[1,2,3])`
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 2000 })
  assert.equal(result.status, 0, result.stderr || result.error?.message)
})

test('random_member preserves support for generator, typed-array and custom iterable values', () => {
  for (const collection of [function* () { yield 7; yield 9 }(), new Uint8Array([7, 9]), { *[Symbol.iterator]() { yield 7; yield 9 } }]) {
    assert.ok([7, 9].includes(random_member(collection)))
  }
})

async function withPresetSource(source, run) {
  const dir = mkdtempSync(join(tmpdir(), 'preset-build-regression-'))
  const path = join(dir, 'presets.dsl')
  writeFileSync(path, source)
  try { await setPresetsPath(path); await run() }
  finally {
    await setPresetsPath(fileURLToPath(new URL('../share/dsl/presets.dsl', import.meta.url)))
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a preset parse failure restores the caller RNG seed', async () => {
  await withPresetSource('{ broken: { layers: [ }', () => {
    setSeed(98765)
    assert.throws(() => PRESETS())
    assert.equal(getSeed(), 98765)
  })
})

test('cyclic static preset layers throw a bounded error and restore the caller RNG seed', async () => {
  await withPresetSource('{ a: { layers: ["b"] }, b: { layers: ["a"] } }', () => {
    setSeed(54321)
    assert.throws(() => PRESETS('a'), error => !(error instanceof RangeError) && /cycl/i.test(error.message))
    assert.equal(getSeed(), 54321)
  })
})

test('prototype-named presets are own entries without changing the table prototype', async () => {
  await withPresetSource('{ toString: { settings: { x: 1 } }, constructor: { settings: { x: 2 } }, "__proto__": { settings: { x: 3 } } }', () => {
    const table = PRESETS(['toString', 'constructor', '__proto__'])
    assert.equal(Object.getPrototypeOf(table), Object.prototype)
    for (const [index, name] of ['toString', 'constructor', '__proto__'].entries()) {
      assert.ok(Object.hasOwn(table, name), name)
      assert.equal(table[name].settings().x, index + 1)
    }
  })
})
