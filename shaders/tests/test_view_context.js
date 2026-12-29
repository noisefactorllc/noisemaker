/**
 * The view context: the scene pass and an effect pass receive the same view.
 *
 * One program camera, one view context, a pipeline and a scene renderer, wired
 * as CanvasRenderer wires them. At 1024 x 1024 and 1920 x 1080, untiled and in
 * a tile, the effect pass's view globals match the presented scene, including
 * the crop when screen-space passes draw a wider G-buffer. The matrices are
 * in each backend's clip space. The orthographic form an effect builds
 * from its globals is the view context's, which is the camera contract's. The
 * pixel and depth conversions invert the projection, a write to the program
 * camera reaches the next frame of both passes, and the view globals can be
 * declared in a Portable package. Under the canvas renderer, a camera write
 * while a scene render awaits moves no pass of that frame: every pass takes
 * the view the frame began with, or, while a render is in flight, the view of
 * the scene image it composites.
 *
 * Run: node shaders/tests/test_view_context.js
 */

import { Backend } from '../src/runtime/backend.js'
import assert from 'node:assert/strict'
import { ViewContext, VIEW_GLOBALS, resolveTile } from '../src/renderer/view-context.js'
import { ProgramCamera, projectionMatrix, toWebGPUClip, viewMatrix as contractViewMatrix } from '../src/scene/camera-contract.js'
import { orthographicMatrix, tileOrthographicMatrix } from '../src/scene/math.js'
import { mat4 } from '../src/scene/linalg.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { SceneTree } from '../src/scene/tree.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { loadPortablePackage } from '../src/portable/package.js'

let checks = 0
function check(name, fn) {
    fn()
    checks++
    console.log(`PASS: ${name}`)
}
async function checkAsync(name, fn) {
    await fn()
    checks++
    console.log(`PASS: ${name}`)
}

const CAMERA = { pos: [1.5, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 50, height: 3, near: 0.25, far: 400 }

/** The views a frame can be rendered at: the size rendered and its tile region. */
const FRAMES = [
    { label: '1024 x 1024', width: 1024, height: 1024, region: null },
    { label: '1920 x 1080', width: 1920, height: 1080, region: null },
    { label: 'tile [512, 512] of 1024 x 1024', width: 512, height: 512, region: { offset: [512, 512], fullResolution: [1024, 1024] } },
    { label: 'tile [960, 0] of 1920 x 1080', width: 960, height: 540, region: { offset: [960, 0], fullResolution: [1920, 1080] } }
]

/** A backend stub that records the passes the scene renderer submits. */
function sceneBackend(type) {
    return {
        type,
        device: type === 'webgpu' ? {} : undefined,
        passes: [],
        createTexture() {},
        createCubeTexture() {},
        destroyTexture() {},
        clearTexture() {},
        generateSceneSpecularMipmaps() {},
        async compileProgram() {},
        executePasses: Backend.prototype.executePasses,
        executePass(pass) { this.passes.push(pass) },
        beginFrame() {},
        endFrame() {},
        uploadMeshData() { return { success: true } }
    }
}

function sceneTree() {
    return SceneTree.fromIR({
        camera: { fov: 60, near: 0.1, far: 1000, position: [0, 0, 5], target: [0, 0, 0] },
        lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
        materials: [],
        settings: {},
        nodes: [{ id: 'box', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null }]
    })
}

/**
 * A renderer's view, wired as CanvasRenderer wires it: one program camera,
 * one view context over it, the pipeline and the scene renderer both reading
 * that context, and the scene's tree holding that camera.
 */
async function wiredView({ width, height, region }, backend) {
    const camera = new ProgramCamera(CAMERA)
    const view = new ViewContext(camera)
    const scene = new SceneRenderer(sceneBackend(backend === 'webgpu' ? 'webgpu' : 'webgl2'), null)
    scene.viewContext = view
    await scene.initialize(width, height)
    const tree = sceneTree()
    tree.camera = camera
    const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} },
        { getName: () => (backend === 'webgpu' ? 'WebGPU' : 'WebGL2') }, { viewContext: view })
    pipeline.width = width
    pipeline.height = height
    if (region) pipeline.setTileRegion(region)
    return { camera, view, scene, tree, pipeline, region }
}

/** Render one frame of both passes and return what each received. */
async function frame({ scene, tree, pipeline, region }) {
    scene.backend.passes.length = 0
    await scene.render(tree, { elapsed: 0 }, 'scene_color', region)
    pipeline.updateGlobalUniforms(0, 0)
    const gbuffer = scene.backend.passes.find(p => p.program === 'scene_mesh_gbuf')
    assert.ok(gbuffer, 'the scene drew its G-buffer pass')
    const present = scene.backend.passes.find(p => p.program === 'scene_tonemap_present')
    return {
        sceneView: Array.from(gbuffer.uniforms.u_viewMatrix),
        sceneProjection: Array.from(gbuffer.uniforms.u_projectionMatrix),
        sceneWindow: Array.from(present.uniforms.u_sceneWindow),
        globals: pipeline.globalUniforms
    }
}

function assertClose(actual, expected, tolerance, label) {
    assert.equal(actual.length, expected.length, `${label}: length`)
    for (let i = 0; i < expected.length; i++) {
        const scale = Math.max(1, Math.abs(expected[i]))
        assert.ok(Math.abs(actual[i] - expected[i]) <= tolerance * scale,
            `${label}[${i}]: ${actual[i]} is not ${expected[i]} within ${tolerance}`)
    }
}

const f32 = values => Array.from(Float32Array.from(values))

// -----------------------------------------------------------------------------
// The presented scene and the effect pass have the same projection.
// -----------------------------------------------------------------------------

