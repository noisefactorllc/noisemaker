import assert from 'node:assert/strict'
import test from 'node:test'
import { compile } from '../src/lang/index.js'
import { compileProgramCamera, compileScene } from '../src/rendering/scene-compiler.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'

function makePipelineStub(width, height) {
    const pipeline = Object.create(Pipeline.prototype)
    pipeline.width = width
    pipeline.height = height
    pipeline.backend = { assertDeviceAlive() {} }
    pipeline.setLoopDuration = () => {}
    pipeline.setLoopRunning = () => {}
    pipeline.syncTime = () => {}
    pipeline.compilePrograms = async () => {}
    pipeline.dispose = () => {}
    return pipeline
}

function makeRenderer(loopDuration = 10) {
    const renderer = new CanvasRenderer()
    renderer._loopDuration = loopDuration
    renderer._pipeline = makePipelineStub(renderer._width, renderer._height)
    return renderer
}

test('standalone stateful camera previews without consuming a step, advances on valid frames, and rolls back on refusal', () => {
    const dsl = 'search synth\ncamera(fov: smooth(51, tau: 0, _id: "zoom") + 180 * time)\nread(o1).write(o0)\nrender(o0)'
    const compiled = compile(dsl)
    assert.deepEqual(compiled.diagnostics, [])
    assert.equal(compileScene(compiled), null)

    const camera = compileProgramCamera(compiled)
    const renderer = makeRenderer(10)

    renderer._commitProgramCamera(camera, null)
    assert.equal(renderer.camera.fov, 51)
    assert.ok(renderer._cameraBindings?.signalClock, 'expected standalone camera signalClock')
    assert.equal(renderer._cameraBindings.signalClock.get('zoom'), undefined)

    const refusal = renderer._preflightCamera(0.9)
    assert.equal(refusal?.code, 'ERR_CAMERA_REFUSED')
    assert.equal(renderer._cameraBindings.signalClock.get('zoom'), undefined)
    assert.equal(renderer.camera.fov, 51)

    assert.equal(renderer._preflightCamera(0), null)
    assert.equal(renderer.camera.fov, 51)
    assert.equal(renderer._cameraBindings.signalClock.get('zoom'), 51)
})

test('standalone stateful camera tracks history across frames, syncTime seek, setLoopDuration, reset, and recompile', () => {
    const dsl = 'search synth\ncamera(fov: 50 + smooth(20 * time, tau: 0.5, _id: "lag"))\nread(o1).write(o0)\nrender(o0)'
    const compiled = compile(dsl)
    assert.deepEqual(compiled.diagnostics, [])
    assert.equal(compileScene(compiled), null)

    const camera = compileProgramCamera(compiled)
    const renderer = makeRenderer(10)
    renderer._commitProgramCamera(camera, null)
    assert.equal(renderer.camera.fov, 50)
    assert.equal(renderer._cameraBindings.signalClock.get('lag'), undefined)

    assert.equal(renderer._preflightCamera(0), null)
    const first = renderer.camera.fov
    assert.equal(first, 50)

    assert.equal(renderer._preflightCamera(0.01), null)
    const stepped = renderer.camera.fov
    assert.ok(stepped > 50 && stepped < 50.2, `expected smoothed fov in (50, 50.2), got ${stepped}`)

    // syncTime() seeks the standalone clock while keeping state without adding a tick.
    renderer.syncTime(0.5)
    assert.equal(renderer._preflightCamera(0.5), null)
    assert.equal(renderer.camera.fov, stepped)

    // An unsought jump matches a fresh renderer anchored at the same phase (resetOnJump).
    const control = makeRenderer(10)
    control._commitProgramCamera(compileProgramCamera(compiled), null)
    assert.equal(control._preflightCamera(0.25), null)
    assert.equal(renderer._preflightCamera(0.25), null)
    assert.equal(renderer.camera.fov, control.camera.fov)

    // Changing loop duration scales dt per loop phase and reset returns to loop start.
    renderer.setLoopDuration(20)
    renderer._cameraBindings.signalClock.reset()
    assert.equal(renderer._preflightCamera(0), null)
    assert.equal(renderer.camera.fov, first)
    assert.equal(renderer._preflightCamera(0.01), null)
    const longerControl = makeRenderer(20)
    longerControl._commitProgramCamera(compileProgramCamera(compiled), null)
    assert.equal(longerControl._preflightCamera(0), null)
    assert.equal(longerControl._preflightCamera(0.01), null)
    assert.equal(renderer.camera.fov, longerControl.camera.fov)
    assert.ok(renderer.camera.fov > stepped, `expected longer loop duration dt to step further (${renderer.camera.fov} > ${stepped})`)

    // Recompiling to a new standalone stateful camera replaces history cleanly.
    const nextCompiled = compile('search synth\ncamera(fov: smooth(42, tau: 0, _id: "lens"))\nread(o1).write(o0)\nrender(o0)')
    const previousClock = renderer._cameraBindings.signalClock
    renderer._commitProgramCamera(compileProgramCamera(nextCompiled), null)
    assert.notEqual(renderer._cameraBindings.signalClock, previousClock)
    assert.equal(renderer._cameraBindings.signalClock.get('lag'), undefined)
    assert.equal(renderer.camera.fov, 42)
    assert.equal(renderer._preflightCamera(0), null)
    assert.equal(renderer._cameraBindings.signalClock.get('lens'), 42)

    // Recompiling to an ordinary stateless camera clears standalone camera bindings.
    const ordinary = compile('search synth\ncamera(fov: 65)\nread(o1).write(o0)\nrender(o0)')
    renderer._commitProgramCamera(compileProgramCamera(ordinary), null)
    assert.equal(renderer._cameraBindings, null)
    assert.equal(renderer.camera.fov, 65)
})

