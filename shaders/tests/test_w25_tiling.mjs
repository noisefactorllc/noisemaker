import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    CanvasRenderer,
    computeClampedTileLayout,
    computeProgramOverlap,
    evaluateSamplingRadius,
    inferEffectTilingRestrictions,
    isStarterEffect,
    normalizePortableDefinition,
    registerStarterOps,
    validateTilingDeclaration,
} from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { checkCatalogTilingDeclarations } from '../../scripts/check-w25-tiling.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CHECK_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-tiling.mjs')

const FIXTURE_EFFECTS = [
    'synth/noise',
    'synth/solid',
    'synth/testPattern',
    'filter/adjust',
    'filter/blur',
    'filter/bloom',
    'filter/vaseline',
    'filter/feedback',
    'filter/kaleido',
    'filter/reindex',
    'filter/repeat',
    'filter/grade',
    'filter/strokes',
    'filter/normalMap',
    'filter/outline',
    'filter/degauss',
    'filter/normalize',
    'filter/fibers',
    'filter/scratches',
    'filter/strayHair',
    'mixer/blendMode',
    'mixer/distortion',
    'synth3d/noise3d',
    'render/renderLit3d',
]

async function registerFixtureEffects() {
    const renderer = new CanvasRenderer()
    const starters = []
    for (const id of FIXTURE_EFFECTS) {
        const modPath = path.join(REPO_ROOT, 'shaders/effects', id, 'definition.js')
        const { default: exported } = await import(pathToFileURL(modPath).href)
        const instance = typeof exported === 'function' ? new exported() : exported
        const [namespace] = id.split('/')
        const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        if (instance.starter !== false && isStarterEffect({ instance })) {
            starters.push(`${namespace}.${instance.func}`)
            if (namespace === 'synth' || namespace === 'synth3d') starters.push(instance.func)
        }
    }
    registerStarterOps(starters)
    return renderer
}

await registerFixtureEffects()

const basePackage = (extra = {}) => ({
    format: 'noisemaker-portable-effect',
    version: 2,
    name: 'TestTilingEffect',
    namespace: 'user',
    func: 'testTilingEffect',
    globals: {
        radius: { type: 'float', default: 4, min: 0, max: 32, uniform: 'radius' },
        height: { type: 'float', default: 2, min: 1, max: 10, uniform: 'height' },
    },
    passes: {
        main: {
            program: 'main',
            inputs: { inputTex: 'inputTex' },
            outputs: { fragColor: 'outputTex' },
        },
    },
    ...extra,
})

test('Portable v2 schema and validator accept valid tiling declarations and reject invalid forms', () => {
    // Valid exact (omitted or 0 samplingRadius)
    for (const extra of [{ tiling: 'exact' }, { tiling: 'exact', samplingRadius: 0 }]) {
        const norm = normalizePortableDefinition(basePackage(extra))
        assert.ok(norm.definition, JSON.stringify(norm.diagnostics))
        assert.deepEqual(norm.diagnostics, [])
    }

    // Valid overlap expressions: constant, px+renderScale, param, max, sum, prod
    const validRadii = [
        2,
        { px: 48, renderScale: true },
        { param: 'radius', scale: 1.5, add: 1, min: 1, max: 32, abs: true, renderScale: true },
        { max: [{ param: 'radius' }, 4] },
        { sum: [{ param: 'radius' }, 1] },
        { prod: [{ param: 'radius', scale: 0.5 }, { param: 'height' }] },
    ]
    for (const samplingRadius of validRadii) {
        const norm = normalizePortableDefinition(basePackage({ tiling: 'overlap', samplingRadius }))
        assert.ok(norm.definition, `expected valid radius ${JSON.stringify(samplingRadius)}: ${JSON.stringify(norm.diagnostics)}`)
        assert.deepEqual(norm.diagnostics, [])
    }

    // Valid none with non-empty reason
    const noneNorm = normalizePortableDefinition(basePackage({
        tiling: 'none',
        tilingReason: 'remaps full-frame coordinates',
    }))
    assert.ok(noneNorm.definition)
    assert.deepEqual(noneNorm.diagnostics, [])

    // Invalid forms rejected by both normalizer and runtime validator
    const invalidCases = [
        { tiling: 'partial' },
        { tiling: 'exact', samplingRadius: 2 },
        { tiling: 'exact', tilingReason: 'not allowed' },
        { tiling: 'overlap' },
        { tiling: 'overlap', samplingRadius: -1 },
        { tiling: 'overlap', samplingRadius: { param: 'unknownParam' } },
        { tiling: 'overlap', samplingRadius: { param: 'radius', min: 10, max: 5 } },
        { tiling: 'overlap', samplingRadius: { px: 4, extraField: 1 } },
        { tiling: 'none' },
        { tiling: 'none', tilingReason: '   ' },
        { tiling: 'none', tilingReason: 'reason', samplingRadius: 0 },
        { tilingReason: 'missing tiling mode' },
        { samplingRadius: 2 },
    ]
    for (const extra of invalidCases) {
        const pkg = basePackage(extra)
        const norm = normalizePortableDefinition(pkg)
        assert.equal(norm.definition, null, `normalizer must reject ${JSON.stringify(extra)}`)
        assert.ok(norm.diagnostics.length > 0)

        const runtimeDef = {
            ...pkg,
            passes: [{ name: 'main', ...pkg.passes.main }],
        }
        delete runtimeDef.format
        delete runtimeDef.version
        const runtimeErrors = validateEffectDefinition(runtimeDef)
        assert.ok(runtimeErrors.length > 0, `runtime validator must reject ${JSON.stringify(extra)}`)
    }
})

