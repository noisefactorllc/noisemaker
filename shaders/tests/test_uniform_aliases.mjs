#!/usr/bin/env node

// A pass can feed a renamed shader uniform from a global
// (pointsEmit: `uniforms: { layoutMode: "layout" }`). A live parameter change
// has to reach that shader uniform the way a recompile does.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { CanvasRenderer } from '../src/renderer/canvas.js'
import { compile, getEffect, registerEffect, registerOp, registerStarterOps, mergeIntoEnums, stdEnums } from '../src/index.js'
import { expand } from '../src/runtime/expander.js'
import { writeUniformAliases } from '../src/runtime/uniform-aliases.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'

mergeIntoEnums(stdEnums)

async function load(namespace, name, { starter = false } = {}) {
    const instance = (await import(`../effects/${namespace}/${name}/definition.js`)).default
    registerEffect(instance.func, instance)
    registerEffect(`${namespace}.${instance.func}`, instance)
    registerEffect(`${namespace}/${name}`, instance)
    const choices = {}
    const args = Object.entries(instance.globals || {}).map(([key, spec]) => {
        let enumPath = spec.enum || spec.enumPath
        if (spec.choices && !enumPath) {
            enumPath = `${namespace}.${instance.func}.${key}`
            choices[key] = Object.fromEntries(Object.entries(spec.choices)
                .filter(([n]) => !n.endsWith(':'))
                .map(([n, v]) => [n, { type: 'Number', value: v }]))
        }
        return { name: key, type: spec.type === 'vec4' ? 'color' : spec.type, default: spec.default,
            enum: enumPath, enumPath, min: spec.min, max: spec.max, uniform: spec.uniform, choices: spec.choices }
    })
    registerOp(`${namespace}.${instance.func}`, { name: instance.func, args })
    if (starter) registerStarterOps([`${namespace}.${instance.func}`])
    mergeIntoEnums({ [namespace]: { [instance.func]: choices } })
}

await load('synth', 'noise', { starter: true })
await load('render', 'pointsEmit')
await load('render', 'pointsRender')

const DSL = 'search points, synth, render\nnoise().pointsEmit().pointsRender().write(o0)\nrender(o0)'

function build() {
    const graph = expand(compile(DSL))
    const renderer = Object.create(CanvasRenderer.prototype)
    renderer._pipeline = { graph, broadcastChainScopedParam() {} }
    renderer._currentDsl = DSL
    const init = graph.passes.find(p => p.effectKey === 'render.pointsEmit' && 'layoutMode' in (p.uniforms || {}))
    return { renderer, graph, init }
}

