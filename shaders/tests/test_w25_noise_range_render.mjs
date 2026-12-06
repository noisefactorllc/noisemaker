#!/usr/bin/env node
/**
 * Dual-backend GPU verification of the W25 noise-range check:
 *   1. A Portable probe whose octave 2 scales amplitude by 2.5x FAILS on both
 *      WebGL2 and WebGPU (catching values > 1 and < 0 via raw float readback).
 *   2. A clean normalized Portable probe whose range stays constant across
 *      octaves PASSES on both WebGL2 and WebGPU.
 *   3. `synth3d/noise3d` measures its raw `volumeCache` float texture directly
 *      (atlas dimensions, not 2D `render3d()`), on both WebGL2 and WebGPU.
 *
 *   node shaders/tests/test_w25_noise_range_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { REPO_ROOT, measureEffectNoiseRange, readNoiseRangeCases } from '../../scripts/lib/w25-noise-range.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'

const backendArg = process.argv.indexOf('--backend')
const backend = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'

export function buildProbePackage({ func, scaled }) {
    const scaleExprGlsl = scaled ? 'mix(1.0, 2.5, step(1.5, float(octaves)))' : '1.0'
    const scaleExprWgsl = scaled ? 'select(1.0, 2.5, octaves > 1)' : '1.0'
    return {
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        name: func,
        namespace: 'user',
        func,
        globals: {
            seed: { type: 'int', default: 1, uniform: 'seed', min: 1, max: 100 },
            octaves: { type: 'int', default: 1, uniform: 'octaves', min: 1, max: 4 },
        },
        passes: {
            main: {
                program: 'main',
                inputs: {},
                outputs: { fragColor: 'outputTex' },
            },
        },
        shaders: {
            main: {
                glsl: `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform int seed;
uniform int octaves;
out vec4 fragColor;
void main() {
    vec2 uv = gl_FragCoord.xy / resolution;
    float s = float(seed) * 0.01;
    float g = (uv.x * 2.0 - 1.0) * 0.5 + 0.5 + s * 0.05;
    float scale = ${scaleExprGlsl};
    float v = (g - 0.5) * scale + 0.5;
    fragColor = vec4(v, v * 0.9, v * 1.1, 1.0);
}
`,
                wgsl: `@group(0) @binding(0) var<uniform> resolution: vec2<f32>;
@group(0) @binding(1) var<uniform> seed: i32;
@group(0) @binding(2) var<uniform> octaves: i32;
@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let uv = pos.xy / resolution;
    let s = f32(seed) * 0.01;
    let g = (uv.x * 2.0 - 1.0) * 0.5 + 0.5 + s * 0.05;
    let scale = ${scaleExprWgsl};
    let v = (g - 0.5) * scale + 0.5;
    return vec4<f32>(v, v * 0.9, v * 1.1, 1.0);
}
`,
            },
        },
    }
}

async function main() {
    const casesDoc = readNoiseRangeCases()
    process.env.SHADE_PROJECT_ROOT ??= REPO_ROOT
    process.env.SHADE_EFFECTS_DIR ??= path.join(REPO_ROOT, 'shaders/effects')
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    const baseUrl = await harness.acquireServer(0, REPO_ROOT, process.env.SHADE_EFFECTS_DIR)
    let browser

    try {
        browser = await launchShaderTestBrowser()
        const shared = { browser, baseUrl }

        // 1. Octave-scaling mutation probe must FAIL on both WebGL2 and WebGPU.
        const scaledPkg = buildProbePackage({ func: 'octaveScaleProbe', scaled: true })
        const scaledResult = await measureEffectNoiseRange('user/octaveScaleProbe', {
            backend,
            casesDoc: { ...casesDoc, resolution: [64, 64], seeds: [1, 7, 19] },
            dslBuilder: ({ seed, octaves }) => `search user\noctaveScaleProbe(seed: ${seed}, octaves: ${octaves}).write(o0)\nrender(o0)`,
            packageOverrides: [scaledPkg],
            shared,
        })
        assert.equal(scaledResult.passed, false, `octave-scaling probe must fail: ${JSON.stringify(scaledResult)}`)
        for (const b of scaledResult.backends) {
            assert.equal(b.passed, false, `octave-scaling probe must fail on ${b.backend}`)
            assert.ok(b.violations.length > 0, `expected violations on ${b.backend}`)
            console.log(`PASS octave-scaling mutation failed as expected (${b.backend}): violations=${b.violations.length}, format=${b.sampleMeta.format}`)
        }

        // 2. Clean normalized probe must PASS on both WebGL2 and WebGPU.
        const cleanPkg = buildProbePackage({ func: 'cleanRangeProbe', scaled: false })
        const cleanResult = await measureEffectNoiseRange('user/cleanRangeProbe', {
            backend,
            casesDoc: { ...casesDoc, resolution: [64, 64], seeds: [1, 7, 19] },
            dslBuilder: ({ seed, octaves }) => `search user\ncleanRangeProbe(seed: ${seed}, octaves: ${octaves}).write(o0)\nrender(o0)`,
            packageOverrides: [cleanPkg],
            shared,
        })
        assert.equal(cleanResult.passed, true, `clean range probe must pass: ${JSON.stringify(cleanResult)}`)
        for (const b of cleanResult.backends) {
            assert.equal(b.passed, true, `clean range probe must pass on ${b.backend}`)
            console.log(`PASS clean normalized probe passed (${b.backend}): format=${b.sampleMeta.format}`)
        }

        // 3. synth3d/noise3d measures its volumeCache float atlas directly (not render3d).
        const volResult = await measureEffectNoiseRange('synth3d/noise3d', {
            backend,
            casesDoc: {
                ...casesDoc,
                seeds: [1, 7],
                cases: {
                    'synth3d/noise3d': {
                        ...casesDoc.cases['synth3d/noise3d'],
                        octaves: [1, 2],
                        ridges: [false],
                    },
                },
            },
            shared,
        })
        assert.equal(volResult.measureTarget, 'volumeCache')
        for (const b of volResult.backends) {
            assert.equal(b.sampleMeta.width, 32, `volumeCache x32 atlas width must be 32 on ${b.backend}, got ${b.sampleMeta.width}`)
            assert.equal(b.sampleMeta.height, 1024, `volumeCache x32 atlas height must be 1024 on ${b.backend}, got ${b.sampleMeta.height}`)
            console.log(`PASS synth3d/noise3d read raw volumeCache (${b.backend}): ${b.sampleMeta.width}x${b.sampleMeta.height} ${b.sampleMeta.format}`)
        }
    } finally {
        try {
            await browser?.close()
        } finally {
            await harness.releaseServer()
        }
    }
}

const isEntry = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
if (isEntry) {
    main().catch((error) => {
        console.error(error?.stack || error?.message || String(error))
        process.exit(1)
    })
}
