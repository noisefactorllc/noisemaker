import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    CanvasRenderer,
    compile,
    computeClampedTileLayout,
    computeProgramOverlap,
    evaluateSamplingRadius,
    getEffect,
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
    'filter/pixelSort',
    'filter/scratches',
    'filter/strayHair',
    'mixer/blendMode',
    'mixer/distortion',
    'synth3d/noise3d',
    'synth3d/heightmap3d',
    'synth3d/reactionDiffusion3d',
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

test('computeProgramOverlap fails closed on shaders 1* legacy pragmas across DSL and compiled inputs', () => {
    const legacyForms = ['1', '1.0', '1.0.353', '1.5.49']
    const programs = [
        'noise().fibers().write(o0)\nrender(o0)',
        'noise().scratches().write(o0)\nrender(o0)',
        'noise().strayHair().write(o0)\nrender(o0)',
        'noise().blur(radiusX: 5, radiusY: 5).write(o0)\nrender(o0)',
        'noise().bloom(radius: 12).write(o0)\nrender(o0)',
        'caustic().write(o0)\nrender(o0)',
        'caustic()',
    ]

    for (const version of legacyForms) {
        for (const body of programs) {
            const dsl = `search synth, filter, classicNoisedeck\nshaders ${version}\n${body}`
            const fromDsl = computeProgramOverlap(dsl, { renderScale: 2, getEffect })
            assert.equal(fromDsl.canTile, false, `shaders ${version} DSL must fail closed: ${body}`)
            assert.equal(fromDsl.overlap, null)
            assert.deepEqual(fromDsl.stepRadii, {})
            assert.equal(fromDsl.blockers.length, 1)
            assert.equal(fromDsl.blockers[0].step, null)
            assert.equal(fromDsl.blockers[0].op, 'shaders')
            assert.match(fromDsl.blockers[0].reason, new RegExp(`shaders ${version.replace(/\./g, '\\.')}`))
        }
    }

    // Compiled objects carrying a 1.x pragma (both real compile() output and AST-like `{ value }` shape)
    const compiledFibers = compile('search synth, filter\nshaders 1\nnoise().fibers().write(o0)\nrender(o0)')
    const fromCompiled = computeProgramOverlap(compiledFibers, { renderScale: 2, getEffect })
    assert.equal(fromCompiled.canTile, false)
    assert.equal(fromCompiled.overlap, null)
    assert.deepEqual(fromCompiled.stepRadii, {})
    assert.equal(fromCompiled.blockers[0].op, 'shaders')

    const validTwoX = compile('search synth, filter\nnoise().blur(radiusX: 5, radiusY: 5).write(o0)\nrender(o0)')
    for (const shadersField of ['1.0', '1.5.49', { value: '1.0.353' }]) {
        const res = computeProgramOverlap({ ...validTwoX, shaders: shadersField }, { renderScale: 2, getEffect })
        assert.equal(res.canTile, false)
        assert.equal(res.overlap, null)
        assert.deepEqual(res.stepRadii, {})
        assert.equal(res.blockers[0].op, 'shaders')
    }

    // Negative control: comment text mentioning `shaders 1` is not a pragma; valid 2.x programs still tile
    const commented = computeProgramOverlap(
        'search synth, filter\n/* shaders 1 */\nnoise().fibers().write(o0)\nrender(o0)',
        { renderScale: 2, getEffect }
    )
    assert.deepEqual({ canTile: commented.canTile, overlap: commented.overlap, blockers: commented.blockers }, {
        canTile: true,
        overlap: 0,
        blockers: [],
    })

    // Custom getEffect lookup on valid 2.x programs remains preserved
    const customLookup = computeProgramOverlap(validTwoX, {
        renderScale: 2,
        getEffect: (name) => {
            if (name === 'synth.noise') return { tiling: 'exact' }
            if (name === 'filter.blur') return { tiling: 'overlap', samplingRadius: { px: 7, renderScale: true } }
            return getEffect(name)
        },
    })
    assert.deepEqual({ canTile: customLookup.canTile, overlap: customLookup.overlap, blockers: customLookup.blockers }, {
        canTile: true,
        overlap: 14,
        blockers: [],
    })
})

test('computeProgramOverlap fails closed on compile error diagnostics without blocking warnings', () => {
    const errorPrograms = [
        'search synth\nnonexistent()',
        'search synth, filter\nnoise().blur(radiusX: 5, radiusY: 5)',
        'search synth\nunknownStarter().write(o0)',
    ]
    for (const dsl of errorPrograms) {
        const res = computeProgramOverlap(dsl, { renderScale: 2, getEffect })
        assert.equal(res.canTile, false, `compile-error DSL must fail closed: ${dsl}`)
        assert.equal(res.overlap, null)
        assert.deepEqual(res.stepRadii, {})
        assert.ok(res.blockers.length > 0)
        assert.equal(res.blockers[0].step, null)
        assert.equal(res.blockers[0].op, 'compile')
        assert.ok(res.blockers[0].reason.length > 0)
    }

    // Pre-compiled object with error diagnostics (with or without explicit severity) and no render target
    for (const diag of [
        { code: 'S001', severity: 'error', message: "Unknown effect: 'missing'" },
        { code: 'S006', message: 'Starter chain missing write() call' },
    ]) {
        const res = computeProgramOverlap({ plans: [], render: null, diagnostics: [diag] })
        assert.equal(res.canTile, false)
        assert.equal(res.overlap, null)
        assert.deepEqual(res.stepRadii, {})
        assert.equal(res.blockers[0].op, 'compile')
        assert.equal(res.blockers[0].reason, diag.message)
    }

    // Positive control: warning-only diagnostics on valid 2.x programs must not block tiling
    const validBlur = compile('search synth, filter\nnoise().blur(radiusX: 5, radiusY: 5).write(o0)\nrender(o0)')
    const withWarning = computeProgramOverlap({
        ...validBlur,
        diagnostics: [{ code: 'S002', severity: 'warning', message: 'Argument out of range' }],
    }, { renderScale: 2, getEffect })
    assert.deepEqual({ canTile: withWarning.canTile, overlap: withWarning.overlap, blockers: withWarning.blockers }, {
        canTile: true,
        overlap: 10,
        blockers: [],
    })
})

