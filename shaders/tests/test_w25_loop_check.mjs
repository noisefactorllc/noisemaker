#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { readPortableCatalog, readShaderFiles } from '../../scripts/lib/portable-catalog.mjs'
import { timelineTimes, validateParityCase } from '../../scripts/lib/shader-parity-attestation.mjs'
import {
    REPO_ROOT,
    checkEffectLoop,
    measureExactLoopSeam,
    measureLoopMotion,
    measureNoiseLoopSeam,
    measurePlaybackWrap,
    quantizedLoopRates,
    scanPlaybackTerms,
    validateTimeEvenReview,
    scanCatalogLoopTerms,
    scanEffectLoopTerms,
    scanShaderLoopTerms,
} from '../../scripts/lib/w25-loop-check.mjs'
import {
    evaluateCheckResults,
    readW25Waves,
    validateW25Ratchet,
} from '../../scripts/lib/w25-waves.mjs'
import { buildPortableSchema } from '../scripts/generate-portable-schema.mjs'
import { effectiveLoopLevel, normalizePortableDefinition } from '../src/portable/definition.js'
import { DEFAULT_LOOP_LEVEL, LOOP_LEVELS, PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'
import { Effect } from '../src/runtime/effect.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'

const MUTATION = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/mutations/loop-non-periodic.json'), 'utf8'),
)

const pixel = v => ({ width: 1, height: 1, data: [Math.round(v), 0, 0, 255] })
const motion = (wave, options) => measureLoopMotion(pixel(wave(0)), async t => pixel(wave(t)), options)

test('playback compares consecutive steps through the wrap and in the interior', async () => {
    const steps = []
    const regular = await measurePlaybackWrap(600, async (phase, start) => {
        steps.push([phase, start])
        return pixel(120 + 80 * Math.sin(2 * Math.PI * phase))
    })
    assert.equal(regular.passed, true)
    assert.deepEqual(steps.slice(-3), [[599 / 600, false], [0, false], [1 / 600, false]])
    assert.ok(steps[0][1])
    assert.ok(steps[0][0] > 0 && steps[0][0] < 0.5)
    assert.equal(steps[1][0], steps[0][0] + 1 / 600)
    for (const wave of [t => t === 0 ? 0 : 120, t => 200 * (t % 1)]) {
        const jump = await measurePlaybackWrap(600, async t => pixel(wave(t)))
        assert.equal(jump.passed, false)
        assert.ok(jump.incoming.pixelsAbove2 > 0)
    }
})

test('playback finds the seed cadence in both particle shader languages', () => {
    for (const [id, rate] of [['points/life', 7], ['points/flock', 10]]) {
        const { agent } = readShaderFiles(path.join(REPO_ROOT, 'shaders/effects', id))
        for (const language of ['glsl', 'wgsl']) {
            const rates = quantizedLoopRates({ agent: { [language]: agent[language] } })
            assert.ok(rates.includes(rate), `${id} ${language} lost its seed-boundary comparison`)
        }
    }
})

test('playback compares a wrapped stepped seed with every interior seed change', async () => {
    for (const [rate, frame] of [[7, 85], [10, 59]]) {
        const source = `uint n = uint(fract(time) * 1000.0); let seed = u32(fract(u.time) * ${rate}.0);`
        const rates = quantizedLoopRates({ main: { wgsl: source, glsl: '// uint(fract(time) * 2.0)' } })
        assert.deepEqual(rates, [rate, 1000])
        const wrap = await measurePlaybackWrap(600, async phase => pixel(Math.floor(phase * rate) % 2 ? 240 : Math.floor(phase * rate) * 10), 0, rates)
        assert.equal(wrap.interiorSteps[0].frame, frame)
        assert.deepEqual(wrap.interiorSteps.map(step => step.frame), Array.from({ length: rate - 1 }, (_, k) => Math.ceil(600 * (k + 1) / rate) - 1))
        assert.equal(wrap.interiorSteps[0].pixelsAbove2, 1)
        assert.equal(wrap.incoming.pixelsAbove2, 1)
        assert.equal(wrap.passed, true)
        const ramp = await measurePlaybackWrap(600, async t => pixel(10 * Math.floor(t * rate)), 0, rates)
        assert.equal(ramp.passed, false)
        assert.ok(ramp.incoming.meanAbsoluteDifference > ramp.maxInterior)
        const peak = await measurePlaybackWrap(600, async t => pixel([0, 5, 70, 40][Math.min(3, Math.floor(t * rate))]), 0, rates)
        assert.equal(peak.passed, true)
        assert.ok(peak.incoming.meanAbsoluteDifference > peak.interiorSteps[0].meanAbsoluteDifference)
    }
})

