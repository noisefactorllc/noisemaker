import test from 'node:test'
import assert from 'node:assert/strict'

import { openProgram, captureViews } from './helpers/gaussian-host.mjs'
import { openBackend, read, populate, checkLive, runGaussianFixtures } from './helpers/gaussian-render.mjs'
import { checkDla } from './helpers/dla-lattice.mjs'

test('gaussian-host strict guards reject malformed files, backends, sizes, handles, cameras, and callbacks', async () => {
    await assert.rejects(() => openProgram(null, 'webgl2', { width: 16, height: 16 }), /files|iterable/i)
    await assert.rejects(() => openProgram([], 'metal', { width: 16, height: 16 }), /backend/i)
    await assert.rejects(() => openProgram([], 'webgl2', { width: 0, height: 16 }), /size|width/i)
    assert.throws(() => captureViews(null, {}, { width: 16, height: 16 }, () => {}), /handle|renderer|resource/i)
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, [], { width: 16, height: 16 }, () => {}),
        /cameras|plain object/i
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, {}, { width: 0, height: 16 }, () => {}),
        /size|width/i
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, {}, { width: 16, height: 16 }, null),
        /onFrame|function/i
    )
})

test('gaussian-host guards format null-proto/throwing backends safely and reject sparse files, array handles, bad cameras, and bad onError', async () => {
    const nullProto = Object.create(null)
    const throwing = { toString() { throw new Error('boom') } }

    await assert.rejects(
        () => openProgram([], nullProto, { width: 16, height: 16 }),
        { name: 'TypeError', message: /openProgram backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => openProgram([], throwing, { width: 16, height: 16 }),
        { name: 'TypeError', message: /openProgram backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => openProgram([], Symbol('metal'), { width: 16, height: 16 }),
        { name: 'TypeError', message: /openProgram backend must be webgl2 or webgpu \(got Symbol\(metal\)\)/ },
    )
    const sparseFiles = new Array(1)
    await assert.rejects(
        () => openProgram(sparseFiles, 'webgl2', { width: 16, height: 16 }),
        { name: 'RangeError', message: /openProgram files\[0\] must not be sparse/ },
    )
    await assert.rejects(
        () => openProgram([], 'webgl2', { width: 16, height: 16 }, 'not-a-fn'),
        { name: 'TypeError', message: /openProgram onError must be a function when provided/ },
    )

    assert.throws(
        () => captureViews({ renderer: [], resource: { budget: {} } }, {}, { width: 16, height: 16 }, () => {}),
        { name: 'TypeError', message: /captureViews requires a handle with renderer and resource\.budget/ },
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: Object.assign([], { budget: {} }) }, {}, { width: 16, height: 16 }, () => {}),
        { name: 'TypeError', message: /captureViews requires a handle with renderer and resource\.budget/ },
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: [] } }, {}, { width: 16, height: 16 }, () => {}),
        { name: 'TypeError', message: /captureViews requires a handle with renderer and resource\.budget/ },
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, { front: null }, { width: 16, height: 16 }, () => {}),
        { name: 'TypeError', message: /captureViews cameras\.front must be a plain object/ },
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, { front: [] }, { width: 16, height: 16 }, () => {}),
        { name: 'TypeError', message: /captureViews cameras\.front must be a plain object/ },
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, {}, { width: 16, height: 16 }, () => {}, 123),
        { name: 'TypeError', message: /captureViews onError must be a function when provided/ },
    )

    // Prototype getter resource.budget (matching PointResource) stays accepted
    class FakeResource {
        get budget() { return {} }
    }
    const handle = captureViews({ renderer: {}, resource: new FakeResource() }, {}, { width: 16, height: 16 }, () => {})
    handle.poll()
    handle.close()

    await assert.rejects(
        () => openProgram([], 'webgl2', { width: 2 ** 30, height: 2 ** 30 }),
        { name: 'RangeError', message: /openProgram size must have positive safe-integer width and height/ },
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, {}, { width: 2 ** 30, height: 2 ** 30 }, () => {}),
        { name: 'RangeError', message: /captureViews size must have positive safe-integer width and height/ },
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, { front: {} }, { width: 16, height: 16 }, () => {}),
        { name: 'TypeError', message: /captureViews requires renderer\.addSink when cameras are provided/ },
    )
})