test('external Portable v2 package without tiling loads cleanly and fails closed in computeProgramOverlap', () => {
    const pkg = basePackage()
    const norm = normalizePortableDefinition(pkg)
    assert.ok(norm.definition, 'package without tiling must remain valid under Portable v2')
    assert.deepEqual(norm.diagnostics, [])

    const renderer = new CanvasRenderer()
    renderer.registerEffectWithRuntime({ namespace: 'user', name: norm.definition.name, instance: norm.definition })
    const result = computeProgramOverlap('search synth, user\nnoise().testTilingEffect().write(o0)\nrender(o0)')
    assert.equal(result.canTile, false)
    assert.equal(result.overlap, null)
    assert.ok(result.blockers.some(b => /does not declare tiling/.test(b.reason)))
})

test('state and frame-history inference rejects contradictory exact/overlap declarations and accepts stateless controls', () => {
    // 1. Explicit selfTex / feedback
    const feedbackDef = basePackage({
        tiling: 'exact',
        passes: {
            main: {
                program: 'main',
                inputs: { inputTex: 'inputTex', selfTex: 'selfTex' },
                outputs: { fragColor: 'outputTex' },
            },
        },
    })
    assert.equal(inferEffectTilingRestrictions(feedbackDef).requiresNone, true)
    assert.ok(validateTilingDeclaration(feedbackDef).some(d => /contradicts/.test(d.message)))

    // 2. Persistent texture
    const persistentDef = basePackage({
        tiling: 'overlap',
        samplingRadius: 1,
        textures: { state: { width: 'screen', height: 'screen', persistent: true } },
        passes: {
            main: { program: 'main', inputs: { s: 'state' }, outputs: { fragColor: 'outputTex' } },
        },
    })
    assert.equal(inferEffectTilingRestrictions(persistentDef).requiresNone, true)
    assert.ok(validateTilingDeclaration(persistentDef).length > 0)

    // 3. Node-local read-before-write internal buffer (e.g. feedback/motionBlur/roll/temporalAberration)
    const rbwDef = basePackage({
        tiling: 'exact',
        textures: { _hist: { width: 'screen', height: 'screen' } },
        passes: {
            blend: { program: 'blend', inputs: { inputTex: 'inputTex', prev: '_hist' }, outputs: { fragColor: 'outputTex' } },
            copy: { program: 'copy', inputs: { inputTex: 'outputTex' }, outputs: { fragColor: '_hist' } },
        },
    })
    assert.equal(inferEffectTilingRestrictions(rbwDef).requiresNone, true)

    // 4. Conditional write + read -> non-definite write implies previous-frame state
    const condDef = basePackage({
        tiling: 'exact',
        textures: { _buf: { width: 'screen', height: 'screen' } },
        passes: {
            init: {
                program: 'init',
                conditions: { runIf: [{ uniform: 'radius', equals: 0 }] },
                inputs: { inputTex: 'inputTex' },
                outputs: { fragColor: '_buf' },
            },
            use: { program: 'use', inputs: { b: '_buf' }, outputs: { fragColor: 'outputTex' } },
        },
    })
    assert.equal(inferEffectTilingRestrictions(condDef).requiresNone, true)

    // 5. Blending pass and uncleared partial viewport -> implicit destination read
    const blendDef = basePackage({
        tiling: 'exact',
        textures: { _buf: { width: 'screen', height: 'screen' } },
        passes: {
            accum: { program: 'accum', blend: true, inputs: { inputTex: 'inputTex' }, outputs: { fragColor: '_buf' } },
            show: { program: 'show', inputs: { b: '_buf' }, outputs: { fragColor: 'outputTex' } },
        },
    })
    assert.equal(inferEffectTilingRestrictions(blendDef).requiresNone, true)

    const partialVpDef = basePackage({
        tiling: 'exact',
        textures: { _buf: { width: 'screen', height: 'screen' } },
        passes: {
            part: {
                program: 'part',
                viewport: { x: 0, y: 0, width: 64, height: 64 },
                inputs: { inputTex: 'inputTex' },
                outputs: { fragColor: '_buf' },
            },
            show: { program: 'show', inputs: { b: '_buf' }, outputs: { fragColor: 'outputTex' } },
        },
    })
    assert.equal(inferEffectTilingRestrictions(partialVpDef).requiresNone, true)

    // 6. Stateless controls: cleared partial viewport AND full-target volume-atlas viewport
    const clearedPartialVp = basePackage({
        tiling: 'exact',
        textures: { _buf: { width: 'screen', height: 'screen' } },
        passes: {
            part: {
                program: 'part',
                clear: true,
                viewport: { x: 0, y: 0, width: 64, height: 64 },
                inputs: { inputTex: 'inputTex' },
                outputs: { fragColor: '_buf' },
            },
            show: { program: 'show', inputs: { b: '_buf' }, outputs: { fragColor: 'outputTex' } },
        },
    })
    assert.equal(inferEffectTilingRestrictions(clearedPartialVp).requiresNone, false)

    const fullVolumeVp = basePackage({
        tiling: 'exact',
        globals: { volumeSize: { type: 'int', default: 64, min: 16, max: 128, uniform: 'volumeSize' } },
        textures: {
            volumeCache: { width: { param: 'volumeSize' }, height: { param: 'volumeSize', power: 2 } },
        },
        passes: {
            gen: {
                program: 'gen',
                viewport: { x: 0, y: 0, width: { param: 'volumeSize' }, height: { param: 'volumeSize', power: 2 } },
                inputs: {},
                outputs: { fragColor: 'volumeCache' },
            },
        },
    })
    assert.equal(inferEffectTilingRestrictions(fullVolumeVp).requiresNone, false)

    // 7. Read-only external/host-uploaded texture (never written by a pass) is not misclassified as frame history
    const hostTexDef = basePackage({
        tiling: 'exact',
        textures: { overlayTex: { width: 'screen', height: 'screen' } },
        passes: {
            main: { program: 'main', inputs: { inputTex: 'inputTex', overlay: 'overlayTex' }, outputs: { fragColor: 'outputTex' } },
        },
    })
    assert.equal(inferEffectTilingRestrictions(hostTexDef).requiresNone, false)
})

