import assert from 'node:assert/strict'
import test from 'node:test'
import { createNoisemakerPipeline, registerOp, registerStarterOps, registerEffect, unregisterEffect } from '../src/index.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

test('GAP-822: createNoisemakerPipeline requires own preferWebGPU option property', async () => {
    registerOp('user.entry822', { name: 'entry822', args: [] })
    registerStarterOps(['user.entry822', 'entry822'])
    registerEffect('user.entry822', {
        shaders: { main: { glsl: 'void main(){}', wgsl: '@fragment fn main() -> @location(0) vec4f { return vec4f(0.0); }' } },
        passes: [{ program: 'main', outputs: { color: 'outputTex' } }],
    })
    const savedIsAvailable = WebGPUBackend.isAvailable
    let webgpuChecks = 0
    WebGPUBackend.isAvailable = async () => {
        webgpuChecks += 1
        return false
    }
    const canvas = {
        width: 16,
        height: 16,
        getContext: () => null,
    }
    const dsl = 'search user\nentry822().write(o0)\nrender(o0)'
    try {
        webgpuChecks = 0
        await assert.rejects(() => createNoisemakerPipeline(canvas, dsl, Object.create({ preferWebGPU: false })), /WebGL2 not available/)
        assert.equal(webgpuChecks, 1, 'inherited preferWebGPU: false must be ignored')

        webgpuChecks = 0
        await assert.rejects(
            () => createNoisemakerPipeline(canvas, dsl, Object.assign(Object.create({ preferWebGPU: false }), { preferWebGPU: undefined })),
            /WebGL2 not available/
        )
        assert.equal(webgpuChecks, 1, 'own shadowing undefined must default preferWebGPU to true')

        webgpuChecks = 0
        await assert.rejects(() => createNoisemakerPipeline(canvas, dsl, { preferWebGPU: false }), /WebGL2 not available/)
        assert.equal(webgpuChecks, 0, 'own preferWebGPU: false must skip WebGPU check')
    } finally {
        WebGPUBackend.isAvailable = savedIsAvailable
        unregisterEffect('user.entry822')
    }
})