test('stepped wraps use the raw interior maximum without a pixel tolerance or margin', async () => {
    const oneByte = async t => pixel(t === 0 ? 1 : 0)
    const continuous = await measurePlaybackWrap(600, oneByte)
    assert.equal(continuous.passed, true)
    for (const rate of [7, 10]) {
        const seam = await measurePlaybackWrap(600, oneByte, 0, [rate])
        assert.equal(seam.incoming.pixelsAbove2, 0)
        assert.equal(seam.incoming.meanAbsoluteDifference, 0.25)
        assert.equal(seam.maxInterior, 0)
        assert.equal(seam.passed, false)

        for (const last of [12, 13]) {
            const sample = async t => pixel([0, 12, last][Math.min(2, Math.floor(t * rate))])
            const step = await measurePlaybackWrap(600, sample, 0, [rate])
            assert.equal(step.maxInterior, 12 / 4)
            assert.equal(step.incoming.meanAbsoluteDifference, last / 4)
            assert.equal(step.passed, last === 12)
        }
    }
})

test('playback source checks catch a masked seam, an aliased zero branch and a wrapped linear noise coordinate', () => {
    const envelope = 'let fade : f32 = sin(t * (TAU * 0.5)); let k = fade * fade; return base + (next - base) * k;'
    assert.deepEqual(scanPlaybackTerms(envelope), ['seam-envelope'])
    assert.deepEqual(scanPlaybackTerms(envelope.replace('base + (next - base) * k', 'mix(base, next, k)')), ['seam-envelope'])
    assert.deepEqual(scanPlaybackTerms('float p = fract(time); if (speed == 0.0 || p == 0.0) return base;'), ['frame-zero-branch'])
    assert.deepEqual(scanPlaybackTerms('float v = noise2D(pos + fract(u.time) * 0.5);'), ['wrapped-linear-noise'])
    assert.deepEqual(scanPlaybackTerms('// ' + envelope + '\nif (speed == 0.0) return base;'), [])
    assert.deepEqual(scanPlaybackTerms('let v = noise2D(pos + vec2f(cos(TAU * fract(u.time)), sin(TAU * fract(u.time))));'), [])
})

test('loop motion distinguishes a forward loop from a retraced path with identical endpoints', async () => {
    const forward = await motion(t => 120 + 80 * Math.sin(2 * Math.PI * t))
    assert.equal(forward.passed, true)
    assert.equal(forward.kind, 'moving')
    for (const wave of [t => 240 * Math.min(t, 1 - t), t => 200 * Math.sin(Math.PI * t)]) {
        const reverse = await motion(wave)
        assert.equal(reverse.passed, false)
        assert.equal(reverse.kind, 'time-even')
        assert.ok(reverse.pairs.length > 1)
        for (const pair of reverse.pairs) {
            assert.ok(pair.phase > 0 && pair.phase < 0.5)
            assert.equal(pair.phase + pair.mirror, 1)
            assert.equal(pair.pixelsAbove2, 0)
            assert.ok(pair.movedPixels > 0)
        }
    }
})

test('loop motion uses the seam tolerance for both motion and mirror comparisons', async () => {
    assert.equal((await motion(t => t ? 2 : 0)).kind, 'stationary')
    assert.equal((await motion(() => 12, { zeroSpeed: true })).kind, 'zero-speed')
    const within = await motion(t => t === 0 ? 0 : t < 0.5 ? 10 : 12)
    assert.equal(within.passed, false)
    const above = await motion(t => t === 0 ? 0 : t < 0.5 ? 10 : 13)
    assert.equal(above.kind, 'moving')
    assert.equal(above.passed, true)
})

