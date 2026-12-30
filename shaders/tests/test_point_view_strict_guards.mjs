import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createPointView, unchargedBytes } from '../src/renderer/point-view.js'
import { GpuMemoryBudget } from '../src/runtime/gpu-memory-budget.js'
import { MidiState } from '../src/runtime/external-input.js'
import { Pipeline } from '../src/runtime/pipeline.js'

function mockPipelineAndResource() {
    const budget = new GpuMemoryBudget()
    const resource = {
        id: 'pt_0',
        disposed: false,
        width: 2,
        height: 2,
        ownerStep: 0,
        revision: 1,
        budget,
        consumers: [{ op: 'render.pointsBillboardRender', step: 0 }],
        _views: new Set(),
    }
    const graph = {
        textures: new Map([
            ['depthOrderA', { width: 1, height: 1, format: 'rgba32f' }],
            ['depthOrderB', { width: 1, height: 1, format: 'rgba32f' }],
            ['billboardOut', { width: 1, height: 1, format: 'rgba16f' }],
            ['global_billboard_trail', { width: 1, height: 1, format: 'rgba16f' }],
        ]),
        passes: [
            {
                id: 'billboard_color',
                program: 'billboard_color',
                stepIndex: 0,
                effectFunc: 'pointsBillboardRender',
                inputs: {},
                outputs: { fragColor: 'billboardOut' },
                uniforms: {},
            },
        ],
        programs: { billboard_color: { fragment: 'void main() {}' } },
        stepStateKeys: [{
            state: { depthOrderA: 'depthOrderA', depthOrderB: 'depthOrderB', global_billboard_trail: 'global_billboard_trail' },
            shared: {
                xyz: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' },
            },
        }],
    }
    const backend = {
        textures: new Map(),
        createTexture: () => ({}),
        destroyTexture: () => {},
        clearTexture: () => {},
        beginFrame: () => {},
        endFrame: () => {},
        abortFrame: () => {},
        executePass: () => {},
    }
    const pipeline = {
        graph,
        backend,
        width: 4,
        height: 4,
        frameIndex: 0,
        lastTime: 0,
        externalState: {},
        surfaces: new Map(),
        _frameOpen: false,
        isCompiling: false,
        getPointResource(id) { return id === resource.id ? resource : null },
    }
    return { pipeline, resource, budget }
}

test('point view and budget reject view options before reading properties', () => {
    const options = runInNewContext('new Uint8Array(8)')
    Object.defineProperty(options, 'step', { get() { throw new Error('view step') } })
    assert.throws(() => createPointView({}, {}, options), /createPointView options must be an object/)
    const budget = new DataView(new ArrayBuffer(4))
    Object.defineProperty(budget, 'entries', { get() { throw new Error('view entries') } })
    assert.throws(() => unchargedBytes({}, budget), /requires a budget/)
})

test('point views bind the step selected on the first consumer read', () => {
    const { pipeline, resource } = mockPipelineAndResource()
    let reads = 0
    resource.consumers = [{
        op: 'render.pointsBillboardRender',
        get step() { return ++reads === 1 ? 0 : 1 },
    }]
    const view = createPointView(pipeline, resource, { step: 0 })
    assert.equal(reads, 1)
    view.dispose()
})

test('unchargedBytes and createPointView validate pipeline, resource, budget, step, and options upfront', () => {
    const { pipeline, resource } = mockPipelineAndResource()

    // unchargedBytes must validate budget.entries() instead of crashing with null dereference
    for (const badBudget of [null, undefined, {}, 'budget', []]) {
        assert.throws(
            () => unchargedBytes(pipeline, badBudget),
            /unchargedBytes requires a budget with entries\(\)/
        )
    }

    // createPointView must reject malformed pipeline/resource/options/step cleanly
    assert.throws(
        () => createPointView({}, resource),
        /Expected an attached point resource from this renderer/
    )
    assert.throws(
        () => createPointView({ ...pipeline, backend: null }, resource),
        /createPointView requires a pipeline backend/
    )
    assert.throws(
        () => createPointView(pipeline, { ...resource, consumers: null }),
        /Expected an attached point resource from this renderer/
    )
    const noBudget = { ...resource, budget: null }
    assert.throws(
        () => createPointView({ ...pipeline, getPointResource: id => (id === noBudget.id ? noBudget : null) }, noBudget),
        /createPointView requires a point resource with a GPU budget/
    )
    const noViews = { ...resource, _views: null }
    assert.throws(
        () => createPointView({ ...pipeline, getPointResource: id => (id === noViews.id ? noViews : null) }, noViews),
        /createPointView requires a point resource with a view registry/
    )
    assert.throws(
        () => createPointView({ ...pipeline, graph: { ...pipeline.graph, stepStateKeys: [] } }, resource),
        /Point views require a read-only billboard consumer/
    )

    for (const badOpts of [null, 'bad', 42, []]) {
        assert.throws(
            () => createPointView(pipeline, resource, badOpts),
            /createPointView options must be an object/
        )
    }
    for (const badStep of [-1, 1.5, NaN, Infinity, '0', null]) {
        assert.throws(
            () => createPointView(pipeline, resource, { step: badStep }),
            RangeError
        )
    }
})

