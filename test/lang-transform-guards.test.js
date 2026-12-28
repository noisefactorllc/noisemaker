import assert from 'node:assert/strict'
import test from 'node:test'
import { listSteps, predictReplacement, replaceEffect } from '../shaders/src/lang/transform.js'
import { compile, unparse } from '../shaders/src/lang/index.js'
import { withOpsMap } from '../shaders/src/lang/ops.js'
import { withStarterOps } from '../shaders/src/lang/validator.js'

function withReplacementOps(run) {
  const args = [{ name: 'scale', type: 'float', default: 1 }]
  const ops = { 'synth.first': { name: 'first', args }, 'synth.next': { name: 'next', args } }
  return withOpsMap(ops, () => withStarterOps(new Set(Object.keys(ops)), run))
}

test('step listing and replacement traverse each branch while preserving the source', () => withReplacementOps(() => {
  const original = compile('search synth\nif (true) { first().write(o0) } elif (false) { first().write(o1) } else { first().write(o2) }\nmaybe(1) { first().write(o3) }\nrender(o0)')
  const list = p => listSteps(p).filter(s => s.kind === 'effect')
  const steps = list(original)
  assert.deepEqual(steps.map(s => s.planIndex), [0, 0, 0, 1])
  for (const step of steps) {
    const result = replaceEffect(original, step.stepIndex, 'synth.next')
    assert.equal(result.success, true, result.error)
    const restored = compile(unparse(result.program))
    assert.deepEqual(restored.diagnostics, [])
    for (const p of [result.program, restored]) {
      assert.deepEqual(list(p).map(s => s.effectName),
        steps.map(s => s === step ? 'synth.next' : 'synth.first'))
    }
  }
  assert.ok(list(original).every(s => s.effectName === 'synth.first'))
}))

test('downstream let positional bindings survive an upstream replacement', () => withReplacementOps(() => {
  const original = compile('search synth\nlet base = first()\nlet layer = base(7)\nbase().write(o0)\nlayer().write(o1)\nrender(o0)')
  const result = replaceEffect(original, 0, 'synth.next')
  assert.equal(result.success, true, result.error)
  for (const p of [result.program, compile(unparse(result.program))]) {
    assert.deepEqual(p.plans.map(plan => plan.chain[0].args.scale), [1, 7])
  }
}))

test('replacement preflight recognizes metadata while reporting unknown arguments', () => withReplacementOps(() => {
  const original = compile('search synth\nfirst().write(o0)\nrender(o0)')
  const args = { _id: 'a', _skip: false, _seed: 1, _drawOp: 'first' }
  const result = replaceEffect(original, 0, 'synth.next', args, { preflight: true })
  assert.equal(result.success, true, result.error)
  assert.deepEqual(result.prediction.arguments.unknown, [])
  assert.equal(replaceEffect(original, 0, 'synth.next', { _other: true }, { preflight: true }).success, false)
}))

function withProto(proto) {
  return Object.create(proto)
}

test('predictReplacement ignores inherited spec.args and def metadata fields', () => {
  const inheritedDef = withProto({
    name: 'amount',
    type: 'float',
    default: 0.5,
    min: 0,
    max: 1,
    choices: { a: 0 },
  })
  const inheritedSpec = withProto({
    args: [inheritedDef],
  })
  const resInherited = predictReplacement('filter/blur', inheritedSpec, { amount: 2 }, null)
  assert.ok(resInherited.arguments.unknown.includes('amount'))
  assert.equal(resInherited.ranges.length, 0)
  assert.equal(resInherited.types.length, 0)

  const ownNameDef = withProto({
    type: 'float',
    default: 0.5,
    min: 0,
    max: 1,
    choices: { a: 0 },
  })
  ownNameDef.name = 'amount'
  const resDefFields = predictReplacement('filter/blur', { args: [ownNameDef] }, { amount: 2 }, null)
  assert.deepEqual(resDefFields.arguments.unknown, [])
  assert.deepEqual(resDefFields.arguments.missing, ['amount'].filter(() => false))
  assert.equal(resDefFields.ranges.length, 0)
  assert.equal(resDefFields.types.length, 0)

  const inheritedNoDefault = withProto({ default: 1 })
  ownNameDef.type = 'float'
  const resMissing = predictReplacement('filter/blur', { args: [Object.assign(inheritedNoDefault, { name: 'strength', type: 'float' })] }, {}, null)
  assert.ok(resMissing.arguments.missing.includes('strength'))
})

test('predictReplacement ignores inherited instance.globals', () => {
  const oldInstance = withProto({
    globals: { leaked: { type: 'float', default: 1 } },
  })
  const res = predictReplacement('filter/blur', { args: [] }, { leaked: 1 }, oldInstance)
  assert.ok(res.arguments.unknown.includes('leaked'))
})

test('predictReplacement checks def min/max/choices only when own properties', () => {
  const protoRangeDef = withProto({ min: 0, max: 1, choices: { low: 0, high: 1 } })
  protoRangeDef.name = 'mode'
  protoRangeDef.type = 'float'
  const resProto = predictReplacement('filter/blur', { args: [protoRangeDef] }, { mode: 5 }, null)
  assert.equal(resProto.ranges.length, 0)

  const ownRangeDef = { name: 'mode', type: 'float', min: 0, max: 1, choices: { low: 0, high: 1 } }
  const resOwn = predictReplacement('filter/blur', { args: [ownRangeDef] }, { mode: 5 }, null)
  assert.ok(resOwn.ranges.length >= 1)
})