test('gaussian-render strict guards reject unknown backends, invalid errors, missing textures, and under-sized slots', async () => {
    await assert.rejects(() => openBackend('metal', []), /backend|webgl2|webgpu/i)
    await assert.rejects(() => openBackend('webgl2', null), /errors|array/i)
    await assert.rejects(() => read(null, {}, 'tex0'), /backend/i)
    await assert.rejects(() => read({ textures: new Map() }, {}, 'missing'), /texture|missing/i)
    await assert.rejects(() => populate({}, {}, 'bad', [0]), /points|array/i)
    await assert.rejects(() => populate({}, {}, [{}, {}], [0]), /slots/i)
    await assert.rejects(() => runGaussianFixtures('metal', [{}]), /backend/i)
    await assert.rejects(() => runGaussianFixtures('webgl2', []), /fixtures|non-empty/i)
})

test('gaussian-render guards format null-proto/throwing backends safely and reject array backends/budgets, malformed tuples, and sparse/non-plain fixtures', async () => {
    const nullProto = Object.create(null)
    const throwing = { toString() { throw new Error('boom') } }
    const basePoint = {
        center: [0, 0, -2],
        scale: [0.04, 0.02, 0.01],
        rotation: [0, 0, 0, 1],
        color: [1, 0, 0, 0.5],
        id: [0, 1, 0, 2],
    }

    await assert.rejects(
        () => openBackend(nullProto, []),
        { name: 'TypeError', message: /openBackend backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => openBackend(throwing, []),
        { name: 'TypeError', message: /openBackend backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => openBackend(Symbol('metal'), []),
        { name: 'TypeError', message: /openBackend backend must be webgl2 or webgpu \(got Symbol\(metal\)\)/ },
    )
    await assert.rejects(
        () => runGaussianFixtures(nullProto, [{}]),
        { name: 'TypeError', message: /runGaussianFixtures backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => runGaussianFixtures(throwing, [{}]),
        { name: 'TypeError', message: /runGaussianFixtures backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )

    const arrayBackend = Object.assign([], { textures: new Map() })
    await assert.rejects(
        () => read(arrayBackend, {}, 'tex0'),
        { name: 'TypeError', message: /read requires a backend with a textures Map/ },
    )
    await assert.rejects(
        () => read({ textures: new Map() }, [], 'tex0'),
        { name: 'TypeError', message: /read requires a budget object/ },
    )

    // populate rejects wrong tuple lengths, sparse tuples, non-numeric elements, and non-integer ids
    await assert.rejects(
        () => populate({}, {}, [{ ...basePoint, center: [0, 0] }], [0]),
        { name: 'RangeError', message: /populate points\[0\]\.center must contain 3 numbers/ },
    )
    const sparseScale = new Array(3)
    sparseScale[0] = 0.04
    sparseScale[2] = 0.01
    await assert.rejects(
        () => populate({}, {}, [{ ...basePoint, scale: sparseScale }], [0]),
        { name: 'RangeError', message: /populate points\[0\]\.scale must contain 3 numbers/ },
    )
    await assert.rejects(
        () => populate({}, {}, [{ ...basePoint, rotation: [0, 0, '0', 1] }], [0]),
        { name: 'RangeError', message: /populate points\[0\]\.rotation must contain 4 numbers/ },
    )
    await assert.rejects(
        () => populate({}, {}, [{ ...basePoint, color: [1, 0, 0] }], [0]),
        { name: 'RangeError', message: /populate points\[0\]\.color must contain 4 numbers/ },
    )
    await assert.rejects(
        () => populate({}, {}, [{ ...basePoint, id: [0, 1.5, 0, 2] }], [0]),
        { name: 'RangeError', message: /populate points\[0\]\.id must contain 4 finite safe integers/ },
    )

    // Non-finite numeric probes (e.g. NaN in center) remain accepted by populate
    let wroteEntries = null
    const stubResource = {
        async writeSlots(entries) { wroteEntries = entries },
        async readAttribute() { return { data: new Float32Array(4) } },
        getAttributeTextureId() { return 'attr' },
    }
    await assert.rejects(
        () => populate({}, stubResource, [{ ...basePoint, center: [NaN, 0, -2] }], [0]),
        (err) => {
            assert.equal(Array.isArray(wroteEntries), true)
            assert.equal(wroteEntries.length, 1)
            return err instanceof Error
        },
    )

    assert.throws(
        () => checkLive(null, { live: new Map() }),
        { name: 'TypeError', message: /checkLive requires a budget with entries\(\)/ },
    )
    assert.throws(
        () => checkLive({ entries: () => [] }, { live: {} }),
        { name: 'TypeError', message: /checkLive requires a tracker with a live Map/ },
    )

    await assert.rejects(
        () => read({ textures: new Map() }, {}, '   '),
        { name: 'TypeError', message: /non-empty texture id string without NUL bytes/ },
    )
    await assert.rejects(
        () => read({ textures: new Map() }, {}, 'tex\0bad'),
        { name: 'TypeError', message: /non-empty texture id string without NUL bytes/ },
    )
    await assert.rejects(
        () => read({ device: {}, textures: new Map([['big', { width: 2 ** 30, height: 2 ** 30 }]]) }, {}, 'big'),
        { name: 'RangeError', message: /invalid texture dimensions for big/ },
    )

    await assert.rejects(
        () => populate({}, {}, [{ ...basePoint, id: [-1, 0, 0, 0] }], [0]),
        { name: 'RangeError', message: /populate points\[0\]\.id limbs must be non-negative/ },
    )
    await assert.rejects(
        () => populate({}, {}, [{ ...basePoint, id: [2 ** 40, 0, 0, 0] }], [0]),
        { name: 'RangeError', message: /populate points\[0\]\.id exceeds safe-integer objectId\/birthId bounds/ },
    )
    await assert.rejects(
        () => populate({}, {}, [basePoint], [0]),
        { name: 'TypeError', message: /populate requires a resource with writeSlots\(\)/ },
    )

    // Sparse or non-plain fixtures rejected before opening a backend
    const sparseFixtures = new Array(2)
    sparseFixtures[1] = {}
    await assert.rejects(
        () => runGaussianFixtures('webgl2', sparseFixtures),
        { name: 'TypeError', message: /runGaussianFixtures fixtures\[0\] must be a plain object/ },
    )
    await assert.rejects(
        () => runGaussianFixtures('webgl2', [null]),
        { name: 'TypeError', message: /runGaussianFixtures fixtures\[0\] must be a plain object/ },
    )
    await assert.rejects(
        () => runGaussianFixtures('webgl2', [[]]),
        { name: 'TypeError', message: /runGaussianFixtures fixtures\[0\] must be a plain object/ },
    )
})

test('dla-lattice checkDla rejects invalid page, baseUrl, and backend arguments', async () => {
    await assert.rejects(() => checkDla(null, 'http://127.0.0.1:8000', 'webgl2'), /page/i)
    await assert.rejects(() => checkDla({ evaluate: async () => {} }, 'http://127.0.0.1\0bad', 'webgl2'), /baseUrl|NUL/i)
    await assert.rejects(() => checkDla({ evaluate: async () => {} }, 'http://127.0.0.1:8000', 'metal'), /backend/i)
})

test('dla-lattice checkDla formats null-proto/throwing backends safely and rejects array page and malformed evaluation arrays', async () => {
    const nullProto = Object.create(null)
    const throwing = { toString() { throw new Error('boom') } }

    const arrayPage = Object.assign([], { evaluate: async () => ({}) })
    await assert.rejects(
        () => checkDla(arrayPage, 'http://127.0.0.1:8000', 'webgl2'),
        { name: 'TypeError', message: /checkDla requires a Playwright page with evaluate\(\)/ },
    )
    await assert.rejects(
        () => checkDla({ evaluate: async () => {} }, 'http://127.0.0.1:8000', nullProto),
        { name: 'TypeError', message: /checkDla backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => checkDla({ evaluate: async () => {} }, 'http://127.0.0.1:8000', throwing),
        { name: 'TypeError', message: /checkDla backend must be webgl2 or webgpu \(got \[unprintable\]\)/ },
    )
    await assert.rejects(
        () => checkDla({ evaluate: async () => {} }, 'http://127.0.0.1:8000', Symbol('metal')),
        { name: 'TypeError', message: /checkDla backend must be webgl2 or webgpu \(got Symbol\(metal\)\)/ },
    )

    // Inherited or missing births.xyz / sparse final.status rejected cleanly
    const inheritedBirths = Object.create({ xyz: [0, 0, 0, 1], vel: [0, 0, 0, 0] })
    await assert.rejects(
        () => checkDla(
            { evaluate: async () => ({ births: inheritedBirths, final: { xyz: [], vel: [], status: [] } }) },
            'http://127.0.0.1:8000',
            'webgl2',
        ),
        { name: 'TypeError', message: /checkDla births\.xyz must be a dense array/ },
    )
    const sparseStatus = new Array(2)
    sparseStatus[1] = 1
    await assert.rejects(
        () => checkDla(
            { evaluate: async () => ({ births: { xyz: [0, 0, 0, 1], vel: [0, 0, 0, 0] }, final: { xyz: [0, 0, 0, 1], vel: [0, 0, 0, 0], status: sparseStatus } }) },
            'http://127.0.0.1:8000',
            'webgl2',
        ),
        { name: 'RangeError', message: /checkDla final\.status must not be sparse/ },
    )
})
