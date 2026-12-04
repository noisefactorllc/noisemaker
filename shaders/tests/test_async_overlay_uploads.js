import assert from 'node:assert/strict'
import { compileGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { Backend } from '../src/runtime/backend.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { Effect } from '../src/runtime/effect.js'
import { registerEffect, registerOp, registerStarterOps } from '../src/index.js'

// GAP-126 regression: progressive asyncInit canvas uploads and off-frame
// WebGL2Backend.updateTextureFromSource() calls must stay bounded when no
// frames are being rendered.

let passed = 0
let failed = 0

async function test(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e && e.stack ? e.stack : e)
        failed++
    }
}

let activeAsyncDriver = null

const uploadProbeDef = {
    name: 'Async Upload Probe',
    namespace: 'synth',
    func: 'asyncUploadProbe',
    description: 'asyncInit upload coalescing probe used by tests',
    tags: ['util'],
    globals: {
        seed: {
            type: 'int', default: 1, min: 1, max: 100, uniform: 'seed',
            ui: { label: 'seed', control: 'slider' }
        }
    },
    textures: {
        overlayTex: { width: 32, height: 32, format: 'rgba8' }
    },
    shaders: {
        probe: {
            fragment: `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0); }`,
            wgsl: `@fragment
fn main() -> @location(0) vec4<f32> {
    return vec4f(0.0);
}`,
            fragmentEntryPoint: 'main'
        }
    },
    passes: [
        {
            name: 'probePass',
            program: 'probe',
            inputs: { overlayTex: 'overlayTex' },
            outputs: { color: 'o0' }
        }
    ],
    asyncInit: (context) => {
        if (!activeAsyncDriver) return Promise.resolve()
        return activeAsyncDriver(context)
    }
}

const uploadProbe = new Effect(uploadProbeDef)
uploadProbe.shaders = uploadProbeDef.shaders
registerEffect(uploadProbeDef.func, uploadProbe)
registerEffect(`synth.${uploadProbeDef.func}`, uploadProbe)
registerOp(`synth.${uploadProbeDef.func}`, {
    name: uploadProbeDef.func,
    args: [{ name: 'seed', type: 'int', default: 1 }]
})
registerStarterOps([`synth.${uploadProbeDef.func}`])

function fakeCanvas(tag) {
    const ctx2d = { tag }
    const canvas = {
        tag,
        width: 1920,
        height: 1080,
        getContext(kind) {
            return kind === '2d' ? ctx2d : null
        }
    }
    ctx2d.canvas = canvas
    return { canvas, ctx2d }
}

class UploadRecordingBackend extends Backend {
    constructor() {
        super(null)
        this.uploads = []
        this.events = []
    }
    async init() {}
    createTexture(id, spec) {
        const rec = { id, width: spec.width, height: spec.height, format: spec.format }
        this.textures.set(id, rec)
        return rec
    }
    createTexture3D(id, spec) {
        const rec = { id, width: spec.width, height: spec.height, depth: spec.depth, format: spec.format, is3D: true }
        this.textures.set(id, rec)
        return rec
    }
    destroyTexture(id) { this.textures.delete(id) }
    async compileProgram(id, spec) { return { handle: id, type: spec.type } }
    executePass(pass) { this.events.push({ kind: 'pass', id: pass.id }) }
    beginFrame() { this.events.push({ kind: 'beginFrame' }) }
    endFrame() { this.events.push({ kind: 'endFrame' }) }
    resize() {}
    updateTextureFromSource(id, source, options) {
        this.uploads.push({ id, source, options })
        this.events.push({ kind: 'upload', id, tag: source?.tag })
        return { width: source?.width ?? 0, height: source?.height ?? 0 }
    }
    async readPixels() { return { width: 1, height: 1, data: new Uint8Array(4) } }
    getName() { return 'UploadRecording' }
    static isAvailable() { return true }
}

function makePipeline(dsl = 'search synth\nasyncUploadProbe(seed: 1).write(o0)\nrender(o0)') {
    const graph = compileGraph(dsl)
    graph.renderSurface = null
    const backend = new UploadRecordingBackend()
    const pipeline = new Pipeline(graph, backend)
    return { pipeline, backend }
}

