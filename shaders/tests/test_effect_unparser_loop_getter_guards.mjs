import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { Effect, groupGlobalsByCategory } from '../src/runtime/effect.js'
import { formatValue, unparse } from '../src/lang/unparser.js'

test('effect.js reads spec.ui once in groupGlobalsByCategory and isolates Object.prototype hooks in Effect constructor', () => {
  let uiReads = 0
  let categoryReads = 0
  const globals = {
    gain: {
      type: 'float',
      default: 1,
      get ui() {
        uiReads += 1
        return {
          control: 'slider',
          get category() {
            categoryReads += 1
            return 'audio'
          }
        }
      }
    }
  }
  const grouped = groupGlobalsByCategory(globals)
  assert.deepEqual(Object.keys(grouped), ['audio'])
  assert.equal(uiReads, 1)
  assert.equal(categoryReads, 1)

  // Object.prototype lifecycle hook pollution must not be captured by new Effect(config).
  let pollutedCalls = 0
  Object.defineProperty(Object.prototype, 'onInit', {
    value() { pollutedCalls += 1 },
    configurable: true,
    writable: true
  })
  try {
    const eff = new Effect({ name: 'PlainEffect' })
    eff.onInit()
    assert.equal(pollutedCalls, 0)
  } finally {
    delete Object.prototype.onInit
  }

  // Cloning an Effect subclass instance still preserves subclass prototype lifecycle hooks.
  let subCalls = 0
  class CustomEffect extends Effect {
    onInit() { subCalls += 1 }
  }
  const cloned = new Effect(new CustomEffect({ name: 'SubEffect' }))
  cloned.onInit()
  assert.equal(subCalls, 1)

  // Cross-realm Object.prototype hook pollution must also be ignored.
  let foreignCalls = 0
  const foreignConfig = vm.runInNewContext(
    'Object.prototype.onInit = function () { bump() }; ({ name: "ForeignEffect" })',
    { bump: () => { foreignCalls += 1 } }
  )
  const foreignEff = new Effect(foreignConfig)
  foreignEff.onInit()
  assert.equal(foreignCalls, 0)
})

