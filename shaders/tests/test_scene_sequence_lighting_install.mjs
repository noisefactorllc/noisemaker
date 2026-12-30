import assert from 'node:assert/strict'
import test from 'node:test'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'

function makeRenderer() {
    const renderer = new SceneRenderer({ compileProgram() {} })
    renderer.gbufferConfig = new GBufferConfig(4, 4)
    renderer._basePrograms = new Set()
    return renderer
}

function plan(renderer, counts) {
    const entries = counts.map(count => ({
        bindings: [],
        tree: {
            getMeshNodes: () => [],
            getVolumeNodes: () => [],
            lights: Array.from({ length: count }, () => ({}))
        }
    }))
    return renderer._planSequence(entries, false, false)
}

function planWithZeroSize(renderer, counts) {
    const original = Object.getOwnPropertyDescriptor(Map.prototype, 'size')
    try {
        Object.defineProperty(Map.prototype, 'size', { ...original, get: () => 0 })
        return plan(renderer, counts)
    } finally {
        Object.defineProperty(Map.prototype, 'size', original)
    }
}

function lightingCount(batch) {
    return [...batch.specs.keys()].filter(id => id.startsWith('scene_lighting@')).length
}

test('sequence installation retains distinct direct lighting counts when Map.size reports zero during planning', async () => {
    const renderer = makeRenderer()
    const counts = [1, 2, 2]
    const batch = planWithZeroSize(renderer, counts)
    assert.equal(lightingCount(batch), 2)
    const staged = await renderer._stage(batch)
    assert.equal(lightingCount(plan(renderer, counts)), 2)
    staged.install()
    assert.equal(lightingCount(plan(renderer, counts)), 0)
})

test('a failed or discarded sequence preserves the current lighting cache until acceptance', async () => {
    const renderer = makeRenderer()
    const initial = [1, 2, 3, 4, 5, 6, 7, 8]
    const warm = await renderer._stage(plan(renderer, initial))
    warm.install()
    const next = () => planWithZeroSize(renderer, [1, 9])
    const compile = renderer.backend.compileProgram
    renderer.backend.compileProgram = () => { throw new Error('compile failed') }
    await assert.rejects(renderer._stage(next()), /compile failed/)
    renderer.backend.compileProgram = compile
    const discarded = await renderer._stage(next())
    discarded.discard()
    assert.equal(lightingCount(plan(renderer, initial)), 0)
    assert.equal(lightingCount(next()), 1)

    const staged = await renderer._stage(next())
    staged.install()
    assert.equal(lightingCount(plan(renderer, [1, 3, 4, 5, 6, 7, 8, 9])), 0)
    assert.equal(lightingCount(plan(renderer, [2])), 1)
})