function createFakeGL() {
    const counts = { texImage2D: 0, flush: 0, finish: 0, createTexture: 0, deleteTexture: 0 }
    const cache = new Map()
    let nextId = 1
    let nextConst = 1
    const gl = new Proxy({}, {
        get(_target, prop) {
            if (cache.has(prop)) return cache.get(prop)
            let value
            if (prop === 'NO_ERROR') value = 0
            else if (prop === 'getError') value = () => 0
            else if (prop === 'createTexture') value = () => { counts.createTexture++; return { id: nextId++ } }
            else if (prop === 'deleteTexture') value = () => { counts.deleteTexture++ }
            else if (prop === 'texImage2D') value = () => { counts.texImage2D++ }
            else if (prop === 'flush') value = () => { counts.flush++ }
            else if (prop === 'finish') value = () => { counts.finish++ }
            else if (/^[A-Z0-9_]+$/.test(String(prop))) value = nextConst++
            else value = () => {}
            cache.set(prop, value)
            return value
        }
    })
    return { gl, counts }
}

await test('coalesced uploads preserve named element texture identity and per-upload orientation', async () => {
    let finish
    const pending = new Promise(resolve => { finish = resolve })
    const first = fakeCanvas('unflipped')
    const last = fakeCanvas('flipped')
    activeAsyncDriver = async ({ updateTexture }) => {
        updateTexture('overlayTex', first.canvas, { orientation: 'none' })
        await pending
        updateTexture('overlayTex', last.canvas)
    }
    const { pipeline, backend } = makePipeline('search synth\nasyncUploadProbe(_id: "named", seed: 1).write(o0)\nrender(o0)')
    try {
        await pipeline.init(64, 64)
        assert.equal(backend.uploads.length, 0)
        pipeline.render(0)
        assert.equal(backend.uploads.length, 1)
        assert.equal(backend.uploads[0].id, 'id_named@synth.asyncUploadProbe_overlayTex')
        assert.equal(backend.uploads[0].source, first.canvas)
        assert.equal(backend.uploads[0].options.flipY, false)
        assert.equal(backend.uploads[0].options.context2d, first.ctx2d)
        finish()
        await pipeline.whenAsyncInitsSettled()
        assert.equal(backend.uploads.length, 2)
        assert.equal(backend.uploads[1].id, backend.uploads[0].id)
        assert.equal(backend.uploads[1].source, last.canvas)
        assert.equal(backend.uploads[1].options.flipY, true)
    } finally {
        finish()
        await pipeline.whenAsyncInitsSettled()
        pipeline.dispose()
    }
})

await test('simulation advance flushes queued overlays before any fixed-step pass samples them', async () => {
    let finish
    const pending = new Promise(resolve => { finish = resolve })
    const { canvas } = fakeCanvas('simulation')
    activeAsyncDriver = async ({ updateTexture }) => {
        updateTexture('overlayTex', canvas)
        await pending
    }
    const { pipeline, backend } = makePipeline()
    const graph = pipeline.graph
    graph.textures.set('global_history', { width: 32, height: 32, format: 'rgba16f' })
    graph.passes.push({
        id: 'feedback-state', program: graph.passes[0].program,
        inputs: { previous: 'global_history' }, outputs: { color: 'global_history' }
    })
    try {
        await pipeline.init(64, 64)
        assert.equal(pipeline.hasSimulation, true, 'the graph must use the fixed-step path')
        assert.equal(backend.uploads.length, 0)
        pipeline.render(0)
        assert.equal(backend.uploads.length, 1)
        assert.equal(backend.uploads[0].source, canvas)
        const upload = backend.events.findIndex(event => event.kind === 'upload')
        const pass = backend.events.findIndex(event => event.kind === 'pass')
        assert.ok(upload >= 0 && pass > upload, 'simulation passes must see the queued upload')
    } finally {
        finish()
        await pipeline.whenAsyncInitsSettled()
        pipeline.dispose()
    }
})

