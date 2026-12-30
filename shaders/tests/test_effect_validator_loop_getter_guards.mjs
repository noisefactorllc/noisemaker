import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { groupGlobalsByCategory } from '../src/runtime/effect.js'
import { SimulationClock } from '../src/runtime/simulation-clock.js'

test('effect-validator.js ignores foreign Object.prototype fields but allows declaration getters', () => {
  let reads = 0
  const foreign = vm.runInNewContext(`
    Object.defineProperty(Object.prototype, 'passes', {
      get() { read(); return [{ program: 'inherited' }] }
    })
    ;({ name: 'Foreign' })
  `, { read: () => { reads++ } })
  assert.ok(validateEffectDefinition(foreign).includes('Missing or empty "passes" array'))
  assert.equal(reads, 0)

  class Definition {
    get passes() { reads++; return [{ program: 'local' }] }
  }
  assert.deepEqual(validateEffectDefinition(Object.assign(new Definition(), { name: 'Local' })), [])
  assert.equal(reads, 1)
  const plain = Object.assign(Object.create(null), { name: 'Plain', passes: [{ program: 'p0' }] })
  assert.deepEqual(validateEffectDefinition(plain), [])
})

test('effect-validator.js rejects buffer views posing as declaration records', () => {
  const base = { name: 'Valid', passes: [{ program: 'p0' }] }
  for (const view of [new Uint8Array(), vm.runInNewContext('new DataView(new ArrayBuffer(4))')]) {
    assert.ok(validateEffectDefinition({ ...base, globals: view }).includes('"globals" must be an object'))
    const pass = Object.assign(view, { program: 'p0' })
    assert.ok(validateEffectDefinition({ ...base, passes: [pass] }).includes('Pass 0: must be an object'))
    delete pass.program
    assert.match(validateEffectDefinition(Object.assign(view, base))[0], /plain object or Effect instance/)
  }
})

test('effect-validator.js reads global, layout, and source properties once and avoids O(N^2) layout getter re-reads', () => {
  let globalEntryReads = 0
  let typeReads = 0
  let defaultReads = 0
  let minReads = 0
  let maxReads = 0
  let uniformReads = 0
  let choicesReads = 0
  let orderReads = 0
  let uiControlReads = 0
  let texturesReads = 0
  let textures3dReads = 0
  let extTexReads = 0
  let layoutNameReads = 0
  let layoutSlotReads = 0
  let layoutCompReads = 0
  let dflt0Reads = 0

  const dfltVec = [0.5, 0.5]
  Object.defineProperty(dfltVec, 0, {
    enumerable: true,
    configurable: true,
    get() {
      dflt0Reads += 1
      return 0.5
    }
  })

  const vecGlobal = {
    get type() { typeReads += 1; return 'vec2' },
    get default() { defaultReads += 1; return dfltVec },
    get min() { minReads += 1; return [0, 0] },
    get max() { maxReads += 1; return [1, 1] },
    get uniform() { uniformReads += 1; return 'u_vec' },
    ui: {
      get control() { uiControlReads += 1; return 'slider' }
    }
  }
  const choiceGlobal = {
    type: 'int',
    default: 0,
    get choices() { choicesReads += 1; return { a: 0, b: 1 } },
    get displayOrder() { orderReads += 1; return ['a', 'b'] }
  }
  const globals = {
    get v() { globalEntryReads += 1; return vecGlobal },
    mode: choiceGlobal
  }
  const makeLayoutEntry = (name, slot, components, track = false) => ({
    get name() { if (track) layoutNameReads += 1; return name },
    get slot() { if (track) layoutSlotReads += 1; return slot },
    get components() { if (track) layoutCompReads += 1; return components }
  })

  let persistentReads = 0
  let passInputsReads = 0
  let passOutputsReads = 0
  const def = {
    name: 'TestEffect',
    tiling: 'exact',
    globals,
    get textures() {
      texturesReads += 1
      return {
        t0: {
          format: 'rgba8unorm',
          get persistent() { persistentReads += 1; return false }
        }
      }
    },
    get textures3d() { textures3dReads += 1; return {} },
    get externalTexture() { extTexReads += 1; return 'ext0' },
    passes: [
      {
        program: 'p0',
        get inputs() { passInputsReads += 1; return { u_in: 'ext0' } },
        get outputs() { passOutputsReads += 1; return { color: 't0' } }
      },
      { program: 'p1', inputs: { u_in: 't0' }, outputs: { color: 'outputTex' } }
    ],
    uniformLayout: [
      makeLayoutEntry('a', 0, 'x', true),
      makeLayoutEntry('b', 0, 'y'),
      makeLayoutEntry('c', 0, 'z')
    ]
  }

  const errors = validateEffectDefinition(def)
  assert.deepEqual(errors, [])
  assert.equal(globalEntryReads, 1)
  assert.equal(typeReads, 1)
  assert.equal(defaultReads, 1)
  assert.equal(minReads, 1)
  assert.equal(maxReads, 1)
  assert.equal(uniformReads, 1)
  assert.equal(choicesReads, 1)
  assert.equal(orderReads, 1)
  assert.equal(uiControlReads, 1)
  assert.equal(dflt0Reads, 1)
  assert.equal(texturesReads, 1)
  assert.equal(textures3dReads, 1)
  assert.equal(extTexReads, 1)
  assert.equal(persistentReads, 1)
  assert.equal(passInputsReads, 1)
  assert.equal(passOutputsReads, 1)
  assert.equal(layoutNameReads, 1)
  assert.equal(layoutSlotReads, 1)
  assert.equal(layoutCompReads, 1)
})

