import assert from 'node:assert/strict'
import test from 'node:test'
import { compile } from '../src/lang/index.js'
import { compileProgramCamera, compileScene } from '../src/rendering/scene-compiler.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { SceneTree } from '../src/scene/tree.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { Pipeline } from '../src/runtime/pipeline.js'

function makeRenderer(loopDuration = 10) {
    const renderer = new CanvasRenderer()
    renderer._loopDuration = loopDuration
    renderer._pipeline = Object.create(Pipeline.prototype)
    return renderer
}

test('standalone stateful camera honors host write at singularity and resumes cleanly, matching stateless camera', () => {
    const statelessDsl = 'search synth\ncamera(fov: 50 + 1 / (time - 0.5))\nread(o1).write(o0)\nrender(o0)'
    const statefulDsl = 'search synth\ncamera(fov: 50 + smooth(1 / (time - 0.5), tau: 0, _id: "k"))\nread(o1).write(o0)\nrender(o0)'

    for (const dsl of [statelessDsl, statefulDsl]) {
        const compiled = compile(dsl)
        assert.deepEqual(compiled.diagnostics, [])
        assert.equal(compileScene(compiled), null)

        const renderer = makeRenderer(10)
        renderer._commitProgramCamera(compileProgramCamera(compiled), null)
        assert.equal(renderer.camera.fov, 48)

        renderer.camera.fov = 77
        assert.equal(renderer._preflightCamera(0.5), null)
        assert.equal(renderer.camera.fov, 77)

        assert.equal(renderer._preflightCamera(0.75), null)
        assert.equal(renderer.camera.fov, 54)
    }
})

test('unoverridden singular stateful camera field still refuses and preserves prior state', () => {
    const dsl = 'search synth\ncamera(fov: 50 + smooth(1 / (time - 0.5), tau: 0, _id: "k"), pos: [smooth(10 * time, tau: 0.2, _id: "pan"), 0, 5])\nread(o1).write(o0)\nrender(o0)'
    const compiled = compile(dsl)
    assert.deepEqual(compiled.diagnostics, [])

    const renderer = makeRenderer(10)
    renderer._commitProgramCamera(compileProgramCamera(compiled), null)
    assert.equal(renderer._preflightCamera(0.25), null)
    const beforeFov = renderer.camera.fov
    const beforePos = [...renderer.camera.pos]
    const beforePan = renderer._cameraBindings.signalClock.get('pan')

    // Overriding pos does NOT suppress evaluation or refusal of unoverridden singular fov.
    renderer.camera.pos = [3, 4, 5]
    const refusal = renderer._preflightCamera(0.5)
    assert.equal(refusal?.code, 'ERR_CAMERA_REFUSED')
    assert.equal(renderer.camera.fov, beforeFov)
    assert.deepEqual(renderer.camera.pos, [3, 4, 5])
    assert.equal(renderer._cameraBindings.signalClock.get('pan'), beforePan)

    // Without any override at 0.5, still refuses and keeps prior pos.
    const fresh = makeRenderer(10)
    fresh._commitProgramCamera(compileProgramCamera(compiled), null)
    assert.equal(fresh._preflightCamera(0.25), null)
    const freshBefore = fresh.camera.toJSON()
    assert.equal(fresh._preflightCamera(0.5)?.code, 'ERR_CAMERA_REFUSED')
    assert.deepEqual(fresh.camera.toJSON(), freshBefore)
    assert.deepEqual(beforePos, freshBefore.pos)
})