await test('Display P3 off-frame uploads retain the texture and drain at the float upload budget', () => {
    const { gl, counts } = createFakeGL()
    const backend = new WebGL2Backend(gl)
    backend._mediaDisplayP3Program = { handle: {}, uniforms: { texture: {} } }
    const source = { width: 1024, height: 1024 }
    for (let i = 0; i < 8; i++) {
        const dimensions = backend._uploadDisplayP3('p3-media', source, 1024, 1024, true, null)
        assert.deepEqual(dimensions, { width: 1024, height: 1024 })
        assert.equal(counts.finish, i === 7 ? 1 : 0,
            'eight RGBA16F megapixel uploads reach the 64 MiB off-frame budget')
    }
    const texture = backend.textures.get('p3-media')
    assert.ok(texture?.displayP3, 'successful P3 upload must publish its transactional texture record')
    const created = counts.createTexture
    backend.beginFrame()
    for (let i = 0; i < 8; i++) backend._uploadDisplayP3('p3-media', source, 1024, 1024, true, null)
    assert.equal(counts.finish, 1, 'P3 uploads inside a frame must not force an extra drain')
    assert.equal(counts.createTexture, created, 'same-size P3 uploads must reuse the accepted textures')
    backend.endFrame()
})

await test('paused asyncInit coalesces repeated updateTexture calls into one final GPU upload', async () => {
    const { canvas, ctx2d } = fakeCanvas('final-paused')
    activeAsyncDriver = async ({ updateTexture }) => {
        for (let i = 0; i < 500; i++) {
            updateTexture('overlayTex', canvas)
            if (i % 50 === 0) await Promise.resolve()
        }
    }
    const { pipeline, backend } = makePipeline()
    await pipeline.init(64, 64)
    await pipeline.whenAsyncInitsSettled()

    assert.equal(backend.uploads.length, 1,
        `expected 500 paused progress calls to coalesce to 1 upload, got ${backend.uploads.length}`)
    assert.equal(backend.uploads[0].source, canvas)
    assert.equal(backend.uploads[0].options.flipY, true)
    assert.equal(backend.uploads[0].options.context2d, ctx2d)
    pipeline.dispose()
})

await test('animated rendering flushes coalesced asyncInit uploads once per frame before passes execute', async () => {
    let releasePhase1
    let releasePhase2
    const phase1Ready = new Promise(resolve => { releasePhase1 = resolve })
    const phase2Ready = new Promise(resolve => { releasePhase2 = resolve })
    let markPhase1Done
    let markPhase2Done
    const phase1Done = new Promise(resolve => { markPhase1Done = resolve })
    const phase2Done = new Promise(resolve => { markPhase2Done = resolve })

    const c1 = fakeCanvas('phase1').canvas
    const c2 = fakeCanvas('phase2').canvas
    const c3 = fakeCanvas('final').canvas

    activeAsyncDriver = async ({ updateTexture }) => {
        for (let i = 0; i < 10; i++) updateTexture('overlayTex', c1)
        markPhase1Done()
        await phase1Ready
        for (let i = 0; i < 10; i++) updateTexture('overlayTex', c2)
        markPhase2Done()
        await phase2Ready
        updateTexture('overlayTex', c3)
    }

    const { pipeline, backend } = makePipeline()
    await pipeline.init(64, 64)
    await phase1Done

    // Before any render(), nothing was eagerly uploaded.
    assert.equal(backend.uploads.length, 0, 'no upload should run before first render or completion')

    pipeline.render(0)
    assert.equal(backend.uploads.length, 1, 'first render should flush 1 coalesced upload')
    assert.equal(backend.uploads[0].source, c1)
    const uploadIdx = backend.events.findIndex(e => e.kind === 'upload')
    const passIdx = backend.events.findIndex(e => e.kind === 'pass')
    assert.ok(uploadIdx >= 0 && uploadIdx < passIdx, 'coalesced upload must happen before passes sample it')

    // Rendering again with no new progress uploads nothing.
    pipeline.render(0.1)
    assert.equal(backend.uploads.length, 1, 'second render without new progress should not re-upload')

    releasePhase1()
    await phase2Done
    pipeline.render(0.2)
    assert.equal(backend.uploads.length, 2, 'render after phase2 should flush once')
    assert.equal(backend.uploads[1].source, c2)

    releasePhase2()
    await pipeline.whenAsyncInitsSettled()
    assert.equal(backend.uploads.length, 3, 'completion should flush the final unconsumed upload')
    assert.equal(backend.uploads[2].source, c3)
    pipeline.dispose()
})