test('PointView.render and PointView.dispose reject null, primitive, or array options cleanly', () => {
    const { pipeline, resource } = mockPipelineAndResource()
    const view = createPointView(pipeline, resource, { step: 0 })
    const validCam = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }

    for (const badOpts of [null, '64x64', 64, []]) {
        assert.throws(
            () => view.render(validCam, badOpts),
            /PointView\.render options must be an object/
        )
    }
    for (const badOpts of [null, 'lost', true, []]) {
        assert.throws(
            () => view.dispose(badOpts),
            /PointView\.dispose options must be an object/
        )
    }
    view.dispose()
    assert.equal(resource._views.size, 0)

    // Real compiled graphs store stepStateKeys as a plain object keyed by step index
    const objectKeyedPipeline = {
        ...pipeline,
        graph: {
            ...pipeline.graph,
            stepStateKeys: { 0: pipeline.graph.stepStateKeys[0] },
        },
    }
    const objView = createPointView(objectKeyedPipeline, resource, { step: 0 })
    objView.dispose()
    assert.equal(resource._views.size, 0)
})

test('a failed point view resize aborts the frame and keeps the last targets until a successful draw', () => {
    const { pipeline, resource, budget } = mockPipelineAndResource()
    const { backend } = pipeline
    const live = new Set()
    let aborted = 0
    backend.createTexture = id => live.add(id)
    backend.destroyTexture = id => live.delete(id)
    backend.abortFrame = () => aborted++
    const view = createPointView(pipeline, resource, { step: 0 })
    const camera = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }
    const first = view.render(camera)
    const original = new Set(live)
    const bytes = budget.liveBytes
    const finish = backend.endFrame
    backend.endFrame = () => { throw new Error('draw failed') }
    assert.throws(() => view.render(camera, { width: 8 }), /draw failed/)
    assert.equal(aborted, 1)
    assert.deepEqual(live, original)
    assert.equal(budget.liveBytes, bytes)
    backend.endFrame = finish
    assert.equal(view.render(camera).color, first.color)
    resource.revision++
    const next = view.render(camera, { width: 8 })
    assert.equal(next.revision, resource.revision)
    assert.ok(live.has(next.color))
    for (const id of original) assert.ok(!live.has(id))
    view.dispose()
    assert.deepEqual([live.size, budget.liveCount, resource._views.size], [0, 0, 0])
})

test('a failed point view resize releases a partially created texture and preserves the active targets', () => {
    const { pipeline, resource, budget } = mockPipelineAndResource()
    const { backend } = pipeline
    const view = createPointView(pipeline, resource)
    const camera = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }
    let fail = false
    backend.createTexture = id => {
        backend.textures.set(id, { handle: id })
        if (fail) throw new Error('texture initialization failed')
    }
    backend.destroyTexture = id => backend.textures.delete(id)
    const first = view.render(camera)
    const before = new Map(backend.textures)
    const bytes = budget.liveBytes
    fail = true
    assert.throws(() => view.render(camera, { width: 8 }), /texture initialization failed/)
    assert.deepEqual(backend.textures, before)
    assert.equal(budget.liveBytes, bytes)
    assert.equal(view.render(camera).color, first.color)
    fail = false
    assert.equal(view.render(camera, { width: 8 }).width, 8)
    view.dispose()
    assert.equal(backend.textures.size, 0)
    assert.equal(budget.liveBytes, 0)
})

