import { camera, project, sample } from './gaussian-oracle.mjs'
import { check } from './gaussian-handles.mjs'

export const byteLimit = 128 * 1024 * 1024
// Bound the repeat workload independently of texture storage. Longer fragment
// loops caused Metal command buffer failure and WebGL context loss on M4.
export const liveLimit = 65536

const VALID_OCCUPANCIES = new Set(['full', 'dead17', 'live16'])
const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
function formatLabel(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

function assertOccupancy(spec, fnName) {
    if (!isRecord(spec)) {
        throw new TypeError(`${fnName} requires a plain spec object`)
    }
    const occupancy = ownProp(spec, 'occupancy')
    if (!VALID_OCCUPANCIES.has(occupancy)) {
        throw new TypeError(`${fnName} invalid occupancy: ${formatLabel(occupancy)}`)
    }
    return occupancy
}

export function activeCount(spec) {
    const occupancy = assertOccupancy(spec, 'activeCount')
    const count = ownProp(spec, 'count')
    if (!Number.isSafeInteger(count) || count < 0) {
        throw new RangeError(`activeCount count must be a non-negative safe integer (got ${formatLabel(count)})`)
    }
    if (occupancy === 'dead17') return count - Math.floor(count / 17)
    if (occupancy === 'live16') return Math.ceil(count / 16)
    return count
}
export const raster = { width: 17, height: 17, projection: 'orthographic' }
export const resized = { ...raster, width: 23, height: 19 }
const rear = { ...camera, pos: [0, 0, -8], target: [0, 0, 0] }
export const cameras = [camera, rear, { ...camera, up: [1, 0, 0] }, { ...rear, up: [1, 0, 0] }]

export function workloads() {
    const cases = []
    for (const source of ['ply', 'animated']) {
        const base = { source, count: 16384, occupancy: 'full', sigma: 0.08, grid: 7, cameras: 1, objects: 1 }
        for (const occupancy of ['full', 'dead17', 'live16']) {
            for (const count of [16384, 65536, 262144, 1048576]) {
                cases.push({ ...base, occupancy, count, axis: 'occupancy', value: count })
            }
        }
        for (const sigma of [0.16, 0.32]) cases.push({ ...base, sigma, axis: 'area', value: sigma })
        for (const grid of [3, 1]) cases.push({ ...base, grid, axis: 'overlap', value: grid ** 2 })
        for (const n of [2, 4]) {
            cases.push({ ...base, cameras: n, axis: 'cameras', value: n })
            cases.push({ ...base, objects: n, axis: 'split', value: n })
        }
    }
    return cases
}

export function active(spec, slot) {
    const occupancy = assertOccupancy(spec, 'active')
    if (!Number.isSafeInteger(slot) || slot < 0) {
        throw new RangeError(`active slot must be a non-negative safe integer (got ${formatLabel(slot)})`)
    }
    if (occupancy === 'dead17') return slot % 17 !== 16
    if (occupancy === 'live16') return slot % 16 === 0
    return true
}

// Repeat a finite set of footprints. Keep the actual GPU storage, sort and
// source-over contributions for every slot, including ties across objects.
export function templates(spec) {
    if (!isRecord(spec)) {
        throw new TypeError('templates requires a plain spec object')
    }
    const grid = ownProp(spec, 'grid')
    const sigma = ownProp(spec, 'sigma')
    if (!Number.isSafeInteger(grid) || grid < 1) {
        throw new RangeError(`templates grid must be a positive safe integer (got ${formatLabel(grid)})`)
    }
    if (!Number.isSafeInteger(grid * grid * 5)) {
        throw new RangeError(`templates grid overflows safe template count (got ${formatLabel(grid)})`)
    }
    if (typeof sigma !== 'number' || !Number.isFinite(sigma) || sigma <= 0) {
        throw new RangeError(`templates sigma must be a positive finite number (got ${formatLabel(sigma)})`)
    }
    return Array.from({ length: grid * grid * 5 }, (_, i) => {
        const coord = n => (n % grid - (grid - 1) / 2) * 0.375
        const depth = Math.floor(i / (grid * grid))
        return {
            center: [coord(i), coord(Math.floor(i / grid)), -2 - depth * 0.5],
            color: [Number(depth % 2 === 0), Number(depth === 2), Number(depth % 2 === 1), 0.5],
            scale: [sigma, sigma, sigma], rotation: [0, 0, 0, 1],
        }
    })
}

export function reference(spec, backend, view, dx, size = raster) {
    assertOccupancy(spec, 'reference')
    const count = ownProp(spec, 'count')
    if (!Number.isSafeInteger(count) || count < 1) {
        throw new RangeError(`reference count must be a positive safe integer (got ${formatLabel(count)})`)
    }
    if (typeof dx !== 'number' || !Number.isFinite(dx)) {
        throw new RangeError(`reference dx must be a finite number (got ${formatLabel(dx)})`)
    }
    if (!isRecord(size)) {
        throw new TypeError('reference requires a plain size object')
    }
    const sizeWidth = ownProp(size, 'width')
    const sizeHeight = ownProp(size, 'height')
    if (!Number.isSafeInteger(sizeWidth) || sizeWidth < 1 || !Number.isSafeInteger(sizeHeight) || sizeHeight < 1) {
        throw new RangeError(`reference size dimensions must be positive safe integers (got ${formatLabel(sizeWidth)}x${formatLabel(sizeHeight)})`)
    }
    const pixelCount = sizeWidth * sizeHeight * 4
    if (!Number.isSafeInteger(pixelCount)) {
        throw new RangeError('reference size overflows safe pixel buffer length')
    }
    const projection = ownProp(size, 'projection')
    const shapes = templates(spec).map(({ center: [x, y, z], ...rest }) => {
        const point = project({ ...rest, center: [x + dx, y, z] }, { backend, view, size, projection })
        check(point, 'unexpected cull')
        const coverage = []
        for (let row = 0; row < sizeHeight; row++) {
            for (let column = 0; column < sizeWidth; column++) {
                const rgba = sample([point], column, row, size)
                if (rgba[3]) coverage.push({ index: 4 * ((sizeHeight - row - 1) * sizeWidth + column), rgba })
            }
        }
        return { distance: point.distance, coverage }
    })
    const distance = new Float32Array(count)
    const slots = new Uint32Array(count)
    let live = 0
    for (let i = 0; i < count; i++) {
        slots[i] = i
        if (active(spec, i)) {
            distance[i] = shapes[i % shapes.length].distance
            live++
        }
    }
    // The input assigns increasing object and birth IDs in physical slot order.
    slots.sort((a, b) => distance[b] - distance[a] || a - b)
    const pixels = new Float64Array(pixelCount)
    for (let i = 0; i < live; i++) {
        for (const { index, rgba } of shapes[slots[i] % shapes.length].coverage) {
            for (let c = 0; c < 4; c++) pixels[index + c] = rgba[c] + (1 - rgba[3]) * pixels[index + c]
        }
    }
    check(pixels.some(x => x > 0), 'empty reference')
    return { distance, slots, pixels, live }
}

function isNumericBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array) &&
        !value.buffer?.detached
    )
}

