import assert from 'node:assert/strict'
import test from 'node:test'
import { GiLightingPrograms } from '../src/rendering/own-programs.js'
import { ShadowRenderer } from '../src/rendering/shadow-renderer.js'

function withSize(Type, size, run) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, 'size')
    try {
        Object.defineProperty(Type.prototype, 'size', { ...original, get: () => size })
        return run()
    } finally {
        Object.defineProperty(Type.prototype, 'size', original)
    }
}

function makeBatch() {
    return { specs: new Map(), accept: [] }
}

function stageLighting(kind) {
    const source = () => 'lighting'
    if (kind === 'GI') {
        const programs = new GiLightingPrograms({}, 'scene', GiLightingPrograms.nextGeneration())
        return (batch, count) => programs.plan(batch, count, false, source, [])
    }
    const renderer = new ShadowRenderer({}, 'glsl')
    const config = { getDeferredLightingShader: source }
    return (batch, count) => renderer.plan(config, { lightCount: count, nodes: [] }, batch)
}

for (const kind of ['GI', 'shadow']) {
    for (const Type of [Map, Set]) {
        for (const size of [0, 99]) {
            test(`${kind} staging counts cached and pending variants when ${Type.name}.size reports ${size}`, () => {
                const stage = stageLighting(kind)
                const initial = makeBatch()
                stage(initial, 1)
                for (const install of initial.accept) install()

                const batch = makeBatch()
                for (let count = 1; count < 8; count++) stage(batch, count)
                assert.equal(batch.specs.size, 6)
                const request = count => withSize(Type, size, () => stage(batch, count))
                request(8)
                request(1)
                request(8)
                assert.equal(batch.specs.size, 7)
                assert.throws(() => request(9), {
                    message: `Joint scene staging exceeds the ${kind} lighting shader cache limit`
                })
                assert.equal(batch.specs.size, 7)
                assert.equal(batch.accept.length, 1)
            })
        }
    }

    for (const size of [0, 1]) {
        test(`${kind} installs a joint lighting batch once when Map.size reports ${size}`, () => {
            const stage = stageLighting(kind)
            const batch = makeBatch()
            withSize(Map, size, () => {
                stage(batch, 1)
                stage(batch, 2)
                stage(batch, 2)
            })
            assert.equal(batch.specs.size, 2)
            assert.equal(batch.accept.length, 1)
            batch.accept[0]()

            const next = makeBatch()
            stage(next, 1)
            stage(next, 2)
            assert.equal(next.specs.size, 0)
        })
    }

    for (const size of [0, 99]) {
        test(`${kind} evicts only the oldest unused lighting variant when Map.size reports ${size}`, () => {
            const stage = stageLighting(kind)
            const initial = makeBatch()
            for (let count = 1; count <= 8; count++) stage(initial, count)
            initial.accept[0]()

            const batch = makeBatch()
            stage(batch, 1)
            stage(batch, 9)
            withSize(Map, size, () => batch.accept[0]())

            const retained = makeBatch()
            for (const count of [1, 3, 4, 5, 6, 7, 8, 9]) stage(retained, count)
            assert.equal(retained.specs.size, 0)
            const evicted = makeBatch()
            stage(evicted, 2)
            assert.equal(evicted.specs.size, 1)
        })
    }
}

test('GI reuses the initial ID on retry only while the cache is empty', () => {
    const stage = stageLighting('GI')
    const first = makeBatch()
    stage(first, 1)
    const [initialId] = first.specs.keys()

    const retry = makeBatch()
    withSize(Map, 99, () => stage(retry, 1))
    assert.ok(retry.specs.has(initialId))

    const other = makeBatch()
    stage(other, 2)
    other.accept[0]()
    const next = makeBatch()
    withSize(Map, 0, () => stage(next, 1))
    assert.equal(next.specs.size, 1)
    assert.equal(next.specs.has(initialId), false)
})