describe('pass-level uniform aliases', () => {
    test('the expander records the renamed uniform on the pass', () => {
        const { init } = build()
        assert.ok(init, 'pointsEmit init pass with layoutMode')
        assert.deepEqual(init.uniformAliases, { layoutMode: 'layout' })
        assert.equal(init.uniforms.layoutMode, 0)
    })

    test('applyStepParameterValues writes the aliased shader uniform', () => {
        const { renderer, init } = build()
        renderer.applyStepParameterValues({ step_1: { layout: 3 } })
        assert.equal(init.uniforms.layout, 3)
        assert.equal(init.uniforms.layoutMode, 3)
    })

    test('applyParameterValues writes the aliased uniform on its own effect only', () => {
        const { renderer, graph, init } = build()
        const other = graph.passes.find(p => p.effectKey === 'render.pointsRender')
        other.uniformAliases = { otherLayout: 'layout' }
        other.uniforms.otherLayout = 0
        const effect = { namespace: 'render', instance: getEffect('render.pointsEmit') }
        renderer._uniformBindings = new Map()
        renderer.applyParameterValues(effect, { layout: 2 })
        assert.equal(init.uniforms.layoutMode, 2)
        assert.equal(other.uniforms.otherLayout, 0)
    })

    test('a ProgramState change writes the aliased shader uniform', () => {
        const { renderer, init } = build()
        const state = new ProgramState({ renderer })
        state.fromDsl(DSL)
        state.setValue('step_1', 'layout', 4)
        assert.equal(init.uniforms.layoutMode, 4)
    })

    test('writeUniformAliases rejects unsafe prototype keys, non-string targets, and non-object containers', () => {
        const passProto = { uniformAliases: { ['__proto__']: 'x', constructor: 'x', prototype: 'x' }, uniforms: {} }
        assert.equal(writeUniformAliases(passProto, 'x', 'x', { polluted: 1 }), false)
        assert.equal(passProto.uniforms.polluted, undefined)
        assert.equal(Object.getPrototypeOf(passProto.uniforms), Object.prototype)

        const passUndef = { uniformAliases: { a: undefined, b: null, c: 123, d: '' }, uniforms: {} }
        assert.equal(writeUniformAliases(passUndef, undefined, undefined, 99), false)
        assert.equal(Object.hasOwn(passUndef.uniforms, 'a'), false)
        assert.equal(writeUniformAliases(passUndef, '', '', 99), false)
        assert.equal(Object.hasOwn(passUndef.uniforms, 'd'), false)

        assert.equal(writeUniformAliases({ uniformAliases: { a: 'x' }, uniforms: 123 }, 'x', 'x', 1), false)
        assert.equal(writeUniformAliases({ uniformAliases: ['x'], uniforms: {} }, 'x', 'x', 1), false)
        assert.equal(writeUniformAliases(null, 'x', 'x', 1), false)
    })

    test('Pipeline.setUniform reuses writeUniformAliases guards and preserves automation aliases and own __proto__ properties', () => {
        const autoCfg = { type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
        const pass = {
            id: 'p0',
            program: 'p',
            inputs: {},
            outputs: { c: 'global_o0' },
            uniforms: { mix: 0.5, mixAmt: [1, 2], autoAlias: autoCfg },
            uniformAliases: { ['__proto__']: 'mix', constructor: 'mix', prototype: 'mix', mixAmt: 'mix', autoAlias: 'mix' }
        }
        const pipeline = new Pipeline({ passes: [pass], textures: new Map(), programs: {} }, {})
        pipeline.setUniform('mix', [3, 4])
        assert.equal(Object.getPrototypeOf(pass.uniforms), Object.prototype)
        assert.equal(Object.hasOwn(pass.uniforms, '__proto__'), false)
        assert.equal(Object.hasOwn(pass.uniforms, 'constructor'), false)
        assert.equal(Object.hasOwn(pass.uniforms, 'prototype'), false)
        assert.deepEqual(pass.uniforms.mixAmt, [3, 4])
        assert.equal(pass.uniforms.autoAlias, autoCfg)

        const protoPass = { id: 'p1', program: 'p', inputs: {}, outputs: { c: 'global_o0' }, uniforms: {} }
        Object.defineProperty(protoPass.uniforms, '__proto__', { value: 1, writable: true, enumerable: true, configurable: true })
        const protoPipeline = new Pipeline({ passes: [protoPass], textures: new Map(), programs: {} }, {})
        protoPipeline.setUniform('__proto__', { own: true })
        assert.equal(Object.getPrototypeOf(protoPass.uniforms), Object.prototype)
        assert.deepEqual(Object.getOwnPropertyDescriptor(protoPass.uniforms, '__proto__').value, { own: true })
    })
})

describe('byte-form uniformLayout and TypedArray packing', () => {
    test('WebGPUBackend and WebGL2Backend pack validator-accepted byte layouts, booleans, arrays, and TypedArrays identically', () => {
        const def = {
            name: 'TestByte',
            passes: [{ program: 'main' }],
            uniformLayout: {
                type: 'byte',
                layout: [
                    { name: 'color', offset: 0, size: 12, type: 'vec3' },
                    { name: 'enabled', offset: 12, size: 4, type: 'int' },
                    { name: 'flagFloat', offset: 16, size: 4, type: 'float' },
                    { name: 'mask', offset: 20, size: 4, type: 'uint' },
                    { name: 'bounds', offset: 32, size: 16, type: 'vec4' },
                    { name: 'ints', offset: 48, size: 8, type: 'ivec2' },
                ]
            }
        }
        assert.deepEqual(validateEffectDefinition(def), [])

        const gpu = new WebGPUBackend({ addEventListener() {} }, {}, {})
        const gl = new WebGL2Backend({ getParameter: () => 16 }, {}, {})

        assert.equal(gl.getPackedUniformLayoutSize(def.uniformLayout), 64)

        const valuesArray = {
            color: [0.25, 0.5, 0.75],
            enabled: true,
            flagFloat: true,
            mask: 7,
            bounds: [1, 2, 3, 4],
            ints: [-3, 9],
        }
        const valuesTyped = {
            color: new Float32Array([0.25, 0.5, 0.75]),
            enabled: true,
            flagFloat: true,
            mask: 7,
            bounds: new Float32Array([1, 2, 3, 4]),
            ints: new Int32Array([-3, 9]),
        }

        const gpuArray = gpu.packUniformsWithLayout(valuesArray, def.uniformLayout)
        const gpuTyped = gpu.packUniformsWithLayout(valuesTyped, def.uniformLayout)
        const glArray = gl.packUniformsWithLayout(valuesArray, def.uniformLayout)
        const glTyped = gl.packUniformsWithLayout(valuesTyped, def.uniformLayout)

        assert.equal(gpuArray.byteLength, 64)
        assert.equal(glArray.byteLength, 64)
        assert.deepEqual(Array.from(gpuTyped), Array.from(gpuArray), 'WebGPU TypedArray must match Array bytes')
        assert.deepEqual(Array.from(glArray), Array.from(gpuArray), 'WebGL2 Array must match WebGPU bytes')
        assert.deepEqual(Array.from(glTyped), Array.from(gpuArray), 'WebGL2 TypedArray must match WebGPU bytes')

        const dv = new DataView(gpuArray.buffer, gpuArray.byteOffset, gpuArray.byteLength)
        assert.deepEqual([dv.getFloat32(0, true), dv.getFloat32(4, true), dv.getFloat32(8, true)], [0.25, 0.5, 0.75])
        assert.equal(dv.getInt32(12, true), 1)
        assert.equal(dv.getFloat32(16, true), 1.0)
        assert.equal(dv.getUint32(20, true), 7)
        assert.deepEqual([dv.getFloat32(32, true), dv.getFloat32(36, true), dv.getFloat32(40, true), dv.getFloat32(44, true)], [1, 2, 3, 4])
        assert.deepEqual([dv.getInt32(48, true), dv.getInt32(52, true)], [-3, 9])

        // Slot-based layout also accepts Float32Array values identically on both backends
        const slotLayout = [{ name: 'color', slot: 0, components: 'xyz' }]
        const gpuSlot = gpu.packUniformsWithLayout({ color: new Float32Array([0.25, 0.5, 0.75]) }, slotLayout)
        const glSlot = gl.packUniformsWithLayout({ color: new Float32Array([0.25, 0.5, 0.75]) }, slotLayout)
        assert.deepEqual(Array.from(new Float32Array(gpuSlot.buffer, gpuSlot.byteOffset, 3)), [0.25, 0.5, 0.75])
        assert.deepEqual(Array.from(glSlot), Array.from(gpuSlot))
    })

    test('WebGPUBackend and WebGL2Backend pad mat3 byte-form uniformLayout columns to 16-byte stride', () => {
        const def = {
            name: 'TestByteMat3',
            passes: [{ program: 'main' }],
            uniformLayout: {
                type: 'byte',
                layout: [
                    { name: 'm', offset: 0, size: 48, type: 'mat3' },
                    { name: 'm4', offset: 48, size: 64, type: 'mat4' },
                ]
            }
        }
        assert.deepEqual(validateEffectDefinition(def), [])

        const gpu = new WebGPUBackend({ addEventListener() {} }, {}, {})
        const gl = new WebGL2Backend({ getParameter: () => 16 }, {}, {})

        const m3 = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9])
        const m4 = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
        const expectedM3 = [1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0]

        for (const variant of [
            { m: m3, m4 },
            { m: Array.from(m3), m4: Array.from(m4) },
            { m: new Float32Array(expectedM3), m4 },
        ]) {
            const gpuPacked = gpu.packUniformsWithLayout(variant, def.uniformLayout)
            const glPacked = gl.packUniformsWithLayout(variant, def.uniformLayout)
            assert.equal(gpuPacked.byteLength, 112)
            assert.equal(glPacked.byteLength, 112)
            assert.deepEqual(Array.from(glPacked), Array.from(gpuPacked), 'WebGL2 mat3/mat4 bytes must match WebGPU')

            const floats = Array.from(new Float32Array(gpuPacked.buffer, gpuPacked.byteOffset, 28))
            assert.deepEqual(floats.slice(0, 12), expectedM3, 'mat3 must pack 3 columns at 16-byte stride')
            assert.deepEqual(floats.slice(12, 28), Array.from(m4), 'mat4 must pack 16 contiguous floats')
        }

        // Explicit mat3x3 / mat3x3f / mat3x3<f32> names and explicit components: 9 also apply 16-byte column stride
        for (const typeName of ['mat3x3', 'mat3x3f', 'mat3x3<f32>']) {
            const layout = { type: 'byte', layout: [{ name: 'm', offset: 0, size: 48, type: typeName, components: 9 }] }
            const gpuPacked = gpu.packUniformsWithLayout({ m: m3 }, layout)
            const glPacked = gl.packUniformsWithLayout({ m: m3 }, layout)
            assert.deepEqual(Array.from(new Float32Array(gpuPacked.buffer, gpuPacked.byteOffset, 12)), expectedM3)
            assert.deepEqual(Array.from(glPacked), Array.from(gpuPacked))
        }
    })

    test('WebGPUBackend and WebGL2Backend agree on null layouts, null uniforms, null layout entries, and own-property alias lookup', () => {
        const gpu = new WebGPUBackend({ addEventListener() {} }, {}, {})
        const gl = new WebGL2Backend({ getParameter: () => 16 }, {}, {})
        const zero16 = new Array(16).fill(0)

        // _resolveUniformAlias must isolate Object.prototype and tolerate non-object uniforms
        for (const backend of [gl, gpu]) {
            assert.equal(backend._resolveUniformAlias('toString', {}), undefined)
            assert.equal(backend._resolveUniformAlias('constructor', {}), undefined)
            assert.equal(backend._resolveUniformAlias('foo', Object.create({ foo: 12 })), undefined)
            assert.equal(backend._resolveUniformAlias('a', null), undefined)
            assert.equal(backend._resolveUniformAlias('a', 42), undefined)
            assert.equal(backend._resolveUniformAlias('toString', { toString: 5 }), 5)
        }

        // Null, empty, and all-null slot/object/byte layouts return matching 16-byte zeroed buffers on both backends
        const emptyLayouts = [
            null,
            undefined,
            [],
            [null, undefined],
            {},
            { bad: null },
            { type: 'byte', layout: [] },
            { type: 'byte', layout: [null, undefined] },
        ]
        for (const layout of emptyLayouts) {
            const glPacked = gl.packUniformsWithLayout({}, layout)
            const gpuPacked = gpu.packUniformsWithLayout({}, layout)
            assert.equal(glPacked.byteLength, 16)
            assert.equal(gpuPacked.byteLength, 16)
            assert.deepEqual(Array.from(glPacked), zero16)
            assert.deepEqual(Array.from(gpuPacked), zero16)
        }

        // Direct packUniformsWithByteLayout handles null layout and null entries identically
        for (const byteLayout of [null, [null]]) {
            const glPacked = gl.packUniformsWithByteLayout({}, byteLayout)
            const gpuPacked = gpu.packUniformsWithByteLayout({}, byteLayout)
            assert.equal(glPacked.byteLength, 16)
            assert.equal(gpuPacked.byteLength, 16)
            assert.deepEqual(Array.from(glPacked), zero16)
            assert.deepEqual(Array.from(gpuPacked), zero16)
        }
        assert.equal(gl.getPackedUniformLayoutSize({ type: 'byte', layout: [null] }), 16)

        // Null uniforms with valid slot and byte layouts pack to 16 zeroed bytes without throwing
        const slotLayout = [{ name: 'a', slot: 0, components: 'x' }]
        const byteLayout = { type: 'byte', layout: [{ name: 'a', offset: 0, size: 4, type: 'f32' }] }
        for (const layout of [slotLayout, byteLayout]) {
            const glPacked = gl.packUniformsWithLayout(null, layout)
            const gpuPacked = gpu.packUniformsWithLayout(null, layout)
            assert.equal(glPacked.byteLength, 16)
            assert.equal(gpuPacked.byteLength, 16)
            assert.deepEqual(Array.from(glPacked), zero16)
            assert.deepEqual(Array.from(gpuPacked), zero16)
        }

        // Mixed null and valid entries in slot and byte layouts skip nulls and pack valid uniforms identically
        const mixedSlot = [null, { name: 'a', slot: 0, components: 'x' }]
        const mixedByte = { type: 'byte', layout: [null, { name: 'a', offset: 0, size: 4, type: 'f32' }] }
        for (const layout of [mixedSlot, mixedByte]) {
            const glPacked = gl.packUniformsWithLayout({ a: 3.25 }, layout)
            const gpuPacked = gpu.packUniformsWithLayout({ a: 3.25 }, layout)
            assert.equal(glPacked.byteLength, 16)
            assert.equal(gpuPacked.byteLength, 16)
            assert.equal(new DataView(glPacked.buffer, glPacked.byteOffset, glPacked.byteLength).getFloat32(0, true), 3.25)
            assert.deepEqual(Array.from(gpuPacked), Array.from(glPacked))
        }
    })
})