for (const backend of ['webgl2', 'webgpu']) {
    for (const spec of FRAMES) {
        await checkAsync(`${backend}, ${spec.label}: the effect pass receives the scene pass's view, in its backend's clip space`, async () => {
            const wired = await wiredView(spec, backend)
            if (spec.region) wired.tree.settings = { ssao: 0, reflections: 0 }
            const { sceneView, sceneProjection, sceneWindow, globals } = await frame(wired)
            assert.deepEqual(sceneWindow, [0, 0, 1, 1])

            // The scene's vertex stages take GL matrices on both backends and
            // make WebGPU's conversion in their generated code.
            const glProjection = f32(projectionMatrix(new Float32Array(16), wired.camera,
                { width: spec.region?.fullResolution[0] ?? spec.width, height: spec.region?.fullResolution[1] ?? spec.height }))
            if (!spec.region) assert.deepEqual(sceneProjection, glProjection, 'the scene draws the contract\'s projection')

            assert.deepEqual(globals.viewMatrix, sceneView, 'viewMatrix is the scene pass\'s view matrix')
            const expected = backend === 'webgpu'
                ? f32(toWebGPUClip(Float32Array.from(sceneProjection)))
                : sceneProjection
            assert.deepEqual(globals.projectionMatrix, expected, 'projectionMatrix is the scene pass\'s projection')

            const product = mat4.multiply(mat4.create(), Float32Array.from(globals.projectionMatrix), Float32Array.from(globals.viewMatrix))
            const identity = mat4.multiply(mat4.create(), Float32Array.from(globals.inverseViewProjection), product)
            assertClose(Array.from(identity), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1e-5,
                'inverseViewProjection inverts projectionMatrix * viewMatrix')

            assert.deepEqual(globals.viewPosition, CAMERA.pos)
            assert.equal(globals.viewNear, CAMERA.near)
            assert.equal(globals.viewFar, CAMERA.far)
            assert.equal(globals.viewTanHalfFov, Math.tan(CAMERA.fov * Math.PI / 360))
            assert.equal(globals.viewOrthoHeight, CAMERA.height)

            if (spec.region) {
                wired.tree.settings = {}
                const padded = await frame(wired)
                assert.deepEqual(padded.sceneView, sceneView)
                assert.deepEqual(padded.globals.projectionMatrix, expected, 'the margin stays internal to the scene')

                // Invert the presentation shader's UV window in clip space.
                // In WebGPU clip space the window's origin is at the top.
                const [x, y, w, h] = padded.sceneWindow
                assert.ok(w > 0 && w < 1 && h > 0 && h < 1, 'the scene cropped a padded tile')
                const crop = mat4.create()
                crop[0] = 1 / w
                crop[5] = 1 / h
                crop[12] = (1 - 2 * x - w) / w
                crop[13] = (1 - 2 * y - h) / h
                const work = Float32Array.from(padded.sceneProjection)
                if (backend === 'webgpu') toWebGPUClip(work)
                const presented = mat4.multiply(mat4.create(), crop, work)
                assertClose(presented, expected, 1e-6, 'the cropped G-buffer projects onto the requested tile')
            }
        })

        check(`${backend}, ${spec.label}: the orthographic projection an effect builds from its globals is the view context's`, () => {
            const camera = new ProgramCamera(CAMERA)
            const view = new ViewContext(camera).latch(spec.width, spec.height, spec.region)
            const globals = view.writeGlobals({}, backend)
            const full = spec.region ? spec.region.fullResolution : [spec.width, spec.height]
            const aspect = full[0] / full[1]
            const fromGlobals = new Float32Array(16)
            if (view.tile) {
                tileOrthographicMatrix(fromGlobals, globals.viewOrthoHeight, globals.viewNear, globals.viewFar, view.tile)
            } else {
                orthographicMatrix(fromGlobals, globals.viewOrthoHeight, aspect, globals.viewNear, globals.viewFar)
            }
            if (backend === 'webgpu') toWebGPUClip(fromGlobals)
            const context = view.matrices(backend, 'orthographic').projection
            assert.deepEqual(Array.from(fromGlobals), Array.from(context))
            if (!spec.region) {
                const contract = projectionMatrix(new Float32Array(16), camera, { width: spec.width, height: spec.height },
                    { projection: 'orthographic', backend })
                assert.deepEqual(Array.from(context), Array.from(contract), 'the camera contract\'s orthographic projection')
            }
        })
    }
}

// -----------------------------------------------------------------------------
// A tile's view is a piece of the full view.
// -----------------------------------------------------------------------------

/** A world point's full-image pixel and depth through a latched view. */
function project(view, point, backend, projection) {
    const clip = view.viewToClip([0, 0, 0, 0], view.worldToView([0, 0, 0], point), { backend, projection })
    const ndc = [clip[0] / clip[3], clip[1] / clip[3], clip[2] / clip[3]]
    const tile = view.tile
    const left = tile ? tile.x : 0
    const bottom = tile ? tile.y : 0
    const imageY = backend === 'webgpu' ? -ndc[1] : ndc[1]
    return {
        x: left + (ndc[0] + 1) / 2 * view.width,
        y: bottom + (imageY + 1) / 2 * view.height,
        depth: backend === 'webgpu' ? ndc[2] : (ndc[2] + 1) / 2
    }
}

const POINTS = [[0, 0.5, 0], [0.4, 0.9, -0.3], [-0.6, 0.2, 0.5], [0.25, 0.75, 1.1]]