test('standalone camera survives _clearSceneState after commit and clears on dispose', async () => {
    const compiled = compile('search synth\ncamera(fov: smooth(51, tau: 0, _id: "zoom"))\nread(o1).write(o0)\nrender(o0)')
    const renderer = makeRenderer(10)
    renderer._commitProgramCamera(compileProgramCamera(compiled), null)
    renderer._clearSceneState({ disposeRenderer: false })
    assert.ok(renderer._cameraBindings?.signalClock)
    assert.equal(renderer._preflightCamera(0), null)
    assert.equal(renderer.camera.fov, 51)

    await renderer.dispose()
    assert.equal(renderer._cameraBindings, null)
    assert.equal(renderer._programCamera, null)
})

test('_installGraph installs and recompiles standalone stateful program cameras without a scene tree', async () => {
    const renderer = new CanvasRenderer()
    renderer._loopDuration = 10
    renderer._createRuntime = async () => makePipelineStub(renderer._width, renderer._height)

    const firstDsl = 'search synth\ncamera(fov: smooth(51, tau: 0, _id: "zoom") + 180 * time)\nread(o1).write(o0)\nrender(o0)'
    const firstGraph = compileGraph(firstDsl)
    assert.equal(firstGraph._isScene, false)

    await renderer._installGraph(firstDsl, firstGraph)
    assert.equal(renderer._isScene, false)
    assert.equal(renderer._sceneBindings, null)
    assert.equal(renderer.camera.fov, 51)
    assert.equal(renderer._cameraBindings.signalClock.get('zoom'), undefined)

    assert.equal(renderer._preflightCamera(0.9)?.code, 'ERR_CAMERA_REFUSED')
    assert.equal(renderer._cameraBindings.signalClock.get('zoom'), undefined)
    assert.equal(renderer._preflightCamera(0), null)
    assert.equal(renderer._cameraBindings.signalClock.get('zoom'), 51)

    const secondDsl = 'search synth\ncamera(fov: 58)\nread(o1).write(o0)\nrender(o0)'
    const secondGraph = compileGraph(secondDsl)
    await renderer._installGraph(secondDsl, secondGraph)
    assert.equal(renderer._cameraBindings, null)
    assert.equal(renderer.camera.fov, 58)
    assert.equal(renderer._preflightCamera(0.5), null)
})