describe('uniform layout packing', () => {
    const layout = {
        type: 'byte',
        layout: [
            { name: 'color', offset: 0, size: 12, type: 'vec3' },
            { name: 'enabled', offset: 12, size: 4, type: 'int' },
            { name: 'mask', offset: 16, size: 4, type: 'uint' },
            { name: 'indices', offset: 24, size: 8, type: 'ivec2' },
            { name: 'transform', offset: 32, size: 48, type: 'mat3' },
            { name: 'opacity', offset: 80, size: 4, type: 'float' }
        ]
    }

    test('the effect validator accepts byte entries without component counts', () => {
        assert.deepEqual(validateEffectDefinition({
            name: 'TestByte', passes: [{ program: 'main' }], uniformLayout: layout
        }), [])
    })

    const gl = new WebGL2Backend({})
    const gpu = new WebGPUBackend({ addEventListener() {} }, {})

    test('WebGL2 aligns the end of the last byte entry and respects the block minimum', () => {
        assert.equal(gl.getPackedUniformLayoutSize(layout), 96)
        assert.equal(gl.packUniformsWithLayout({}, layout, 128).byteLength, 128)
    })

    for (const backend of [gl, gpu]) {
        test(backend.getName() + ' packs WGSL integer vectors without crossing byte entry boundaries', () => {
            const byteLayout = { type: 'byte', layout: [
                { name: 'indices', offset: 0, size: 8, type: 'vec2<i32>' },
                { name: 'flags', offset: 8, size: 8, type: 'vec2<u32>' },
                { name: 'pair', offset: 16, size: 8, type: 'float', components: 3 }
            ] }
            const data = backend.packUniformsWithLayout({
                indices: new Int32Array([-3, 4]), flags: new Uint32Array([7, 0xf0000001]), pair: [0.5, 1, 2]
            }, byteLayout)
            const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
            assert.equal(view.getInt32(0, true), -3)
            assert.equal(view.getUint32(12, true), 0xf0000001)
            assert.equal(view.getFloat32(20, true), 1)
            assert.equal(view.getFloat32(24, true), 0)
        })

        test(backend.getName() + ' writes arrays and typed arrays at declared byte offsets', () => {
            const values = {
                color: [0.25, 0.5, 0.75], enabled: true, mask: 0xf0000001,
                indices: [-3, 9], transform: [1, 2, 3, 4, 5, 6, 7, 8, 9], opacity: true
            }
            const expected = new Uint8Array(96)
            const view = new DataView(expected.buffer)
            view.setFloat32(0, 0.25, true)
            view.setFloat32(4, 0.5, true)
            view.setFloat32(8, 0.75, true)
            view.setInt32(12, 1, true)
            view.setUint32(16, values.mask, true)
            view.setInt32(24, -3, true)
            view.setInt32(28, 9, true)
            new Float32Array(expected.buffer, 32, 12).set([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0])
            view.setFloat32(80, 1, true)
            assert.deepEqual(backend.packUniformsWithLayout(values, layout), expected)
            assert.deepEqual(backend.packUniformsWithLayout({
                ...values, color: new Float32Array(values.color),
                indices: new Int32Array(values.indices), transform: new Float32Array(values.transform)
            }, layout), expected)
            assert.deepEqual(backend.packUniformsWithLayout({}, layout), new Uint8Array(96))
        })

        test(backend.getName() + ' accepts typed vectors with explicit components', () => {
            const color = new Float32Array([0.25, 0.5, 0.75])
            const expected = new Uint8Array(16)
            expected.set(new Uint8Array(color.buffer))
            const explicit = { type: 'byte', layout: [{ ...layout.layout[0], type: 'float', components: 3 }] }
            assert.deepEqual(backend.packUniformsWithLayout({ color }, explicit), expected)
            const slots = [{ name: 'color', slot: 0, components: 'xyz' }]
            assert.deepEqual(backend.packUniformsWithLayout({ color }, slots), expected)
        })

        test(backend.getName() + ' skips unsafe slots, unknown components, and cross-slot spans', () => {
            const unknownComp = backend.packUniformsWithLayout(
                { a: 1, b: 99, c: [11, 22], d: 5 },
                [
                    { name: 'a', slot: 0, components: 'x' },
                    { name: 'b', slot: 1, components: 'q' },
                    { name: 'd', slot: 1, components: 'x' },
                    { name: 'c', slot: 0, components: 'wy' },
                ]
            )
            const view = new DataView(unknownComp.buffer, unknownComp.byteOffset, unknownComp.byteLength)
            assert.equal(unknownComp.byteLength, 32)
            assert.equal(view.getFloat32(0, true), 1)
            assert.equal(view.getFloat32(12, true), 0)
            assert.equal(view.getFloat32(16, true), 5)

            const badSlots = backend.packUniformsWithLayout(
                { a: 42, b: 7, c: 9 },
                [
                    { name: 'a', slot: 0.5, components: 'x' },
                    { name: 'b', slot: 1e308, components: 'x' },
                    { name: 'c', slot: Number.MAX_SAFE_INTEGER, components: 'x' },
                ]
            )
            assert.equal(badSlots.byteLength, 16)
            assert.deepEqual(badSlots, new Uint8Array(16))
        })

        test(backend.getName() + ' guards _byteLayoutSize and _writeByteUniforms against unsafe offsets, OOB writes, and non-numeric elements', () => {
            assert.equal(backend._byteLayoutSize(Object.assign([], { structSize: 1e308 })), 16)
            assert.equal(backend._byteLayoutSize(Object.assign([], { structSize: -32 })), 16)
            assert.equal(backend._byteLayoutSize([{ offset: Number.MAX_SAFE_INTEGER, size: 16 }]), 16)
            assert.equal(backend._byteLayoutSize([{ offset: 0.5, size: 4 }]), 16)
            assert.equal(backend._byteLayoutSize([{ offset: -10, size: 4 }]), 16)

            const buf = new ArrayBuffer(16)
            const view = new DataView(buf)
            backend._writeByteUniforms(view, {
                frac: 1,
                oob: 2,
                negSize: 3,
                mixed: [4, Symbol('s'), 6n, 7],
            }, [
                { name: 'frac', offset: 0.5, size: 4, type: 'f32' },
                { name: 'oob', offset: 14, size: 4, type: 'f32' },
                { name: 'negSize', offset: 0, size: -4, type: 'f32' },
                { name: 'mixed', offset: 0, size: 16, type: 'vec4<f32>' },
            ])
            assert.equal(view.getFloat32(0, true), 4)
            assert.equal(view.getFloat32(4, true), 0)
            assert.equal(view.getFloat32(8, true), 0)
            assert.equal(view.getFloat32(12, true), 7)
        })
    }
})

