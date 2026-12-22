#!/usr/bin/env node
/**
 * Dual-backend 256x256 SHA-256 regression test verifying that classic
 * migration rules (revisions 6, 8, and 9) keep every split filter disabled
 * when the source classic call carries `_skip: true` (GAP-396).
 *
 * Verifies:
 *   1. Migrating the dual-synth classic program with a disabled
 *      classicNoisedeck/noise(refractAmt: 33, _skip: true) leaves only bloom
 *      and fxaa active on o1; rendering the active o1 chain over read(o0)
 *      twice at time 0 matches the reference read(o0).bloom().fxaa() 256x256
 *      RGBA SHA-256 exactly on both WebGL2 and WebGPU, and differs from the
 *      unskipped refract chain.
 *   2. Feeding read(o0) directly through the migrated skipped split steps from
 *      classicNoisedeck/noise (refract + kaleido + palette),
 *      classicNoisedeck/shapes (palette), and classicNoisedeck/cellNoise
 *      (invert and palette) without stripping `_skip: true` matches the same
 *      256x256 reference SHA-256 bit-for-bit on both backends.
 *   3. An active classic call's split filter stays active and changes output.
 *
 * Usage:
 *   node shaders/tests/test_classic_skip_split_migration_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

import { migrate } from '../src/lang/migration.js'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const backendArg = process.argv.indexOf('--backend')
const requested = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'
const backends = requested === 'both' ? ['webgl2', 'webgpu'] : [requested]
if (!backends.every((b) => b === 'webgpu' || b === 'webgl2')) {
    throw new Error(`backend must be webgl2, webgpu, or both (got ${requested})`)
}

const SIZE = 256

const DUAL_SYNTH_CLASSIC_DSL = [
    'search synth, filter, mixer, classicNoisedeck',
    'migration 1',
    'from(classicNoisedeck, noise(seed: 1, colorMode: hsv)).write(o0)',
    'from(classicNoisedeck, noise(seed: 2, colorMode: hsv, refractAmt: 33, _skip: true)).coalesce(tex: read(o0), _skip: true).bloom().effects(_skip: true).effects(_skip: true).fxaa().write(o1)',
    'render(o1)',
].join('\n')

const REFERENCE_DSL = [
    'search synth, filter, mixer, classicNoisedeck',
    'noise(seed: 1, colorMode: hsv).write(o0)',
    'read(o0).bloom().fxaa().write(o1)',
    'render(o1)',
].join('\n')

const UNSKIPPED_REFRACT_DSL = [
    'search synth, filter, mixer, classicNoisedeck',
    'noise(seed: 1, colorMode: hsv).write(o0)',
    'read(o0).refract(amount: 33).bloom().fxaa().write(o1)',
    'render(o1)',
].join('\n')

function extractMigratedSplitChain(source, starterPattern) {
    const migrated = migrate(source)
    assert.ok(!migrated.failed, `migration failed for:\n${source}`)
    assert.equal(migrated.changed, true, `expected migration to change:\n${source}`)
    const match = migrated.source.match(new RegExp(`${starterPattern}((?:\\.[A-Za-z_][A-Za-z0-9_]*\\([^)]*\\))+)\\.write\\(o0\\)`))
    assert.ok(match, `expected split chain in migrated source:\n${migrated.source}`)
    return match[1]
}

const SKIPPED_SPLIT_CASES = [
    {
        id: 'noise-refract-kaleido-palette-skipped',
        splitChain: extractMigratedSplitChain(
            'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(seed: 2, colorMode: palette, refractAmt: 33, kaleido: 6, _skip: true)).write(o0)\nrender(o0)',
            'from\\(synth, noise\\([^)]*\\)\\)'
        ),
    },
    {
        id: 'shapes-palette-skipped',
        splitChain: extractMigratedSplitChain(
            'search synth, filter, classicNoisedeck\nshapes(palette: netOfGems, _skip: true).write(o0)\nrender(o0)',
            'shape\\([^)]*\\)'
        ),
    },
    {
        id: 'cellNoise-invert-skipped',
        splitChain: extractMigratedSplitChain(
            'search synth, filter, classicNoisedeck\ncellNoise(colorMode: monoInverse, _skip: true).write(o0)\nrender(o0)',
            'cell\\([^)]*\\)'
        ),
    },
    {
        id: 'cellNoise-palette-skipped',
        splitChain: extractMigratedSplitChain(
            'search synth, filter, classicNoisedeck\ncellNoise(colorMode: palette, palette: barstow, _skip: true).write(o0)\nrender(o0)',
            'cell\\([^)]*\\)'
        ),
    },
]

const ACTIVE_SPLIT_CHAIN = extractMigratedSplitChain(
    'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(seed: 2, colorMode: hsv, refractAmt: 33)).write(o0)\nrender(o0)',
    'from\\(synth, noise\\([^)]*\\)\\)'
)

function sha256(bytes) {
    return crypto.createHash('sha256').update(bytes).digest('hex')
}

const migratedDualSynth = migrate(DUAL_SYNTH_CLASSIC_DSL)
assert.ok(!migratedDualSynth.failed, 'dual-synth classic migration must succeed')
assert.equal(migratedDualSynth.changed, true, 'dual-synth classic migration must advance revision')

const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()
const refHashesByBackend = new Map()
try {
    for (const backendName of backends) {
        const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 })
        const errors = []
        await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
        page.on('pageerror', (e) => errors.push(e.message))
        page.on('console', (m) => {
            if (isReadbackPerformanceWarning(m.type(), m.text())) return
            if (['warning', 'error'].includes(m.type())) {
                const text = m.text()
                if (/Software WebGL|swiftshader/i.test(text)) return
                errors.push(text)
            }
        })

        try {
            await page.goto(`${baseUrl}/effects/manifest.json`)
            await page.setContent(`<link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style><canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>`)

            const compileAndStripDualSynth = async () => page.evaluate(async ({ base, dsl }) => {
                const { CanvasRenderer, compile, unparse, getEffect } = await import(`${base}/shaders/src/index.js`)
                const canvas = document.createElement('canvas')
                canvas.width = 64
                canvas.height = 64
                const renderer = new CanvasRenderer({ canvas, width: 64, height: 64, basePath: `${base}`, useBundles: true, bundlePath: `${base}/effects`, preferWebGPU: false })
                await renderer.loadManifest()
                await renderer.loadEffects([
                    'synth/noise', 'filter/refract', 'mixer/coalesce',
                    'filter/bloom', 'classicNoisedeck/effects', 'filter/fxaa',
                ])
                const compiled = compile(dsl)
                const diags = compiled.diagnostics.filter(d => d.severity === 'error')
                if (diags.length > 0) throw new Error(`compile errors: ${JSON.stringify(diags)}`)
                const o1Plan = compiled.plans.find(p => p.write?.name === 'o1')
                const activeOps = o1Plan.chain.filter(s => !s.builtin && s.args?._skip !== true).map(s => s.op)
                const stripped = {
                    ...compiled,
                    plans: compiled.plans.map(plan => {
                        if (plan.write?.name !== 'o1') return plan
                        const activeSteps = plan.chain.filter(s => !s.builtin && s.args?._skip !== true)
                        const writeStep = plan.chain.find(s => s.op === '_write')
                        return {
                            ...plan,
                            chain: [
                                { op: '_read', builtin: true, args: { tex: { type: 'OutputRef', name: 'o0' } } },
                                ...activeSteps,
                                ...(writeStep ? [writeStep] : []),
                            ],
                        }
                    }),
                }
                const strippedDsl = unparse(stripped, {}, { getEffectDef: getEffect })
                renderer.dispose?.()
                return { activeOps, strippedDsl }
            }, { base: baseUrl, dsl: migratedDualSynth.source })

            const { activeOps, strippedDsl } = await compileAndStripDualSynth()
            assert.deepEqual(activeOps, ['filter.bloom', 'filter.fxaa'], `${backendName}: expected only bloom and fxaa active on o1`)

            const renderTwiceAtZero = async (dsl) => {
                const result = await page.evaluate(async ({ base, useGpu, size, program }) => {
                    const { CanvasRenderer } = await import(`${base}/shaders/src/index.js`)
                    const oldCanvas = document.getElementById('canvas')
                    const freshCanvas = document.createElement('canvas')
                    freshCanvas.id = 'canvas'
                    freshCanvas.width = size
                    freshCanvas.height = size
                    oldCanvas.replaceWith(freshCanvas)

                    const localErrors = []
                    const renderer = new CanvasRenderer({
                        canvas: freshCanvas,
                        width: size,
                        height: size,
                        basePath: `${base}`, useBundles: true, bundlePath: `${base}/effects`,
                        preferWebGPU: useGpu,
                        onError: (e) => localErrors.push(e?.message || String(e)),
                    })
                    await renderer.loadManifest()
                    await renderer.loadEffects([
                        'synth/noise', 'filter/refract', 'filter/kaleido',
                        'filter/palette', 'filter/invert', 'filter/bloom', 'filter/fxaa',
                    ])
                    await renderer.compile(program)
                    renderer.stop()
                    await renderer.render(0)
                    await renderer.render(0)
                    await renderer.pipeline.backend.waitForIdle?.()
                    if (renderer.pipeline.backend.device?.queue) {
                        await renderer.pipeline.backend.device.queue.onSubmittedWorkDone()
                    }
                    const actualBackend = renderer.pipeline.backend.getName()
                    const dataUrl = freshCanvas.toDataURL('image/png')
                    renderer.dispose?.()
                    return {
                        backend: actualBackend,
                        errors: localErrors,
                        pngB64: dataUrl.slice('data:image/png;base64,'.length),
                    }
                }, {
                    base: baseUrl,
                    useGpu: backendName === 'webgpu',
                    size: SIZE,
                    program: dsl,
                })
                assert.deepEqual(result.errors, [], `${backendName}: renderer errors`)
                assert.equal(result.backend.toLowerCase(), backendName, `${backendName}: unexpected backend ${result.backend}`)
                const png = PNG.sync.read(Buffer.from(result.pngB64, 'base64'))
                assert.equal(png.width, SIZE)
                assert.equal(png.height, SIZE)
                return sha256(png.data)
            }

            const referenceSha = await renderTwiceAtZero(REFERENCE_DSL)
            const unskippedRefractSha = await renderTwiceAtZero(UNSKIPPED_REFRACT_DSL)
            const migratedActiveSha = await renderTwiceAtZero(strippedDsl)

            assert.notEqual(
                referenceSha,
                unskippedRefractSha,
                `${backendName}: reference bloom+fxaa must differ from active refract+bloom+fxaa`
            )
            assert.equal(
                migratedActiveSha,
                referenceSha,
                `${backendName}: migrated active dual-synth chain must match reference bloom+fxaa SHA-256`
            )
            console.log(`[${backendName}] dual-synth reference=${referenceSha} migrated=${migratedActiveSha} unskippedRefract=${unskippedRefractSha}`)

            for (const c of SKIPPED_SPLIT_CASES) {
                const directDsl = [
                    'search synth, filter, mixer, classicNoisedeck',
                    'noise(seed: 1, colorMode: hsv).write(o0)',
                    `read(o0)${c.splitChain}.bloom().fxaa().write(o1)`,
                    'render(o1)',
                ].join('\n')
                const directSha = await renderTwiceAtZero(directDsl)
                assert.equal(
                    directSha,
                    referenceSha,
                    `${backendName} ${c.id}: direct skipped split chain ${c.splitChain} must match reference SHA-256`
                )
                console.log(`[${backendName}] ${c.id}: sha=${directSha} matches reference`)
            }

            const activeDirectDsl = [
                'search synth, filter, mixer, classicNoisedeck',
                'noise(seed: 1, colorMode: hsv).write(o0)',
                `read(o0)${ACTIVE_SPLIT_CHAIN}.bloom().fxaa().write(o1)`,
                'render(o1)',
            ].join('\n')
            const activeDirectSha = await renderTwiceAtZero(activeDirectDsl)
            assert.equal(
                activeDirectSha,
                unskippedRefractSha,
                `${backendName}: active classic split refract must remain enabled and match unskipped refract SHA-256`
            )

            refHashesByBackend.set(backendName, referenceSha)
            assert.deepEqual(errors, [], `${backendName}: unexpected page/console errors: ${errors.join('; ')}`)
        } finally {
            await page.close()
        }
    }

    if (refHashesByBackend.has('webgl2') && refHashesByBackend.has('webgpu')) {
        assert.equal(
            refHashesByBackend.get('webgpu'),
            refHashesByBackend.get('webgl2'),
            'WebGPU and WebGL2 256x256 reference SHA-256 must match'
        )
    }

    console.log(`PASS: disabled classic split migration 256x256 output parity verified on ${backends.join(', ')} (ref=${[...refHashesByBackend.values()][0]})`)
} finally {
    await browser.close()
    await releaseServer()
}