test('loop motion requires a source-backed review for a time-even oscillation', async () => {
    const wave = t => 120 + 80 * Math.cos(2 * Math.PI * t)
    const review = { reviewer: 'shader reviewer', glsl: 'cos(TAU * time)', wgsl: 'cos(TAU * u.time)' }
    const shaders = { main: { glsl: 'float x = cos(TAU * time);', wgsl: 'let x = cos(TAU * u.time);' } }
    assert.equal((await motion(wave)).passed, false)
    validateTimeEvenReview('user/probe', review, shaders)
    assert.equal((await motion(wave, { review })).passed, true)
    assert.throws(() => validateTimeEvenReview('user/probe', { ...review, reviewer: ' ' }, shaders), /reviewer/)
    assert.throws(() => validateTimeEvenReview('user/probe', review, {
        main: { ...shaders.main, wgsl: '// cos(TAU * u.time)\nlet x = sin(PI * u.time);' },
    }), /wgsl/)
})

function minimalV2(extra = {}) {
    return {
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        name: 'Loop Probe',
        namespace: 'user',
        func: 'loopProbe',
        globals: {},
        passes: {
            main: {
                program: 'main',
                inputs: { inputTex: 'inputTex' },
                outputs: { fragColor: 'outputTex' },
            },
        },
        ...extra,
    }
}

test('loopLevel is in Portable v2 schema, defaults to noise, and validates exact/noise only', async () => {
    assert.deepEqual(LOOP_LEVELS, ['noise', 'exact'])
    assert.equal(DEFAULT_LOOP_LEVEL, 'noise')

    const schema = buildPortableSchema()
    assert.deepEqual(schema.properties.loopLevel, { enum: ['noise', 'exact'] })

    // Omitted loopLevel defaults to noise.
    const omitted = normalizePortableDefinition(minimalV2())
    assert.deepEqual(omitted.diagnostics, [])
    assert.equal(omitted.definition.loopLevel, undefined)
    assert.equal(effectiveLoopLevel(omitted.definition), 'noise')
    assert.deepEqual(validateEffectDefinition(omitted.definition), [])

    // Explicit noise and exact validate cleanly.
    for (const level of ['noise', 'exact']) {
        const parsed = normalizePortableDefinition(minimalV2({ loopLevel: level }))
        assert.deepEqual(parsed.diagnostics, [], `loopLevel=${level}`)
        assert.equal(parsed.definition.loopLevel, level)
        assert.equal(effectiveLoopLevel(parsed.definition), level)
        assert.deepEqual(validateEffectDefinition(parsed.definition), [])
    }

    // Invalid loopLevel values are rejected by both normalizer and runtime validator.
    for (const bad of ['none', 'periodic', '', 1, true]) {
        const parsed = normalizePortableDefinition(minimalV2({ loopLevel: bad }))
        assert.ok(parsed.diagnostics.length > 0, `normalizer must reject loopLevel=${JSON.stringify(bad)}`)
        const runtimeErrors = validateEffectDefinition({ ...omitted.definition, loopLevel: bad })
        assert.ok(runtimeErrors.some((e) => /"loopLevel" must be one of: noise, exact/.test(e)))
    }

    // Effect constructor preserves loopLevel for plain-instance definitions.
    assert.equal(new Effect({ name: 'Exact', namespace: 'user', func: 'exact', loopLevel: 'exact' }).loopLevel, 'exact')
    assert.equal(new Effect({ name: 'Default', namespace: 'user', func: 'def' }).loopLevel, undefined)

    // Catalog exact declarations cover zero-seam stateless effects only (never stateful or expected-failing effects).
    const catalog = await readPortableCatalog({ effectsRoot: path.join(REPO_ROOT, 'shaders/effects') })
    const exactCatalog = catalog.filter((entry) => entry.definition.loopLevel === 'exact').map((entry) => entry.effectId)
    assert.ok(exactCatalog.length > 0, 'periodic zero-seam stateless catalog effects must declare loopLevel: exact')
    const waveFile = readW25Waves(REPO_ROOT)
    const expectedLooping = new Set(waveFile.expectedFailures.looping)
    const STATEFUL_IDS = new Set([
        'filter/convolutionFeedback', 'filter/feedback', 'filter/motionBlur', 'filter/temporalAberration',
        'filter3d/flow3d',
        'points/attractor', 'points/buddhabrot', 'points/dla', 'points/flock', 'points/flow',
        'points/heightGrid', 'points/hydraulic', 'points/lenia', 'points/life', 'points/physarum', 'points/physical',
        'render/loopBegin', 'render/loopEnd', 'render/pointsBillboardRender', 'render/pointsEmit', 'render/pointsRender',
        'synth/cellularAutomata', 'synth/mnca', 'synth/navierStokes', 'synth/reactionDiffusion', 'synth/roll',
        'synth3d/cellularAutomata3d', 'synth3d/reactionDiffusion3d',
    ])
    for (const id of exactCatalog) {
        assert.equal(STATEFUL_IDS.has(id), false, `${id} is stateful and must keep loopLevel noise`)
        assert.equal(expectedLooping.has(id), false, `${id} is in expectedFailures.looping and must keep loopLevel noise`)
    }
})