export function permutation(spec, expected, order, ids) {
    if (!isRecord(spec)) {
        throw new TypeError('permutation requires a plain spec object')
    }
    const count = ownProp(spec, 'count')
    const objects = ownProp(spec, 'objects')
    if (!Number.isSafeInteger(count) || count < 1) {
        throw new RangeError(`permutation count must be a positive safe integer (got ${formatLabel(count)})`)
    }
    const width = Math.sqrt(count)
    if (!Number.isSafeInteger(width) || width * width !== count) {
        throw new RangeError(`permutation count must be a perfect square (got ${count})`)
    }
    if (!Number.isSafeInteger(objects) || objects < 1 || count % objects !== 0) {
        throw new RangeError(`permutation objects must evenly divide count (got ${formatLabel(objects)})`)
    }
    const slots = ownProp(expected, 'slots')
    const distance = ownProp(expected, 'distance')
    if (!isNumericBuffer(slots) || !isNumericBuffer(distance)) {
        throw new TypeError('permutation requires expected with slots and distance')
    }
    if (!isNumericBuffer(order) || !isNumericBuffer(ids)) {
        throw new TypeError('permutation order and ids must be arrays or typed arrays')
    }
    const expectedBufLen = count * 4
    if (!Number.isSafeInteger(expectedBufLen)) {
        throw new RangeError(`permutation count overflows safe buffer length (got ${count})`)
    }
    if (slots.length < count || distance.length < count) {
        throw new RangeError('permutation expected slots and distance must cover count entries')
    }
    const perObject = count / objects
    check(order.length === expectedBufLen && ids.length === order.length, 'truncated order or IDs')
    const slotsIsArray = Array.isArray(slots)
    const distanceIsArray = Array.isArray(distance)
    const orderIsArray = Array.isArray(order)
    const idsIsArray = Array.isArray(ids)
    for (let rank = 0; rank < count; rank++) {
        if (slotsIsArray && !Object.prototype.hasOwnProperty.call(slots, rank)) {
            throw new RangeError(`permutation slots contains sparse hole at rank ${rank}`)
        }
        const slot = slots[rank]
        if (!Number.isSafeInteger(slot) || slot < 0 || slot >= count) {
            throw new RangeError(`permutation slot out of range at rank ${rank}: ${formatLabel(slot)}`)
        }
        if (distanceIsArray && !Object.prototype.hasOwnProperty.call(distance, slot)) {
            throw new RangeError(`permutation distance contains sparse hole at slot ${slot}`)
        }
        const i = rank * 4, j = slot * 4
        if ((orderIsArray && (!Object.prototype.hasOwnProperty.call(order, i) || !Object.prototype.hasOwnProperty.call(order, i + 1) || !Object.prototype.hasOwnProperty.call(order, i + 2) || !Object.prototype.hasOwnProperty.call(order, i + 3))) ||
            (idsIsArray && (!Object.prototype.hasOwnProperty.call(ids, j) || !Object.prototype.hasOwnProperty.call(ids, j + 1) || !Object.prototype.hasOwnProperty.call(ids, j + 2) || !Object.prototype.hasOwnProperty.call(ids, j + 3)))) {
            throw new RangeError(`permutation order or ids contains sparse hole at rank ${rank}`)
        }
        if (order[i] !== slot % width || order[i + 1] !== Math.floor(slot / width) ||
            order[i + 2] !== distance[slot] || order[i + 3] !== count ||
            ids[j] !== 0 || ids[j + 1] !== Math.floor(slot / perObject) + 1 ||
            ids[j + 2] !== 0 || ids[j + 3] !== slot % perObject) {
            throw new Error('permutation mismatch at rank ' + rank + ', expected slot ' + slot)
        }
    }
}