test('computeProgramOverlap tracks scene() surface, environment, and volume reads and invalid scenes', () => {
    // Positive controls: self-contained solid-color scene and downstream overlap filter
    const solidScene = computeProgramOverlap([
        'search synth',
        'scene(mesh("sphere").material(solid(color: [1, 0.4, 0.2]))).write(o0)',
        'render(o0)',
    ].join('\n'))
    assert.deepEqual({ canTile: solidScene.canTile, overlap: solidScene.overlap, blockers: solidScene.blockers }, {
        canTile: true,
        overlap: 0,
        blockers: [],
    })

    const solidSceneBlur = computeProgramOverlap([
        'search synth, filter',
        'scene(mesh("sphere").material(solid(color: [1, 0.4, 0.2]))).blur(radiusX: 12, radiusY: 12).write(o0)',
        'render(o0)',
    ].join('\n'))
    assert.deepEqual({ canTile: solidSceneBlur.canTile, overlap: solidSceneBlur.overlap, blockers: solidSceneBlur.blockers }, {
        canTile: true,
        overlap: 12,
        blockers: [],
    })

    // scene material surface(oN): direct, group-inherited, nested group, and let-bound must all fail closed
    const surfaceCases = [
        {
            label: 'direct mesh surface(o0)',
            dsl: [
                'search synth',
                'noise().write(o0)',
                'scene(mesh("sphere").material(surface(o0))).write(o1)',
                'render(o1)',
            ].join('\n'),
        },
        {
            label: 'group-inherited surface(o0)',
            dsl: [
                'search synth',
                'noise().write(o0)',
                'scene(group(mesh("sphere")).material(surface(o0))).write(o1)',
                'render(o1)',
            ].join('\n'),
        },
        {
            label: 'nested-group-inherited surface(o0)',
            dsl: [
                'search synth',
                'noise().write(o0)',
                'scene(group(group(mesh("sphere"))).material(surface(o0))).write(o1)',
                'render(o1)',
            ].join('\n'),
        },
        {
            label: 'let-bound mesh surface(o0)',
            dsl: [
                'search synth',
                'let textured = mesh("sphere").material(surface(o0))',
                'noise().write(o0)',
                'scene(textured).write(o1)',
                'render(o1)',
            ].join('\n'),
        },
        {
            label: 'surface(o0) followed by downstream blur',
            dsl: [
                'search synth, filter',
                'noise().write(o0)',
                'scene(mesh("sphere").material(surface(o0))).blur(radiusX: 8, radiusY: 8).write(o1)',
                'render(o1)',
            ].join('\n'),
        },
    ]
    for (const c of surfaceCases) {
        const res = computeProgramOverlap(c.dsl)
        assert.equal(res.canTile, false, `${c.label} must fail closed`)
        assert.equal(res.overlap, null)
        assert.ok(res.blockers.some(b => /surface\(o0\)/.test(b.reason)), `${c.label} blocker must name surface(o0): ${JSON.stringify(res.blockers)}`)
    }

    // surface(o0) with non-tileable upstream producer preserves upstream blocker AND surface blocker
    const surfaceNonTileable = computeProgramOverlap([
        'search synth, filter',
        'noise().pixelSort().write(o0)',
        'scene(mesh("sphere").material(surface(o0))).write(o1)',
        'render(o1)',
    ].join('\n'))
    assert.equal(surfaceNonTileable.canTile, false)
    assert.equal(surfaceNonTileable.overlap, null)
    assert.ok(surfaceNonTileable.blockers.some(b => /surface\(o0\)/.test(b.reason)))
    assert.ok(surfaceNonTileable.blockers.some(b => b.op === 'filter.pixelSort'))

    // surface(o0) reading unwritten surface reports read-before-write as well
    const surfaceBeforeWrite = computeProgramOverlap([
        'search synth',
        'scene(mesh("sphere").material(surface(o0))).write(o1)',
        'noise().write(o0)',
        'render(o1)',
    ].join('\n'))
    assert.equal(surfaceBeforeWrite.canTile, false)
    assert.ok(surfaceBeforeWrite.blockers.some(b => /surface\(o0\)/.test(b.reason)))
    assert.ok(surfaceBeforeWrite.blockers.some(b => /before it is written/.test(b.reason)))

    // environment(o0) from tileable, non-tileable, and unwritten producers must fail closed
    const envTileable = computeProgramOverlap([
        'search synth',
        'noise().write(o0)',
        'scene(environment(o0), mesh("sphere").material(solid(color: [1, 1, 1]).pbr(metallic: 1, roughness: 0))).write(o1)',
        'render(o1)',
    ].join('\n'))
    assert.equal(envTileable.canTile, false)
    assert.equal(envTileable.overlap, null)
    assert.ok(envTileable.blockers.some(b => /environment\(o0\)/.test(b.reason)))

    const envNonTileable = computeProgramOverlap([
        'search synth, filter',
        'noise().pixelSort().write(o0)',
        'scene(environment(o0), mesh("sphere")).write(o1)',
        'render(o1)',
    ].join('\n'))
    assert.equal(envNonTileable.canTile, false)
    assert.ok(envNonTileable.blockers.some(b => /environment\(o0\)/.test(b.reason)))
    assert.ok(envNonTileable.blockers.some(b => b.op === 'filter.pixelSort'))

    const envUnwritten = computeProgramOverlap([
        'search synth',
        'scene(environment(o0), mesh("sphere")).write(o1)',
        'render(o1)',
    ].join('\n'))
    assert.equal(envUnwritten.canTile, false)
    assert.ok(envUnwritten.blockers.some(b => /environment\(o0\)/.test(b.reason)))
    assert.ok(envUnwritten.blockers.some(b => /before it is written/.test(b.reason)))

    // volume(vol0): tileable producer before scene remains tileable (top-level and nested in group)
    for (const sceneLine of [
        'scene(volume(vol0)).write(o1)',
        'scene(group(volume(vol0))).write(o1)',
    ]) {
        const res = computeProgramOverlap([
            'search synth3d',
            'noise3d(volumeSize: x64).write3d(vol0, geo0)',
            sceneLine,
            'render(o1)',
        ].join('\n'))
        assert.deepEqual({ canTile: res.canTile, overlap: res.overlap, blockers: res.blockers }, {
            canTile: true,
            overlap: 0,
            blockers: [],
        }, `tileable volume producer must remain tileable for ${sceneLine}`)
    }

    // volume(vol0): non-tileable producers (reactionDiffusion3d, heightmap3d) must fail closed
    const rdVol = computeProgramOverlap([
        'search synth3d',
        'reactionDiffusion3d().write3d(vol0, geo0)',
        'scene(volume(vol0)).write(o1)',
        'render(o1)',
    ].join('\n'))
    assert.equal(rdVol.canTile, false)
    assert.equal(rdVol.overlap, null)
    assert.ok(rdVol.blockers.some(b => b.op === 'synth3d.reactionDiffusion3d'))

    const hmVol = computeProgramOverlap([
        'search synth, synth3d',
        'noise().write(o0)',
        'heightmap3d(heightTex: read(o0), volumeSize: x64).write3d(vol0, geo0)',
        'scene(volume(vol0)).write(o1)',
        'render(o1)',
    ].join('\n'))
    assert.equal(hmVol.canTile, false)
    assert.equal(hmVol.overlap, null)
    assert.ok(hmVol.blockers.some(b => b.op === 'synth3d.heightmap3d'))

    // volume(vol0): read-before-write or unwritten volume fails closed
    for (const dsl of [
        'search synth3d\nscene(volume(vol0)).write(o1)\nnoise3d(volumeSize: x64).write3d(vol0, geo0)\nrender(o1)',
        'search synth3d\nscene(volume(vol0)).write(o1)\nrender(o1)',
    ]) {
        const res = computeProgramOverlap(dsl)
        assert.equal(res.canTile, false)
        assert.equal(res.overlap, null)
        assert.ok(res.blockers.some(b => /vol0/.test(b.reason) && /before it is written/.test(b.reason)))
    }

    // volume(vol0): multi-writer ordering tracks the writer preceding scene()
    const volGoodThenBad = computeProgramOverlap([
        'search synth3d',
        'noise3d(volumeSize: x64).write3d(vol0, geo0)',
        'scene(volume(vol0)).write(o1)',
        'reactionDiffusion3d().write3d(vol0, geo0)',
        'render(o1)',
    ].join('\n'))
    assert.deepEqual({ canTile: volGoodThenBad.canTile, overlap: volGoodThenBad.overlap, blockers: volGoodThenBad.blockers }, {
        canTile: true,
        overlap: 0,
        blockers: [],
    })

    const volBadThenGood = computeProgramOverlap([
        'search synth3d',
        'reactionDiffusion3d().write3d(vol0, geo0)',
        'scene(volume(vol0)).write(o1)',
        'noise3d(volumeSize: x64).write3d(vol0, geo0)',
        'render(o1)',
    ].join('\n'))
    assert.equal(volBadThenGood.canTile, false)
    assert.ok(volBadThenGood.blockers.some(b => b.op === 'synth3d.reactionDiffusion3d'))

    // Invalid scene ASTs and duplicate scene() fail closed instead of returning canTile: true
    for (const dsl of [
        'search synth\nscene(unknownChild()).write(o0)\nrender(o0)',
        'search synth\nnoise().write(o0)\nscene(unknownChild()).write(o1)\nrender(o0)',
        'search synth\nscene(volume(vol9)).write(o0)\nrender(o0)',
        'search synth\nscene(mesh("sphere")).write(o0)\nscene(mesh("box")).write(o1)\nrender(o1)',
        'search synth\nscene(mesh("sphere")).write(o0)\nscene(mesh("box")).write(o1)\nrender(o0)',
    ]) {
        const res = computeProgramOverlap(dsl)
        assert.equal(res.canTile, false, `invalid scene must fail closed: ${dsl}`)
        assert.equal(res.overlap, null)
        assert.ok(res.blockers.length > 0 && res.blockers[0].reason.length > 0)
    }

    // Pre-compiled object input preserves scene surface/environment/volume analysis
    const compiledSurface = compile([
        'search synth',
        'noise().write(o0)',
        'scene(mesh("sphere").material(surface(o0))).write(o1)',
        'render(o1)',
    ].join('\n'))
    const fromCompiledSurface = computeProgramOverlap(compiledSurface)
    assert.equal(fromCompiledSurface.canTile, false)
    assert.equal(fromCompiledSurface.overlap, null)
    assert.ok(fromCompiledSurface.blockers.some(b => /surface\(o0\)/.test(b.reason)))

    const compiledVol = compile([
        'search synth3d',
        'noise3d(volumeSize: x64).write3d(vol0, geo0)',
        'scene(volume(vol0)).write(o1)',
        'render(o1)',
    ].join('\n'))
    const fromCompiledVol = computeProgramOverlap(compiledVol)
    assert.deepEqual({ canTile: fromCompiledVol.canTile, overlap: fromCompiledVol.overlap, blockers: fromCompiledVol.blockers }, {
        canTile: true,
        overlap: 0,
        blockers: [],
    })

    // Synthetic compiled scene step missing _ast fails closed
    const missingAst = computeProgramOverlap({
        plans: [{
            write: { kind: 'output', name: 'o0' },
            final: 0,
            chain: [{ op: '_scene.scene', args: {}, from: null, temp: 0, scene: true }],
        }],
        render: 'o0',
    })
    assert.equal(missingAst.canTile, false)
    assert.equal(missingAst.overlap, null)
    assert.ok(missingAst.blockers.length > 0)
})