test('timed parity/render cases resolve named frame times and validate cleanly', () => {
    const timedCase = {
        schemaVersion: 1,
        effects: ['filter/example'],
        dsl: 'search filter\nnoise().example().write(o0)\nrender(o0)',
        surface: 'o0',
        resolution: [8, 8],
        settleMs: 0,
        epsilon: 0,
        requireColorVariation: true,
        timeline: { frames: [0, 30, 60], loopSeconds: 10 },
        control: 'search synth\nnoise().write(o0)\nrender(o0)',
    }
    assert.deepEqual(validateParityCase(timedCase, 'filter/example'), [])
    assert.deepEqual(timelineTimes(timedCase.timeline), [0, 0.05, 0.1])
})

test('loop check records expectedFailures.looping, validates ratchet compliance, and rejects non-periodic mutation', async () => {
    // points/physical uses a 1-periodic circular wander and has no linear-time findings.
    const physicalHits = scanEffectLoopTerms(REPO_ROOT, 'points/physical')
    assert.deepEqual(physicalHits, [])

    const scan = await scanCatalogLoopTerms(REPO_ROOT)
    assert.equal(scan.failingIds.includes('points/physical'), false)

    const waveFile = readW25Waves(REPO_ROOT)
    const expectedLooping = waveFile.expectedFailures.looping
    assert.ok(Array.isArray(expectedLooping), 'expectedFailures.looping must be an array')
    assert.equal(expectedLooping.includes('points/physical'), false, 'expectedFailures.looping must not include points/physical')
    const loopingScope = new Set(waveFile.scopeSets.looping)
    for (const id of expectedLooping) {
        assert.ok(loopingScope.has(id), `expectedFailures.looping ID ${id} must be in scopeSets.looping`)
    }

    const problems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { looping: expectedLooping },
        skipGitCheck: true,
    })
    assert.deepEqual(problems, [])

    const cli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/check-w25-loops.mjs'), '--scan'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    })
    assert.equal(cli.status, 0, cli.stderr || cli.stdout)

    // Mutation fixture: non-periodic time term fails static scan and ratchet evaluation.
    const mutatedHits = scanShaderLoopTerms(MUTATION.mutatedGlsl, `${MUTATION.effectId}/glsl/mutated`)
    assert.ok(mutatedHits.some((hit) => hit.rule === MUTATION.expectedRule))
    const mutatedRatchet = evaluateCheckResults(waveFile, { looping: [...expectedLooping, MUTATION.effectId] })
    assert.ok(mutatedRatchet.some((p) => p.includes(`${MUTATION.effectId} failed and is not in expectedFailures.looping`)))

    // Clean TAU-periodic shader passes scan.
    const cleanHits = scanShaderLoopTerms(MUTATION.cleanGlsl, `${MUTATION.effectId}/glsl/clean`)
    assert.deepEqual(cleanHits, [])
})

