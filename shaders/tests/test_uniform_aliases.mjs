#!/usr/bin/env node

// A pass can feed a renamed shader uniform from a global
// (pointsEmit: `uniforms: { layoutMode: "layout" }`). A live parameter change
// has to reach that shader uniform the way a recompile does.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { CanvasRenderer } from '../src/renderer/canvas.js'
import { compile, getEffect, registerEffect, registerOp, registerStarterOps, mergeIntoEnums, stdEnums } from '../src/index.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { expand } from '../src/runtime/expander.js'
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
    }
})
