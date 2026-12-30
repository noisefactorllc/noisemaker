import assert from 'node:assert/strict'
import test from 'node:test'

import { planInstancedBatches } from '../src/rendering/mesh-instancing.js'
import { presentShader } from '../src/rendering/post-shaders.js'
import { compiledRecompileKey, owningPart } from '../src/lang/seeding.js'
import { expand } from '../src/runtime/expander.js'
import { binderSignal } from '../src/scene/signals.js'
import { stdEnums } from '../src/lang/std_enums.js'
import { writeBoundVectorComponents, writeUniformAliases } from '../src/runtime/uniform-aliases.js'
import { createGaussianGL, createGaussianGPU } from '../src/rendering/gaussian-passes.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('planInstancedBatches supports ES6 class nodes while rejecting sparse/Array entries, instances, and inherited record fields', () => {
    class ClassInstancedNode {
        constructor() {
            this.id = 'class-node'
            this._world = new Float32Array([
                1, 0, 0, 0,
                0, 1, 0, 0,
                0, 0, 1, 0,
                0, 0, 0, 1,
            ])
        }
        getWorldMatrix() {
            return this._world
        }
    }

    const node = new ClassInstancedNode()
    const handle = { meshId: 'm0', vertexCount: 3 }
    const material = {
        baseColor: [1, 1, 1],
        uvScale: [1, 1],
        uvOffset: [0, 0],
        metallic: 0,
        roughness: 0.5,
        emission: 0,
        albedoSurface: null,
    }
    const validEntry = { node, handle, material, instances: [{ position: [0, 0, 0] }] }
    const validPlan = planInstancedBatches([validEntry])
    assert.equal(validPlan.totalInstances, 1)

    const sparseEntries = new Array(1)
    withArrayPrototypePollution({ 0: validEntry }, () => {
        assert.throws(
            () => planInstancedBatches(sparseEntries),
            (err) => err && err.code === 'ERR_SCENE_INSTANCE_RECORD'
        )
    })

    const arrayEntry = Object.assign([], validEntry)
    assert.throws(
        () => planInstancedBatches([arrayEntry]),
        (err) => err && err.code === 'ERR_SCENE_INSTANCE_RECORD'
    )

    const sparseInstances = new Array(1)
    withArrayPrototypePollution({ 0: { position: [0, 0, 0] } }, () => {
        assert.throws(
            () => planInstancedBatches([{ node, handle, material, instances: sparseInstances }]),
            (err) => err && err.code === 'ERR_SCENE_INSTANCE_RECORD'
        )
    })

    const arrayRecord = Object.assign([], { position: [0, 0, 0] })
    assert.throws(
        () => planInstancedBatches([{ node, handle, material, instances: [arrayRecord] }]),
        (err) => err && err.code === 'ERR_SCENE_INSTANCE_RECORD'
    )

    const inheritedRecord = Object.create({ cullMode: 'front' })
    const inheritedPlan = planInstancedBatches([{ node, handle, material, instances: [inheritedRecord] }])
    assert.equal(inheritedPlan.draws[0].cullMode, 'back')
})

test('presentShader ignores Array options objects with own linearize property', () => {
    const arrayOpts = Object.assign([], { linearize: true })
    assert.equal(presentShader('glsl', arrayOpts), presentShader('glsl'))
    assert.equal(presentShader('wgsl', arrayOpts), presentShader('wgsl'))
})

test('seeding owningPart ignores Array compiled, Array part entries, and sparse parts holes under Array.prototype pollution', () => {
    const target = { type: 'Ident', name: 'x' }
    const part = { type: 'PartDecl', name: 'p', body: [target] }

    const sparseParts = new Array(1)
    withArrayPrototypePollution({ 0: part }, () => {
        assert.equal(owningPart({ parts: sparseParts }, target), null)
    })

    const arrayCompiled = Object.assign([], { parts: [part] })
    assert.equal(owningPart(arrayCompiled, target), null)

    const arrayPart = Object.assign([], part)
    assert.equal(owningPart({ parts: [arrayPart] }, target), null)
})

test('bound vectors do not write through inherited or array uniform records', () => {
    const record = { p: [1, 'bound'] }
    const cases = [
        Object.create({ uniforms: record }),
        Object.assign([], { uniforms: record }),
        { uniforms: Object.assign([], record) },
    ]
    for (const pass of cases) {
        writeBoundVectorComponents(pass, 'p', 'p', [2, 3])
        assert.deepEqual(pass.uniforms.p, [1, 'bound'])
    }
})

test('bound vector edits store the numeric component that passed validation', () => {
    for (const direct of [true, false]) {
        const pass = { uniforms: { light: [0, 'bound'] }, uniformAliases: direct ? {} : { light: 'tint' } }
        let reads = 0
        const edit = Object.defineProperties([], {
            0: { get() { return ++reads === 1 ? 0.5 : NaN } },
            1: { get() { assert.fail('a bound component must not be read') } },
        })
        writeBoundVectorComponents(pass, 'tint', direct ? 'light' : 'other', edit)
        assert.deepEqual(pass.uniforms.light, [0.5, 'bound'])
        assert.equal(reads, 1)
    }
})

