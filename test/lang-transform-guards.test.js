import assert from 'node:assert/strict'
import test from 'node:test'
import { predictReplacement } from '../shaders/src/lang/transform.js'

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