await test('cancelling or disposing an in-flight asyncInit drops pending coalesced uploads', async () => {
    let release
    const gate = new Promise(resolve => { release = resolve })
    let queued
    const queuedReady = new Promise(resolve => { queued = resolve })
    const { canvas } = fakeCanvas('cancelled')

    activeAsyncDriver = async ({ updateTexture, isCancelled }) => {
        updateTexture('overlayTex', canvas)
        queued()
        await gate
        if (!isCancelled()) updateTexture('overlayTex', canvas)
    }

    const { pipeline, backend } = makePipeline()
    await pipeline.init(64, 64)
    await queuedReady
    pipeline.dispose()
    release()
    await pipeline.whenAsyncInitsSettled()

    assert.equal(backend.uploads.length, 0, 'disposed pipeline must drop pending coalesced uploads')
})

await test('WebGL2Backend.updateTextureFromSource bounds off-frame uploads without stalling inside frames', () => {
    const saved = {
        HTMLVideoElement: globalThis.HTMLVideoElement,
        HTMLImageElement: globalThis.HTMLImageElement,
        HTMLCanvasElement: globalThis.HTMLCanvasElement,
        ImageBitmap: globalThis.ImageBitmap
    }
    class FakeHTMLVideoElement {}
    class FakeHTMLImageElement {}
    class FakeImageBitmap {}
    class FakeHTMLCanvasElement {
        constructor(width, height) {
            this.width = width
            this.height = height
        }
    }
    globalThis.HTMLVideoElement = FakeHTMLVideoElement
    globalThis.HTMLImageElement = FakeHTMLImageElement
    globalThis.HTMLCanvasElement = FakeHTMLCanvasElement
    globalThis.ImageBitmap = FakeImageBitmap
    try {
        const { gl, counts } = createFakeGL()
        const backend = new WebGL2Backend(gl)
        const fullHd = new FakeHTMLCanvasElement(1920, 1080)

        // Inside beginFrame..endFrame: no flush or finish inside updateTextureFromSource.
        backend.beginFrame()
        for (let i = 0; i < 12; i++) {
            const dims = backend.updateTextureFromSource('tex0', fullHd)
            assert.deepEqual(dims, { width: 1920, height: 1080 })
        }
        assert.equal(counts.texImage2D, 12)
        assert.equal(counts.flush, 0, 'in-frame uploads must not flush before endFrame()')
        assert.equal(counts.finish, 0, 'in-frame uploads must not call gl.finish()')
        backend.endFrame()
        assert.equal(counts.flush, 1, 'endFrame() flushes once')

        // Single off-frame upload (< 64 MB): flushes immediately without gl.finish().
        counts.flush = 0
        counts.finish = 0
        backend.updateTextureFromSource('tex0', fullHd)
        assert.equal(counts.flush, 1, 'single off-frame upload must flush immediately')
        assert.equal(counts.finish, 0, 'single off-frame upload below budget must not call gl.finish()')

        // Sustained off-frame uploads (1 + 17 = 18 x 8.29 MB = 149.3 MB): drains via
        // gl.finish() each time cumulative off-frame bytes cross the 64 MiB budget (every 9).
        for (let i = 0; i < 17; i++) {
            backend.updateTextureFromSource('tex0', fullHd)
        }
        assert.ok(counts.finish >= 2,
            `expected >= 2 off-frame GPU drains across 18 full-HD off-frame uploads, got ${counts.finish}`)

        // beginFrame resets the off-frame byte counter.
        counts.finish = 0
        backend.beginFrame()
        backend.endFrame()
        backend.updateTextureFromSource('tex0', fullHd)
        assert.equal(counts.finish, 0, 'beginFrame/endFrame must reset off-frame upload budget')
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete globalThis[key]
            else globalThis[key] = value
        }
    }
})

