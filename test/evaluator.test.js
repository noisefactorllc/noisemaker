import assert from 'assert'
import { tokenize } from '../js/noisemaker/dsl/tokenizer.js'
import { parse } from '../js/noisemaker/dsl/parser.js'
import { evaluate } from '../js/noisemaker/dsl/evaluator.js'
import { setSeed } from '../js/noisemaker/util.js'
import { InterpolationType, ValueDistribution } from '../js/noisemaker/constants.js'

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

console.log('evaluator tests passed')