test('computeProgramOverlap handles chains, branches, multipass effects, renderScale, surface ordering, and none blockers', () => {
    // Pointwise exact chain -> overlap 0
    const exact = computeProgramOverlap('search synth, filter\nnoise().adjust().write(o0)\nrender(o0)')
    assert.deepEqual({ canTile: exact.canTile, overlap: exact.overlap }, { canTile: true, overlap: 0 })

    // Multipass blur charged ONCE per effect call (blur has 2 passes blurH + blurV)
    const oneBlur = computeProgramOverlap('search synth, filter\nnoise().blur(radiusX: 5, radiusY: 3).write(o0)\nrender(o0)')
    assert.equal(oneBlur.canTile, true)
    assert.equal(oneBlur.overlap, 5)

    // Bloom max radius 128
    const maxBloom = computeProgramOverlap('search synth, filter\nnoise().bloom(radius: 128).write(o0)\nrender(o0)')
    assert.equal(maxBloom.canTile, true)
    assert.equal(maxBloom.overlap, 128)

    // Chained blurs sum along the path: 3 + 5 = 8
    const twoBlurs = computeProgramOverlap('search synth, filter\nnoise().blur(radiusX: 3, radiusY: 3).blur(radiusX: 5, radiusY: 5).write(o0)\nrender(o0)')
    assert.equal(twoBlurs.canTile, true)
    assert.equal(twoBlurs.overlap, 8)

    // Non-unit renderScale scales renderScale-aware radii: (3 + 5) * 2 = 16, vaseline 48 * 2 = 96
    const scaledBlurs = computeProgramOverlap(
        'search synth, filter\nnoise().blur(radiusX: 3, radiusY: 3).blur(radiusX: 5, radiusY: 5).write(o0)\nrender(o0)',
        { renderScale: 2 }
    )
    assert.equal(scaledBlurs.canTile, true)
    assert.equal(scaledBlurs.overlap, 16)

    const scaledVaseline = computeProgramOverlap(
        'search synth, filter\nnoise().vaseline().write(o0)\nrender(o0)',
        { renderScale: 2 }
    )
    assert.equal(scaledVaseline.canTile, true)
    assert.equal(scaledVaseline.overlap, 96)

    // Branching DAG: max(3, 7) + 2 = 9 (NOT 3 + 7 + 2 = 12)
    const branchDsl = [
        'search synth, filter, mixer',
        'noise().blur(radiusX: 3, radiusY: 3).blendMode(blendTex: noise().blur(radiusX: 7, radiusY: 7)).blur(radiusX: 2, radiusY: 2).write(o0)',
        'render(o0)',
    ].join('\n')
    const branch = computeProgramOverlap(branchDsl)
    assert.equal(branch.canTile, true)
    assert.equal(branch.overlap, 9)

    // Current-frame surface read propagates upstream overlap: 4 + 2 = 6
    const currentFrame = computeProgramOverlap([
        'search synth, filter',
        'noise().blur(radiusX: 4, radiusY: 4).write(o1)',
        'read(o1).blur(radiusX: 2, radiusY: 2).write(o0)',
        'render(o0)',
    ].join('\n'))
    assert.equal(currentFrame.canTile, true)
    assert.equal(currentFrame.overlap, 6)

    // Multiple-writer ordering: intervening read(o1) sees writer 1 (4), NOT later writer 2 (20)
    const multiWriter = computeProgramOverlap([
        'search synth, filter',
        'noise().blur(radiusX: 4, radiusY: 4).write(o1)',
        'read(o1).blur(radiusX: 2, radiusY: 2).write(o0)',
        'noise().blur(radiusX: 20, radiusY: 20).write(o1)',
        'render(o0)',
    ].join('\n'))
    assert.equal(multiWriter.canTile, true)
    assert.equal(multiWriter.overlap, 6)

    // Read-before-later-write is previous-frame state and must fail closed
    const readBeforeWrite = computeProgramOverlap([
        'search synth, filter',
        'read(o1).blur(radiusX: 2, radiusY: 2).write(o0)',
        'noise().write(o1)',
        'render(o0)',
    ].join('\n'))
    assert.equal(readBeforeWrite.canTile, false)
    assert.equal(readBeforeWrite.overlap, null)
    assert.ok(readBeforeWrite.blockers.some(b => /before it is written/.test(b.reason)))

    // tiling: "none" effects (stateful, global-state reduction, whole-image remap) all block tiling with reasons
    for (const call of ['feedback()', 'kaleido()', 'reindex()', 'repeat()', 'normalize()', 'normalMap()', 'outline()']) {
        const res = computeProgramOverlap(`search synth, filter\nnoise().${call}.write(o0)\nrender(o0)`)
        assert.equal(res.canTile, false, `${call} must block tiling`)
        assert.equal(res.overlap, null)
        assert.ok(res.blockers.length > 0 && res.blockers[0].reason.length > 0)
    }

    // GPU shader overlays (fibers, scratches, strayHair) are exact (overlap 0)
    for (const call of ['fibers()', 'scratches()', 'strayHair()']) {
        const res = computeProgramOverlap(`search synth, filter\nnoise().${call}.write(o0)\nrender(o0)`)
        assert.deepEqual({ canTile: res.canTile, overlap: res.overlap }, { canTile: true, overlap: 0 }, `${call} must tile exactly`)
    }

    // GLSL tileOffset effects declared by GLSL capability: grade() is exact, degauss() is overlap 256, strokes() is overlap 24
    const gradeRes = computeProgramOverlap('search synth, filter\nnoise().grade().write(o0)\nrender(o0)')
    assert.deepEqual({ canTile: gradeRes.canTile, overlap: gradeRes.overlap }, { canTile: true, overlap: 0 })
    const degaussRes = computeProgramOverlap('search synth, filter\nnoise().degauss().write(o0)\nrender(o0)')
    assert.deepEqual({ canTile: degaussRes.canTile, overlap: degaussRes.overlap }, { canTile: true, overlap: 256 })
    const strokesRes = computeProgramOverlap('search synth, filter\nnoise().strokes().write(o0)\nrender(o0)')
    assert.deepEqual({ canTile: strokesRes.canTile, overlap: strokesRes.overlap }, { canTile: true, overlap: 24 })
    const distortionRes = computeProgramOverlap('search synth, mixer\nnoise().write(o1)\nnoise().distortion(displacementTex: read(o1)).write(o0)\nrender(o0)')
    assert.equal(distortionRes.canTile, false, 'distortion() must block tiling')
    assert.equal(distortionRes.overlap, null)
    assert.ok(distortionRes.blockers.length > 0 && distortionRes.blockers[0].reason.length > 0)

    // Automated parameter takes worst-case bound
    const oscRadius = evaluateSamplingRadius(
        { param: 'radiusX', renderScale: true },
        { radiusX: { type: 'OscConfig', min: 2, max: 18 } },
        { renderScale: 2, globals: { radiusX: { type: 'float', default: 5, min: 0, max: 50 } } }
    )
    assert.equal(oscRadius, 36)

    // Volume pipeline (noise3d -> renderLit3d) is exact (overlap 0)
    const vol = computeProgramOverlap('search synth3d, render\nnoise3d(volumeSize: x32).renderLit3d().write(o0)\nrender(o0)')
    assert.deepEqual({ canTile: vol.canTile, overlap: vol.overlap }, { canTile: true, overlap: 0 })
})