test('effect-validator.js bounds array loops under growing getters and guards pass.blend TOCTOU slot deletion', () => {
  // 1. Growing tags / passes / workgroups / uniformLayout / displayOrder / enabledBy arrays stop at initial length.
  const tags = ['noise']
  Object.defineProperty(tags, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (tags.length < 2) tags.push('not_a_real_tag')
      return 'noise'
    }
  })

  const workgroups = [1]
  Object.defineProperty(workgroups, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (workgroups.length < 2) workgroups.push(-5)
      return 1
    }
  })

  const passes = [{ program: 'p0', workgroups }]
  Object.defineProperty(passes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (passes.length < 2) passes.push({ program: 123 })
      return { program: 'p0', workgroups }
    }
  })

  const uniformLayout = [{ name: 'a', slot: 0, components: 'x' }]
  Object.defineProperty(uniformLayout, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (uniformLayout.length < 2) uniformLayout.push({ name: 'bad', slot: -1, components: 'zzz' })
      return { name: 'a', slot: 0, components: 'x' }
    }
  })

  const displayOrder = ['a']
  Object.defineProperty(displayOrder, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (displayOrder.length < 2) displayOrder.push('missing_choice')
      return 'a'
    }
  })

  const enabledAnd = ['mode']
  Object.defineProperty(enabledAnd, 0, {
    enumerable: true,
    configurable: true,
    get() {
      if (enabledAnd.length < 2) enabledAnd.push('unknown_global')
      return 'mode'
    }
  })

  const errors = validateEffectDefinition({
    name: 'BoundedTest',
    tags,
    passes,
    uniformLayout,
    globals: {
      mode: {
        type: 'int',
        default: 0,
        choices: { a: 0 },
        displayOrder,
        ui: { enabledBy: { and: enabledAnd } }
      }
    }
  })
  assert.deepEqual(errors, [])

  // 2. pass.blend slot 0 getter deleting slot 1 must not read inherited slot 1 getter.
  let inheritedSlot1Reads = 0
  const blendProto = Object.create(Array.prototype)
  Object.defineProperty(blendProto, 1, {
    enumerable: true,
    configurable: true,
    get() {
      inheritedSlot1Reads += 1
      return 'ONE'
    }
  })
  const blend = ['SRC_ALPHA', 'ONE']
  Object.setPrototypeOf(blend, blendProto)
  Object.defineProperty(blend, 0, {
    enumerable: true,
    configurable: true,
    get() {
      delete blend[1]
      return 'SRC_ALPHA'
    }
  })
  const blendErrors = validateEffectDefinition({
    name: 'BlendTest',
    passes: [{ program: 'p0', blend }]
  })
  assert.equal(inheritedSlot1Reads, 0)
  assert.ok(blendErrors.some(msg => msg.includes('"blend" must be a boolean or [src, dst]')))
})

test('effect-validator.js reads passes.length once, does not retry failed default vector snapshots, and avoids reading unknown viewport getters', () => {
  // 1. Proxy passes array whose length flips 1 -> 0 must still validate index 0 using the initial length 1.
  let passLengthReads = 0
  const rawPasses = [{}]
  const proxyPasses = new Proxy(rawPasses, {
    get(target, prop, receiver) {
      if (prop === 'length') {
        passLengthReads += 1
        return passLengthReads === 1 ? 1 : 0
      }
      return Reflect.get(target, prop, receiver)
    }
  })
  const proxyErrors = validateEffectDefinition({ name: 'ProxyPasses', passes: proxyPasses })
  assert.equal(passLengthReads, 1)
  assert.ok(proxyErrors.some(msg => msg.includes('Pass 0: Missing "program" string')))

  // 2. Failed vec2 default snapshot must not be retried by validateRangeBounds.
  let vec0Reads = 0
  const failingVec = [0, 0]
  Object.defineProperty(failingVec, 0, {
    enumerable: true,
    configurable: true,
    get() {
      vec0Reads += 1
      if (vec0Reads === 1) return Number.NaN
      throw new Error('retried failed vec2 snapshot')
    }
  })
  const vecErrors = validateEffectDefinition({
    name: 'FailedVec',
    globals: {
      v: { type: 'vec2', default: failingVec, min: 0 }
    },
    passes: [{ program: 'p0' }]
  })
  assert.equal(vec0Reads, 1)
  assert.ok(vecErrors.some(msg => msg.includes('"default" must be an array of 2 finite numbers')))
  assert.ok(!vecErrors.some(msg => msg.includes('could not be read')))

  // 3. Unknown viewport field with throwing getter must report unknown field without invoking the getter.
  let bogusReads = 0
  const viewport = {
    x: 0,
    get bogus() {
      bogusReads += 1
      throw new Error('must not read unknown viewport getter')
    }
  }
  const vpErrors = validateEffectDefinition({
    name: 'ViewportUnknown',
    passes: [{ program: 'p0', viewport }]
  })
  assert.equal(bogusReads, 0)
  assert.ok(vpErrors.some(msg => msg.includes("Pass 0.viewport: unknown field 'bogus'")))
})