test('GAP-776: writeUniformAliases requires own uniformAliases, uniforms, and shouldSkip', () => {
    const u1 = {}
    const inhPass = Object.create({ uniformAliases: { a: 'p' }, uniforms: u1 })
    assert.equal(writeUniformAliases(inhPass, 'p', 'u', 42), false)
    assert.deepEqual(u1, {})

    const u2 = {}
    const inhAliases = Object.assign(Object.create({ uniformAliases: { a: 'p' } }), { uniforms: u2 })
    assert.equal(writeUniformAliases(inhAliases, 'p', 'u', 42), false)
    assert.deepEqual(u2, {})

    const u3 = {}
    const inhUniforms = Object.assign(Object.create({ uniforms: u3 }), { uniformAliases: { a: 'p' } })
    assert.equal(writeUniformAliases(inhUniforms, 'p', 'u', 42), false)
    assert.deepEqual(u3, {})

    const u4 = { a: 1 }
    const ownPass = { uniformAliases: { a: 'p' }, uniforms: u4 }
    assert.equal(writeUniformAliases(ownPass, 'p', 'u', 99, Object.create({ shouldSkip: () => true })), true)
    assert.equal(u4.a, 99)

    assert.equal(writeUniformAliases(ownPass, 'p', 'u', 123, { shouldSkip: () => true }), false)
    assert.equal(u4.a, 99)
})
