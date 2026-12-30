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
        const programs = new GiLightingPrograms({}, 'scene', 1)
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
}