test('effect-validator.js snapshots texture entries once across declaredTextures, validateTextureMap, and tiling', () => {
  // 1. A globals getter deleting textures.gone must be reflected consistently on both the first and second call.
  const textures = { gone: { format: 'rgba8unorm' } }
  const def = {
    name: 'DeletedTextureByGlobal',
    textures,
    globals: {
      get g() {
        delete textures.gone
        return { type: 'float', default: 1 }
      }
    },
    passes: [{ program: 'p0', outputs: { color: 'gone' } }]
  }
  const firstErrors = validateEffectDefinition(def)
  const secondErrors = validateEffectDefinition(def)
  assert.ok(firstErrors.some(msg => msg.includes("Pass 0: outputs['color'] references unsupported output 'gone'")))
  assert.deepEqual(firstErrors, secondErrors)

  // 2. A pass getter deleting textures.late after texture snapshotting must not desync declaredTextures,
  //    validateTextureMap, or tiling validation, and texture entry getters are read once.
  let lateEntryReads = 0
  let latePersistentReads = 0
  const lateTextures = {}
  Object.defineProperty(lateTextures, 'late', {
    enumerable: true,
    configurable: true,
    get() {
      lateEntryReads += 1
      return {
        format: 'rgba8unorm',
        get persistent() {
          latePersistentReads += 1
          return true
        }
      }
    }
  })
  const lateDef = {
    name: 'DeletedTextureByPass',
    tiling: 'exact',
    textures: lateTextures,
    passes: [{
      program: 'p0',
      get outputs() {
        delete lateTextures.late
        return { color: 'late' }
      }
    }]
  }
  const lateErrors = validateEffectDefinition(lateDef)
  assert.equal(lateEntryReads, 1)
  assert.equal(latePersistentReads, 1)
  assert.ok(!lateErrors.some(msg => msg.includes("unsupported output 'late'")))
  assert.ok(lateErrors.some(msg => msg.includes('persistent')))
})

function withInheritedArraySetter(fn) {
  const previous = Object.getOwnPropertyDescriptor(Array.prototype, '0')
  try {
    Object.defineProperty(Array.prototype, '0', {
      configurable: true,
      set() { throw new Error('inherited slot') },
    })
    return fn()
  } finally {
    if (previous) Object.defineProperty(Array.prototype, '0', previous)
    else delete Array.prototype[0]
  }
}

test('effect-validator reports impossible list lengths without visiting any slots', () => {
  for (const length of [Infinity, 2 ** 32, 1.5, -1, NaN]) {
    let visited = false
    const invalid = new Proxy([], {
      get(target, key, receiver) {
        return key === 'length' ? length : Reflect.get(target, key, receiver)
      },
      getOwnPropertyDescriptor() {
        visited = true
        throw new Error('inspected invalid list')
      },
    })
    for (const field of [{ uniformLayout: invalid }, { uniformLayout: { type: 'byte', layout: invalid } },
      { tags: invalid }, { openCategories: invalid }, { passes: invalid }, { cooperatingGroups: invalid }]) {
      const errors = validateEffectDefinition({ name: 'sample', passes: [{ program: 'sample' }], ...field })
      assert.equal(visited, false)
      assert.ok(errors.length > 0)
      assert.doesNotMatch(errors.join(' '), /Invalid array length|inspected invalid list/)
    }
  }
})

test('effect-validator retains errors and valid snapshots under inherited setters', () => {
  const valid = { name: 'sample', passes: [{ program: 'sample' }] }
  assert.deepEqual(withInheritedArraySetter(() => validateEffectDefinition(valid)), [])
  const invalid = { ...valid, passes: [{}], uniformLayout: [null] }
  const expected = validateEffectDefinition(invalid)
  assert.ok(expected.length > 0)
  assert.deepEqual(withInheritedArraySetter(() => validateEffectDefinition(invalid)), expected)
})

test('effect categories keep the general group first with inherited setters', () => {
  const globals = { u: { ui: { category: 'motion' } }, v: {}, w: { ui: { category: 'motion' } } }
  const actual = withInheritedArraySetter(() => groupGlobalsByCategory(globals))
  assert.deepEqual(Object.keys(actual), ['general', 'motion'])
  assert.deepEqual(actual.motion, [['u', globals.u], ['w', globals.w]])
  assert.deepEqual(actual.general, [['v', globals.v]])
})

test('simulation clock owns its start and subsequent steps', () => {
  const clock = new SimulationClock(1)
  const advance = t => clock.advance(t, { stopped: false })
  assert.deepEqual(withInheritedArraySetter(() => advance(0)).steps, [0])
  assert.deepEqual(withInheritedArraySetter(() => advance(2 / 60)).steps, [1, 2])
})