test('computeClampedTileLayout pads interior tile joins and clamps all outer image borders', () => {
    const layout = computeClampedTileLayout(128, 128, 64, 64, 10)
    assert.equal(layout.length, 4)

    // Bottom-left tile (0, 0): outer borders clamped to 0, interior edges padded by +10
    assert.deepEqual(layout[0], {
        regionX: 0, regionY: 0, regionWidth: 64, regionHeight: 64,
        offsetX: 0, offsetY: 0, renderWidth: 74, renderHeight: 74,
        cropX: 0, cropY: 0,
    })
    // Top-right tile (64, 64): interior edges padded by -10, outer borders clamped to 128
    assert.deepEqual(layout[3], {
        regionX: 64, regionY: 64, regionWidth: 64, regionHeight: 64,
        offsetX: 54, offsetY: 54, renderWidth: 74, renderHeight: 74,
        cropX: 10, cropY: 10,
    })
})

test('catalog static tiling declaration and inference check passes across all catalog effects', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/manifest.json'), 'utf8'))
    const report = await checkCatalogTilingDeclarations(REPO_ROOT)
    assert.equal(report.checkedEffects.length, Object.keys(manifest).length)
    assert.deepEqual(report.failingDeclarations, [], JSON.stringify(report.declarationFailures, null, 2))
    assert.ok(report.summary.exact.length > 0)
    assert.ok(report.summary.overlap.length > 0)
    assert.ok(report.summary.none.length >= 30)

    const cli = spawnSync(process.execPath, [CHECK_SCRIPT, '--static-only'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    })
    assert.equal(cli.status, 0, `${cli.stdout}\n${cli.stderr}`)
})
