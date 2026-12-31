// Independent scalar oracle for the seeded Ashima/Gustavson simplex signal.
// Round through a float32 cell, use BigInt for the unsigned seed mix and
// construct each tetrahedron corner directly from the coordinate comparisons.
function hash(n) {
    const u = x => BigInt.asUintN(32, x)
    const state = u(n * 747796405n + 2891336453n)
    const x = u(((state >> ((state >> 28n) + 4n)) ^ state) * 277803737n)
    return x ^ (x >> 22n)
}

export function referenceHash(n) {
    return Number(hash(BigInt(n)))
}

export function referenceNoise(x, y, z, seed) {
    if (typeof x !== 'number' || !Number.isFinite(x) ||
        typeof y !== 'number' || !Number.isFinite(y) ||
        typeof z !== 'number' || !Number.isFinite(z)) {
        throw new RangeError('referenceNoise requires finite numeric coordinates')
    }
    if (typeof seed !== 'number') {
        throw new TypeError('referenceNoise requires a numeric uint32 seed')
    }
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
        throw new RangeError('referenceNoise seed must be an integer in [0, 4294967295]')
    }
    const scratch = new Float32Array(1)
    const cast = n => { scratch[0] = n; return scratch[0] }
    const sum = (a, b) => cast(a + b)
    const product = (a, b) => cast(a * b)
    const dot = (u, v) => u.map((s, i) => product(s, v[i])).reduce(sum)
    const skew = (v, k) => v.map(s => product(s, cast(1 / k))).reduce(sum)
    const v = [x, y, z].map(cast)
    if (!v.every(Number.isFinite)) {
        throw new RangeError('referenceNoise coordinates overflow float32 lattice range')
    }
    const lattice = v.map(s => Math.floor(sum(s, skew(v, 3))))
    if (!lattice.every(Number.isFinite)) {
        throw new RangeError('referenceNoise coordinates overflow float32 lattice range')
    }
    const p = v.map((s, i) => sum(sum(s, -lattice[i]), skew(lattice, 6)))
    const [a, b, c] = p
    // The path from the first to the last corner takes one axis after the other.
    // No axis leads when all three coordinates are equal. It starts at x then.
    const level = a === b && b === c
    const corners = [
        [0, 0, 0],
        level ? [1, 0, 0] : [a >= b && a > c, b >= c && b > a, c >= a && c > b].map(Number),
        level ? [1, 1, 0] : [a >= b || a > c, b >= c || b > a, c >= a || c > b].map(Number),
        [1, 1, 1]
    ]
    const axis = lattice.map((n, j) => BigInt(n) + hash(BigInt(seed) ^ hash(BigInt(j))))
    const values = corners.map((delta, index) => {
        const q = p.map((s, i) => index === 3 ? sum(s, -0.5) : sum(sum(s, -delta[i]), cast(index / 6)))
        const m = Math.max(0, sum(cast(0.6), -dot(q, q)))
        const id = Number(axis.reduceRight((h, n, j) => {
            const value = n + BigInt(delta[j]) + h
            return ((34n * value + 1n) * value % 289n + 289n) % 289n
        }, 0n))
        const ramp = bin => sum(product(cast(2 / 7), bin), sum(cast(1 / 14), -1))
        const u = ramp(Math.floor((id % 49) / 7))
        const w = ramp(id % 7)
        const height = sum(sum(1, -Math.abs(u)), -Math.abs(w))
        const fold = f => height > 0 ? f : sum(f, f >= 0 ? -1 : 1)
        const g = [fold(u), fold(w), height]
        const factor = sum(cast(1.79284291400159), -product(cast(0.85373472095314), dot(g, g)))
        const weight = product(m, m)
        return product(product(weight, weight), dot(q, g.map(value => product(value, factor))))
    })
    return Math.max(-1, Math.min(1, product(42, values.reduce(sum))))
}

// [x, y, z, seed, scalar, signed-to-unorm8 pin]
export const SIGNAL_GOLDENS = [
    [0, 0, 0, 0, 0, 128],
    [0, 0, 0, 17, 0, 128],
    [0, 0, 0, 4294967294, 0, 128],
    [0, 0, 0, 4294967295, 0, 128],
    [1, 1, 1, 0, 0, 128],
    [1, 1, 1, 17, 0, 128],
    [1, 1, 1, 4294967294, 0, 128],
    [1, 1, 1, 4294967295, 0, 128],
    [-1, -1, -1, 0, 0, 128],
    [-1, -1, -1, 17, 0, 128],
    [-1, -1, -1, 4294967294, 0, 128],
    [-1, -1, -1, 4294967295, 0, 128],
    [0.5, -1.5, 2.5, 0, 0, 128],
    [0.5, -1.5, 2.5, 17, 0, 128],
    [0.5, -1.5, 2.5, 4294967294, 0, 128],
    [0.5, -1.5, 2.5, 4294967295, 0, 128],
    [-0.125, 0.75, -3.25, 0, -0.49887222051620483, 64],
    [-0.125, 0.75, -3.25, 17, 0.4871889650821686, 190],
    [-0.125, 0.75, -3.25, 4294967294, 0.34282544255256653, 171],
    [-0.125, 0.75, -3.25, 4294967295, -0.49887222051620483, 64],
    [0.125, 0.25, 0.5, 0, -0.2564176321029663, 95],
    [0.125, 0.25, 0.5, 17, -0.3459365665912628, 83],
    [0.125, 0.25, 0.5, 4294967294, 0.07538719475269318, 137],
    [0.125, 0.25, 0.5, 4294967295, -0.0014604669995605946, 127],
    [65536.25, -65535.75, 0.125, 0, 0.5385916829109192, 196],
    [65536.25, -65535.75, 0.125, 17, -0.5105128884315491, 62],
    [65536.25, -65535.75, 0.125, 4294967294, -0.27028635144233704, 93],
    [65536.25, -65535.75, 0.125, 4294967295, -0.04242616519331932, 122],
    [0.75, 1.5, 2.25, 0, 0.1689511239528656, 149],
    [0.75, 1.5, 2.25, 17, -0.002202290343120694, 127],
    [0.75, 1.5, 2.25, 4294967294, -0.5580169558525085, 56],
    [0.75, 1.5, 2.25, 4294967295, 0.12519647181034088, 143],
    [0.16666666666666666, 0.16666666666666666, 0.16666666666666666, 0, 0.22017492353916168, 156],
    [0.16666666666666666, 0.16666666666666666, 0.16666666666666666, 17, -0.5598677396774292, 56],
    [0.16666666666666666, 0.16666666666666666, 0.16666666666666666, 4294967294, -0.6940844058990479, 39],
    [0.16666666666666666, 0.16666666666666666, 0.16666666666666666, 4294967295, -0.4756215214729309, 67],
    [-289.5, 577, 0.125, 0, 0.25693479180336, 160],
    [-289.5, 577, 0.125, 17, 0.11387947201728821, 142],
    [-289.5, 577, 0.125, 4294967294, 0.4258715808391571, 182],
    [-289.5, 577, 0.125, 4294967295, 0.09809031337499619, 140],
    [-16777316, 16777316, 0.25, 0, -0.3582175672054291, 82],
    [16777316, -16777316, 0.125, 0, 0.2634309232234955, 161],
    [4294967296, -4294967296, 0.25, 4294967295, 0.6573415398597717, 211]
]