for (const backend of ['webgl2', 'webgpu']) {
    for (const projection of ['perspective', 'orthographic']) {
        check(`${backend} ${projection}: a world point lands on the same full-image pixel in every tile that holds it`, () => {
            const camera = new ProgramCamera(CAMERA)
            const whole = new ViewContext(camera).latch(1920, 1080)
            const tiles = [[0, 0], [960, 0], [0, 540], [960, 540]].map(offset =>
                new ViewContext(camera).latch(960, 540, { offset, fullResolution: [1920, 1080] }))
            for (const point of POINTS) {
                const expected = project(whole, point, backend, projection)
                const tile = tiles.find(t => expected.x >= t.tile.x && expected.x < t.tile.x + 960 &&
                    expected.y >= t.tile.y && expected.y < t.tile.y + 540)
                const got = project(tile, point, backend, projection)
                assert.ok(Math.abs(got.x - expected.x) < 1e-3 && Math.abs(got.y - expected.y) < 1e-3,
                    `pixel (${got.x}, ${got.y}) is not (${expected.x}, ${expected.y})`)
                assert.ok(Math.abs(got.depth - expected.depth) < 1e-6, 'depth')
            }
        })
    }
}

// -----------------------------------------------------------------------------
// The conversions: world to view to clip, and pixel and depth back to world.
// -----------------------------------------------------------------------------

for (const backend of ['webgl2', 'webgpu']) {
    for (const projection of ['perspective', 'orthographic']) {
        for (const spec of FRAMES) {
            check(`${backend} ${projection}, ${spec.label}: pixelToWorld inverts the projection`, () => {
                const view = new ViewContext(new ProgramCamera(CAMERA)).latch(spec.width, spec.height, spec.region)
                for (const point of POINTS) {
                    const { x, y, depth } = project(view, point, backend, projection)
                    const back = view.pixelToWorld([0, 0, 0], x, y, depth, { backend, projection })
                    assertClose(back, point, 1e-3, 'world point')
                }
            })
        }
    }
}

check('worldToView is the view matrix, and the camera sits at the view origin looking down -Z', () => {
    const view = new ViewContext(new ProgramCamera(CAMERA)).latch(1024, 1024)
    assertClose(view.worldToView([0, 0, 0], CAMERA.pos), [0, 0, 0], 1e-6, 'the camera position')
    const target = view.worldToView([0, 0, 0], CAMERA.target)
    const distance = Math.hypot(...CAMERA.pos.map((p, i) => p - CAMERA.target[i]))
    assertClose(target, [0, 0, -distance], 1e-5, 'the target')
})

// -----------------------------------------------------------------------------
// The tile region.
// -----------------------------------------------------------------------------

check('a region that is the whole image, or a malformed one, is no tile', () => {
    assert.equal(resolveTile(null, 64, 64), null)
    assert.equal(resolveTile({ offset: [0, 0], fullResolution: [64, 64] }, 64, 64), null)
    assert.equal(resolveTile({ offset: [0, 0], fullResolution: [0, 64] }, 64, 64), null)
    assert.equal(resolveTile({ offset: [Number.NaN, 0], fullResolution: [128, 64] }, 64, 64), null)
    const validRegion = { offset: [0, 0], fullResolution: [1024, 1024] }
    for (const [w, h] of [
        [0, 512],
        [512, 0],
        [-10, 512],
        [512, -10],
        [Number.NaN, 512],
        [512, Number.NaN],
        [Number.POSITIVE_INFINITY, 512],
        [512, Number.NEGATIVE_INFINITY],
        ['64', 512],
        [512, undefined]
    ]) {
        assert.equal(resolveTile(validRegion, w, h), null, `invalid tile size (${String(w)}, ${String(h)})`)
    }
    assert.deepEqual(resolveTile({ offset: [64, 0], fullResolution: [128, 64] }, 64, 64),
        { x: 64, y: 0, width: 64, height: 64, fullWidth: 128, fullHeight: 64 })
})

check('ViewContext.matrices rejects unknown and inherited Object.prototype keys', () => {
    const view = new ViewContext().latch(128, 128)
    assert.throws(() => view.matrices('metal', 'perspective'), RangeError)
    assert.throws(() => view.matrices('webgl2', 'fisheye'), RangeError)
    assert.throws(() => view.matrices('constructor', 'toString'), RangeError)
    assert.throws(() => view.matrices('__proto__', 'toString'), RangeError)
    assert.throws(() => view.matrices('webgl2', 'toString'), RangeError)
    assert.throws(() => view.matrices('webgl2', 'constructor'), RangeError)
    assert.throws(() => view.matrices('toString', 'perspective'), RangeError)
})

check('a tile takes the full image\'s aspect and the render scale of its region', () => {
    const view = new ViewContext().latch(960, 270, { offset: [0, 270], fullResolution: [1920, 1080], renderScale: 2 })
    assert.equal(view.aspect, 1920 / 1080)
    assert.equal(view.renderScale, 2)
    view.latch(1920, 1080)
    assert.equal(view.tile, null, 'the next untiled frame drops the tile')
    assert.equal(view.renderScale, 1)
})

// -----------------------------------------------------------------------------
// The program camera is the scene's camera, and a write reaches the next frame.
// -----------------------------------------------------------------------------

await checkAsync('a write to the program camera, through either handle, moves both passes on the next frame', async () => {
    const wired = await wiredView(FRAMES[1], 'webgl2')
    const before = await frame(wired)

    // A host write through renderer.camera, which is this camera.
    wired.camera.set({ pos: [4, 1, -3], target: [0, 1, 0] })
    const afterHost = await frame(wired)
    assert.notDeepEqual(afterHost.sceneView, before.sceneView, 'the scene moved')
    assert.deepEqual(afterHost.globals.viewMatrix, afterHost.sceneView, 'the effect pass moved with it')
    assert.deepEqual(afterHost.globals.viewPosition, [4, 1, -3])

    // A write through sceneTree.camera, the same object.
    assert.equal(wired.tree.camera, wired.camera)
    wired.tree.camera.fov = 30
    const afterTree = await frame(wired)
    assert.notDeepEqual(afterTree.sceneProjection, afterHost.sceneProjection, 'the scene zoomed')
    assert.deepEqual(afterTree.globals.projectionMatrix, afterTree.sceneProjection, 'the effect pass zoomed with it')
    assert.equal(afterTree.globals.viewTanHalfFov, Math.tan(15 * Math.PI / 180))
})

