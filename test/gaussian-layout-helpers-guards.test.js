import assert from 'node:assert/strict'
import test from 'node:test'

import {
    active,
    activeCount,
    lastVerified,
    permutation,
    pixelError,
    reference,
    templates,
} from '../shaders/tests/helpers/gaussian-capacity.mjs'
import { project, rotationRows } from '../shaders/tests/helpers/gaussian-oracle.mjs'
import { captureViews, openProgram } from '../shaders/tests/helpers/gaussian-host.mjs'
import { trackHandles } from '../shaders/tests/helpers/gaussian-handles.mjs'
import {
    buildExtraLayoutNegativeVariants,
    buildLayoutV1RoundtripFixture,
} from '../shaders/tests/helpers/point-attribute-layout-fixtures.mjs'

async function withProtoProps(props, fn) {
    const saved = []
    for (const [key, value] of Object.entries(props)) {
        saved.push([key, Object.getOwnPropertyDescriptor(Object.prototype, key)])
        Object.defineProperty(Object.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return await fn()
    } finally {
        for (const [key, desc] of saved.reverse()) {
            if (desc) Object.defineProperty(Object.prototype, key, desc)
            else delete Object.prototype[key]
        }
    }
}

test('gaussian-capacity requires own spec/expected/row fields, handles Symbol errors, and rejects sparse pixel buffers', async () => {
    assert.throws(() => activeCount({ occupancy: Symbol('occ'), count: 1 }), /invalid occupancy/)
    assert.throws(() => activeCount({ occupancy: 'full', count: Symbol('n') }), RangeError)
    assert.throws(() => active({ occupancy: 'full' }, Symbol('s')), RangeError)
    assert.throws(() => templates({ grid: Symbol('g'), sigma: 0.1 }), RangeError)
    assert.throws(() => templates({ grid: 1, sigma: Symbol('sig') }), RangeError)

    await withProtoProps(
        {
            occupancy: 'full',
            count: 4,
            objects: 1,
            grid: 1,
            sigma: 0.1,
            slots: [0, 1, 2, 3],
            distance: [1, 1, 1, 1],
            value: 'inherited-value',
            1: 0,
        },
        async () => {
            assert.throws(() => activeCount({}), TypeError)
            assert.throws(() => active({}, 0), TypeError)
            assert.throws(() => templates({}), RangeError)
            assert.throws(
                () => permutation({}, {}, new Float32Array(16), new Float32Array(16)),
                RangeError,
            )
            assert.throws(
                () => permutation({ count: 4, objects: 1 }, {}, new Float32Array(16), new Float32Array(16)),
                TypeError,
            )
            const sparse = new Array(2)
            sparse[0] = 0
            assert.throws(() => pixelError(sparse, [0, 0]), RangeError)
            assert.equal(lastVerified([{}], () => true), undefined)
        },
    )
})

test('gaussian-oracle requires own option/point/size fields, handles Symbol backend, and rejects sparse numeric arrays', async () => {
    assert.throws(
        () => project(
            { center: [0, 0, -2], scale: [1, 1, 1], rotation: [0, 0, 0, 1], color: [1, 1, 1, 1] },
            { backend: Symbol('gpu') },
        ),
        /backend must be webgl2 or webgpu/,
    )

    await withProtoProps(
        {
            backend: 'webgl2',
            projection: 'perspective',
            width: 64,
            height: 64,
            center: [0, 0, -2],
            scale: [0.1, 0.1, 0.1],
            rotation: [0, 0, 0, 1],
            color: [1, 1, 1, 1],
            1: 0,
        },
        async () => {
            assert.throws(
                () => project(
                    { center: [0, 0, -2], scale: [0.1, 0.1, 0.1], rotation: [0, 0, 0, 1], color: [1, 1, 1, 1] },
                    {},
                ),
                /backend must be webgl2 or webgpu/,
            )
            assert.throws(
                () => project({}, { backend: 'webgl2', size: { width: 16, height: 16 } }),
                /point\.center/,
            )
            assert.throws(
                () => project(
                    { center: [0, 0, -2], scale: [0.1, 0.1, 0.1], rotation: [0, 0, 0, 1], color: [1, 1, 1, 1] },
                    { backend: 'webgl2', size: {} },
                ),
                /size must be a plain object/,
            )
            const sparseQuat = new Array(4)
            sparseQuat[0] = 0
            sparseQuat[2] = 0
            sparseQuat[3] = 1
            assert.throws(() => rotationRows(sparseQuat), RangeError)
        },
    )
})

test('gaussian-host requires own size and handle fields and handles Symbol backend cleanly', async () => {
    await assert.rejects(
        () => openProgram([], Symbol('gpu'), { width: 16, height: 16 }),
        /backend must be webgl2 or webgpu/,
    )

    await withProtoProps(
        {
            width: 32,
            height: 32,
            renderer: {},
            resource: { budget: {} },
        },
        async () => {
            await assert.rejects(
                () => openProgram([], 'webgl2', {}),
                RangeError,
            )
            assert.throws(
                () => captureViews({}, {}, { width: 16, height: 16 }, () => {}),
                TypeError,
            )
            assert.throws(
                () => captureViews({ renderer: {}, resource: { budget: {} } }, {}, {}, () => {}),
                RangeError,
            )
        },
    )
})

test('gaussian-host captureViews validates renderer/budget methods upfront, requires remove function from addSink, and guards null current in submit and poll', () => {
    let added = 0
    const missingPipelineRenderer = {
        addSink() {
            added++
            return () => {}
        },
        createFrameExportQueue() {},
        createPointView() {},
    }
    const validBudget = {
        entries: () => [],
        assertCanAdmit() {},
        transaction() {},
        release() {},
    }
    // Missing renderer.pipeline.backend.getName must fail BEFORE calling addSink
    assert.throws(
        () => captureViews(
            { renderer: missingPipelineRenderer, resource: { budget: validBudget } },
            { front: {} },
            { width: 16, height: 16 },
            () => {},
        ),
        { name: 'TypeError', message: /pipeline\.backend\.getName/ },
    )
    assert.equal(added, 0)

    // Missing renderer.createFrameExportQueue / createPointView must fail BEFORE calling addSink
    const missingExportMethodsRenderer = {
        pipeline: { backend: { getName: () => 'WebGL2' } },
        addSink() {
            added++
            return () => {}
        },
    }
    assert.throws(
        () => captureViews(
            { renderer: missingExportMethodsRenderer, resource: { budget: validBudget } },
            { front: {} },
            { width: 16, height: 16 },
            () => {},
        ),
        { name: 'TypeError', message: /createFrameExportQueue|createPointView/ },
    )
    assert.equal(added, 0)

    // Missing budget methods must fail BEFORE calling addSink
    const completeRenderer = {
        pipeline: { backend: { getName: () => 'WebGL2' } },
        addSink() {
            added++
            return () => {}
        },
        createFrameExportQueue() {},
        createPointView() {},
    }
    assert.throws(
        () => captureViews(
            { renderer: completeRenderer, resource: { budget: { entries: () => [] } } },
            { front: {} },
            { width: 16, height: 16 },
            () => {},
        ),
        { name: 'TypeError', message: /budget\.assertCanAdmit/ },
    )
    assert.equal(added, 0)

    // Non-function return from addSink cleans up prior sinks without throwing a masking cleanup TypeError
    let firstRemoved = false
    let sinkCalls = 0
    const badRemoveRenderer = {
        pipeline: { backend: { getName: () => 'WebGL2' } },
        addSink() {
            sinkCalls++
            if (sinkCalls === 1) {
                return () => { firstRemoved = true }
            }
            return null
        },
        createFrameExportQueue() {},
        createPointView() {},
    }
    assert.throws(
        () => captureViews(
            { renderer: badRemoveRenderer, resource: { budget: validBudget } },
            { first: {}, second: {} },
            { width: 16, height: 16 },
            () => {},
        ),
        { name: 'TypeError', message: /addSink must return a remove function/ },
    )
    assert.equal(firstRemoved, true)

    // Sink submit() before replace() populates output.current (or after close()) returns false instead of throwing
    let capturedSink = null
    let released = 0
    const submitBeforeReadyRenderer = {
        pipeline: { backend: { getName: () => 'WebGL2' }, textures: [] },
        addSink(sink) {
            capturedSink = sink
            return () => sink.close()
        },
        createFrameExportQueue() {
            throw new Error('forced replace failure')
        },
        createPointView() {},
    }
    const trackingBudget = {
        entries: () => [],
        assertCanAdmit() {},
        transaction(_records, { allocate }) {
            // Simulate a sink submit firing before output.current is populated
            assert.equal(capturedSink.submit(null, 0), false)
            allocate()
        },
        release() {
            released++
        },
    }
    assert.throws(
        () => captureViews(
            { renderer: submitBeforeReadyRenderer, resource: { budget: trackingBudget } },
            { front: {} },
            { width: 16, height: 16 },
            () => {},
        ),
        { name: 'Error', message: /^forced replace failure$/ },
    )
    assert.equal(released, 1)
    assert.equal(capturedSink.submit(null, 1), false)

    // poll() and close() stay safe when output.current has not been populated
    const noopHandle = captureViews(
        {
            renderer: {
                pipeline: { backend: { getName: () => 'WebGL2' }, textures: [] },
                addSink(sink) { return () => sink.close() },
                createFrameExportQueue() {},
                createPointView() {},
            },
            resource: { budget: validBudget },
        },
        { front: {} },
        { width: 16, height: 16 },
        () => {},
    )
    assert.doesNotThrow(() => noopHandle.poll())
    assert.doesNotThrow(() => noopHandle.close())
})

test('gaussian-handles requires own gl or device properties on backend', async () => {
    await withProtoProps(
        {
            device: {
                createBuffer: () => ({}),
                createTexture: () => ({}),
            },
        },
        async () => {
            assert.throws(() => trackHandles({}), TypeError)
        },
    )
})

test('point-attribute-layout-fixtures ignores inherited options, rejects sparse tuples, handles Symbol dims, and validates extra negative args', async () => {
    assert.throws(() => buildLayoutV1RoundtripFixture({ width: Symbol('w') }), /width must be a positive safe integer/)
    assert.throws(() => buildLayoutV1RoundtripFixture({ height: Symbol('h') }), /height must be a positive safe integer/)

    await withProtoProps(
        {
            width: 99,
            height: 99,
            capacity: 1,
            objectId: 999,
            func: 'pollutedFunc',
            space: 'pollutedSpace',
            1: 0,
        },
        async () => {
            const fixture = buildLayoutV1RoundtripFixture({})
            assert.equal(fixture.layout.width, 4)
            assert.equal(fixture.layout.height, 4)
            assert.equal(fixture.layout.objectId, 7)
            assert.equal(fixture.definition.func, 'pointLayoutRoundtrip')
            assert.equal(fixture.layout.space, 'agent')

            const sparseColor = new Array(4)
            sparseColor[0] = 255
            sparseColor[2] = 0
            sparseColor[3] = 255
            assert.throws(() => buildLayoutV1RoundtripFixture({ centerColor: sparseColor }), TypeError)

            assert.throws(() => buildExtraLayoutNegativeVariants(null, 4, 4), TypeError)
            assert.throws(() => buildExtraLayoutNegativeVariants(fixture.files, 0, 4), RangeError)
        },
    )
})

test('gaussian-capacity guards templates overflow, reference inputs, permutation slot/sparse bounds, and pixelError delta overflow', () => {
    assert.throws(
        () => templates({ grid: 2 ** 30, sigma: 0.1 }),
        { name: 'RangeError', message: /overflows safe template count/ },
    )

    assert.throws(
        () => reference({ occupancy: 'full', count: 0, grid: 1, sigma: 0.1 }, 'webgl2', undefined, 0),
        { name: 'RangeError', message: /reference count must be a positive safe integer/ },
    )
    assert.throws(
        () => reference({ occupancy: 'full', count: 1, grid: 1, sigma: 0.1 }, 'webgl2', undefined, Number.NaN),
        { name: 'RangeError', message: /reference dx must be a finite number/ },
    )
    assert.throws(
        () => reference({ occupancy: 'full', count: 1, grid: 1, sigma: 0.1 }, 'webgl2', undefined, 0, null),
        { name: 'TypeError', message: /reference requires a plain size object/ },
    )
    assert.throws(
        () => reference({ occupancy: 'full', count: 1, grid: 1, sigma: 0.1 }, 'webgl2', undefined, 0, { width: 2 ** 30, height: 2 ** 30 }),
        { name: 'RangeError', message: /overflows safe pixel buffer length/ },
    )

    assert.throws(
        () => permutation({ count: 1, objects: 1 }, { slots: [], distance: [1] }, [0, 0, 1, 1], [0, 1, 0, 0]),
        { name: 'RangeError', message: /must cover count entries/ },
    )
    assert.throws(
        () => permutation({ count: 1, objects: 1 }, { slots: [5], distance: [1] }, [0, 0, 1, 1], [0, 1, 0, 0]),
        { name: 'RangeError', message: /slot out of range/ },
    )
    const sparseSlots = new Array(1)
    assert.throws(
        () => permutation({ count: 1, objects: 1 }, { slots: sparseSlots, distance: [1] }, [0, 0, 1, 1], [0, 1, 0, 0]),
        { name: 'RangeError', message: /sparse hole/ },
    )
    const sparseOrder = [0, 0, 1, 1]
    delete sparseOrder[2]
    assert.throws(
        () => permutation({ count: 1, objects: 1 }, { slots: [0], distance: [1] }, sparseOrder, [0, 1, 0, 0]),
        { name: 'RangeError', message: /sparse hole/ },
    )
    assert.doesNotThrow(() => permutation({ count: 1, objects: 1 }, { slots: [0], distance: [1] }, [0, 0, 1, 1], [0, 1, 0, 0]))

    assert.throws(
        () => pixelError([1e308], [-1e308]),
        { name: 'RangeError', message: /non-finite pixel delta at index 0/ },
    )
})