test('overriding singular fov advances sibling stateful fields on the same clock and resumes smoothly past the singularity', () => {
    const dsl = 'search synth\ncamera(fov: 50 + 0.1 * smooth(1 / (time - 0.5), tau: 0, _id: "k"), pos: [smooth(10 * time, tau: 0.2, _id: "pan"), 0, 5])\nread(o1).write(o0)\nrender(o0)'
    const compiled = compile(dsl)
    assert.deepEqual(compiled.diagnostics, [])

    const renderer = makeRenderer(10)
    renderer._commitProgramCamera(compileProgramCamera(compiled), null)
    assert.equal(renderer._preflightCamera(0.49), null)
    assert.ok(Math.abs(renderer.camera.fov - 40) < 1e-4)
    const panBefore = renderer.camera.pos[0]

    // Host overrides fov across the t=0.50 step; sibling pos advances on the shared clock.
    renderer.camera.fov = 77
    assert.equal(renderer._preflightCamera(0.5), null)
    assert.equal(renderer.camera.fov, 77)
    assert.ok(renderer.camera.pos[0] > panBefore, 'sibling stateful field should advance during fov override')
    assert.ok(Math.abs(renderer._cameraBindings.signalClock.get('k') - (-100)) < 1e-4, 'skipped fov signal retains prior state')

    // Next grid steps strictly after 0.50 resume fov cleanly without re-evaluating 0.50.
    assert.equal(renderer._preflightCamera(0.51), null)
    assert.ok(Math.abs(renderer.camera.fov - 60) < 1e-4, `expected resumed fov 60 at t=0.51, got ${renderer.camera.fov}`)
})

test('paused redraw after initial-frame override seeds non-singular field and refuses singular field', () => {
    const validDsl = 'search synth\ncamera(fov: smooth(55, tau: 0, _id: "zoom"))\nread(o1).write(o0)\nrender(o0)'
    const validRenderer = makeRenderer(10)
    validRenderer._commitProgramCamera(compileProgramCamera(compile(validDsl)), null)
    validRenderer.camera.fov = 77
    assert.equal(validRenderer._preflightCamera(0.25), null)
    assert.equal(validRenderer.camera.fov, 77)
    // Same phase 0.25 without override now evaluates and commits 55 cleanly.
    assert.equal(validRenderer._preflightCamera(0.25), null)
    assert.equal(validRenderer.camera.fov, 55)

    const singularDsl = 'search synth\ncamera(fov: 50 + smooth(1 / (time - 0.5), tau: 0, _id: "k"))\nread(o1).write(o0)\nrender(o0)'
    const singularRenderer = makeRenderer(10)
    singularRenderer._commitProgramCamera(compileProgramCamera(compile(singularDsl)), null)
    singularRenderer.camera.fov = 77
    assert.equal(singularRenderer._preflightCamera(0.5), null)
    assert.equal(singularRenderer.camera.fov, 77)
    // Same phase 0.5 without override still refuses singular fov.
    assert.equal(singularRenderer._preflightCamera(0.5)?.code, 'ERR_CAMERA_REFUSED')
    assert.equal(singularRenderer.camera.fov, 77)
})

test('scene bindings preserve tree stateful signals when host overrides singular camera field', () => {
    const dsl = 'search synth\nscene(camera(fov: 50 + smooth(1 / (time - 0.5), tau: 0, _id: "k")), mesh("box", pos: [smooth(10 * time, tau: 0, _id: "m"), 0, 0])).write(o0)\nrender(o0)'
    const compiled = compile(dsl)
    assert.deepEqual(compiled.diagnostics, [])
    const camera = compileProgramCamera(compiled)
    const tree = SceneTree.fromIR(compileScene(compiled))
    const bindings = collectBindings(tree, 10, camera)

    const renderer = makeRenderer(10)
    renderer._sceneBindings = bindings
    renderer._commitProgramCamera(camera, bindings)

    renderer.camera.fov = 77
    assert.equal(renderer._preflightCamera(0.5, bindings), null)
    assert.equal(renderer.camera.fov, 77)
    evaluateBindings(bindings, 0.5)
    assert.equal(tree.getMeshNodes()[0].position[0], 5)

    assert.equal(renderer._preflightCamera(0.75, bindings), null)
    assert.equal(renderer.camera.fov, 54)
})

