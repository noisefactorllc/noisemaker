#!/usr/bin/env node
/**
 * Regression test: synth/modPattern must preserve fractional smoothing on
 * WebGPU, match WebGL2 across fractional and integer smoothing controls, and
 * distinguish smoothing: 1.5 from smoothing: 1 on each backend.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { createAgreementPage } from '../../scripts/lib/agreement-browser.mjs'
import { compareFrames } from './agreement-cases.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const effect = 'synth/modPattern'
const cases = [
    {
        name: 'smoothing-1.5',
        dsl: [
            'search synth',
            'migration 10',
            'modPattern(smoothing: 1.5).write(o0)',
            'render(o0)',
        ].join('\n'),
    },
    {
        name: 'smoothing-1',
        dsl: [
            'search synth',
            'migration 10',
            'modPattern(smoothing: 1).write(o0)',
            'render(o0)',
        ].join('\n'),
    },
    {
        name: 'smoothing-default',
        dsl: [
            'search synth',
            'migration 10',
            'modPattern().write(o0)',
            'render(o0)',
        ].join('\n'),
    },
]

function countUniqueColors(frame) {
    const colors = new Set()
    for (let i = 0; i < frame.data.length; i += 4) {
        colors.add(frame.data.readUInt32BE(i))
    }
    return colors.size
}

let browser
try {
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    const gl = await createAgreementPage(browser, baseUrl, 'webgl2')
    const gpu = await createAgreementPage(browser, baseUrl, 'webgpu')
    const rendered = new Map()
    const failures = []
    for (const testCase of cases) {
        const reference = await gl.render(testCase.dsl, effect)
        const candidate = await gpu.render(testCase.dsl, effect)
        assert.equal(candidate.gpu.isFallbackAdapter, false, 'modPattern requires a hardware WebGPU adapter')
        assert.ok(countUniqueColors(reference.frame) > 4, `${testCase.name}: WebGL2 output must be non-trivial`)
        assert.ok(countUniqueColors(candidate.frame) > 4, `${testCase.name}: WebGPU output must be non-trivial`)
        const result = compareFrames(reference.frame, candidate.frame)
        const summary = `${testCase.name}: ${result.differingPixels}/${result.pixelCount} pixels over tolerance, max difference ${result.maxDifference}`
        console.log(summary)
        if (!result.pass) failures.push(summary)
        rendered.set(testCase.name, { gl: reference.frame, gpu: candidate.frame })
    }
    assert.deepEqual(failures, [], 'modPattern fractional and integer smoothing must match WebGL2')
    const glDelta = compareFrames(rendered.get('smoothing-1.5').gl, rendered.get('smoothing-1').gl)
    const gpuDelta = compareFrames(rendered.get('smoothing-1.5').gpu, rendered.get('smoothing-1').gpu)
    console.log(`webgl2 1.5 vs 1: ${glDelta.differingPixels}/${glDelta.pixelCount} pixels over tolerance, max difference ${glDelta.maxDifference}`)
    console.log(`webgpu 1.5 vs 1: ${gpuDelta.differingPixels}/${gpuDelta.pixelCount} pixels over tolerance, max difference ${gpuDelta.maxDifference}`)
    assert.notEqual(
        Buffer.compare(rendered.get('smoothing-1.5').gl.data, rendered.get('smoothing-1').gl.data),
        0,
        'WebGL2 must distinguish smoothing: 1.5 from smoothing: 1',
    )
    assert.notEqual(
        Buffer.compare(rendered.get('smoothing-1.5').gpu.data, rendered.get('smoothing-1').gpu.data),
        0,
        'WebGPU must distinguish smoothing: 1.5 from smoothing: 1',
    )
} finally {
    await browser?.close()
    await releaseServer()
}
