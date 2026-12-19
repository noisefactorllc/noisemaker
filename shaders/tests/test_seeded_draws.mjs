import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
    PIN_KEY,
    chanceFrom,
    colorComponentDraw,
    drawU32,
    fnv1a32,
    joinKey,
    mix32,
    pathSegment,
    pickIndex,
    pinSeed,
    randColorFrom,
    randFrom,
    randIntFrom,
    unmix32
} from '../src/lang/draws.js'

const vectors = JSON.parse(readFileSync(new URL('./fixtures/seeded-draws.json', import.meta.url), 'utf8'))

// A second implementation in BigInt arithmetic, written from the rules rather
// than from the module, so that a defect shared by the module and the
// fixture is caught.
const MASK = (1n << 32n) - 1n
const big = {
    mul: (a, b) => (a * b) & MASK,
    xorShift: (z, s) => z ^ (z >> s),
    mix32(x) {
        let z = (BigInt(x) + 0x9E3779B9n) & MASK
        z = big.mul(big.xorShift(z, 16n), 0x21F0AAADn)
        z = big.mul(big.xorShift(z, 15n), 0x735A2D97n)
        return Number(big.xorShift(z, 15n))
    },
    fnv1a32(text) {
        let h = 0x811C9DC5n
        for (const byte of Buffer.from(text, 'utf8')) {
            h = big.mul(h ^ BigInt(byte), 0x01000193n)
        }
        return Number(h)
    },
    draw(seed, key) {
        return big.mix32(Number(BigInt(big.mix32(seed)) ^ BigInt(big.fnv1a32(key))))
    },
    randInt(u, min, max) {
        let lo = BigInt(min)
        let hi = BigInt(max)
        if (hi < lo) [lo, hi] = [hi, lo]
        return Number(lo + (BigInt(u) % (hi - lo + 1n)))
    },
    fraction(u) {
        return Number(BigInt(u) >> 8n) / 2 ** 24
    },
    rand(u, min, max) {
        const f = big.fraction(u)
        const d = max - min
        const m = f * d
        return min + m
    },
    chance(u, p) {
        // floor(p * 2^32) taken from p's exact binary value.
        const view = new DataView(new ArrayBuffer(8))
        view.setFloat64(0, p)
        const bits = view.getBigUint64(0)
        const exponent = Number((bits >> 52n) & 0x7FFn)
        const mantissa = bits & ((1n << 52n) - 1n)
        if (exponent === 0) return false
        const significand = mantissa | (1n << 52n)
        const shift = exponent - 1075 + 32
        const threshold = shift >= 0 ? significand << BigInt(shift) : significand >> BigInt(-shift)
        return BigInt(u) < threshold
    },
    colorComponent(u, name) {
        return big.mix32(Number(BigInt(u) ^ BigInt(big.fnv1a32(name))))
    },
    randColor(u, given = {}) {
        const h = given.h !== undefined ? given.h : big.fraction(big.colorComponent(u, 'h'))
        const s = given.s !== undefined ? given.s : big.fraction(big.colorComponent(u, 's'))
        const v = given.v !== undefined ? given.v : big.fraction(big.colorComponent(u, 'v'))
        const hw = h - Math.floor(h)
        const channel = (n) => {
            let k = n + 6 * hw
            if (k >= 6) k -= 6
            const m = Math.max(0, Math.min(k, 4 - k, 1))
            const c = v - (v * s) * m
            const byte = Math.min(255, Math.max(0, Math.floor(255 * c + 0.5)))
            return byte.toString(16).padStart(2, '0')
        }
        return `#${channel(5)}${channel(3)}${channel(1)}`
    },
    joinKey(segments) {
        let joined = ''
        for (const segment of segments) {
            if (segment === undefined || segment === null || segment === '') continue
            joined = joined === '' ? segment : `${joined}/${segment}`
        }
        return joined
    }
}

test('mix32 and unmix32 match the vectors and invert each other', () => {
    for (const { x, mix32: expected, unmix32: inverse } of vectors.mix32) {
        assert.equal(mix32(x), expected, `mix32(${x})`)
        assert.equal(big.mix32(x), expected, `reference mix32(${x})`)
        assert.equal(unmix32(x), inverse, `unmix32(${x})`)
        assert.ok(Number.isInteger(inverse) && inverse >= 0 && inverse <= 0xFFFFFFFF, `reference unmix32 uint32(${x})`)
        assert.equal(big.mix32(inverse), x, `reference mix32(unmix32(${x}))`)
        assert.equal(mix32(inverse), x, `mix32(unmix32(${x}))`)
        assert.equal(unmix32(mix32(x)), x, `unmix32(mix32(${x}))`)
    }
})

test('fnv1a32 hashes UTF-8 bytes', () => {
    for (const { text, fnv1a32: expected } of vectors.fnv1a32) {
        assert.equal(fnv1a32(text), expected, JSON.stringify(text))
        assert.equal(big.fnv1a32(text), expected, `reference ${JSON.stringify(text)}`)
    }
})