test('mid-playback paused redraw evaluates previously skipped camera field once without double-stepping siblings', () => {
    const singularDsl = 'search synth\ncamera(fov: 50 + 0.1 * smooth(1 / (time - 0.5), tau: 0, _id: "k"), pos: [counter(1, _id: "n"), 0, 5])\nread(o1).write(o0)\nrender(o0)'
    const singularRenderer = makeRenderer(10)
    singularRenderer._commitProgramCamera(compileProgramCamera(compile(singularDsl)), null)
    assert.equal(singularRenderer._preflightCamera(0.49), null)
    const countBefore = singularRenderer.camera.pos[0]

    singularRenderer.camera.fov = 77
    assert.equal(singularRenderer._preflightCamera(0.5), null)
    assert.equal(singularRenderer.camera.fov, 77)
    const countAtHalf = singularRenderer.camera.pos[0]
    assert.equal(countAtHalf, countBefore)

    // Paused redraw at 0.5 without override still refuses singular fov and preserves prior state.
    assert.equal(singularRenderer._preflightCamera(0.5)?.code, 'ERR_CAMERA_REFUSED')
    assert.equal(singularRenderer.camera.fov, 77)
    assert.equal(singularRenderer.camera.pos[0], countAtHalf)

    const regularDsl = 'search synth\ncamera(fov: 50 + smooth(10 * time, tau: 0, _id: "zoom"), pos: [smooth(10 * time, tau: 0.2, _id: "pan"), 0, 5])\nread(o1).write(o0)\nrender(o0)'
    const regularRenderer = makeRenderer(10)
    regularRenderer._commitProgramCamera(compileProgramCamera(compile(regularDsl)), null)
    assert.equal(regularRenderer._preflightCamera(0.49), null)
    regularRenderer.camera.fov = 77
    assert.equal(regularRenderer._preflightCamera(0.5), null)
    const panAtHalf = regularRenderer.camera.pos[0]

    // First paused redraw without override seeds skipped fov at t=0.5 without stepping pan again.
    assert.equal(regularRenderer._preflightCamera(0.5), null)
    assert.ok(Math.abs(regularRenderer.camera.fov - 55) < 1e-6)
    assert.equal(regularRenderer.camera.pos[0], panAtHalf)
    // Second paused redraw is inert.
    assert.equal(regularRenderer._preflightCamera(0.5), null)
    assert.ok(Math.abs(regularRenderer.camera.fov - 55) < 1e-6)
    assert.equal(regularRenderer.camera.pos[0], panAtHalf)
})

test('standalone stateful camera host override survives Set.prototype tampering', () => {
    const dsl = 'search synth\ncamera(fov: 50 + smooth(1 / (time - 0.5), tau: 0, _id: "k"))\nread(o1).write(o0)\nrender(o0)'
    const compiled = compile(dsl)
    const renderer = makeRenderer(10)
    renderer._commitProgramCamera(compileProgramCamera(compiled), null)
    renderer.camera.fov = 77

    const origHas = Set.prototype.has
    const origForEach = Set.prototype.forEach
    const origAdd = Set.prototype.add
    const origDelete = Set.prototype.delete
    const origClear = Set.prototype.clear
    const origSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size')
    try {
        Set.prototype.has = () => false
        Set.prototype.forEach = () => { throw new Error('tampered Set.prototype.forEach') }
        Set.prototype.add = () => { throw new Error('tampered Set.prototype.add') }
        Set.prototype.delete = () => { throw new Error('tampered Set.prototype.delete') }
        Set.prototype.clear = () => { throw new Error('tampered Set.prototype.clear') }
        Object.defineProperty(Set.prototype, 'size', { configurable: true, get() { return 0 } })

        assert.equal(renderer._preflightCamera(0.5), null)
        assert.equal(renderer.camera.fov, 77)
        assert.equal(renderer._preflightCamera(0.75), null)
        assert.equal(renderer.camera.fov, 54)
    } finally {
        Set.prototype.has = origHas
        Set.prototype.forEach = origForEach
        Set.prototype.add = origAdd
        Set.prototype.delete = origDelete
        Set.prototype.clear = origClear
        Object.defineProperty(Set.prototype, 'size', origSize)
    }
})