await test('a pass error inside Pipeline.render clears WebGL2 in-frame state so later off-frame uploads stay bounded', async () => {
    const saved = {
        HTMLVideoElement: globalThis.HTMLVideoElement,
        HTMLImageElement: globalThis.HTMLImageElement,
        HTMLCanvasElement: globalThis.HTMLCanvasElement,
        ImageBitmap: globalThis.ImageBitmap
    }
    class FakeHTMLVideoElement {}
    class FakeHTMLImageElement {}
    class FakeImageBitmap {}
    class FakeHTMLCanvasElement {
        constructor(width, height) {
            this.width = width
            this.height = height
        }
    }
    globalThis.HTMLVideoElement = FakeHTMLVideoElement
    globalThis.HTMLImageElement = FakeHTMLImageElement
    globalThis.HTMLCanvasElement = FakeHTMLCanvasElement
    globalThis.ImageBitmap = FakeImageBitmap
    try {
        const { gl, counts } = createFakeGL()
        const backend = new WebGL2Backend(gl)
        const graph = compileGraph('search synth\nasyncUploadProbe(seed: 1).write(o0)\nrender(o0)')
        graph.renderSurface = null
        const pipeline = new Pipeline(graph, backend)
        backend.executePass = () => { throw new Error('simulated pass failure') }

        assert.throws(() => pipeline.render(0), /simulated pass failure/)

        // After the failed render, WebGL2Backend must no longer be stuck in-frame:
        // subsequent off-frame uploads must flush immediately and drain at 64 MiB.
        const fullHd = new FakeHTMLCanvasElement(1920, 1080)
        counts.flush = 0
        counts.finish = 0
        backend.updateTextureFromSource('tex0', fullHd)
        assert.equal(counts.flush, 1, 'off-frame upload after render error must flush immediately')
        assert.equal(counts.finish, 0, 'single off-frame upload after render error must not call gl.finish()')
        for (let i = 0; i < 8; i++) {
            backend.updateTextureFromSource('tex0', fullHd)
        }
        assert.equal(counts.finish, 1,
            `expected 1 off-frame GPU drain across 9 full-HD uploads after render error, got ${counts.finish}`)

        pipeline.dispose()
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete globalThis[key]
            else globalThis[key] = value
        }
    }
})

await test('a cancelled asyncInit completion does not clear its replacement generation pending upload', async () => {
    let releaseOld
    let releaseNew
    const oldGate = new Promise(resolve => { releaseOld = resolve })
    const newGate = new Promise(resolve => { releaseNew = resolve })
    const oldCanvas = fakeCanvas('old').canvas
    const newCanvas = fakeCanvas('replacement').canvas

    activeAsyncDriver = async ({ updateTexture }) => {
        updateTexture('overlayTex', oldCanvas)
        await oldGate
    }
    const { pipeline, backend } = makePipeline()
    await pipeline.init(64, 64)
    const nodeId = [...pipeline._asyncInitPromises.keys()][0]
    const oldRun = pipeline._asyncInitPromises.get(nodeId)

    activeAsyncDriver = async ({ updateTexture }) => {
        updateTexture('overlayTex', newCanvas)
        await newGate
    }
    pipeline._startAsyncInit(nodeId, uploadProbeDef, { params: { seed: 2 } })

    // Old cancelled promise settles after the replacement has already queued its canvas.
    releaseOld()
    await oldRun

    // Replacement now completes while paused; its queued upload must survive and flush.
    releaseNew()
    await pipeline.whenAsyncInitsSettled()

    assert.equal(backend.uploads.length, 1,
        `expected replacement generation to upload once, got ${backend.uploads.length}`)
    assert.equal(backend.uploads[0].source, newCanvas,
        'cancelled completion must not delete its replacement upload')
    pipeline.dispose()
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