test('computeProgramOverlap fails closed when a scene reads a feedback-produced surface', () => {
    // The producer here reads o0 before the program writes it (previous-frame
    // feedback); the scene then maps that surface across the whole mesh, so
    // the report names both causes.
    const feedbackScene = computeProgramOverlap(
        'search synth, mixer\nnoise().blendMode(blendTex: o0).write(o0)\nscene(mesh("sphere").material(surface(o0))).write(o1)\nrender(o1)')
    assert.equal(feedbackScene.canTile, false)
    assert.equal(feedbackScene.overlap, null)
    assert.ok(feedbackScene.blockers.some(b => /reads surface 'o0' before it is written in the current frame/.test(b.reason)),
        JSON.stringify(feedbackScene.blockers))
    assert.ok(feedbackScene.blockers.some(b => /scene material surface\(o0\) samples full-frame 2D surface/.test(b.reason)),
        JSON.stringify(feedbackScene.blockers))
})

test('computeProgramOverlap and evaluateSamplingRadius scale osc(), midi(), audio(), and nested automation bounds onto spec ranges', () => {
    // Compiled osc(), midi(), audio(), let-bound, inverted, and nested descriptors on blur (radiusX 0..50) and bloom (radius 1..128)
    const programCases = [
        { label: 'blur osc() default', dsl: 'search synth, filter\nnoise().blur(radiusX: osc(), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 50 },
        { label: 'blur osc() renderScale 2', dsl: 'search synth, filter\nnoise().blur(radiusX: osc(), radiusY: 0).write(o0)\nrender(o0)', renderScale: 2, expected: 100 },
        { label: 'blur osc(0.2..0.8)', dsl: 'search synth, filter\nnoise().blur(radiusX: osc(min: 0.2, max: 0.8), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 40 },
        { label: 'blur osc(0.2..0.8) renderScale 2', dsl: 'search synth, filter\nnoise().blur(radiusX: osc(min: 0.2, max: 0.8), radiusY: 0).write(o0)\nrender(o0)', renderScale: 2, expected: 80 },
        { label: 'blur inverted osc(0.8..0.2)', dsl: 'search synth, filter\nnoise().blur(radiusX: osc(min: 0.8, max: 0.2), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 40 },
        { label: 'blur nested osc(0.1..osc(0.5..0.9))', dsl: 'search synth, filter\nnoise().blur(radiusX: osc(min: 0.1, max: osc(min: 0.5, max: 0.9)), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 45 },
        { label: 'blur nested crossing osc', dsl: 'search synth, filter\nnoise().blur(radiusX: osc(min: 0.2, max: osc(min: 0, max: 1)), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 50 },
        { label: 'blur let-bound osc(0.2..0.6)', dsl: 'search synth, filter\nlet r = osc(min: 0.2, max: 0.6)\nnoise().blur(radiusX: r, radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 30 },
        { label: 'blur midi(channel: 1)', dsl: 'search synth, filter\nnoise().blur(radiusX: midi(channel: 1), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 50 },
        { label: 'blur midi(channel: 1, 0.1..0.5)', dsl: 'search synth, filter\nnoise().blur(radiusX: midi(channel: 1, min: 0.1, max: 0.5), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 25 },
        { label: 'blur audio(band: low)', dsl: 'search synth, filter\nnoise().blur(radiusX: audio(band: low), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 50 },
        { label: 'blur audio(band: high, 0..0.4)', dsl: 'search synth, filter\nnoise().blur(radiusX: audio(band: high, min: 0, max: 0.4), radiusY: 0).write(o0)\nrender(o0)', renderScale: 1, expected: 20 },
        { label: 'bloom osc() default', dsl: 'search synth, filter\nnoise().bloom(radius: osc()).write(o0)\nrender(o0)', renderScale: 1, expected: 128 },
        { label: 'bloom osc(0..0.5)', dsl: 'search synth, filter\nnoise().bloom(radius: osc(min: 0, max: 0.5)).write(o0)\nrender(o0)', renderScale: 1, expected: 65 },
    ]
    for (const c of programCases) {
        const res = computeProgramOverlap(c.dsl, { renderScale: c.renderScale })
        assert.deepEqual(
            { canTile: res.canTile, overlap: res.overlap, blockers: res.blockers },
            { canTile: true, overlap: c.expected, blockers: [] },
            `${c.label}: expected overlap ${c.expected}, got ${JSON.stringify(res)}`
        )
    }

    // Negative spec range with abs: true maps normalized sub-range accurately
    assert.equal(
        evaluateSamplingRadius(
            { param: 'offset', abs: true },
            { offset: { type: 'Oscillator', min: 0, max: 0.5 } },
            { globals: { offset: { type: 'float', default: 0, min: -40, max: 20 } } }
        ),
        40
    )
    assert.equal(
        evaluateSamplingRadius(
            { param: 'offset', abs: true },
            { offset: { type: 'Oscillator', min: 0.75, max: 1 } },
            { globals: { offset: { type: 'float', default: 0, min: -40, max: 20 } } }
        ),
        20
    )

    // Discrete int global rounds scaled endpoints to match coerceDiscreteInt at runtime
    assert.equal(
        evaluateSamplingRadius(
            { param: 'taps', scale: 2 },
            { taps: { type: 'Oscillator', min: 0, max: 0.5 } },
            { globals: { taps: { type: 'int', default: 2, min: 1, max: 10 } } }
        ),
        12
    )

    // _ast-only automation descriptor and cyclic descriptor safety
    assert.equal(
        evaluateSamplingRadius(
            { param: 'radiusX' },
            { radiusX: { _ast: { type: 'Oscillator' }, min: 0.2, max: 0.6 } },
            { globals: { radiusX: { type: 'float', default: 5, min: 0, max: 50 } } }
        ),
        30
    )
    const cyclic = { type: 'Oscillator', min: 0 }
    cyclic.max = cyclic
    assert.equal(
        evaluateSamplingRadius(
            { param: 'radiusX' },
            { radiusX: cyclic },
            { globals: { radiusX: { type: 'float', default: 5, min: 0, max: 50 } } }
        ),
        50
    )

    // Numeric float/int spec without explicit min/max uses expander.js default range 0..100
    assert.equal(
        evaluateSamplingRadius(
            { param: 'weight' },
            { weight: { type: 'Oscillator', min: 0.2, max: 0.8 } },
            { globals: { weight: { type: 'float', default: 5 } } }
        ),
        80
    )

    // Choices-only int spec without explicit min/max stays unscaled and rounds (matching expander.js + coerceDiscreteInt)
    assert.equal(
        evaluateSamplingRadius(
            { param: 'size', add: 1 },
            { size: { type: 'Oscillator', min: 0, max: 0.8 } },
            { globals: { size: { type: 'int', default: 1, choices: { small: 1, large: 2 } } } }
        ),
        2
    )

    // Missing spec leaves normalized value unscaled (matching scaleAutomationValue)
    assert.equal(
        evaluateSamplingRadius(
            { param: 'weight', scale: 10 },
            { weight: { type: 'Oscillator', min: 0.2, max: 0.8 } },
            { globals: {} }
        ),
        8
    )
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

test('computeClampedTileLayout rejects non-positive or non-finite dimensions and non-finite overlap', () => {
    // Check non-hanging invalid cases first so unpatched code fails fast instead of hanging.
    for (const [label, args] of [
        ['fullWidth=0', [0, 64, 32, 32, 0]],
        ['fullWidth=-64', [-64, 64, 32, 32, 0]],
        ['fullHeight=0', [64, 0, 32, 32, 0]],
        ['fullHeight=-64', [64, -64, 32, 32, 0]],
        ['fullWidth=NaN', [Number.NaN, 64, 32, 32, 0]],
        ['fullHeight=Infinity', [64, Number.POSITIVE_INFINITY, 32, 32, 0]],
        ['tileWidth=NaN', [64, 64, Number.NaN, 32, 0]],
        ['tileHeight=NaN', [64, 64, 32, Number.NaN, 0]],
        ['tileWidth=Infinity', [64, 64, Number.POSITIVE_INFINITY, 32, 0]],
        ['tileHeight=-Infinity', [64, 64, 32, Number.NEGATIVE_INFINITY, 0]],
        ['overlap=NaN', [64, 64, 32, 32, Number.NaN]],
        ['overlap=Infinity', [64, 64, 32, 32, Number.POSITIVE_INFINITY]],
        ['overlap=-Infinity', [64, 64, 32, 32, Number.NEGATIVE_INFINITY]],
        ['tileWidth=0', [64, 64, 0, 32, 0]],
        ['tileWidth=-16', [64, 64, -16, 32, 0]],
        ['tileHeight=0', [64, 64, 32, 0, 0]],
        ['tileHeight=-16', [64, 64, 32, -16, 0]],
    ]) {
        assert.throws(
            () => computeClampedTileLayout(...args),
            RangeError,
            `expected RangeError for ${label}`
        )
    }

    // Negative finite overlap clamps cleanly to 0 with finite non-negative coordinates.
    const negOverlap = computeClampedTileLayout(64, 64, 32, 32, -4)
    assert.equal(negOverlap.length, 4)
    for (const tile of negOverlap) {
        for (const [field, value] of Object.entries(tile)) {
            assert.ok(Number.isFinite(value) && value >= 0, `expected finite non-negative ${field}, got ${value}`)
        }
        assert.equal(tile.cropX, 0)
        assert.equal(tile.cropY, 0)
        assert.equal(tile.renderWidth, tile.regionWidth)
        assert.equal(tile.renderHeight, tile.regionHeight)
    }
})

test('tiling-spec viewport coverage and feedback inference handle storageTextures alongside outputs', () => {
    // Full-coverage viewport on storageTextures with empty outputs: {} must not be treated as partial write
    assert.deepEqual(
        validateTilingDeclaration({
            tiling: 'exact',
            textures: { texA: { width: 128, height: 128 } },
            passes: [
                {
                    name: 'c0',
                    program: 'p',
                    viewport: { x: 0, y: 0, width: 128, height: 128 },
                    outputs: {},
                    storageTextures: { out: 'texA' },
                },
            ],
        }),
        []
    )

    // Partial viewport covering outputs target but not storageTextures target must flag partial write
    const mixedPartial = validateTilingDeclaration({
        tiling: 'exact',
        textures: {
            texA: { width: 128, height: 128 },
            texB: { width: 256, height: 256 },
        },
        passes: [
            {
                name: 'c0',
                program: 'p',
                viewport: { x: 0, y: 0, width: 128, height: 128 },
                outputs: { color: 'texA' },
                storageTextures: { out: 'texB' },
            },
        ],
    })
    assert.ok(mixedPartial.length > 0 && mixedPartial.some(d => /texB/.test(d.message)), JSON.stringify(mixedPartial))

    // feedback_* written via storageTextures must trigger feedback restriction (even with outputs: {})
    const feedbackStorage = inferEffectTilingRestrictions({
        textures: { feedback_state: { width: 'screen', height: 'screen' } },
        passes: [
            {
                name: 'c0',
                program: 'p',
                outputs: {},
                storageTextures: { out: 'feedback_state' },
            },
        ],
    })
    assert.equal(feedbackStorage.requiresNone, true)
    assert.ok(feedbackStorage.reasons.some(r => /feedback_state/.test(r)), JSON.stringify(feedbackStorage.reasons))

    const feedbackDiags = validateTilingDeclaration({
        tiling: 'exact',
        textures: { feedback_state: { width: 'screen', height: 'screen' } },
        passes: [
            {
                name: 'c0',
                program: 'p',
                outputs: {},
                storageTextures: { out: 'feedback_state' },
            },
        ],
    })
    assert.ok(feedbackDiags.length > 0 && feedbackDiags.some(d => /feedback_state/.test(d.message)), JSON.stringify(feedbackDiags))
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

test('evaluateSamplingRadius and computeProgramOverlap handle null options, empty prod, cycles, finite overflow, and prototype keys', () => {
    // 1. Empty prod combinator evaluates to 0, matching empty max/sum
    assert.equal(evaluateSamplingRadius({ prod: [] }), 0)
    assert.equal(evaluateSamplingRadius({ max: [] }), 0)
    assert.equal(evaluateSamplingRadius({ sum: [] }), 0)

    // 2. Null or non-object options do not throw
    assert.equal(evaluateSamplingRadius(5, {}, null), 5)
    assert.equal(evaluateSamplingRadius({ px: 4, renderScale: true }, null, null), 4)
    const nullOptsOverlap = computeProgramOverlap({ plans: [], render: 'o0' }, null)
    assert.equal(nullOptsOverlap.canTile, false)
    assert.equal(nullOptsOverlap.overlap, null)

    // 3. Cyclic and deeply nested samplingRadius objects do not overflow the stack
    const cyclic = {}
    cyclic.max = [cyclic]
    assert.equal(evaluateSamplingRadius(cyclic), 0)

    const cyclicSum = {}
    cyclicSum.sum = [4, cyclicSum]
    assert.equal(evaluateSamplingRadius(cyclicSum), 4)

    // Shared non-cyclic DAG sub-spec still evaluates both branches accurately
    const shared = { px: 6 }
    assert.equal(evaluateSamplingRadius({ sum: [shared, shared] }), 12)

    let deep = { px: 3 }
    for (let i = 0; i < 64; i++) deep = { max: [deep] }
    assert.equal(evaluateSamplingRadius(deep), 0)

    // 4. prod with zero and huge finite factors does not produce NaN
    assert.equal(evaluateSamplingRadius({ prod: [1e308, 10, 0] }), 0)

    // 5. Non-finite step radius or accumulated overlap overflow fails closed in computeProgramOverlap
    const stepOverflow = computeProgramOverlap(
        { plans: [{ chain: [{ op: 'blur', temp: 0, args: { r: 10 } }], final: 0, write: 'o0' }], render: 'o0' },
        {
            getEffect: () => ({
                tiling: 'overlap',
                samplingRadius: { param: 'r', scale: 1e308 },
                globals: { r: { type: 'float', default: 1 } }
            })
        }
    )
    assert.equal(stepOverflow.canTile, false)
    assert.equal(stepOverflow.overlap, null)
    assert.ok(stepOverflow.blockers.length > 0 && /non-finite|overflow/i.test(stepOverflow.blockers[0].reason))
    assert.ok(!Object.values(stepOverflow.stepRadii).some(v => !Number.isFinite(v)))

    const pxOverflow = computeProgramOverlap(
        { plans: [{ chain: [{ op: 'blur', temp: 0, args: {} }], final: 0, write: 'o0' }], render: 'o0' },
        {
            renderScale: 10,
            getEffect: () => ({
                tiling: 'overlap',
                samplingRadius: { px: 1e308, renderScale: true },
                globals: {}
            })
        }
    )
    assert.equal(pxOverflow.canTile, false)
    assert.equal(pxOverflow.overlap, null)
    assert.ok(pxOverflow.blockers.length > 0)

    const sumOverflow = computeProgramOverlap(
        { plans: [{ chain: [{ op: 'blur', temp: 0, args: {} }], final: 0, write: 'o0' }], render: 'o0' },
        {
            getEffect: () => ({
                tiling: 'overlap',
                samplingRadius: { sum: [1e308, 1e308] },
                globals: {}
            })
        }
    )
    assert.equal(sumOverflow.canTile, false)
    assert.equal(sumOverflow.overlap, null)
    assert.ok(sumOverflow.blockers.length > 0)

    const accumOverflow = computeProgramOverlap(
        {
            plans: [{
                chain: [
                    { op: 'big', temp: 0, args: {} },
                    { op: 'big', temp: 1, from: 0, args: {} },
                ],
                final: 1,
                write: 'o0'
            }],
            render: 'o0'
        },
        {
            getEffect: () => ({
                tiling: 'overlap',
                samplingRadius: { px: 1e308 },
                globals: {}
            })
        }
    )
    assert.equal(accumOverflow.canTile, false)
    assert.equal(accumOverflow.overlap, null)
    assert.ok(accumOverflow.blockers.length > 0 && /overflow|non-finite/i.test(accumOverflow.blockers[0].reason))

    // 6. Prototype keys in globals and spec.choices are ignored via Object.hasOwn
    const inheritedGlobals = Object.create({ leaked: { type: 'float', default: 99 } })
    assert.equal(
        evaluateSamplingRadius({ param: 'leaked' }, {}, { globals: inheritedGlobals }),
        0
    )
    assert.equal(
        evaluateSamplingRadius({ param: 'toString' }, {}, { globals: {} }),
        0
    )
    const inheritedChoices = Object.create({ leakedChoice: 77 })
    assert.equal(
        evaluateSamplingRadius(
            { param: 'mode' },
            { mode: 'leakedChoice' },
            { globals: { mode: { type: 'int', default: 5, choices: inheritedChoices } } }
        ),
        5
    )
})

test('tiling-spec viewportCoversOutputs isolates Object.prototype keys and dimSpecsEqual handles cyclic specs', () => {
    // Prototype output name on a screen-sized viewport must not resolve Object.prototype.toString
    const protoRes = inferEffectTilingRestrictions({
        textures: {},
        passes: [{
            program: 'p',
            inputs: {},
            outputs: { color: 'toString' },
            viewport: { x: 0, y: 0, width: 'screen', height: 'screen' }
        }]
    })
    assert.deepEqual(protoRes, { requiresNone: false, reasons: [] })

    // Cyclic equal dimension specs must terminate without stack overflow and cover outputs
    const a = {}
    a.k = a
    const b = {}
    b.k = b
    const cycEqualRes = inferEffectTilingRestrictions({
        textures: { t: { width: a, height: 'screen' } },
        passes: [{
            program: 'p',
            inputs: {},
            outputs: { color: 't' },
            viewport: { x: 0, y: 0, width: b, height: 'screen' }
        }]
    })
    assert.deepEqual(cycEqualRes, { requiresNone: false, reasons: [] })

    // Cyclic unequal dimension specs must terminate without stack overflow and report uncovered output
    const c = { x: 1 }
    c.k = c
    const d = { x: 2 }
    d.k = d
    const cycDiffRes = inferEffectTilingRestrictions({
        textures: { t: { width: c, height: 'screen' } },
        passes: [{
            program: 'p',
            inputs: {},
            outputs: { color: 't' },
            viewport: { x: 0, y: 0, width: d, height: 'screen' }
        }]
    })
    assert.equal(cycDiffRes.requiresNone, true)
})

test('tiling helpers handle Symbol and null-prototype invalid arguments without coercion TypeError (GAP-345)', () => {
    const toxicObj = Object.create(null)
    Object.defineProperty(toxicObj, Symbol.toStringTag, {
        get() { throw new Error('tag boom') }
    })

    // 1. evaluateSamplingRadius ignores non-string param names (including Object.create(null) and Symbol)
    for (const badParam of [Object.create(null), Symbol('p'), toxicObj, 123, null]) {
        assert.equal(evaluateSamplingRadius({ param: badParam }, {}, { globals: {} }), 0)
    }

    // 2. computeProgramOverlap ignores non-string feedback surface names and formats invalid Symbol/null-proto tiling mode or op safely
    for (const badName of [Symbol('f'), Object.create(null), toxicObj]) {
        const fbRes = computeProgramOverlap({
            plans: [{
                chain: [{
                    temp: 0,
                    builtin: true,
                    op: '_write',
                    args: { tex: { kind: 'feedback', name: badName } }
                }]
            }]
        })
        assert.equal(fbRes.canTile, true)

        const modeRes = computeProgramOverlap(
            { plans: [{ chain: [{ temp: 0, op: badName, args: {} }], final: 0, write: 'o0' }], render: 'o0' },
            { getEffect: () => ({ tiling: badName }) }
        )
        assert.equal(modeRes.canTile, false)
        assert.ok(modeRes.blockers.some(b => /invalid tiling mode/.test(b.reason)))

        const unknownRes = computeProgramOverlap(
            { plans: [{ chain: [{ temp: 0, op: badName, args: {} }], final: 0, write: 'o0' }], render: 'o0' },
            { getEffect: () => null }
        )
        assert.equal(unknownRes.canTile, false)
        assert.ok(unknownRes.blockers.some(b => /unknown effect/.test(b.reason)))
    }

    // 3. computeClampedTileLayout throws RangeError (never coercion TypeError) for Symbol, null-prototype, or toxic arguments
    for (const badVal of [Symbol('w'), Object.create(null), toxicObj]) {
        assert.throws(() => computeClampedTileLayout(badVal, 64, 32, 32), RangeError)
        assert.throws(() => computeClampedTileLayout(64, badVal, 32, 32), RangeError)
        assert.throws(() => computeClampedTileLayout(64, 64, badVal, 32), RangeError)
        assert.throws(() => computeClampedTileLayout(64, 64, 32, badVal), RangeError)
        assert.throws(() => computeClampedTileLayout(64, 64, 32, 32, badVal), RangeError)
    }
})

test('computeClampedTileLayout rejects fractional and unsafe-integer dimensions (GAP-300)', () => {
    for (const [label, args] of [
        ['fractional tileWidth=0.5', [2, 2, 0.5, 2, 0]],
        ['fractional tileHeight=0.5', [2, 2, 2, 0.5, 0]],
        ['fractional fullWidth=2.5', [2.5, 2, 2, 2, 0]],
        ['fractional fullHeight=2.5', [2, 2.5, 2, 2, 0]],
        ['tiny fractional tileWidth=1e-20', [2, 2, 1e-20, 2, 0]],
        ['tiny fractional tileHeight=1e-20', [2, 2, 2, 1e-20, 0]],
        ['unsafe integer fullWidth=1e20', [1e20, 64, 64, 64, 0]],
        ['unsafe integer tileWidth=1e20', [64, 64, 1e20, 64, 0]],
    ]) {
        assert.throws(
            () => computeClampedTileLayout(...args),
            RangeError,
            `expected RangeError for ${label}`
        )
    }

    // Valid integer inputs still emit exact integer coordinates
    const tiles = computeClampedTileLayout(100, 75, 64, 64, 8)
    assert.equal(tiles.length, 4)
    for (const tile of tiles) {
        for (const [field, value] of Object.entries(tile)) {
            assert.ok(Number.isSafeInteger(value) && value >= 0, `expected non-negative safe integer ${field}, got ${value}`)
        }
    }
})

test('tiling-spec defaults omitted 2D texture dims to screen, keeps 2D persistent under textures3d collision, and tiling.js tracks mesh0..mesh7 refs (GAP-359)', () => {
    // 1. Omitted width/height on a 2D texture defaults to 'screen', so a full-screen viewport covers it
    const omittedDims = inferEffectTilingRestrictions({
        textures: { buf: { format: 'rgba16f' } },
        passes: [
            { program: 'a', viewport: { width: 'screen', height: 'screen' }, outputs: { color: 'buf' } },
            { program: 'b', inputs: { src: 'buf' }, outputs: { color: 'outputTex' } },
        ],
    })
    assert.deepEqual(omittedDims, { requiresNone: false, reasons: [] })

    // Explicit non-screen viewport still flags partial write on a screen-default texture
    const partialOnDefault = inferEffectTilingRestrictions({
        textures: { buf: { format: 'rgba16f' } },
        passes: [
            { program: 'a', viewport: { width: 64, height: 64 }, outputs: { color: 'buf' } },
            { program: 'b', inputs: { src: 'buf' }, outputs: { color: 'outputTex' } },
        ],
    })
    assert.equal(partialOnDefault.requiresNone, true)
    assert.ok(partialOnDefault.reasons.some(r => /buf/.test(r)), JSON.stringify(partialOnDefault.reasons))

    // 2. A textures3d entry sharing a key must not shadow a 2D textures entry declaring persistent: true
    const persistentShadowed = inferEffectTilingRestrictions({
        textures: { shared: { format: 'rgba16f', persistent: true } },
        textures3d: { shared: { width: 16, height: 16, depth: 16 } },
        passes: [{ program: 'a', outputs: { color: 'outputTex' } }],
    })
    assert.equal(persistentShadowed.requiresNone, true)
    assert.ok(
        persistentShadowed.reasons.some(r => /persistent texture 'shared'/.test(r)),
        JSON.stringify(persistentShadowed.reasons)
    )

    // 3. computeProgramOverlap tracks { kind: 'mesh', name: 'mesh0' } surface refs for overlap, blockers, and unwritten reads
    const meshEffects = {
        'user.meshProd': {
            tiling: 'overlap',
            samplingRadius: { px: 12 },
            passes: [{ program: 'a', outputs: { color: 'outputTex' } }],
        },
        'user.meshBlocked': {
            tiling: 'none',
            tilingReason: 'full-frame mesh op',
            passes: [{ program: 'a', outputs: { color: 'outputTex' } }],
        },
        'user.meshCons': {
            tiling: 'exact',
            passes: [{ program: 'a', outputs: { color: 'outputTex' } }],
        },
    }
    const meshOverlap = computeProgramOverlap(
        {
            plans: [
                {
                    chain: [
                        { op: 'user.meshProd', temp: 0, from: null, args: {} },
                        { op: '_write', temp: 1, from: 0, builtin: true, args: { tex: { kind: 'output', name: 'mesh0' } } },
                    ],
                    final: 1,
                    write: { kind: 'output', name: 'mesh0' },
                },
                {
                    chain: [
                        { op: '_read', temp: 2, from: null, builtin: true, args: { tex: { kind: 'mesh', name: 'mesh0' } } },
                        { op: 'user.meshCons', temp: 3, from: 2, args: {} },
                        { op: '_write', temp: 4, from: 3, builtin: true, args: { tex: { kind: 'output', name: 'o0' } } },
                    ],
                    final: 4,
                    write: { kind: 'output', name: 'o0' },
                },
            ],
            render: 'o0',
        },
        { getEffect: name => meshEffects[name] ?? null }
    )
    assert.equal(meshOverlap.canTile, true)
    assert.equal(meshOverlap.overlap, 12)
    assert.deepEqual(meshOverlap.blockers, [])

    const meshBlocked = computeProgramOverlap(
        {
            plans: [
                {
                    chain: [
                        { op: 'user.meshBlocked', temp: 0, from: null, args: {} },
                        { op: '_write', temp: 1, from: 0, builtin: true, args: { tex: { kind: 'output', name: 'mesh0' } } },
                    ],
                    final: 1,
                    write: { kind: 'output', name: 'mesh0' },
                },
                {
                    chain: [
                        { op: '_read', temp: 2, from: null, builtin: true, args: { tex: { kind: 'mesh', name: 'mesh0' } } },
                        { op: 'user.meshCons', temp: 3, from: 2, args: {} },
                        { op: '_write', temp: 4, from: 3, builtin: true, args: { tex: { kind: 'output', name: 'o0' } } },
                    ],
                    final: 4,
                    write: { kind: 'output', name: 'o0' },
                },
            ],
            render: 'o0',
        },
        { getEffect: name => meshEffects[name] ?? null }
    )
    assert.equal(meshBlocked.canTile, false)
    assert.equal(meshBlocked.overlap, null)
    assert.ok(meshBlocked.blockers.some(b => /full-frame mesh op/.test(b.reason)), JSON.stringify(meshBlocked.blockers))

    const meshUnread = computeProgramOverlap(
        {
            plans: [
                {
                    chain: [
                        { op: '_read', temp: 0, from: null, builtin: true, args: { tex: { kind: 'mesh', name: 'mesh0' } } },
                        { op: 'user.meshCons', temp: 1, from: 0, args: {} },
                        { op: '_write', temp: 2, from: 1, builtin: true, args: { tex: { kind: 'output', name: 'o0' } } },
                    ],
                    final: 2,
                    write: { kind: 'output', name: 'o0' },
                },
            ],
            render: 'o0',
        },
        { getEffect: name => meshEffects[name] ?? null }
    )
    assert.equal(meshUnread.canTile, false)
    assert.equal(meshUnread.overlap, null)
    assert.ok(
        meshUnread.blockers.some(b => /reads surface 'mesh0' before it is written/.test(b.reason)),
        JSON.stringify(meshUnread.blockers)
    )
})

test('inferEffectTilingRestrictions detects feedback_* inputs even when no pass writes them', () => {
    const def = {
        name: 'FeedbackReader',
        tiling: 'exact',
        passes: [{
            name: 'main',
            program: 'main',
            inputs: { inputTex: 'inputTex', prev: 'feedback_history' },
            outputs: { fragColor: 'outputTex' },
        }],
    }
    const inferred = inferEffectTilingRestrictions(def)
    assert.equal(inferred.requiresNone, true)
    assert.ok(inferred.reasons.some(r => /feedback_history/.test(r)), inferred.reasons.join(' | '))
    const diags = validateTilingDeclaration(def)
    assert.ok(diags.some(d => d.path === 'tiling' && /feedback_history/.test(d.message)), JSON.stringify(diags))
})

test('evaluateSamplingRadius ignores prototype-inherited descriptor and bound properties (GAP-752)', () => {
    const globals = {
        r: { type: 'float', min: 0, max: 10, default: 1 },
    }
    const spec = { param: 'r' }

    assert.equal(evaluateSamplingRadius(spec, { r: Object.create({ type: 'Oscillator', min: 5, max: 10 }) }, { globals }), 1)
    assert.equal(evaluateSamplingRadius(spec, { r: Object.create({ type: 'OscConfig' }) }, { globals }), 1)
    assert.equal(evaluateSamplingRadius(spec, { r: Object.create({ value: 42 }) }, { globals }), 1)
    assert.equal(evaluateSamplingRadius(spec, { r: Object.create({ min: 4, max: 9 }) }, { globals }), 1)
    assert.equal(evaluateSamplingRadius(spec, { r: Object.create({ _ast: { type: 'Oscillator', min: 0.5, max: 1 } }) }, { globals }), 1)

    const inheritedOscBounds = Object.assign(Object.create({ min: 5, max: 10 }), { type: 'Oscillator' })
    assert.equal(evaluateSamplingRadius(spec, { r: inheritedOscBounds }, { globals }), 10)

    // Own properties continue to resolve normally.
    assert.equal(evaluateSamplingRadius(spec, { r: { type: 'Oscillator', min: 0.5, max: 1 } }, { globals }), 10)
    assert.equal(evaluateSamplingRadius(spec, { r: { type: 'OscConfig' } }, { globals }), 10)
    assert.equal(evaluateSamplingRadius(spec, { r: { value: 4 } }, { globals }), 4)
    assert.equal(evaluateSamplingRadius(spec, { r: { min: 2, max: 6 } }, { globals }), 6)
})

test('computeProgramOverlap ignores prototype-inherited kind, name, and index on surface/temp args (GAP-764)', () => {
    const inhFeedback = Object.create({ kind: 'feedback', name: 'fb0' })
    const rInhFb = computeProgramOverlap({
        plans: [{ chain: [{ temp: 0, op: 'blur', args: { radius: 4 } }, { temp: 1, op: '_read', args: { tex: inhFeedback } }] }],
    })
    assert.equal(rInhFb.blockers.some(b => /feedback surface/.test(b.reason)), false)

    const rOwnFb = computeProgramOverlap({
        plans: [{ chain: [{ temp: 0, op: 'blur', args: { radius: 4 } }, { temp: 1, op: '_read', args: { tex: { kind: 'feedback', name: 'fb0' } } }] }],
    })
    assert.equal(rOwnFb.blockers.some(b => /reads previous-frame feedback surface 'fb0'/.test(b.reason)), true)

    const inhTemp = Object.create({ kind: 'temp', index: 0 })
    const rInhTemp = computeProgramOverlap({
        plans: [{ chain: [{ temp: 0, op: 'filter.blur', args: { radiusX: 5, radiusY: 3 } }, { temp: 1, from: null, op: 'filter.adjust', args: { tex: inhTemp } }], write: { kind: 'output', name: 'o0' } }],
        render: { kind: 'output', name: 'o0' },
    })
    const rOwnTemp = computeProgramOverlap({
        plans: [{ chain: [{ temp: 0, op: 'filter.blur', args: { radiusX: 5, radiusY: 3 } }, { temp: 1, from: null, op: 'filter.adjust', args: { tex: { kind: 'temp', index: 0 } } }], write: { kind: 'output', name: 'o0' } }],
        render: { kind: 'output', name: 'o0' },
    })
    assert.equal(rInhTemp.canTile, true)
    assert.equal(rInhTemp.overlap, 0)
    assert.equal(rOwnTemp.canTile, true)
    assert.equal(rOwnTemp.overlap, 5)
})

test('GAP-801: evaluateSamplingRadius and computeProgramOverlap require own option properties', () => {
    const inhEvalOpts = Object.create({ renderScale: 4, globals: { r: { default: 5 } } })
    assert.equal(evaluateSamplingRadius({ param: 'r' }, {}, inhEvalOpts), 0)
    assert.equal(evaluateSamplingRadius({ param: 'r', renderScale: true }, { r: 2 }, inhEvalOpts), 2)
    assert.equal(evaluateSamplingRadius({ param: 'r', renderScale: true }, { r: 2 }, { renderScale: 4, globals: { r: { default: 5 } } }), 8)
    assert.equal(evaluateSamplingRadius({ param: 'r', renderScale: true }, {}, Object.assign(Object.create({ renderScale: 4, globals: { r: { default: 5 } } }), { renderScale: undefined, globals: undefined })), 0)

    let inheritedGetterCalled = false
    const inhOverlapOpts = Object.create({
        renderScale: 4,
        getEffect: () => {
            inheritedGetterCalled = true
            return null
        },
    })
    computeProgramOverlap({ plans: [{ chain: [{ temp: 0, op: 'filter.blur', args: { radiusX: 2, radiusY: 2 } }] }] }, inhOverlapOpts)
    assert.equal(inheritedGetterCalled, false)
    let ownGetterCalled = false
    computeProgramOverlap({ plans: [{ chain: [{ temp: 0, op: 'filter.blur', args: { radiusX: 2, radiusY: 2 } }] }] }, {
        getEffect: () => {
            ownGetterCalled = true
            return null
        },
    })
    assert.equal(ownGetterCalled, true)
})