test('a live vector edit reaches the direct uniform and its aliases from the same reads', () => {
    const uniforms = { light: [0, 'a'], rim: [0, 'b'], fill: [0, 'c'] }
    let records = 0
    let reads = 0
    const pass = {
        get uniforms() { return ++records === 1 ? uniforms : {} },
        uniformAliases: { rim: 'tint', fill: 'light' },
    }
    const edit = Object.defineProperties([], {
        0: { get() { return ++reads === 1 ? 0.5 : NaN } },
        1: { get() { assert.fail('a bound component must not be read') } },
    })
    writeBoundVectorComponents(pass, 'tint', 'light', edit)
    assert.deepEqual(uniforms, { light: [0.5, 'a'], rim: [0.5, 'b'], fill: [0.5, 'c'] })
    assert.equal(records, 1)
    assert.equal(reads, 1)
})

test('bound vectors skip reserved direct keys while updating safe component aliases', () => {
    for (const key of ['__proto__', 'prototype', 'constructor']) {
        const uniforms = { [key]: [1, 'bound'], target: [1, 'bound'] }
        const pass = { uniforms, uniformAliases: { target: 'param' } }
        writeBoundVectorComponents(pass, 'param', key, [2, 3])
        assert.deepEqual(uniforms[key], [1, 'bound'])
        assert.deepEqual(uniforms.target, [2, 'bound'])
    }
})

test('uniform aliases create an own value without invoking an inherited setter', () => {
    const uniforms = Object.create({ set color(value) { assert.fail(String(value)) } })
    const pass = { uniforms, uniformAliases: { color: 'base' } }
    assert.equal(writeUniformAliases(pass, 'base', 'base', 4), true)
    assert.equal(Object.hasOwn(uniforms, 'color'), true)
    assert.equal(uniforms.color, 4)
})

test('writeUniformAliases copies sparse array values without reading Array.prototype entries', () => {
    const pass = { uniformAliases: { aliasA: 'paramP' }, uniforms: {} }
    const sparseVec = new Array(2)
    sparseVec[1] = 0.5
    withArrayPrototypePollution({ 0: 99 }, () => {
        assert.equal(writeUniformAliases(pass, 'paramP', 'u', sparseVec), true)
    })
    assert.equal(pass.uniforms.aliasA[0], undefined)
    assert.equal(pass.uniforms.aliasA[1], 0.5)
})

test('createGaussianGL and createGaussianGPU reject Array backend.gl, backend.device, and backend.queue', () => {
    assert.throws(
        () => createGaussianGL({ gl: [], compileShader: () => {} }),
        (err) => err instanceof TypeError && /backend\.gl/.test(err.message)
    )
    assert.throws(
        () => createGaussianGPU({ device: [], queue: {} }),
        (err) => err instanceof TypeError && /backend\.device/.test(err.message)
    )
    assert.throws(
        () => createGaussianGPU({ device: {}, queue: [] }),
        (err) => err instanceof TypeError && /backend\.queue/.test(err.message)
    )
})

const descriptorChecks = {
    seed() {
        return compiledRecompileKey({ compileDecisions: [{ seed: 12 }] })
    },
    expansion() {
        const tex = { kind: 'output', name: 'o1' }
        const step = { builtin: true, op: '_read', temp: 0, from: null, args: { tex } }
        return expand({ plans: [{ chain: [step], write: 'o0' }] }).passes[0].inputs.src
    },
    uniforms() {
        const pass = { uniformAliases: { layoutMode: 'layout' }, uniforms: {} }
        writeUniformAliases(pass, 'layout', null, [2, 3])
        return pass.uniforms
    },
    binding() {
        const signal = binderSignal('copy', 'index', { line: 2, col: 4 })
        return Object.getOwnPropertyDescriptor(signal, 'loc')
    },
}

for (const [name, run] of Object.entries(descriptorChecks)) {
    test(name + ' preserves own data properties when descriptor fields are inherited', () => {
        const expected = run()
        const old = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
        let result
        try {
            Object.defineProperty(Object.prototype, 'get', {
                __proto__: null, configurable: true, value() { throw new Error('inherited descriptor getter') }
            })
            result = run()
        } finally {
            if (old) Object.defineProperty(Object.prototype, 'get', { __proto__: null, ...old })
            else delete Object.prototype.get
        }
        assert.deepEqual(result, expected)
    })
}

test('standard palettes retain their indices with inherited descriptor fields', async () => {
    const old = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    let loaded
    try {
        Object.defineProperty(Object.prototype, 'get', {
            __proto__: null, configurable: true, value() { throw new Error('inherited descriptor getter') }
        })
        loaded = await import('../src/lang/std_enums.js?descriptor-fields')
    } finally {
        if (old) Object.defineProperty(Object.prototype, 'get', { __proto__: null, ...old })
        else delete Object.prototype.get
    }
    assert.deepEqual(loaded.stdEnums.palette, stdEnums.palette)
})