await checkAsync('a frame allocates no new view global: each one is written in place', async () => {
    const wired = await wiredView(FRAMES[0], 'webgpu')
    const first = await frame(wired)
    const held = Object.fromEntries(Object.keys(VIEW_GLOBALS).map(name => [name, first.globals[name]]))
    wired.camera.set({ pos: [0, 3, 3] })
    const second = await frame(wired)
    for (const name of ['viewMatrix', 'projectionMatrix', 'inverseViewProjection', 'viewPosition']) {
        assert.equal(second.globals[name], held[name], `${name} is the same array`)
    }
    assert.deepEqual(second.globals.viewPosition, [0, 3, 3])
})

// -----------------------------------------------------------------------------
// One view per frame. A scene render awaits, longest while it compiles a
// lighting shader, and a host can write the camera meanwhile. The canvas
// renderer holds the view context and sets each frame's view, so the scene and
// the effect passes of one frame agree, and the write reaches the next frame.
// -----------------------------------------------------------------------------

function deferred() {
    let resolve
    const promise = new Promise(done => { resolve = done })
    return { promise, resolve }
}

async function settle(turns = 8) {
    for (let turn = 0; turn < turns; turn++) await Promise.resolve()
}

/** The view matrix of a camera with CAMERA's fields and these. */
const viewOf = fields => Array.from(contractViewMatrix(new Float32Array(16), new ProgramCamera({ ...CAMERA, ...fields })))

/**
 * A canvas renderer's scene state as compile() leaves it: the program camera,
 * the view context it holds, the scene renderer over a recording backend, and
 * a pipeline whose render (and, for a simulation scene, advance and draw)
 * writes the globals and records the view they carry.
 */
async function sceneCanvas(backend, { simulation = false } = {}) {
    const camera = new ProgramCamera(CAMERA)
    const view = new ViewContext(camera).hold()
    const scene = new SceneRenderer(sceneBackend(backend), null)
    scene.viewContext = view
    await scene.initialize(1024, 1024)
    const tree = sceneTree()
    tree.camera = camera
    const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} },
        { getName: () => (backend === 'webgpu' ? 'WebGPU' : 'WebGL2') }, { viewContext: view })
    pipeline.width = 1024
    pipeline.height = 1024
    const effects = []
    const record = phase => effects.push({ phase, view: [...pipeline.globalUniforms.viewMatrix] })
    pipeline.render = time => { pipeline.updateGlobalUniforms(time, 0); record('render') }
    // A scene program renders the chains before its scene, the scene, then
    // the rest of the frame.
    pipeline.renderBeforeScene = time => { pipeline.updateGlobalUniforms(time, 0); record('before'); return {} }
    pipeline.renderAfterScene = () => { pipeline.writeViewGlobals(); record('render'); return true }
    pipeline.cancelSceneSplit = () => {}
    if (simulation) {
        Object.defineProperty(pipeline, 'hasSimulation', { get: () => true })
        pipeline.advance = time => { pipeline.updateGlobalUniforms(time, 0); record('advance') }
        pipeline.endSceneSplit = () => {}
        pipeline.draw = () => { pipeline.writeViewGlobals(); record('draw') }
    }
    const renderer = Object.create(CanvasRenderer.prototype)
    Object.assign(renderer, {
        _camera: camera, _view: view, _pipeline: pipeline, _sceneRenderer: scene, _sceneTree: tree,
        _isScene: true, _isContextLost: false, _sceneRenderPending: null, _sceneBindings: null, _clock: null,
        _width: 1024, _height: 1024, _tileRegion: null, _loopDuration: 10, _frameCount: 0,
        _isRunning: true, _loopStartTime: 0, _deferredFrameCount: 0, _boundRenderLoop: () => {},
        _frameTimeBuffer: new Float64Array(4), _frameTimeIndex: 0, _frameTimeCount: 0, _frameTimeBufferSize: 4,
        _fpsFrameCount: 0, _fpsLastUpdateTime: 0
    })
    // Changing the light count forces a real build even on a warm renderer.
    let gate = null
    scene.backend.compileProgram = async () => {
        if (gate) await gate.promise
    }
    return {
        renderer, scene, camera, effects,
        holdCompile: () => {
            tree.lights.push(tree.lights[0])
            gate = deferred()
        },
        releaseCompile: () => { gate.resolve(); gate = null }
    }
}

/** The view matrix the scene's last G-buffer pass drew with. */
function lastSceneView(scene) {
    const gbuffer = scene.backend.passes.findLast(p => p.program === 'scene_mesh_gbuf')
    assert.ok(gbuffer, 'the scene drew its G-buffer pass')
    return Array.from(gbuffer.uniforms.u_viewMatrix)
}

for (const backend of ['webgl2', 'webgpu']) {
    await checkAsync(`${backend}: a camera write while the scene render compiles moves no pass of that frame, and both passes of the next`, async () => {
        const c = await sceneCanvas(backend)
        c.holdCompile()
        const rendering = c.renderer.render(0)
        await settle()
        assert.ok(c.renderer._sceneRenderPending, 'the scene render waits on its lighting shader')
        c.camera.pos = [4, 1, 5]
        c.releaseCompile()
        await rendering
        const sceneView = lastSceneView(c.scene)
        assert.deepEqual(sceneView, viewOf({}), 'the scene drew the camera as the frame began')
        assert.deepEqual(c.effects.at(-1).view, sceneView, 'the effect pass took the scene\'s view')

        await c.renderer.render(0)
        const next = lastSceneView(c.scene)
        assert.deepEqual(next, viewOf({ pos: [4, 1, 5] }), 'the write reached the next frame\'s scene')
        assert.deepEqual(c.effects.at(-1).view, next, 'and its effect pass')
    })
}

