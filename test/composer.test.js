import assert from 'assert'
import fs from 'fs'
import { register } from '../js/noisemaker/effectsRegistry.js'
import { Preset, Effect, render } from '../js/noisemaker/composer.js'
import { SettingsDict, UnusedKeys } from '../js/noisemaker/settings.js'
import { Context } from '../js/noisemaker/context.js'
import { multires } from '../js/noisemaker/generators.js'
import { ColorSpace } from '../js/noisemaker/constants.js'
import { PRESETS as JS_PRESETS } from '../js/noisemaker/presets.js'
import { setSeed } from '../js/noisemaker/rng.js'

const DEBUG = false // Set true to diagnose shader issues.

const log = []
function record(tensor, shape, time, speed, label = '') {
  log.push(label)
  return tensor
}
register('record', record, { label: '' })

// define presets graph
const PRESETS = {
  unique: {
    unique: true,
    post: () => [Effect('record', { label: 'unique' })]
  },
  base: {
    settings: () => ({ freq: 1 }),
    generator: (settings) => ({ freq: settings.freq }),
    octaves: () => [Effect('record', { label: 'base-oct' })],
    post: () => [Effect('record', { label: 'base-post' })]
  },
  grand: {
    post: () => [Effect('record', { label: 'grand-post' })],
    final: () => [Effect('record', { label: 'grand-final' })]
  },
  child: {
    layers: ['base', 'unique', 'unique'], // unique should only apply once
    settings: () => ({ freq: 2 }),
    generator: (settings) => ({ freq: settings.freq }),
    octaves: () => [Effect('record', { label: 'child-oct' })],
    post: () => [Effect('record', { label: 'child-post' }), new Preset('grand', PRESETS)],
    final: () => [Effect('record', { label: 'child-final' })]
  }
}

const preset = new Preset('child', PRESETS, { freq: 3 })
assert.strictEqual(preset.settings.freq, 3)

const ctx = new Context(null, DEBUG)
await preset.render(0, { ctx, width: 8, height: 8 })

assert.deepStrictEqual(log, [
  'base-oct',
  'child-oct',
  'base-post',
  'unique',
  'child-post',
  'grand-post',
  'grand-final',
  'child-final'
])

assert.throws(() => Effect('missing'))
assert.throws(() => Effect('record', { bad: 1 }))

// colour-space test
let captured = null
async function capture(tensor, shape, time, speed) {
  captured = Array.from(await tensor.read())
  return tensor
}
register('capture', capture, {})

const CS_PRESETS = {
  cs: {
    settings: () => ({ color_space: ColorSpace.hsv }),
    generator: (settings) => ({ color_space: settings.colorSpace }),
    post: () => [Effect('capture')],
  },
}

const csPreset = new Preset('cs', CS_PRESETS)
const seed = 42
const shape = [1, 1, 3]
// A preset that sets no frequency renders with the reference default of 3.
const expectedTensor = await multires(3, shape, { seed, color_space: ColorSpace.hsv })
const expected = Array.from(await expectedTensor.read())
await csPreset.render(seed, { width: 1, height: 1 })
assert.deepStrictEqual(
  captured.map((v) => +v.toFixed(6)),
  expected.map((v) => +v.toFixed(6))
)

// snake_case colour-space
captured = null
const CS_PRESETS_SNAKE = {
  cs: {
    settings: () => ({ color_space: ColorSpace.hsv }),
    generator: (settings) => ({ color_space: settings.colorSpace }),
    post: () => [Effect('capture')],
  },
}
const csPresetSnake = new Preset('cs', CS_PRESETS_SNAKE)
await csPresetSnake.render(seed, { width: 1, height: 1 })
assert.deepStrictEqual(
  captured.map((v) => +v.toFixed(6)),
  expected.map((v) => +v.toFixed(6))
)

// settings-only generator options should pass through
captured = null
const SETTINGS_ONLY = {
  only: {
    settings: () => ({
      freq: 2,
      color_space: ColorSpace.hsv,
      hue_rotation: 0.5,
      hue_range: 0,
    }),
    post: (settings) => {
      // access settings keys to satisfy SettingsDict
      settings.freq
      settings.color_space
      settings.hue_rotation
      settings.hue_range
      return [Effect('capture')]
    },
  },
}
const presetOnly = new Preset('only', SETTINGS_ONLY)
const expectedOnlyTensor = await multires(2, shape, {
  seed,
  color_space: ColorSpace.hsv,
  hueRotation: 0.5,
  hueRange: 0,
})
const expectedOnly = Array.from(await expectedOnlyTensor.read())
await presetOnly.render(seed, { width: 1, height: 1 })
assert.deepStrictEqual(
  captured.map((v) => +v.toFixed(6)),
  expectedOnly.map((v) => +v.toFixed(6))
)

// unused settings should throw
assert.throws(() => new Preset('bad', { bad: { settings: () => ({ unused: 1 }) } }))

// keys in UNUSED_OKAY should be ignored
assert.doesNotThrow(
  () => new Preset('ok', { ok: { settings: () => ({ palette_alpha: 0.5 }) } })
)