test('unparser.js bounds live array loops and avoids multi-read getters in formatValue, scene keywords, and unparse', () => {
  // 1. formatValue reads spec.type, value._varRef, value._ast, and value.type once.
  let specTypeReads = 0
  const spec = {
    get type() {
      specTypeReads += 1
      return 'color'
    }
  }
  assert.equal(formatValue([1, 0, 0], spec), '#ff0000')
  assert.equal(specTypeReads, 1)

  let varRefReads = 0
  const varObj = {
    get _varRef() {
      varRefReads += 1
      return 'myColor'
    }
  }
  assert.equal(formatValue(varObj), 'myColor')
  assert.equal(varRefReads, 1)

  let astReads = 0
  const oscObj = {
    type: 'Oscillator',
    oscType: 0,
    get _ast() {
      astReads += 1
      return { type: 'Oscillator', oscType: { type: 'Number', value: 0 } }
    }
  }
  assert.equal(formatValue(oscObj), 'osc(type: sine)')
  assert.equal(astReads, 1)

  // 2. Growing chain/args arrays stop at initial length and ignore sparse holes.
  const growingArgs = [{ type: 'Number', value: 1 }]
  Object.defineProperty(growingArgs, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (growingArgs.length < 2) growingArgs.push({ type: 'Number', value: 999 })
      return { type: 'Number', value: 1 }
    }
  })
  const growingChain = [
    { op: 'noise', args: {} }
  ]
  Object.defineProperty(growingChain, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (growingChain.length < 2) growingChain.push({ op: 'blur', args: {} })
      return { op: 'noise', args: {} }
    }
  })
  const dsl = unparse({
    searchNamespaces: ['synth'],
    plans: [{ chain: growingChain }],
    vars: [{
      name: 'arr',
      planIndex: 0,
      expr: { type: 'ArrayLiteral', elements: growingArgs }
    }]
  })
  assert.ok(dsl.includes('let arr = [1]'))
  assert.ok(!dsl.includes('999'))
  assert.ok(dsl.includes('noise()'))
  assert.ok(!dsl.includes('blur()'))

  // 3. canonicalSceneKeywords reads camera kwargs.projection once.
  let projectionReads = 0
  const cameraAst = {
    type: 'Call',
    name: 'scene',
    args: [{
      type: 'Call',
      name: 'camera',
      args: [],
      kwargs: {
        fov: { type: 'Number', value: 45 },
        get projection() {
          projectionReads += 1
          return { type: 'Ident', name: 'perspective' }
        }
      }
    }],
    kwargs: {}
  }
  const sceneDsl = unparse({
    plans: [{ chain: [{ op: '_scene.scene', scene: true, args: { _ast: cameraAst } }] }]
  })
  assert.ok(sceneDsl.includes('projection: perspective'))
  assert.equal(projectionReads, 1)

  // 4. Inherited Object.prototype numeric override key must not inject step overrides.
  Object.defineProperty(Object.prototype, '0', {
    value: { _skip: true },
    configurable: true,
    writable: true
  })
  try {
    const out = unparse({ plans: [{ chain: [{ op: 'noise', args: {} }] }] }, {})
    assert.ok(!out.includes('_skip'))
  } finally {
    delete Object.prototype['0']
  }

  // 5. Builtin _read and _read3d read overrides[0] and _skip once, and array step overrides preserve _skip.
  let overrideSlotReads = 0
  let readSkipReads = 0
  const readDsl = unparse(
    { plans: [{ chain: [{ builtin: true, op: '_read', temp: 0, args: { tex: 'o0' } }] }] },
    {
      get 0() {
        overrideSlotReads += 1
        return { get _skip() { readSkipReads += 1; return true } }
      }
    }
  )
  assert.ok(readDsl.includes('_skip: true'))
  assert.equal(overrideSlotReads, 1)
  assert.equal(readSkipReads, 1)

  let read3dSkipReads = 0
  const read3dDsl = unparse(
    { plans: [{ chain: [{ builtin: true, op: '_read3d', temp: 0, args: { tex3d: 'vol0', geo: 'geo0' } }] }] },
    { 0: { get _skip() { read3dSkipReads += 1; return true } } }
  )
  assert.ok(read3dDsl.includes('_skip: true'))
  assert.equal(read3dSkipReads, 1)

  const arrayStepOverride = Object.assign([], { _skip: true })
  const arrayOverrideDsl = unparse(
    { plans: [{ chain: [{ builtin: true, op: '_read', temp: 0, args: { tex: 'o0' } }] }] },
    { 0: arrayStepOverride }
  )
  assert.ok(arrayOverrideDsl.includes('_skip: true'))

  // 6. Chain-only plan with throwing unused branch getter `then` does not fail.
  const chainOnlyPlan = {
    chain: [{ op: 'noise', args: {} }],
    get then() {
      throw new Error('unused branch getter must not be read on chain plan')
    }
  }
  assert.ok(unparse({ plans: [chainOnlyPlan] }).includes('noise()'))

  // 7. Audio _ast.type getter is read once in formatValue.
  let audioAstTypeReads = 0
  const audioAst = {
    get type() {
      audioAstTypeReads += 1
      return 'Audio'
    },
    band: { type: 'Ident', name: 'low' }
  }
  assert.equal(formatValue({ type: 'Audio', band: 0, _ast: audioAst }), 'audio(band: low)')
  assert.equal(audioAstTypeReads, 1)

  // 8. Non-enumerable own kwargs._id is preserved in unparseCall.
  const callKwargs = {}
  Object.defineProperty(callKwargs, '_id', {
    value: 'hidden_id',
    enumerable: false,
    configurable: true
  })
  const nonEnumIdDsl = unparse({
    plans: [],
    vars: [{
      name: 'x',
      planIndex: 0,
      expr: { type: 'Call', name: 'noise', args: [], kwargs: callKwargs }
    }]
  })
  assert.ok(nonEnumIdDsl.includes('_id: "hidden_id"'))
})
