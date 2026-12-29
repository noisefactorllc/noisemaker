import assert from 'assert'
import { tokenize } from '../js/noisemaker/dsl/tokenizer.js'
import { parse } from '../js/noisemaker/dsl/parser.js'
import { evaluate } from '../js/noisemaker/dsl/evaluator.js'
import { mask_freq, preset } from '../js/noisemaker/dsl/builtins.js'
import { setSeed } from '../js/noisemaker/util.js'
import { InterpolationType, ValueDistribution, ValueMask } from '../js/noisemaker/constants.js'
import { SettingsDict } from '../js/noisemaker/settings.js'

function resolve(value) {
  if (typeof value === 'function') {
    return value({})
  }
  return value
}

// Effect chain should attach metadata
const ast = parse(tokenize('rotate(angle: 45).posterize(levels: 5)'))
const result = evaluate(ast)
assert.strictEqual(result.__effectName, 'posterize')
assert.deepStrictEqual(result.__params, { levels: 5 })
assert.strictEqual(result.input.__effectName, 'rotate')
assert.deepStrictEqual(result.input.__params, { angle: 45 })

// Builtins should evaluate
setSeed(1)

let coin = resolve(evaluate(parse(tokenize('coin_flip()'))))
assert.strictEqual(typeof coin, 'boolean')

setSeed(1)
let member = resolve(evaluate(parse(tokenize('random_member([1,2,3])'))))
assert.ok([1, 2, 3].includes(member))

resolve(evaluate(parse(tokenize('stash("x", 42)'))))
let stashed = resolve(evaluate(parse(tokenize('stash("x")'))))
assert.strictEqual(stashed, 42)

let range = resolve(evaluate(parse(tokenize('enum_range(1,3)'))))
assert.deepStrictEqual(range, [1, 2, 3])

setSeed(1)
let rnd = resolve(evaluate(parse(tokenize('random()'))))
assert.ok(rnd >= 0 && rnd < 1)

setSeed(1)
let rndInt = resolve(evaluate(parse(tokenize('random_int(1,3)'))))
assert.ok([1, 2, 3].includes(rndInt))

// Arithmetic with calls and member expressions
setSeed(1)
let sum = resolve(
  evaluate(parse(tokenize('random_int(1,3) + ValueDistribution.ones'))),
)
assert.strictEqual(sum, 7)

// Ternary operations
setSeed(1)
let tern = resolve(evaluate(parse(tokenize('coin_flip() ? 1 : 2'))))
assert.strictEqual(tern, 1)

// Random enumeration selection
setSeed(1)
let enumPick = resolve(
  evaluate(
    parse(
      tokenize(
        'random_member([ValueDistribution.ones, ValueDistribution.mids, ValueDistribution.zeros])',
      ),
    ),
  ),
)
assert.ok([ValueDistribution.ones, ValueDistribution.mids, ValueDistribution.zeros].includes(enumPick))

// Enum arrays must retain their type so random_member sorts by member name,
// matching Python Enum semantics rather than ambiguous numeric enum values.
const enumSelections = []
for (let seed = 0; seed < 5; seed++) {
  setSeed(seed)
  enumSelections.push(
    resolve(
      evaluate(
        parse(
          tokenize(
            'random_member([InterpolationType.linear, InterpolationType.cosine])',
          ),
        ),
      ),
    ),
  )
}
assert.deepStrictEqual(enumSelections, [
  InterpolationType.cosine,
  InterpolationType.linear,
  InterpolationType.linear,
  InterpolationType.linear,
  InterpolationType.linear,
])

// Null literal
let nullVal = resolve(evaluate(parse(tokenize('null'))))
assert.strictEqual(nullVal, null)

// Named argument with equals
let eqCall = resolve(evaluate(parse(tokenize('rotate(angle=45)'))))
assert.strictEqual(eqCall.__params.angle, 45)

// Python-style conditional
let pyTern = resolve(evaluate(parse(tokenize('1 if true else 2'))))
assert.strictEqual(pyTern, 1)

// Unary operators
let neg = resolve(evaluate(parse(tokenize('-5'))))
assert.strictEqual(neg, -5)
let arrNeg = resolve(evaluate(parse(tokenize('-[1,2,3]'))))
assert.deepStrictEqual(arrNeg, [-1, -2, -3])

// Array arithmetic
let arrConcat = resolve(evaluate(parse(tokenize('[1,2] + [3,4]'))))
assert.deepStrictEqual(arrConcat, [1, 2, 3, 4])
let arrAddNum = resolve(evaluate(parse(tokenize('[1,2] + 3'))))
assert.deepStrictEqual(arrAddNum, [4, 5])