// SettingsDict normalizes snake_case keys on construction and isolates Object.prototype names
{
  const nullSettings = new SettingsDict(null)
  assert.deepStrictEqual(Object.keys(nullSettings), [])
  assert.doesNotThrow(() => nullSettings.raiseIfUnaccessed())

  const s = new SettingsDict({ foo_bar: 123, toString: 'custom', constructor: 'ctor' })
  assert.strictEqual('foo_bar' in s, true)
  assert.strictEqual('fooBar' in s, true)
  assert.strictEqual('toString' in s, true)
  assert.strictEqual('constructor' in s, true)
  assert.strictEqual('valueOf' in s, false)
  assert.strictEqual(s.valueOf, undefined)

  assert.strictEqual(s.foo_bar, 123)
  assert.strictEqual(s.fooBar, 123)
  assert.strictEqual(s.wasAccessed('foo_bar'), true)
  assert.strictEqual(s.wasAccessed('fooBar'), true)
  assert.strictEqual(s.wasAccessed('toString'), false)

  assert.strictEqual(s.toString, 'custom')
  assert.strictEqual(s.constructor, 'ctor')
  assert.strictEqual(s.wasAccessed('toString'), true)
  assert.strictEqual(s.wasAccessed('constructor'), true)
  assert.doesNotThrow(() => s.raiseIfUnaccessed())

  const unused = new SettingsDict({ alpha_beta: 1 })
  assert.throws(() => unused.raiseIfUnaccessed(), UnusedKeys)
  const inherited = Object.setPrototypeOf(new Array(1), ['alpha_beta'])
  assert.throws(() => unused.raiseIfUnaccessed(inherited), UnusedKeys)
  assert.doesNotThrow(() => unused.raiseIfUnaccessed(['alpha_beta']))

  s.hasOwnProperty = 'stored'
  assert.strictEqual(s.hasOwnProperty, 'stored')
  assert.strictEqual(Object.getOwnPropertyDescriptor(s, 'hasOwnProperty')?.value, 'stored')
  assert.strictEqual(Object.getOwnPropertyDescriptor(s, 'valueOf'), undefined)
  delete s.foo_bar
  assert.strictEqual('fooBar' in s, false)
  assert.strictEqual(s.fooBar, undefined)
}

// parity execution graph
const fixture = JSON.parse(
  fs.readFileSync(new URL('./fixtures/composer.json', import.meta.url))
)
for (const name of Object.keys(fixture)) {
  setSeed(1)
  const preset = new Preset(name, JS_PRESETS())
  await preset.render(1, { width: 8, height: 8, debug: true })
}

// Own-property preset/effect lookups, null arguments, cyclic settings, and SettingsDict formatting
{
  assert.throws(() => new Preset('__proto__', {}), /was not found among the available presets/)
  assert.throws(() => new Preset('toString', {}), /was not found among the available presets/)
  assert.throws(() => new Preset(Symbol('p'), {}), /was not found among the available presets/)
  assert.throws(() => new Preset('a', { a: { layers: ['__proto__'] } }), /was not found among the available presets/)
  assert.throws(() => new Preset('a', { a: { layers: ['toString'] } }), /was not found among the available presets/)

  assert.throws(() => Effect('toString'), /not a registered effect name/)
  assert.throws(() => Effect('constructor'), /not a registered effect name/)
  assert.throws(() => Effect(Symbol('x')), /not a registered effect name/)
  assert.doesNotThrow(() => Effect('normalize', null))

  assert.throws(() => new Preset('a', null), (err) => err instanceof TypeError && /presets/i.test(err.message))
  assert.doesNotThrow(() => new Preset('a', { a: {} }, null))
  assert.doesNotThrow(() => new Preset('a', { a: {} }, {}, 0, null))
  assert.throws(() => new Preset('a', { a: { generator: () => null } }), /should be object, not null/)
  assert.throws(() => new Preset('a', { a: { settings: () => null } }), /should be object, not null/)

  const renderable = new Preset('a', { a: {} })
  await renderable.render(0, null)
  await assert.rejects(() => render('a', 0, null), /was not found among the available presets/)

  const cyclic = {}
  cyclic.self = cyclic
  assert.doesNotThrow(() => new Preset('a', {
    a: {
      settings: () => ({ x: cyclic }),
      generator: (s) => {
        void s.x
        return {}
      },
    },
  }))

  assert.throws(
    () => new SettingsDict({ a: Symbol('x') }).raiseIfUnaccessed(),
    (err) => err instanceof UnusedKeys && err.message.includes('Symbol(x)'),
  )
  assert.throws(
    () => new SettingsDict({ a: Object.create(null) }).raiseIfUnaccessed(),
    (err) => err instanceof UnusedKeys && err.message.includes('[object Object]'),
  )
  assert.throws(
    () => new SettingsDict({ a: 1 }).raiseIfUnaccessed(null),
    UnusedKeys,
  )
}

console.log('composer tests passed')