await checkAsync('a loop frame that blits the last scene image while the next one renders takes that image\'s view', async () => {
    const c = await sceneCanvas('webgl2')
    const previousRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 1
    try {
        await c.renderer._renderLoop(16)
        const first = lastSceneView(c.scene)
        assert.deepEqual(first, viewOf({}))
        assert.deepEqual(c.effects.at(-1).view, first)

        // Frame A starts a scene render, which waits; the camera moves during it.
        c.camera.pos = [4, 1, 5]
        c.holdCompile()
        const frameA = c.renderer._renderLoop(33)
        await settle()
        c.camera.pos = [-3, 2, 4]

        // Frame B runs while A's render is in flight: it blits the first image.
        await c.renderer._renderLoop(50)
        assert.deepEqual(c.effects.at(-1).view, first, 'frame B composites the first image with its view')
        assert.deepEqual(lastSceneView(c.scene), first, 'and drew no scene of its own')

        c.releaseCompile()
        await frameA
        const second = lastSceneView(c.scene)
        assert.deepEqual(second, viewOf({ pos: [4, 1, 5] }), 'frame A drew the camera as it began')
        assert.deepEqual(c.effects.at(-1).view, second, 'and its effect pass took that view')

        await c.renderer._renderLoop(66)
        const third = lastSceneView(c.scene)
        assert.deepEqual(third, viewOf({ pos: [-3, 2, 4] }), 'the write during frame A reached the next frame')
        assert.deepEqual(c.effects.at(-1).view, third)
    } finally {
        globalThis.requestAnimationFrame = previousRaf
    }
})

await checkAsync('a simulation scene\'s passes before and after its scene render take the frame\'s one view', async () => {
    const c = await sceneCanvas('webgpu', { simulation: true })
    c.holdCompile()
    const rendering = c.renderer.render(0)
    await settle()
    c.camera.pos = [4, 1, 5]
    c.releaseCompile()
    await rendering
    const sceneView = lastSceneView(c.scene)
    const [advance, draw] = c.effects.slice(-2)
    assert.deepEqual([advance.phase, draw.phase], ['advance', 'draw'])
    assert.deepEqual(sceneView, viewOf({}), 'the scene drew the camera as the frame began')
    assert.deepEqual(advance.view, sceneView, 'the passes before the scene render')
    assert.deepEqual(draw.view, sceneView, 'the passes that composite the scene image')
})

check('draw() writes the held view again before the passes that composite the scene image', () => {
    const camera = new ProgramCamera(CAMERA)
    const view = new ViewContext(camera).latch(64, 64).hold()
    const pipeline = new Pipeline({ passes: [{ id: 'composite' }], programs: {}, textures: {} },
        { getName: () => 'WebGL2', beginFrame() {}, endFrame() {} }, { viewContext: view })
    pipeline.width = 64
    pipeline.height = 64
    pipeline.updateGlobalUniforms(0, 0)
    assert.deepEqual(pipeline.globalUniforms.viewMatrix, viewOf({}), 'advance() wrote the frame\'s view')

    // The renderer sets the view of the scene image drawn since.
    view.copyFrom(new ViewContext(new ProgramCamera({ ...CAMERA, pos: [4, 1, 5] })).latch(64, 64))
    const atPass = []
    pipeline._writtenSurfaces = new Set()
    pipeline._advancedGraph = pipeline.graph
    pipeline._simulation = { sceneDrawPasses: new Set([0]), stepPasses: new Set() }
    pipeline._mipTargets = []
    pipeline.executeGraphPass = () => { atPass.push([...pipeline.globalUniforms.viewMatrix]); return 1 }
    pipeline.presentRenderSurface = () => {}
    pipeline.draw()
    assert.deepEqual(atPass, [viewOf({ pos: [4, 1, 5] })])
})

check('a pipeline does not latch a held view context, and latches it again once released', () => {
    const camera = new ProgramCamera(CAMERA)
    const view = new ViewContext(camera).latch(64, 64).hold()
    const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, { getName: () => 'WebGL2' }, { viewContext: view })
    pipeline.width = 64
    pipeline.height = 64
    camera.pos = [4, 1, 5]
    pipeline.updateGlobalUniforms(0, 0)
    assert.deepEqual(pipeline.globalUniforms.viewMatrix, viewOf({}), 'held: the view its owner set')
    view.release()
    pipeline.updateGlobalUniforms(0, 0)
    assert.deepEqual(pipeline.globalUniforms.viewMatrix, viewOf({ pos: [4, 1, 5] }), 'released: latched from the camera')
})

check('a renderer whose program has no scene releases the view context', () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    const view = new ViewContext().hold()
    Object.assign(renderer, { _view: view, _sceneRenderer: null, _clock: null })
    renderer._clearSceneState()
    assert.equal(view.held, false)
})

check('copyFrom takes every field and matrix of a latch', () => {
    const source = new ViewContext(new ProgramCamera(CAMERA)).latch(960, 540, FRAMES[3].region)
    const copy = new ViewContext().copyFrom(source)
    for (const name of ['camera', 'width', 'height', 'aspect', 'tileRegion', 'tile', 'renderScale', 'fov', 'orthoHeight', 'near', 'far', 'tanHalfFov']) {
        assert.equal(copy[name], source[name], name)
    }
    for (const name of ['position', 'target', 'up', 'viewMatrix']) assert.deepEqual(Array.from(copy[name]), Array.from(source[name]), name)
    for (const backend of ['webgl2', 'webgpu']) {
        for (const projection of ['perspective', 'orthographic']) {
            for (const [name, matrix] of Object.entries(source.matrices(backend, projection))) {
                assert.deepEqual(Array.from(copy.matrices(backend, projection)[name]), Array.from(matrix), `${backend} ${projection} ${name}`)
            }
        }
    }
})