// Array arithmetic preserves holes without reading inherited elements.
{
  const hole = new Array(1)
  const sparse = hole.concat(4)
  const prototype = Object.create(Array.prototype)
  Object.defineProperty(prototype, '0', { get() { throw new Error('read inherited element') } })
  Object.setPrototypeOf(sparse, prototype)
  const ctx = { surfaces: { x: sparse } }
  for (const [source, expected] of [
    ['x + 2', hole.concat(6)], ['2 + x', hole.concat(6)], ['x - 2', hole.concat(2)], ['2 - x', hole.concat(-2)],
    ['x / 2', hole.concat(2)], ['2 / x', hole.concat(0.5)], ['-x', hole.concat(-4)],
    ['x + [2]', hole.concat(4, 2)], ['[2] + x', [2].concat(hole, 4)],
  ]) {
    assert.deepStrictEqual(evaluate(parse(tokenize(source), false), ctx), expected, source)
  }
  const delayed = evaluate(parse(tokenize('settings.x + 2'), false))
  assert.deepStrictEqual(delayed({ x: sparse }), hole.concat(6))
}

assert.throws(
  () => resolve(evaluate(parse(tokenize('coin_flip(1)')))),
  /takes no arguments/,
)
assert.throws(
  () => resolve(evaluate(parse(tokenize('enum_range(1)')))),
  /requires exactly 2 arguments/
)
assert.throws(
  () => resolve(evaluate(parse(tokenize('enum_range("a",3)')))),
  /requires numeric arguments/
)
assert.throws(
  () => resolve(evaluate(parse(tokenize('random_member()')))),
  /requires at least one iterable argument/
)
assert.throws(
  () => resolve(evaluate(parse(tokenize('stash(1)')))),
  /key must be a string/
)
assert.throws(
  () => resolve(evaluate(parse(tokenize('stash("x",1,2)')))),
  /expects 1 or 2 arguments/
)

// Object.prototype keys must not leak or execute as operations, surfaces, enums, or members
assert.strictEqual(evaluate(parse(tokenize('toString'), false)), 'toString')
assert.strictEqual(evaluate(parse(tokenize('constructor'), false)), 'constructor')
assert.strictEqual(evaluate(parse(tokenize('valueOf'), false)), 'valueOf')
assert.strictEqual(evaluate(parse(tokenize('__proto__'), false)), '__proto__')

const protoCall = evaluate(parse(tokenize('toString()'), false))
assert.strictEqual(protoCall.op, 'toString')
assert.strictEqual(protoCall.__effectName, 'toString')
const ctorCall = evaluate(parse(tokenize('constructor()'), false))
assert.strictEqual(ctorCall.op, 'constructor')
assert.strictEqual(ctorCall.__effectName, 'constructor')

assert.strictEqual(evaluate(parse(tokenize('DistanceMetric.toString'), false)), undefined)
assert.strictEqual(evaluate(parse(tokenize('DistanceMetric.constructor'), false)), undefined)
assert.strictEqual(evaluate(parse(tokenize('DistanceMetric.__proto__'), false)), undefined)
assert.throws(
  () => evaluate(parse(tokenize('DistanceMetric.toString()'), false)),
  /Unsupported callee/
)
assert.strictEqual(
  evaluate(parse(tokenize('s.toString'), false), {
    operations: {},
    surfaces: { s: { ok: 7 } },
    enums: {},
    enumMethods: {},
  }),
  undefined
)
assert.strictEqual(
  evaluate(parse(tokenize('s.__proto__'), false), {
    operations: {},
    surfaces: { s: { ok: 7 } },
    enums: {},
    enumMethods: {},
  }),
  undefined
)
assert.strictEqual(
  evaluate(parse(tokenize('s.ok'), false), {
    operations: {},
    surfaces: { s: { ok: 7 } },
    enums: {},
    enumMethods: {},
  }),
  7
)

// ObjectExpr and thunk resolution must not mutate prototypes via __proto__
const protoObj = evaluate(parse(tokenize('{ "__proto__": { p: 1 }, a: 2 }'), false))
assert.strictEqual(Object.getPrototypeOf(protoObj), Object.prototype)
assert.strictEqual(Object.hasOwn(protoObj, '__proto__'), true)
assert.deepStrictEqual(protoObj['__proto__'], { p: 1 })
assert.strictEqual(protoObj.p, undefined)
assert.strictEqual(protoObj.a, 2)

const thunkedProtoObj = resolve(
  evaluate(parse(tokenize('{ "__proto__": { p: settings.v } }'), false))
)
assert.strictEqual(Object.getPrototypeOf(thunkedProtoObj), Object.prototype)
assert.strictEqual(Object.hasOwn(thunkedProtoObj, '__proto__'), true)
assert.strictEqual(thunkedProtoObj.p, undefined)

