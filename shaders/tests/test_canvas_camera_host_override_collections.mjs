import assert from 'node:assert/strict'
import test from 'node:test'
import { compile } from '../src/lang/index.js'
import { compileProgramCamera } from '../src/rendering/scene-compiler.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { Pipeline } from '../src/runtime/pipeline.js'

function makeRenderer() {
    const renderer = new CanvasRenderer()
    renderer._pipeline = Object.create(Pipeline.prototype)
    return renderer
}

function withMutatedSetHas(replacement, fn) {
    const original = Set.prototype.has
    try {
        Set.prototype.has = replacement
        return fn()
    } finally {
        Set.prototype.has = original
    }
}

test('one-frame host override on a signal-driven camera field survives Set.prototype.has changes and resumes on the next frame', () => {
    const compiled = compile('search synth\ncamera(fov: 45 + 10 * time)\nread(o1).write(o0)\nrender(o0)')
    assert.deepEqual(compiled.diagnostics, [])
    const camera = compileProgramCamera(compiled)

    for (const replacement of [() => false, () => { throw new Error('Set.prototype.has mutated') }]) {
        const renderer = makeRenderer()
        renderer._commitProgramCamera(camera, null)
        assert.equal(renderer.camera.fov, 45)

        renderer.camera.fov = 77
        const refusal = withMutatedSetHas(replacement, () => renderer._preflightCamera(0.25))
        assert.equal(refusal, null)
        assert.equal(renderer.camera.fov, 77)

        const resumed = withMutatedSetHas(replacement, () => renderer._preflightCamera(0.5))
        assert.equal(resumed, null)
        assert.equal(renderer.camera.fov, 50)
    }
})

test('host override on a pending literal camera field survives Set.prototype.has changes while unbound dynamic fields evaluate', () => {
    // At t=0 fov is non-finite (1 / 0), so _commitProgramCamera refuses preview and keeps literal near=0.5 pending.
    const compiled = compile('search synth\ncamera(fov: 45 + 1 / time, near: 0.5)\nread(o1).write(o0)\nrender(o0)')
    assert.deepEqual(compiled.diagnostics, [])
    const camera = compileProgramCamera(compiled)

    for (const replacement of [() => false, () => { throw new Error('Set.prototype.has mutated') }]) {
        const renderer = makeRenderer()
        renderer._commitProgramCamera(camera, null)
        assert.equal(renderer.camera.near, 0.1)

        renderer.camera.near = 0.25
        const first = withMutatedSetHas(replacement, () => renderer._preflightCamera(0.5))
        assert.equal(first, null)
        assert.equal(renderer.camera.near, 0.25)
        assert.equal(renderer.camera.fov, 47)

        const second = withMutatedSetHas(replacement, () => renderer._preflightCamera(1))
        assert.equal(second, null)
        assert.equal(renderer.camera.near, 0.25)
        assert.equal(renderer.camera.fov, 46)
    }
})

test('host override on one dynamic camera field leaves sibling dynamic fields driven and resumes next frame', () => {
    const compiled = compile('search synth\ncamera(pos: [map(time, to: [-1, 1]), 1, 5], fov: 45 + 10 * time)\nread(o1).write(o0)\nrender(o0)')
    assert.deepEqual(compiled.diagnostics, [])
    const camera = compileProgramCamera(compiled)

    const renderer = makeRenderer()
    renderer._commitProgramCamera(camera, null)
    renderer.camera.pos = [3, 4, 9]

    const first = withMutatedSetHas(() => false, () => renderer._preflightCamera(0.25))
    assert.equal(first, null)
    assert.deepEqual(renderer.camera.pos, [3, 4, 9])
    assert.equal(renderer.camera.fov, 47.5)

    const second = withMutatedSetHas(() => false, () => renderer._preflightCamera(0.5))
    assert.equal(second, null)
    assert.deepEqual(renderer.camera.pos, [0, 1, 5])
    assert.equal(renderer.camera.fov, 50)
})