test('draws match the vectors', () => {
    for (const { seed, key, u } of vectors.draws) {
        assert.equal(drawU32(seed, key), u, `${seed} ${key}`)
        assert.equal(big.draw(seed, key), u, `reference ${seed} ${key}`)
    }
})

test('a draw depends only on its own seed and key', () => {
    const before = drawU32(7, 'synth.cell@cell_1/scale')
    drawU32(7, 'synth.cell@cell_1/octaves')
    assert.equal(drawU32(7, 'synth.cell@cell_1/scale'), before)
    assert.notEqual(drawU32(8, 'synth.cell@cell_1/scale'), before)
})

test('randInt matches the vectors, including the full int32 range and swapped bounds', () => {
    for (const { u, min, max, value } of vectors.randInt) {
        assert.equal(randIntFrom(u, min, max), value, `randInt ${u} ${min} ${max}`)
        assert.equal(big.randInt(u, min, max), value, `reference randInt ${u} ${min} ${max}`)
        assert.ok(value >= Math.min(min, max) && value <= Math.max(min, max))
    }
    assert.equal(randIntFrom(4294967295, -2147483648, 2147483647), 2147483647)
    assert.equal(randIntFrom(0, -2147483648, 2147483647), -2147483648)
})

test('rand matches the vectors, with an exact 24-bit fraction', () => {
    const f32 = new Float32Array(1)
    for (const { u, min, max, value } of vectors.rand) {
        assert.equal(randFrom(u, min, max), value, `rand ${u} ${min} ${max}`)
        const f = big.fraction(u)
        f32[0] = f
        assert.equal(f32[0], f, 'the fraction is exact in f32')
        const d = max - min
        const m = f * d
        assert.equal(min + m, value, `reference rand ${u} ${min} ${max}`)
    }
    assert.equal(randFrom(0, 300, 100), 300, 'reversed bounds are not swapped')
})

test('pick matches the vectors', () => {
    for (const { u, length, index } of vectors.pick) {
        assert.equal(pickIndex(u, length), index)
        assert.equal(Number(BigInt(u) % BigInt(length)), index)
    }
})

test('chance matches the vectors at the ends of its range', () => {
    for (const { u, p, value } of vectors.chance) {
        assert.equal(chanceFrom(u, p), value, `chance ${u} ${p}`)
        assert.equal(big.chance(u, p), value, `reference chance ${u} ${p}`)
    }
    assert.equal(chanceFrom(4294967295, 1), true, 'p = 1 is always true')
    assert.equal(chanceFrom(0, 0), false, 'p = 0 is never true')
    assert.equal(chanceFrom(0, 2 ** -32), true)
    assert.equal(chanceFrom(1, 2 ** -32), false)
})

test('randColor matches the vectors and derives its components from one draw', () => {
    for (const { u, given, components, value } of vectors.randColor) {
        for (const name of ['h', 's', 'v']) {
            const expected = big.colorComponent(u, name)
            assert.equal(colorComponentDraw(u, name), expected, `component ${name} of ${u}`)
            assert.equal(components[name], expected)
        }
        assert.equal(randColorFrom(u, given), value, `randColor ${u} ${JSON.stringify(given)}`)
        assert.equal(big.randColor(u, given), value, `reference randColor ${u} ${JSON.stringify(given)}`)
        assert.match(value, /^#[0-9a-f]{6}$/)
    }
    assert.equal(randColorFrom(0, { h: 1.2, s: 1, v: 1 }), randColorFrom(0, { h: 0.2, s: 1, v: 1 }), 'h wraps')
    assert.equal(randColorFrom(0, { h: 0, s: 1, v: 1 }), '#ff0000')
    assert.equal(randColorFrom(0, { h: 1 / 3, s: 1, v: 1 }), '#00ff00')
    assert.equal(randColorFrom(0, { h: 0, s: 0, v: 0 }), '#000000')
})

test('a pin seed reproduces its draw under the constant key', () => {
    assert.equal(PIN_KEY, 'pin')
    for (const { u, seed } of vectors.pin) {
        assert.equal(pinSeed(u), seed)
        assert.equal(drawU32(seed, PIN_KEY), u)
        assert.equal(big.draw(seed, PIN_KEY), u)
        assert.equal(big.draw(seed, 'pin'), u, `reference pin ${u}`)
    }
})

test('keys join their segments with / and leave out empty ones', () => {
    for (const { segments, key } of vectors.keys) {
        assert.equal(joinKey(...segments), key)
        assert.equal(big.joinKey(segments), key, `reference key ${JSON.stringify(segments)}`)
    }
})

test('a vector draws each random component at its own component key', () => {
    for (const { seed, key, components } of vectors.vector) {
        for (const component of components) {
            if ('literal' in component) continue
            assert.equal(joinKey(key, `c${component.index}`), component.key)
            assert.equal(big.joinKey([key, `c${component.index}`]), component.key, `reference key ${component.key}`)
            const u = drawU32(seed, component.key)
            const referenceU = big.draw(seed, component.key)
            assert.equal(u, component.u, component.key)
            assert.equal(referenceU, component.u, `reference ${component.key}`)
            const value = component.call === 'rand'
                ? randFrom(u, component.min, component.max)
                : randIntFrom(u, component.min, component.max)
            assert.equal(value, component.value, component.key)
            const referenceValue = component.call === 'rand'
                ? big.rand(referenceU, component.min, component.max)
                : big.randInt(referenceU, component.min, component.max)
            assert.equal(referenceValue, component.value, `reference value ${component.key}`)
        }
    }
})

// The file holds NaN and Infinity as strings, since JSON cannot hold them.
const fromJson = value => {
    if (value === 'NaN') return NaN
    if (value === 'Infinity') return Infinity
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, fromJson(item)]))
    }
    return value
}
const calls = { drawU32, randInt: randIntFrom, rand: randFrom, pick: pickIndex, chance: chanceFrom, randColor: randColorFrom }
const errorTypes = { RangeError, TypeError }