check('the view globals follow every other global, so no packed offset moves', () => {
    const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, { getName: () => 'WebGPU' })
    pipeline.width = 64
    pipeline.height = 64
    pipeline.updateGlobalUniforms(0, 0)
    const names = Object.keys(pipeline.globalUniforms)
    assert.deepEqual(names.slice(-Object.keys(VIEW_GLOBALS).length), Object.keys(VIEW_GLOBALS))
    assert.ok(pipeline.viewContext instanceof ViewContext, 'a pipeline made alone has a default view context')
})

// -----------------------------------------------------------------------------
// The view globals in a WGSL uniform struct, and in the Portable format.
// -----------------------------------------------------------------------------

check('a WGSL uniform struct that declares the view globals packs each one at its WGSL offset', () => {
    const backend = Object.create(WebGPUBackend.prototype)
    const source = `
struct Uniforms {
    resolution: vec2<f32>,
    aspect: f32,
    viewMatrix: mat4x4<f32>,
    projectionMatrix: mat4x4<f32>,
    inverseViewProjection: mat4x4<f32>,
    viewPosition: vec3<f32>,
    viewNear: f32,
    viewFar: f32,
    viewTanHalfFov: f32,
    viewOrthoHeight: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn main() -> @location(0) vec4<f32> { return u.viewMatrix[0] + u.projectionMatrix[1]; }
`
    const layout = backend.parseWgslStructByteLayout(source)
    const offsets = Object.fromEntries(layout.map(entry => [entry.name, entry.offset]))
    assert.deepEqual(offsets, {
        resolution: 0, aspect: 8, viewMatrix: 16, projectionMatrix: 80, inverseViewProjection: 144,
        viewPosition: 208, viewNear: 220, viewFar: 224, viewTanHalfFov: 228, viewOrthoHeight: 232
    })
    assert.equal(layout.structSize, 240)

    const globals = new ViewContext(new ProgramCamera(CAMERA)).latch(64, 64).writeGlobals({ resolution: [64, 64], aspect: 1 }, 'webgpu')
    const bytes = backend.packUniformsWithByteLayout(globals, layout)
    const floats = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
    assert.deepEqual(Array.from(floats.subarray(4, 20)), f32(globals.viewMatrix))
    assert.deepEqual(Array.from(floats.subarray(20, 36)), f32(globals.projectionMatrix))
    assert.deepEqual(Array.from(floats.subarray(36, 52)), f32(globals.inverseViewProjection))
    assert.deepEqual(Array.from(floats.subarray(52, 55)), f32(globals.viewPosition))
    assert.deepEqual(Array.from(floats.subarray(55, 59)), f32([globals.viewNear, globals.viewFar, globals.viewTanHalfFov, globals.viewOrthoHeight]))
})