test('filter/kaleido wraps every time read in fract() across GLSL and WGSL', () => {
    const glsl = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/effects/filter/kaleido/glsl/kaleido.glsl'),
        'utf8',
    )
    const wgsl = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/effects/filter/kaleido/wgsl/kaleido.wgsl'),
        'utf8',
    )
    const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const glslUses = stripComments(glsl)
        .split('\n')
        .filter((line) => /\btime\b/.test(line) && !/^\s*uniform\s+float\s+time\s*;/.test(line))
    assert.ok(glslUses.length >= 4, `expected >= 4 GLSL time reads, got ${glslUses.length}`)
    for (const line of glslUses) {
        assert.equal(line.replace(/fract\(\s*time\s*\)/g, '').match(/\btime\b/), null,
            `unwrapped GLSL time read: ${line.trim()}`)
    }

    const wgslUses = stripComments(wgsl)
        .split('\n')
        .filter((line) => /\bu\.time\b/.test(line))
    assert.ok(wgslUses.length >= 4, `expected >= 4 WGSL u.time reads, got ${wgslUses.length}`)
    for (const line of wgslUses) {
        assert.equal(line.replace(/fract\(\s*u\.time\s*\)/g, '').match(/\bu\.time\b/), null,
            `unwrapped WGSL u.time read: ${line.trim()}`)
    }
})

test('synth/noise wraps every time read in fract() across GLSL and WGSL', () => {
    const glsl = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/effects/synth/noise/glsl/noise.glsl'),
        'utf8',
    )
    const wgsl = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/effects/synth/noise/wgsl/noise.wgsl'),
        'utf8',
    )
    const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const glslUses = stripComments(glsl)
        .split('\n')
        .filter((line) => /\btime\b/.test(line) && !/^\s*uniform\s+float\s+time\s*;/.test(line))
    assert.ok(glslUses.length >= 2, `expected >= 2 GLSL time reads, got ${glslUses.length}`)
    for (const line of glslUses) {
        assert.equal(line.replace(/fract\(\s*time\s*\)/g, '').match(/\btime\b/), null,
            `unwrapped GLSL time read: ${line.trim()}`)
    }

    const wgslUses = stripComments(wgsl)
        .split('\n')
        .filter((line) => /\btime\b/.test(line)
            && !/^\s*var<private>\s+time\s*:\s*f32\s*;/.test(line)
            && !/^\s*time\s*=\s*uniforms\.data\[0\]\.z\s*;/.test(line))
    assert.ok(wgslUses.length >= 2, `expected >= 2 WGSL time reads, got ${wgslUses.length}`)
    for (const line of wgslUses) {
        assert.equal(line.replace(/fract\(\s*time\s*\)/g, '').match(/\btime\b/), null,
            `unwrapped WGSL time read: ${line.trim()}`)
    }
})

test('w25-loop-check guards file-backed effect dirs, directory-named JSON files, non-array rates, and overflowing noise seam dimensions', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-loop-types-'))
    try {
        const effectsDir = path.join(tmp, 'shaders', 'effects', 'synth')
        fs.mkdirSync(effectsDir, { recursive: true })
        fs.writeFileSync(path.join(effectsDir, 'asFile'), 'not a dir\n')
        assert.deepEqual(scanEffectLoopTerms(tmp, 'synth/asFile'), [])

        const fxDir = path.join(effectsDir, 'probe')
        fs.mkdirSync(path.join(fxDir, 'definition.json'), { recursive: true })
        fs.mkdirSync(path.join(tmp, 'shaders', 'tests', 'fixtures', 'portable', 'render-cases.json'), { recursive: true })
        fs.mkdirSync(path.join(tmp, 'shaders', 'tests', 'fixtures', 'w25', 'time-even.json'), { recursive: true })
        await assert.rejects(
            () => checkEffectLoop(tmp, 'synth/probe', { dsl: 'search synth\nsolid().write(o0)\nrender(o0)' }),
            /Missing or invalid time-even judgments file/,
        )
        await assert.rejects(
            () => checkEffectLoop(tmp, 'synth/probe'),
            /No DSL program available for synth\/probe/,
        )

        const sample = async () => pixel(128)
        await assert.rejects(() => measurePlaybackWrap(60, sample, 0, 'bad'), TypeError)
        await assert.rejects(() => measureExactLoopSeam('noise()', { rates: 'bad' }), TypeError)
        await assert.rejects(() => measureNoiseLoopSeam('noise()', { rates: 'bad' }), TypeError)
        await assert.rejects(() => measureNoiseLoopSeam('noise()', { width: 1e9, height: 1e9 }), /Invalid height/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