test('invalid arguments are errors', () => {
    assert.ok(vectors.errors.length > 0)
    for (const { call, args, error } of vectors.errors) {
        assert.ok(calls[call], `a known call: ${call}`)
        assert.ok(errorTypes[error], `a known error: ${error}`)
        assert.throws(() => calls[call](...args.map(fromJson)), errorTypes[error], `${call}(${JSON.stringify(args)})`)
    }
})

test('randFrom handles wide finite spans without overflowing to NaN or Infinity', () => {
    for (const [min, max] of [[-1e308, 1e308], [1e308, -1e308], [-Number.MAX_VALUE, Number.MAX_VALUE]]) {
        const lo = Math.min(min, max)
        const hi = Math.max(min, max)
        assert.equal(randFrom(0, min, max), min)
        assert.equal(randFrom(255, min, max), min)
        for (const u of [1000, 0x80000000, 0xffffffff]) {
            const value = randFrom(u, min, max)
            assert.ok(Number.isFinite(value), `expected finite value for u=${u}, bounds=[${min}, ${max}], got ${value}`)
            assert.ok(value >= lo && value <= hi, `expected ${value} in [${lo}, ${hi}]`)
        }
    }
})

test('randColorFrom treats null or non-object options as empty defaults', () => {
    assert.equal(randColorFrom(0, null), randColorFrom(0))
    assert.equal(randColorFrom(0x12345678, null), randColorFrom(0x12345678))
})

test('drawU32, pinSeed, and randIntFrom format Symbol and null-prototype inputs in RangeError, and colorComponentDraw validates string name', () => {
    const nullProto = Object.create(null)
    const unformattable = Object.create(null)
    Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })

    for (const [bad, pattern] of [
        [Symbol('s'), /Symbol\(s\)/],
        [nullProto, /\[object Object\]/],
        [unformattable, /\[unformattable\]/],
    ]) {
        assert.throws(() => drawU32(bad, 'k'), (err) => err instanceof RangeError && pattern.test(err.message))
        assert.throws(() => pinSeed(bad), (err) => err instanceof RangeError && pattern.test(err.message))
        assert.throws(() => randIntFrom(0, bad, 1), (err) => err instanceof RangeError && pattern.test(err.message))
        assert.throws(() => randIntFrom(0, 0, bad), (err) => err instanceof RangeError && pattern.test(err.message))
    }

    for (const badName of [Symbol('h'), nullProto, 42, null, undefined]) {
        assert.throws(() => colorComponentDraw(0, badName), (err) => err instanceof TypeError && /string/i.test(err.message))
    }
})

test('GAP-633: fnv1a32 requires a string and chanceFrom formats Symbol/null-prototype what labels in RangeError', () => {
    const nullProto = Object.create(null)
    for (const badText of [null, undefined, 123, Symbol('x'), nullProto]) {
        assert.throws(() => fnv1a32(badText), (err) => err instanceof TypeError && /string/i.test(err.message))
    }
    for (const [badWhat, pattern] of [[Symbol('p'), /Symbol\(p\)/], [nullProto, /\[object Object\]/]]) {
        assert.throws(
            () => chanceFrom(0, NaN, badWhat),
            (err) => err instanceof RangeError && pattern.test(err.message)
        )
        assert.throws(
            () => chanceFrom(0, 2, badWhat),
            (err) => err instanceof RangeError && pattern.test(err.message)
        )
    }
})

test('draws helpers handle Symbol and null-prototype inputs and reject array randColorFrom options', () => {
    assert.throws(() => fnv1a32(Symbol('key')), TypeError)
    assert.throws(() => fnv1a32(Object.create(null)), TypeError)

    assert.equal(joinKey('a', Symbol('b'), Object.create(null)), 'a/Symbol(b)/[object Object]')
    assert.equal(pathSegment.named(Symbol('x')), 'k:Symbol(x)')
    assert.equal(pathSegment.arg(Object.create(null)), 'a[object Object]')
    assert.equal(pathSegment.component(Symbol('c')), 'cSymbol(c)')
    assert.equal(pathSegment.operand(Symbol('o')), 'oSymbol(o)')

    const arrOpts = Object.assign([], { h: 0.1, s: 0.2, v: 0.3 })
    assert.equal(randColorFrom(42, arrOpts), randColorFrom(42, {}))
})