for (const phase of ['first draw', 'reuse', 'resize', 'backend loss']) {
    test(`point view disposal during uniform resolution releases targets on ${phase}`, () => {
        const { pipeline, resource, budget } = mockPipelineAndResource()
        const { backend } = pipeline
        const live = new Set()
        const destroyed = []
        backend.createTexture = id => live.add(id)
        backend.destroyTexture = id => {
            destroyed.push(id)
            live.delete(id)
        }
        backend.executePass = pass => assert.ok(live.has(pass.outputs.fragColor), 'keep the active target until the frame ends')
        const view = createPointView(pipeline, resource)
        const camera = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }
        pipeline.graph.passes[0].uniforms.pointSize = { type: 'Midi', channel: 1, min: 0, max: 1 }
        if (phase !== 'first draw') view.render(camera)
        const backendLost = phase === 'backend loss'
        class HostInput extends MidiState {
            getPortState() {
                view.dispose({ backendLost })
                return null
            }
        }
        Pipeline.prototype.setMidiState.call(pipeline, new HostInput())
        const width = phase === 'resize' || backendLost ? 8 : 4
        assert.throws(() => view.render(camera, { width }), /no longer active/)
        assert.deepEqual([budget.liveBytes, budget.liveCount, resource._views.size], [0, 0, 0])
        if (backendLost) assert.deepEqual(destroyed, [])
        else assert.equal(live.size, 0)
        assert.equal(new Set(destroyed).size, destroyed.length, 'each texture retired once')
        assert.throws(() => view.render(camera), /no longer active/)
    })
}

test('a nested point view render cannot replace the outer draw targets', () => {
    const { pipeline, resource, budget } = mockPipelineAndResource()
    const camera = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }
    const view = createPointView(pipeline, resource)
    pipeline.graph.passes[0].uniforms.pointSize = { type: 'Midi', channel: 1, min: 0, max: 1 }
    let attempted = false
    pipeline.externalState.midi = {
        getPortState() {
            if (attempted) return null
            attempted = true
            assert.throws(() => view.render(camera, { width: 8 }), /during a frame/)
            return null
        },
    }
    const first = view.render(camera)
    assert.ok(attempted)
    assert.equal(view.render(camera).color, first.color)
    view.dispose()
    assert.equal(budget.liveCount, 0)
})

test('PointView rejects invalid cameras before allocating resized targets', () => {
    const { pipeline, resource } = mockPipelineAndResource()
    const view = createPointView(pipeline, resource, { step: 0 })
    const camera = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }
    const first = view.render(camera)
    const created = []
    pipeline.backend.createTexture = id => created.push(id)
    for (const invalid of [{ near: 0 }, { far: camera.near }, { fov: 180 }]) {
        assert.throws(() => view.render({ ...camera, ...invalid }, { width: 8 }), RangeError)
    }
    assert.equal(view.render(camera).color, first.color)
    assert.deepEqual(created, [])
    view.dispose()
})

test('GAP-794: PointView.render and PointView.dispose require own option properties', () => {
    const { pipeline, resource } = mockPipelineAndResource()
    const validCam = { pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 100 }
    // Inherited invalid width/height must be ignored (falling back to pipeline.width/height)
    const view1 = createPointView(pipeline, resource, { step: 0 })
    assert.throws(
        () => view1.render(validCam, { width: -1, height: -1 }),
        RangeError
    )
    try {
        view1.render(validCam, Object.create({ width: -1, height: -1 }))
    } catch (err) {
        assert.equal(err instanceof RangeError, false, `inherited width/height must not trigger RangeError: ${err}`)
    }
    // Dispose with inherited backendLost: true must still destroy current textures if any
    const destroyed = []
    pipeline.backend.destroyTexture = (id) => { destroyed.push(id) }
    view1.dispose(Object.create({ backendLost: true }))
    assert.equal(resource._views.size, 0)

    const view2 = createPointView(pipeline, resource, { step: 0 })
    const rendered = view2.render(validCam, { width: undefined, height: undefined })
    assert.ok(rendered)
    // Inherited backendLost: true must still destroy allocated textures on dispose
    const destroyed2 = []
    pipeline.backend.destroyTexture = (id) => { destroyed2.push(id) }
    view2.dispose(Object.create({ backendLost: true }))
    assert.equal(destroyed2.length > 0, true)
    assert.equal(resource._views.size, 0)

    const view3 = createPointView(pipeline, resource, { step: 0 })
    view3.render(validCam, { width: undefined, height: undefined })
    const destroyed3 = []
    pipeline.backend.destroyTexture = (id) => { destroyed3.push(id) }
    view3.dispose({ backendLost: true })
    assert.equal(destroyed3.length, 0)
    assert.equal(resource._views.size, 0)
})
