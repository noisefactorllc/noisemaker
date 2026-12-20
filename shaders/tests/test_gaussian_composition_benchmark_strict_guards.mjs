import test from 'node:test'
import assert from 'node:assert/strict'

import { runComposition } from './helpers/gaussian-composition.mjs'
import { measure } from './helpers/gaussian-benchmark.mjs'
import { workloads } from './helpers/gaussian-capacity.mjs'

test('gaussian-composition runComposition validates backend name, points, and views eagerly', async () => {
    await assert.rejects(() => runComposition('metal', [[]], [{}]), /backend|webgl2|webgpu/i)
    await assert.rejects(() => runComposition('webgl2', [], [{}]), /points|non-empty/i)
    await assert.rejects(() => runComposition('webgl2', [[]], []), /views|non-empty/i)
})

test('gaussian-composition runComposition formats null-proto/throwing backend safely and rejects malformed points/views entries', async () => {
    const nullProto = Object.create(null)
    const throwing = { toString() { throw new Error('boom') } }
    const validPoint = { center: [0, 0, -4] }
    const validView = { pos: [0, 0, 0] }

    await assert.rejects(
        () => runComposition(nullProto, [[validPoint]], [validView]),
        { name: 'TypeError', message: /runComposition backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => runComposition(throwing, [[validPoint]], [validView]),
        { name: 'TypeError', message: /runComposition backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => runComposition(Symbol('metal'), [[validPoint]], [validView]),
        { name: 'TypeError', message: /runComposition backend must be webgl2 or webgpu \(got Symbol\(metal\)\)/ },
    )

    // Non-array, empty, sparse, or non-plain point groups and missing/malformed centers
    await assert.rejects(
        () => runComposition('webgl2', [{}], [validView]),
        { name: 'TypeError', message: /points\[0\].*non-empty array/i },
    )
    await assert.rejects(
        () => runComposition('webgl2', [[]], [validView]),
        { name: 'RangeError', message: /points\[0\].*non-empty array/i },
    )
    const sparseGroup = new Array(2)
    sparseGroup[1] = validPoint
    await assert.rejects(
        () => runComposition('webgl2', [sparseGroup], [validView]),
        { name: 'RangeError', message: /points\[0\]\[0\].*sparse/i },
    )
    await assert.rejects(
        () => runComposition('webgl2', [[null]], [validView]),
        { name: 'TypeError', message: /points\[0\]\[0\].*plain object/i },
    )
    const inheritedCenterPoint = Object.create({ center: [0, 0, -2] })
    await assert.rejects(
        () => runComposition('webgl2', [[inheritedCenterPoint]], [validView]),
        { name: 'TypeError', message: /points\[0\]\[0\]\.center.*3 finite numbers/i },
    )
    const sparseCenter = new Array(3)
    sparseCenter[0] = 0
    sparseCenter[2] = -2
    await assert.rejects(
        () => runComposition('webgl2', [[{ center: sparseCenter }]], [validView]),
        { name: 'RangeError', message: /points\[0\]\[0\]\.center.*3 finite numbers/i },
    )

    // Non-plain views and missing/inherited/sparse/non-finite pos vectors
    await assert.rejects(
        () => runComposition('webgl2', [[validPoint]], [null]),
        { name: 'TypeError', message: /views\[0\].*plain object/i },
    )
    await assert.rejects(
        () => runComposition('webgl2', [[validPoint]], [[]]),
        { name: 'TypeError', message: /views\[0\].*plain object/i },
    )
    const inheritedPosView = Object.create({ pos: [0, 0, 0] })
    await assert.rejects(
        () => runComposition('webgl2', [[validPoint]], [inheritedPosView]),
        { name: 'TypeError', message: /views\[0\]\.pos.*3 finite numbers/i },
    )
    const sparsePos = new Array(3)
    sparsePos[0] = 0
    sparsePos[2] = 0
    await assert.rejects(
        () => runComposition('webgl2', [[validPoint]], [{ pos: sparsePos }]),
        { name: 'RangeError', message: /views\[0\]\.pos.*3 finite numbers/i },
    )
    await assert.rejects(
        () => runComposition('webgl2', [[validPoint]], [{ pos: [0, NaN, 0] }]),
        { name: 'RangeError', message: /views\[0\]\.pos.*3 finite numbers/i },
    )
    await assert.rejects(
        () => runComposition('webgl2', [[{ center: new BigInt64Array([0n, 0n, 0n]) }]], [validView]),
        { name: 'TypeError', message: /points\[0\]\[0\]\.center.*3 finite numbers/i },
    )
    const detachedPos = new Float32Array([0, 0, 0])
    structuredClone(detachedPos.buffer, { transfer: [detachedPos.buffer] })
    await assert.rejects(
        () => runComposition('webgl2', [[validPoint]], [{ pos: detachedPos }]),
        { name: 'TypeError', message: /views\[0\]\.pos.*detached/i },
    )
    await assert.rejects(
        () => runComposition('webgl2', [[validPoint], [validPoint], [validPoint]], [validView]),
        { name: 'RangeError', message: /runComposition supports at most 2 point groups/ },
    )
    await assert.rejects(
        () => runComposition('webgl2', [[validPoint, validPoint, validPoint]], [validView]),
        { name: 'RangeError', message: /runComposition points\[0\] supports at most 2 points/ },
    )
})

test('gaussian-benchmark measure validates workload spec and backend name eagerly', async () => {
    await assert.rejects(() => measure(null, 'webgl2'), /spec|plain object/i)
    await assert.rejects(() => measure({ count: 0, objects: 1, cameras: 1, grid: 1, sigma: 0.08, occupancy: 'full', source: 'ply' }, 'webgl2'), /count/i)
    await assert.rejects(() => measure({ count: 16, objects: 1, cameras: 1, grid: 1, sigma: 0.08, occupancy: 'full', source: 'bogus' }, 'webgl2'), /source/i)
    await assert.rejects(() => measure({ count: 16, objects: 1, cameras: 1, grid: 1, sigma: 0.08, occupancy: 'full', source: 'ply' }, 'metal'), /backend/i)
})

test('gaussian-benchmark measure formats null-proto/throwing values safely and enforces square texture geometry', async () => {
    const baseSpec = { count: 16, objects: 1, cameras: 1, grid: 1, sigma: 0.08, occupancy: 'full', source: 'ply' }
    const nullProto = Object.create(null)
    const throwing = { toString() { throw new Error('boom') } }

    await assert.rejects(
        () => measure({ ...baseSpec, count: nullProto }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.count must be a positive safe integer \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, objects: throwing }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.objects must evenly divide sqrt\(count\) \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, cameras: nullProto }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.cameras must be in \[1, 4\] \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, grid: throwing }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.grid must be a positive safe integer \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, sigma: nullProto }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.sigma must be a positive finite number \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, source: throwing }, 'webgl2'),
        { name: 'TypeError', message: /measure spec\.source must be ply or animated \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, occupancy: nullProto }, 'webgl2'),
        { name: 'TypeError', message: /measure spec\.occupancy must be full, dead17, or live16 \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => measure(baseSpec, throwing),
        { name: 'TypeError', message: /measure backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => measure(baseSpec, Symbol('metal')),
        { name: 'TypeError', message: /measure backend must be webgl2 or webgpu \(got Symbol\(metal\)\)/ },
    )

    // Non-square count or objects not dividing sqrt(count) would produce non-integer texture dimensions in load()
    await assert.rejects(
        () => measure({ ...baseSpec, count: 10, objects: 2 }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.count must be a positive perfect square \(got 10\)/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, count: 16, objects: 8 }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.objects must evenly divide sqrt\(count\) \(got 8\)/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, count: 94906265 ** 2, objects: 1 }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.count byte estimate overflows safe integer bounds/ },
    )
    await assert.rejects(
        () => measure({ ...baseSpec, grid: 2 ** 27 }, 'webgl2'),
        { name: 'RangeError', message: /measure spec\.grid must be a positive safe integer/ },
    )

    // Every real workload from gaussian-capacity.mjs passes all spec checks and reaches backend validation
    for (const spec of workloads()) {
        await assert.rejects(
            () => measure(spec, 'metal'),
            { name: 'TypeError', message: /measure backend must be webgl2 or webgpu \(got metal\)/ },
        )
    }
})
