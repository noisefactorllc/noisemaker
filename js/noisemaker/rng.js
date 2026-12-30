let _callCount = 0
const TAU = Math.PI * 2

function assertSeedValue(seed) {
    if (typeof seed !== 'number') {
        throw new TypeError('Random seed must be a number')
    }
    if (!Number.isFinite(seed)) {
        throw new RangeError('Random seed must be a finite number')
    }
    return seed >>> 0
}

function assertFiniteRange(fnName, min, max) {
    if (typeof min !== 'number' || !Number.isFinite(min) || typeof max !== 'number' || !Number.isFinite(max)) {
        throw new RangeError(`${fnName} bounds must be finite numbers`)
    }
}

function normalizeCount(shape) {
    if (shape === undefined || shape === null) {
        return 1
    }

    if (Array.isArray(shape)) {
        const dimensions = shape.length
        if (dimensions === 0) {
            return 1
        }
        let total = 1
        for (let i = 0; i < dimensions; i++) {
            const dim = Object.hasOwn(shape, i) ? shape[i] : undefined
            if (typeof dim !== 'number') {
                throw new TypeError('RNG shape dimension must be a number')
            }
            const value = Math.trunc(dim)
            if (!Number.isFinite(value) || value <= 0) {
                return 0
            }
            total *= value
            if (!Number.isSafeInteger(total)) {
                throw new RangeError(`RNG shape product exceeds safe integer limit: ${total}`)
            }
        }
        return total
    }

    if (typeof shape !== 'number') {
        throw new TypeError('RNG count must be a number')
    }
    const value = Math.trunc(shape)
    if (!Number.isFinite(value) || value <= 0) {
        return 0
    }
    if (!Number.isSafeInteger(value)) {
        throw new RangeError(`RNG count exceeds safe integer limit: ${value}`)
    }
    return value
}

function buildArray(count) {
    return count > 0 ? new Float32Array(count) : new Float32Array(0)
}

export function uniform(count, min = 0, max = 1) {
    assertFiniteRange('uniform', min, max)
    if (count === undefined || count === null) {
        const t = random()
        const span = max - min
        if (Number.isFinite(span) || !Number.isFinite(min) || !Number.isFinite(max)) {
            return min + span * t
        }
        const halfSpan = max / 2 - min / 2
        return min + halfSpan * t + halfSpan * t
    }

    const total = normalizeCount(count)
    const out = buildArray(total)
    const span = max - min
    if (Number.isFinite(span) || !Number.isFinite(min) || !Number.isFinite(max)) {
        for (let i = 0; i < total; i++) {
            out[i] = Math.fround(min + span * random())
        }
        return out
    }
    const halfSpan = max / 2 - min / 2
    for (let i = 0; i < total; i++) {
        const t = random()
        out[i] = Math.fround(min + halfSpan * t + halfSpan * t)
    }
    return out
}

export function normal(count, mean = 0, stddev = 1) {
    if (typeof mean !== 'number' || !Number.isFinite(mean)) {
        throw new RangeError('normal mean must be a finite number')
    }
    if (typeof stddev !== 'number' || !Number.isFinite(stddev) || stddev < 0) {
        throw new RangeError('normal stddev must be a non-negative finite number')
    }
    if (count === undefined || count === null) {
        let u1 = 0
        do {
            u1 = random()
        } while (u1 <= 0)
        const u2 = random()
        const mag = Math.sqrt(-2 * Math.log(u1))
        const z0 = mag * Math.cos(TAU * u2)
        return Math.fround(mean + stddev * z0)
    }

    const total = normalizeCount(count)
    const out = buildArray(total)
    let index = 0
    while (index < total) {
        let u1 = 0
        do {
            u1 = random()
        } while (u1 <= 0)
        const u2 = random()
        const mag = Math.sqrt(-2 * Math.log(u1))
        const z0 = mag * Math.cos(TAU * u2)
        out[index] = Math.fround(mean + stddev * z0)
        index += 1
        if (index < total) {
            const z1 = mag * Math.sin(TAU * u2)
            out[index] = Math.fround(mean + stddev * z1)
            index += 1
        }
    }
    return out
}

export class Random {
    /**
     * Creates a seeded instance of the Random class
     * @constructor Random
     * @param {number} seed - The seed
     */
    constructor(seed) {
        if (seed === undefined || seed === null) { seed = Date.now() }
        this.state = assertSeedValue(seed)
    }

    /**
     * Core mulberry32 random implementation returning [0,1).
     * Advances internal state each call.
     * @returns {number}
     */
    random() {
        _callCount++
        let t = (this.state + 0x6D2B79F5) >>> 0
        t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0
        t ^= (t + Math.imul(t ^ (t >>> 7), t | 61)) >>> 0
        this.state = t >>> 0
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }

    /**
     * Returns a random float in the specified range. If unspecified, between 0 and 1
     * @param {number} min - The min value - defaults to 0
     * @param {number} max - The max value - defaults to 1
     * @returns {number}
     */
    float(min = 0, max = 1) {
        assertFiniteRange('Random.float', min, max)
        const t = this.random()
        const span = max - min
        if (Number.isFinite(span) || !Number.isFinite(min) || !Number.isFinite(max)) {
            return t * span + min
        }
        const halfSpan = max / 2 - min / 2
        return min + t * halfSpan + t * halfSpan
    }

    /**
     * Returns a random integer in the specified range (inclusive)
     * @param {number} min - The min value
     * @param {number} max - The max value
     * @returns {number}
     */
    randomInt(min, max) {
        assertFiniteRange('Random.randomInt', min, max)
        if (max < min) {
            [min, max] = [max, min]
        }
        const t = this.random()
        const span = max - min + 1
        if (Number.isFinite(span) || !Number.isFinite(min) || !Number.isFinite(max)) {
            return Math.floor(t * span) + min
        }
        const halfSpan = max / 2 - min / 2
        const value = Math.floor(min + t * halfSpan + t * halfSpan)
        return value > max ? max : value
    }

    /**
     * Returns a random item from an array
     * @param {Array} arr - The array
     * @returns item
     */
    choice(arr) {
        const length = arr?.length
        if (!Number.isSafeInteger(length) || length <= 0) {
            return undefined
        }
        const index = this.randomInt(0, length - 1)
        return Object.hasOwn(arr, index) ? arr[index] : undefined
    }

    floatFixed(min = 0, max = 1) {
        return parseFloat(this.float(min, max).toFixed(2))
    }

    int(min, max) {
        return Math.floor(this.float(min, max))
    }

    item(arr) {
        return this.choice(arr)
    }

    /**
     * Returns a random value from an object
     * @param {object} obj - The object
     * @returns value
     */
    object(obj) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            return undefined
        }
        const keys = Object.keys(obj)
        if (keys.length === 0) {
            return undefined
        }
        const index = Math.floor(this.random() * keys.length)
        return obj[keys[index]]
    }

    /**
     * Returns a random color in hexadecimal format
     * @returns {string}
     */
    hexColor() {
        const chars = 'abcdef0123456789'.split('')
        let color = '#'
        for (let i = 0; i < 6; i++) {
            color += this.item(chars)
        }
        return color
    }

    /**
     * Returns a random emoji string
     * @returns {string}
     */
    emoji() {
        const emojiRange = [
            [0x1F600, 0x1F64F], // Emoticons
            [0x1F300, 0x1F5FF], // Miscellaneous Symbols and Pictographs
            [0x1F680, 0x1F6FF], // Transport and Map Symbols
            [0x1F700, 0x1F77F], // Alchemical Symbols
            [0x1F780, 0x1F7FF], // Geometric Shapes Extended
            [0x1F800, 0x1F8FF], // Supplemental Arrows-C
            [0x1F900, 0x1F9FF], // Supplemental Symbols and Pictographs
            [0x1FA00, 0x1FA6F]  // Chess Symbols
        ]

        const [rangeStart, rangeEnd] = this.item(emojiRange)
        const randomCodePoint = Math.floor(this.random() * (rangeEnd - rangeStart + 1)) + rangeStart
        return String.fromCodePoint(randomCodePoint)
    }

    /**
     * Returns a custom ruleset for cellular automata
     * @returns {string}
     */
    ruleset() {
        const b = ['B']
        const s = ['S']

        for (let i = 0; i <= 8; i++) {
            if (this.random() > 0.75) b.push(i)
            if (this.random() > 0.75) s.push(i)
        }

        if (b.length === 1) b.push(3)
        if (s.length === 1) s.push(4)

        return `${b.join('')}${s.join('')}`
    }
}

let _baseSeed = 0x12345678
let _rng = new Random(_baseSeed)

export function setSeed(s) {
    _baseSeed = (s === undefined || s === null) ? 0 : assertSeedValue(s)
    _rng = new Random(_baseSeed)
}

export function getSeed() {
    return _rng.state >>> 0
}

export function getBaseSeed() {
    return _baseSeed >>> 0
}

export function random() {
    return _rng.random()
}

export function randomInt(min, max) {
    return _rng.randomInt(min, max)
}

export function choice(arr) {
    return _rng.choice(arr)
}

export { _rng as rng }

export function resetCallCount() {
    _callCount = 0
}

export function getCallCount() {
    return _callCount
}