export function pixelError(actual, expected) {
    if (!isNumericBuffer(actual) || !isNumericBuffer(expected)) {
        throw new TypeError('pixelError requires array or typed array pixel buffers')
    }
    if (actual.length === 0 || expected.length === 0) {
        throw new RangeError('pixelError requires non-empty pixel buffers')
    }
    check(actual.length === expected.length, 'truncated image')
    const actualIsArray = Array.isArray(actual)
    const expectedIsArray = Array.isArray(expected)
    let worst = 0
    for (let i = 0; i < actual.length; i++) {
        if ((actualIsArray && !Object.prototype.hasOwnProperty.call(actual, i)) ||
            (expectedIsArray && !Object.prototype.hasOwnProperty.call(expected, i)) ||
            typeof actual[i] !== 'number' || !Number.isFinite(actual[i]) ||
            typeof expected[i] !== 'number' || !Number.isFinite(expected[i])) {
            throw new RangeError(`pixel error: non-finite pixel value at index ${i}`)
        }
        const delta = Math.abs(actual[i] - expected[i])
        if (!Number.isFinite(delta)) {
            throw new RangeError(`pixel error: non-finite pixel delta at index ${i}`)
        }
        worst = Math.max(worst, delta)
    }
    check(worst <= 1e-5, 'pixel error ' + worst)
    return worst
}

// A later success cannot extend a range across an unverified point.
export function lastVerified(rows, accept) {
    if (!rows || typeof rows[Symbol.iterator] !== 'function' || typeof rows === 'string') {
        throw new TypeError('lastVerified requires an iterable rows list')
    }
    if (typeof accept !== 'function') {
        throw new TypeError('lastVerified requires an accept function')
    }
    if (Array.isArray(rows)) {
        for (let i = 0; i < rows.length; i++) {
            if (!Object.prototype.hasOwnProperty.call(rows, i)) {
                throw new TypeError('lastVerified rows array must not contain sparse holes')
            }
        }
    }
    let end = null
    for (const row of rows) {
        if (!accept(row)) break
        end = ownProp(row, 'value')
    }
    return end
}
