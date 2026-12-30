// The lattice uses the unsigned hash from shared/hash and the +1 permutation.
// Only lattice indices depend on the seed. The simplex distances stay local.
function hash(u) {
    const state = (Math.imul(u, 747796405) + 2891336453) >>> 0
    const word = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737)
    return ((word >>> 22) ^ word) >>> 0
}

function map3(v, fn) {
    return [fn(v[0], 0), fn(v[1], 1), fn(v[2], 2)]
}

export function latticeOffset(seed = 0) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Expected a uint32 noise seed')
    const offset = axis => hash(seed ^ hash(axis)) % 289
    return [offset(0), offset(1), offset(2)]
}

const wrap = x => ((x % 289) + 289) % 289

function coordinate(vector, axis) {
    const value = Object.hasOwn(vector, axis) ? vector[axis] : undefined
    if (!Number.isSafeInteger(value)) throw new TypeError('Expected integer lattice coordinates')
    return value
}

export function cornerHash(base, delta) {
    let h = 0
    for (let axis = 2; axis >= 0; axis--) {
        const a = (h + coordinate(base, axis) + coordinate(delta, axis)) % 289
        h = ((34 * a + 1) * a) % 289
    }
    return h
}

const f = Math.fround
const mul = (a, b) => f(a * b)
const dot = (a, b) => f(f(mul(a[0], b[0]) + mul(a[1], b[1])) + mul(a[2], b[2]))
const third = f(1 / 3)
const sixth = f(1 / 6)
const step = f(2 / 7)
const start = f(f(1 / 14) - 1)

// Ashima/Gustavson simplex gradients on an octahedron, rounded at each
// arithmetic operation to match the scalar shader implementations.
function contribution(hash, point) {
    const j = hash % 49
    let x = f(mul(Math.floor(j / 7), step) + start)
    let y = f(mul(j % 7, step) + start)
    const z = f(f(1 - Math.abs(x)) - Math.abs(y))
    if (z <= 0) {
        x = f(x - (x < 0 ? -1 : 1))
        y = f(y - (y < 0 ? -1 : 1))
    }
    const g = [x, y, z]
    const norm = f(f(1.79284291400159) - mul(f(0.85373472095314), dot(g, g)))
    const m = Math.max(0, f(f(0.6) - dot(point, point)))
    const square = mul(m, m)
    return mul(mul(square, square), dot(map3(g, v => mul(norm, v)), point))
}

export function snoise(x, y, z, seed) {
    const v = [f(x), f(y), f(z)]
    const skew = dot(v, [third, third, third])
    const cell = map3(v, c => Math.floor(f(c + skew)))
    if (!Number.isFinite(cell[0]) || !Number.isFinite(cell[1]) || !Number.isFinite(cell[2])) throw new RangeError('Non-finite simplex cell')
    const unskew = dot(cell, [sixth, sixth, sixth])
    const p = map3(v, (c, i) => f(f(c - cell[i]) + unskew))
    const rank = map3(p, (v, i) => Number(v >= p[(i + 1) % 3]))
    // Three equal coordinates pass every comparison. Drop the last one, so that
    // the middle corners stay between the first and the last corner of the cell.
    if (rank[0] && rank[1] && rank[2]) rank[2] = 0
    const first = map3(rank, (g, i) => Math.min(g, 1 - rank[(i + 2) % 3]))
    const second = map3(rank, (g, i) => Math.max(g, 1 - rank[(i + 2) % 3]))
    const offsets = latticeOffset(seed)
    const base = map3(cell, (v, i) => wrap(wrap(v) + offsets[i]))
    const corner = (d, shift) => contribution(cornerHash(base, d), map3(p, (c, i) => f(f(c - d[i]) + shift)))
    const a = contribution(cornerHash(base, [0, 0, 0]), p)
    const b = corner(first, sixth)
    const c = corner(second, third)
    const d = contribution(cornerHash(base, [1, 1, 1]), map3(p, v => f(v - 0.5)))
    return Math.min(1, Math.max(-1, mul(42, f(f(f(a + b) + c) + d))))
}
