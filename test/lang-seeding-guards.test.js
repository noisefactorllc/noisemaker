import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bindingOf,
  partInstanceCount,
  pinParameter,
  stepAt,
  unpinParameter,
} from '../shaders/src/lang/seeding.js'

function withProto(proto) {
  return Object.create(proto)
}

test('stepAt ignores inherited plans and chain fields', () => {
  const step = { op: 'blur', args: {} }
  const plan = withProto({ chain: [step] })
  const compiled = withProto({ plans: [plan] })
  assert.equal(stepAt(compiled, 0), null)

  const ownPlan = { chain: [step] }
  const inheritedPlansCompiled = withProto({ plans: [ownPlan] })
  assert.equal(stepAt(inheritedPlansCompiled, 0), null)

  assert.equal(stepAt({ plans: [plan] }, 0), null)
})

test('bindingOf ignores inherited step, source, and _varRef fields', () => {
  const randomNode = { type: 'Random', _draw: 1 }
  const inheritedStep = withProto({
    randomSources: { speed: randomNode },
    args: { scale: withProto({ _varRef: 'r' }) },
    inheritedSeeds: { seed: true },
  })
  const compiled = { plans: [{ chain: [inheritedStep] }], vars: [], letSources: new Map() }
  assert.equal(bindingOf(compiled, 0, 'speed'), null)
  assert.equal(bindingOf(compiled, 0, 'scale'), null)
  assert.equal(bindingOf(compiled, 0, 'seed'), null)

  const inheritedSource = withProto({ type: 'Ident', name: 'r' })
  const decl = { name: 'r', planIndex: 0, expr: randomNode }
  const compiled2 = {
    plans: [{ chain: [{ randomSources: { speed: inheritedSource }, args: {} }] }],
    vars: [decl],
    letSources: new Map([[decl, randomNode]]),
  }
  assert.deepEqual(bindingOf(compiled2, 0, 'speed'), { kind: 'random', source: inheritedSource })
})

test('partInstanceCount ignores inherited parts, planOrder, and source fields', () => {
  const part = withProto({ name: 'p', body: [] })
  const compiled = withProto({
    parts: [part],
    plans: [{ source: { type: 'Use', target: { type: 'Ident', name: 'p' } } }],
  })
  assert.equal(partInstanceCount(compiled, 'p'), 0)

  const inheritedPartCompiled = {
    parts: [withProto({ name: 'p', body: [] })],
    plans: [{ source: { type: 'Use', target: { type: 'Ident', name: 'p' } } }],
  }
  assert.equal(partInstanceCount(inheritedPartCompiled, 'p'), 0)

  const inheritedSourcePlan = withProto({ source: { type: 'Use', target: { type: 'Ident', name: 'p' } } })
  const compiled3 = {
    parts: [{ name: 'p', body: [] }],
    plans: [inheritedSourcePlan],
  }
  assert.equal(partInstanceCount(compiled3, 'p'), 0)
})

test('pinParameter and unpinParameter ignore inherited _draw and kwargs fields', () => {
  const drawn = withProto({ _draw: 7 })
  const step = withProto({
    randomSources: { speed: drawn },
    inheritedSeeds: { seed: true },
    args: { seed: 42 },
  })
  const compiled = { plans: [{ chain: [step] }], vars: [], letSources: new Map() }
  assert.equal(pinParameter(compiled, 0, 'seed'), false)
  assert.equal(unpinParameter(compiled, 0, 'speed'), false)

  const ownedSeedKwargs = withProto({ kwargs: { seed: { type: 'Number', value: 1 } } })
  const compiled2 = {
    plans: [{ chain: [{ randomSources: { speed: ownedSeedKwargs }, args: {} }] }],
    vars: [],
    letSources: new Map(),
  }
  assert.equal(unpinParameter(compiled2, 0, 'speed'), false)

  const ownRandom = { type: 'Random', _draw: 9 }
  const ownRandomProtoKw = withProto({ kwargs: { seed: { type: 'Number', value: 1 } } })
  ownRandomProtoKw.type = 'Random'
  ownRandomProtoKw._draw = 9
  const compiled3 = {
    plans: [{ chain: [{ randomSources: { speed: ownRandomProtoKw }, args: {} }] }],
    vars: [],
    letSources: new Map(),
  }
  assert.equal(pinParameter(compiled3, 0, 'speed'), true)
  assert.ok(Object.hasOwn(ownRandomProtoKw, 'kwargs'))
  assert.ok(Object.hasOwn(ownRandomProtoKw.kwargs, 'seed'))
  assert.equal(ownRandom.type, 'Random')
})