// Array repetition validates non-negative finite integer counts (both operand orders, eager and thunked)
assert.deepStrictEqual(evaluate(parse(tokenize('[1, 2] * 3'), false)), [1, 2, 1, 2, 1, 2])
assert.deepStrictEqual(evaluate(parse(tokenize('3 * [1, 2]'), false)), [1, 2, 1, 2, 1, 2])
assert.deepStrictEqual(evaluate(parse(tokenize('[1, 2] * 0'), false)), [])
assert.deepStrictEqual(evaluate(parse(tokenize('[] * 100000000'), false)), [])
assert.throws(() => evaluate(parse(tokenize('[] * (1 / 0)'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('[1] * 1.5'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('1.5 * [1]'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('[1] * -1'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('-1 * [1]'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('[1] * (1 / 0)'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('(1 / 0) * [1]'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('[1] * 100000000'), false)), RangeError)

const thunkedRepeatRight = evaluate(parse(tokenize('[1] * settings.n'), false))
assert.deepStrictEqual(thunkedRepeatRight({ n: 2 }), [1, 1])
assert.throws(() => thunkedRepeatRight({ n: 1.5 }), RangeError)
assert.throws(() => thunkedRepeatRight({ n: Infinity }), RangeError)
assert.throws(() => thunkedRepeatRight({ n: -2 }), RangeError)

const thunkedRepeatLeft = evaluate(parse(tokenize('settings.n * [1]'), false))
assert.deepStrictEqual(thunkedRepeatLeft({ n: 2 }), [1, 1])
assert.throws(() => thunkedRepeatLeft({ n: 1.5 }), RangeError)
assert.throws(() => thunkedRepeatLeft({ n: Infinity }), RangeError)

// Static ternary evaluates only the taken branch and returns static values directly
assert.strictEqual(evaluate(parse(tokenize('true ? 1 : [1] * -1'), false)), 1)
assert.strictEqual(evaluate(parse(tokenize('false ? [1] * -1 : 2'), false)), 2)
assert.strictEqual(evaluate(parse(tokenize('false ? random() : 1'), false)), 1)
assert.strictEqual(typeof evaluate(parse(tokenize('true ? random() : 1'), false)), 'function')

// Dynamic ternary only evaluates the taken branch at resolution time
const dynTern = evaluate(parse(tokenize('settings.ok ? 10 : [1] * -1'), false))
assert.strictEqual(dynTern({ ok: true }), 10)
assert.throws(() => dynTern({ ok: false }), RangeError)

// Element-wise array subtraction and multiplication reject mismatched lengths (eager and thunk)
assert.deepStrictEqual(evaluate(parse(tokenize('[5, 7] - [2, 3]'), false)), [3, 4])
assert.deepStrictEqual(evaluate(parse(tokenize('[2, 3] * [4, 5]'), false)), [8, 15])
assert.throws(() => evaluate(parse(tokenize('[1, 2, 3] - [1]'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('[1] - [1, 2, 3]'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('[1, 2, 3] * [2]'), false)), RangeError)
assert.throws(() => evaluate(parse(tokenize('[2] * [1, 2, 3]'), false)), RangeError)
const thunkSub = evaluate(parse(tokenize('[1, 2, 3] - settings.a'), false))
assert.deepStrictEqual(thunkSub({ a: [1, 1, 1] }), [0, 1, 2])
assert.throws(() => thunkSub({ a: [1] }), RangeError)
const thunkMul = evaluate(parse(tokenize('[1, 2, 3] * settings.a'), false))
assert.deepStrictEqual(thunkMul({ a: [2, 3, 4] }), [2, 6, 12])
assert.throws(() => thunkMul({ a: [2] }), RangeError)

// evaluate validates AST and context, and guards cyclic values in hasFunction / resolveValue
assert.throws(() => evaluate(null), (err) => err instanceof TypeError && /AST/i.test(err.message))
assert.throws(() => evaluate({}), (err) => err instanceof TypeError && /AST/i.test(err.message))
assert.throws(
  () => evaluate(parse(tokenize('x'), false), null),
  (err) => err instanceof TypeError && /context/i.test(err.message),
)
const cyclicVal = {}
cyclicVal.self = cyclicVal
assert.doesNotThrow(() =>
  evaluate(parse(tokenize('x + 1'), false), {
    operations: { x: cyclicVal },
    surfaces: {},
    enums: {},
    enumMethods: {},
  }),
)
const cyclicThunk = { a: (s) => s.v }
cyclicThunk.self = cyclicThunk
const resolvedCyclic = evaluate(parse(tokenize('true ? f() : 0'), false), {
  operations: { f: () => cyclicThunk },
  surfaces: {},
  enums: {},
  enumMethods: {},
})
assert.strictEqual(resolvedCyclic.self, resolvedCyclic)
const thunkWithCyclicArg = evaluate(parse(tokenize('id(c)'), false), {
  operations: { id: (x) => x, c: cyclicThunk },
  surfaces: {},
  enums: {},
  enumMethods: {},
})
const resolvedCyclicArg = thunkWithCyclicArg({ v: 9 })
assert.strictEqual(resolvedCyclicArg.a, 9)
assert.strictEqual(resolvedCyclicArg.self, resolvedCyclicArg)

// settingsProxy reads own properties only and handles null settings and SettingsDict
const getToString = evaluate(parse(tokenize('settings.toString'), false))
const getX = evaluate(parse(tokenize('settings.x'), false))
const getSnake = evaluate(parse(tokenize('settings.aberration_displacement'), false))
assert.strictEqual(getToString({}), undefined)
assert.strictEqual(getToString(null), undefined)
assert.strictEqual(getX(null), undefined)
assert.strictEqual(getX({ x: 42 }), 42)
const sd = new SettingsDict({ aberration_displacement: 0.25 })
assert.strictEqual(getSnake(sd), 0.25)
assert.strictEqual(sd.wasAccessed('aberration_displacement'), true)
assert.strictEqual(getToString(sd), undefined)

// settingsProxy supports get-trap camelCase proxies and inherited properties while blocking Object.prototype
const camelProxy = new Proxy(
  { voronoiPointFreq: 4 },
  {
    get(target, prop) {
      if (prop in target) return target[prop]
      const camel = typeof prop === 'string' ? prop.replace(/_([a-z])/g, (_, c) => c.toUpperCase()) : prop
      return target[camel]
    },
    has(target, prop) {
      const camel = typeof prop === 'string' ? prop.replace(/_([a-z])/g, (_, c) => c.toUpperCase()) : prop
      return prop in target || camel in target
    },
  },
)
const getVoronoiFreq = evaluate(parse(tokenize('settings.voronoi_point_freq'), false))
assert.strictEqual(getVoronoiFreq(camelProxy), 4)
assert.strictEqual(getVoronoiFreq(Object.create({ voronoi_point_freq: 6 })), 6)
assert.strictEqual(evaluate(parse(tokenize('settings.__proto__'), false))({}), undefined)

// Non-cyclic shared objects resolve each occurrence independently
let sharedCalls = 0
const sharedThunkObj = { n: () => ++sharedCalls }
const sharedArg = evaluate(parse(tokenize('pair([s, s])'), false), {
  operations: { pair: (arr) => arr, s: sharedThunkObj },
  surfaces: {},
  enums: {},
  enumMethods: {},
})
const [firstShared, secondShared] = sharedArg({})
assert.strictEqual(firstShared.n, 1)
assert.strictEqual(secondShared.n, 2)
assert.notStrictEqual(firstShared, secondShared)

// mask_freq rejects non-finite repeat and preset validates settings object
assert.throws(() => mask_freq(ValueMask.chess, NaN), RangeError)
assert.throws(() => mask_freq(ValueMask.chess, Infinity), RangeError)
assert.throws(() => mask_freq(ValueMask.chess, -Infinity), RangeError)
assert.throws(() => mask_freq(ValueMask.chess, '2'), RangeError)
assert.deepStrictEqual(mask_freq(ValueMask.chess, 2), [5, 5])
assert.throws(() => preset('acid', null), (err) => err instanceof TypeError && /settings/i.test(err.message))
assert.throws(() => preset('acid', 123), (err) => err instanceof TypeError && /settings/i.test(err.message))
assert.throws(() => preset('acid', []), (err) => err instanceof TypeError && /settings/i.test(err.message))

// UnaryExpr defers thunk operands and arrays containing thunks
const negSetting = evaluate(parse(tokenize('-settings.x'), false))
assert.strictEqual(typeof negSetting, 'function')
assert.strictEqual(negSetting({ x: 3.5 }), -3.5)

const posSetting = evaluate(parse(tokenize('+settings.x'), false))
assert.strictEqual(typeof posSetting, 'function')
assert.strictEqual(posSetting({ x: '4.25' }), 4.25)

const negArray = evaluate(parse(tokenize('-[settings.a, 2, -settings.b]'), false))
assert.strictEqual(typeof negArray, 'function')
assert.deepStrictEqual(negArray({ a: 5, b: 7 }), [-5, -2, 7])

const negRandom = evaluate(parse(tokenize('-random()'), false), {
  operations: { random: () => () => 0.25 },
  surfaces: {},
  enums: {},
  enumMethods: {},
})
assert.strictEqual(typeof negRandom, 'function')
assert.strictEqual(negRandom({}), -0.25)

console.log('evaluator tests passed')