check('a Portable package can declare every view global as a built-in uniform, on both backends', () => {
    const glsl = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 inverseViewProjection;
uniform vec3 viewPosition;
uniform float viewNear;
uniform float viewFar;
uniform float viewTanHalfFov;
uniform float viewOrthoHeight;
out vec4 fragColor;
void main() {
    vec2 ndc = gl_FragCoord.xy / resolution * 2.0 - 1.0;
    vec4 world = inverseViewProjection * vec4(ndc, 1.0, 1.0);
    vec3 ray = normalize(world.xyz / world.w - viewPosition);
    vec4 clip = projectionMatrix * viewMatrix * vec4(viewPosition + ray, 1.0);
    fragColor = vec4(ray * 0.5 + 0.5, clip.w * viewTanHalfFov + viewOrthoHeight + viewNear + viewFar);
}
`
    const wgsl = `@group(0) @binding(0) var<uniform> resolution: vec2<f32>;
@group(0) @binding(1) var<uniform> viewMatrix: mat4x4<f32>;
@group(0) @binding(2) var<uniform> projectionMatrix: mat4x4<f32>;
@group(0) @binding(3) var<uniform> inverseViewProjection: mat4x4<f32>;
@group(0) @binding(4) var<uniform> viewPosition: vec3<f32>;
@group(0) @binding(5) var<uniform> viewNear: f32;
@group(0) @binding(6) var<uniform> viewFar: f32;
@group(0) @binding(7) var<uniform> viewTanHalfFov: f32;
@group(0) @binding(8) var<uniform> viewOrthoHeight: f32;

@fragment
fn main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let ndc = vec2<f32>(position.x, resolution.y - position.y) / resolution * 2.0 - 1.0;
    let world = inverseViewProjection * vec4<f32>(ndc.x, -ndc.y, 1.0, 1.0);
    let ray = normalize(world.xyz / world.w - viewPosition);
    let clip = projectionMatrix * viewMatrix * vec4<f32>(viewPosition + ray, 1.0);
    return vec4<f32>(ray * 0.5 + 0.5, clip.w * viewTanHalfFov + viewOrthoHeight + viewNear + viewFar);
}
`
    const definition = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'View Rays',
        func: 'viewRays',
        namespace: 'user',
        description: 'Draws the view ray through each pixel',
        starter: false,
        tags: ['3d'],
        globals: {},
        passes: { render: { program: 'rays', inputs: {}, outputs: { fragColor: 'outputTex' } } }
    }
    const files = { 'definition.json': JSON.stringify(definition), 'glsl/rays.glsl': glsl, 'wgsl/rays.wgsl': wgsl }
    for (const backend of ['webgl2', 'webgpu']) {
        const loaded = loadPortablePackage(files, { backend })
        assert.deepEqual(loaded.diagnostics, [], `${backend}: no diagnostics`)
        assert.ok(loaded.definition, `${backend}: the package loads`)
    }
})

check('parseWgslStructByteLayout ignores WGSL line, block, and nested block comments while keeping component-comment detection', () => {
    const backend = new WebGPUBackend({ addEventListener() {} }, {}, {})
    const cases = [
        ['line comment field', `
struct Uniforms {
    // legacy: f32 (removed)
    scale: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(u.scale); }
`],
        ['block comment field', `
struct Uniforms {
    /* oldOffset: vec2f */
    scale: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(u.scale); }
`],
        ['nested block comment field', `
struct Uniforms {
    /* outer /* inner: vec4f */ stillComment: vec2f */
    scale: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(u.scale); }
`],
        ['comment mentioning array<...>', `
struct Uniforms {
    // previously array<vec4f, 4>
    /* also array<f32, 2> */
    scale: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(u.scale); }
`],
    ]
    for (const [label, source] of cases) {
        const layout = backend.parseWgslStructByteLayout(source)
        assert.ok(layout, `${label}: expected layout`)
        assert.deepEqual(
            layout.map(entry => ({ name: entry.name, offset: entry.offset, size: entry.size, type: entry.type, components: entry.components })),
            [{ name: 'scale', offset: 0, size: 4, type: 'float', components: 1 }],
            `${label}: field offsets must ignore comments`
        )
        assert.equal(layout.structSize, 4, `${label}: structSize must ignore comments`)
    }

    // Component-annotation comments (// (a, b, c, d)) still defer to parseNamedStructLayout.
    const annotated = `
struct Uniforms {
    data: vec4f, // (time, width, height, aspect)
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return u.data; }
`
    assert.equal(backend.parseWgslStructByteLayout(annotated), null)

    // Real array<...> field is still skipped.
    const realArray = `
struct Uniforms {
    weights: array<vec4f, 4>,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@fragment fn fs_main() -> @location(0) vec4f { return u.weights[0]; }
`
    assert.equal(backend.parseWgslStructByteLayout(realArray), null)
})

check('ViewContext.latch stays atomic on failed projection and matrices formats null-prototype keys (GAP-332)', () => {
    const view = new ViewContext()
    view.latch(640, 480)
    const prevCamera = view.camera
    const prevPosition = [...view.position]
    const prevTarget = [...view.target]
    const prevUp = [...view.up]
    const prevFov = view.fov
    const prevNear = view.near
    const prevFar = view.far
    const prevView = Array.from(view.viewMatrix)
    const prevGlProj = Array.from(view.matrices('webgl2', 'perspective').projection)
    const prevGpuProj = Array.from(view.matrices('webgpu', 'perspective').projection)

    const badCam = {
        _state: { pos: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 90, height: 4, near: 10, far: 5 }
    }
    assert.throws(() => view.latch(100, 200, null, badCam), RangeError)
    assert.equal(view.camera, prevCamera, 'failed latch must preserve previous camera reference')
    assert.equal(view.width, 640, 'failed latch must preserve previous width')
    assert.equal(view.height, 480, 'failed latch must preserve previous height')
    assert.equal(view.fov, prevFov, 'failed latch must preserve previous fov')
    assert.equal(view.near, prevNear, 'failed latch must preserve previous near')
    assert.equal(view.far, prevFar, 'failed latch must preserve previous far')
    assert.deepEqual(view.position, prevPosition, 'failed latch must preserve previous position')
    assert.deepEqual(view.target, prevTarget, 'failed latch must preserve previous target')
    assert.deepEqual(view.up, prevUp, 'failed latch must preserve previous up')
    assert.deepEqual(Array.from(view.viewMatrix), prevView, 'failed latch must preserve previous viewMatrix')
    assert.deepEqual(Array.from(view.matrices('webgl2', 'perspective').projection), prevGlProj, 'failed latch must preserve previous webgl2 projection')
    assert.deepEqual(Array.from(view.matrices('webgpu', 'perspective').projection), prevGpuProj, 'failed latch must preserve previous webgpu projection')

    assert.throws(() => view.matrices(Object.create(null), 'perspective'), RangeError)
    assert.throws(() => view.matrices('webgl2', Object.create(null)), RangeError)
    assert.throws(() => view.matrices(Symbol('backend'), Symbol('proj')), RangeError)
})

check('GAP-292: ViewContext guards null options, null constructor/copyFrom/writeGlobals args, non-positive latch dims, and zero clip w', () => {
    // 1. new ViewContext(null) defaults cleanly to a fresh ProgramCamera and latches without throwing.
    const vcNullCam = new ViewContext(null)
    assert.ok(vcNullCam.camera instanceof ProgramCamera)
    assert.doesNotThrow(() => vcNullCam.latch(100, 100))

    // 2. viewToClip and pixelToWorld treat null options as {}.
    const vc = new ViewContext().latch(100, 100)
    assert.deepEqual(
        vc.viewToClip([0, 0, 0, 0], [0, 0, -1], null),
        vc.viewToClip([0, 0, 0, 0], [0, 0, -1])
    )
    assert.deepEqual(
        vc.pixelToWorld([0, 0, 0], 50, 50, 0.5, null),
        vc.pixelToWorld([0, 0, 0], 50, 50, 0.5)
    )

    // 3. copyFrom(null) and writeGlobals(null, 'webgl2') throw descriptive TypeErrors.
    assert.throws(() => vc.copyFrom(null), err => err instanceof TypeError && /ViewContext/.test(err.message))
    assert.throws(() => vc.writeGlobals(null, 'webgl2'), err => err instanceof TypeError && /globals/.test(err.message))

    // 4. latch(0, 0) / negative / non-finite dimensions normalize consistently with frameAspect=1 so pixelToWorld stays finite.
    for (const [w, h] of [[0, 0], [-10, 50], [NaN, 100], [100, Infinity]]) {
        const vcBad = new ViewContext().latch(w, h)
        assert.ok(vcBad.width > 0 && Number.isFinite(vcBad.width), `normalized width for (${w}, ${h})`)
        assert.ok(vcBad.height > 0 && Number.isFinite(vcBad.height), `normalized height for (${w}, ${h})`)
        assert.equal(vcBad.aspect, 1)
        const world = vcBad.pixelToWorld([0, 0, 0], 0, 0, 0.5)
        assert.ok(world.every(Number.isFinite), `pixelToWorld finite for (${w}, ${h}): ${world}`)
    }

    // 5. Singular zeroed inverseViewProjection (clip[3] === 0) and zeroed width guard against NaN/Infinity.
    const vcSing = new ViewContext().latch(100, 100)
    vcSing.matrices('webgl2', 'perspective').inverseViewProjection.fill(0)
    const singWorld = vcSing.pixelToWorld([1, 2, 3], 50, 50, 0.5)
    assert.deepEqual(singWorld, [0, 0, 0])

    const vcZeroW = new ViewContext().latch(100, 100)
    vcZeroW.width = 0
    assert.deepEqual(vcZeroW.pixelToWorld([1, 2, 3], 50, 50, 0.5), [0, 0, 0])

    // GAP-650: array camera and array globals are rejected explicitly
    assert.throws(() => new ViewContext([]), TypeError)
    assert.throws(() => vc.writeGlobals([], 'webgl2'), TypeError)
})

check('an invalid frame size after a tile restores the full square projections', () => {
    const square = new ViewContext().latch(1, 1)
    const view = new ViewContext()
    for (const [width, height] of [[0, 64], [128, Infinity]]) {
        view.latch(64, 32, { offset: [64, 32], fullResolution: [128, 64] })
        view.latch(width, height)
        for (const backend of ['webgl2', 'webgpu']) {
            for (const projection of ['perspective', 'orthographic']) {
                assert.deepEqual(view.matrices(backend, projection), square.matrices(backend, projection))
            }
        }
    }
})

check('ViewContext.copyFrom validates before mutating receiver and latch normalizes invalid renderScale', () => {
    const vc = new ViewContext().latch(64, 48)
    const prevCamera = vc.camera
    const prevPos = [...vc.position]
    const prevView = Array.from(vc.viewMatrix)

    const otherSize = new ViewContext().latch(300, 100)
    for (const badView of [
        { ...otherSize, width: 0 },
        { ...otherSize, height: -1 },
        { ...otherSize, width: Infinity },
        { ...otherSize, height: NaN },
        { _sets: {}, width: 999, height: 999, camera: null },
        { _sets: { webgl2: {}, webgpu: {} }, position: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0], viewMatrix: new Float32Array(16), width: 999 },
        { _sets: { webgl2: { perspective: { projection: new Float32Array(4) } } }, position: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0], viewMatrix: new Float32Array(16), width: 999 },
    ]) {
        assert.throws(() => vc.copyFrom(badView), TypeError)
        assert.equal(vc.width, 64)
        assert.equal(vc.height, 48)
        assert.equal(vc.camera, prevCamera)
        assert.deepEqual(vc.position, prevPos)
        assert.deepEqual(Array.from(vc.viewMatrix), prevView)
    }

    const saved = Array.from(vc.matrices('webgl2', 'perspective').projection)
    for (const bad of [NaN, Infinity, Number.MAX_VALUE, Symbol('entry'), 1n]) {
        const other = new ViewContext().latch(300, 100)
        const last = other.matrices('webgpu', 'orthographic')
        if (!Number.isNaN(bad)) last.inverseViewProjection = Array.from(last.inverseViewProjection)
        last.inverseViewProjection[15] = bad
        assert.throws(() => vc.copyFrom(other), TypeError)
        assert.equal(vc.camera, prevCamera)
        assert.equal(vc.width, 64)
        assert.deepEqual(Array.from(vc.matrices('webgl2', 'perspective').projection), saved)
    }

    for (const badScale of [NaN, Infinity, -Infinity, 0, -2, '2', null]) {
        const vcScale = new ViewContext().latch(64, 64, { offset: [0, 0], fullResolution: [128, 128], renderScale: badScale })
        assert.equal(vcScale.renderScale, 1, `expected renderScale fallback to 1 for ${String(badScale)}`)
    }
})

check('GAP-794: ViewContext.viewToClip and pixelToWorld require own backend and projection options', () => {
    const seen = []
    const vc = new ViewContext()
    vc.matrices = (backend, projection) => {
        seen.push([backend, projection])
        return { projection: new Float32Array(16), inverseViewProjection: new Float32Array(16) }
    }
    vc.width = 4
    vc.height = 4
    vc.tile = null
    vc.viewToClip(new Float32Array(4), [0, 0, -1], Object.create({ backend: 'webgpu', projection: 'orthographic' }))
    vc.pixelToWorld(new Float32Array(3), 0, 0, 0, Object.create({ backend: 'webgpu', projection: 'orthographic' }))
    vc.viewToClip(new Float32Array(4), [0, 0, -1], { backend: undefined, projection: undefined })
    vc.pixelToWorld(new Float32Array(3), 0, 0, 0, { backend: undefined, projection: undefined })
    vc.viewToClip(new Float32Array(4), [0, 0, -1], { backend: 'webgpu', projection: 'orthographic' })
    vc.pixelToWorld(new Float32Array(3), 0, 0, 0, { backend: 'webgpu', projection: 'orthographic' })
    assert.deepEqual(seen, [
        ['webgl2', 'perspective'],
        ['webgl2', 'perspective'],
        ['webgl2', 'perspective'],
        ['webgl2', 'perspective'],
        ['webgpu', 'orthographic'],
        ['webgpu', 'orthographic'],
    ])
})

console.log(`view context: ${checks} checks passed`)
