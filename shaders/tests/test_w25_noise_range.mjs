#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
    REPO_ROOT,
    collectRequiredCatalogEffects,
    computeReferenceTolerance,
    decodeFloat16,
    decodeRawTextureValues,
    encodeFloat16,
    evaluateNoiseRangeGrid,
    measureChannelPercentiles,
    parseStepPlaceholderBindings,
    percentile,
    readNoiseRangeCases,
    renderNoiseCaseDsl,
    resolveActiveTolerances,
} from '../../scripts/lib/w25-noise-range.mjs'
import {
    BASELINE_RELATIVE,
    W25_WAVES_RELATIVE,
    readW25Waves,
    validateNoiseRangeTolerances,
    validateW25Ratchet,
} from '../../scripts/lib/w25-waves.mjs'
import { normalizePortableDefinition } from '../src/portable/definition.js'
import { buildProbePackage } from './test_w25_noise_range_render.mjs'

const MUTATION = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/mutations/noise-range-octave-scale.json'), 'utf8'),
)

function git(cwd, args) {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

test('raw float16/float32/rgba8 texture decoding preserves negative and >1 values and rejects non-finite samples', () => {
    // Float16 round-trip across negative, subnormal, zero, unit, and >1 values.
    const samples = [-2.5, -0.25, -0.000030517578125, 0, 0.5, 1.0, 3.75, 12.5]
    const f16Buf = new ArrayBuffer(samples.length * 2)
    const f16View = new DataView(f16Buf)
    for (let i = 0; i < samples.length; i++) {
        f16View.setUint16(i * 2, encodeFloat16(samples[i]), true)
    }
    const decoded16 = decodeRawTextureValues(new Uint8Array(f16Buf), 'rgba16float')
    assert.equal(decoded16.length, samples.length)
    for (let i = 0; i < samples.length; i++) {
        assert.ok(Math.abs(decoded16[i] - samples[i]) < 1e-3, `float16 mismatch at ${i}: ${decoded16[i]} vs ${samples[i]}`)
    }
    assert.equal(decodeFloat16(0x7c00), Infinity)
    assert.equal(decodeFloat16(0xfc00), -Infinity)
    assert.ok(Number.isNaN(decodeFloat16(0x7e00)))

    // Float32 preserves full precision including negatives and >1 values.
    const f32 = new Float32Array([-1.75, 0.125, 2.5, 1.0])
    const decoded32 = decodeRawTextureValues(new Uint8Array(f32.buffer), 'rgba32float')
    assert.deepEqual([...decoded32], [-1.75, 0.125, 2.5, 1.0])

    // RGBA8 normalizes to [0, 1].
    const decoded8 = decodeRawTextureValues(new Uint8Array([0, 255, 51, 255]), 'rgba8unorm')
    assert.equal(decoded8[0], 0)
    assert.equal(decoded8[1], 1)
    assert.ok(Math.abs(decoded8[2] - 0.2) < 1e-6)

    // Non-finite values (NaN / Inf) fail closed.
    const nanBuf = new Float32Array([0, Number.NaN, 0, 1])
    assert.throws(() => decodeRawTextureValues(new Uint8Array(nanBuf.buffer), 'rgba32f'), /Non-finite/)
    const inf16 = new ArrayBuffer(8)
    new DataView(inf16).setUint16(0, 0x7c00, true)
    assert.throws(() => decodeRawTextureValues(new Uint8Array(inf16), 'rgba16float'), /Non-finite/)
})

test('channel percentile measurement keeps negative and >1 values separate per channel', () => {
    assert.equal(percentile([10, 0, 5, 20, 15], 0.5), 10)
    // 201 pixels: R in [-1, 1], G in [0, 2], B constant 0.5.
    const count = 201
    const rgba = new Float64Array(count * 4)
    for (let i = 0; i < count; i++) {
        const t = i / (count - 1)
        rgba[i * 4 + 0] = -1 + 2 * t
        rgba[i * 4 + 1] = 2 * t
        rgba[i * 4 + 2] = 0.5
        rgba[i * 4 + 3] = 1.0
    }
    const m = measureChannelPercentiles(rgba, { channels: ['r', 'g', 'b'], low: 0.005, high: 0.995 })
    assert.ok(Math.abs(m.r.p005 - (-0.99)) < 1e-9, `r.p005=${m.r.p005}`)
    assert.ok(Math.abs(m.r.p995 - 0.99) < 1e-9, `r.p995=${m.r.p995}`)
    assert.ok(Math.abs(m.g.p005 - 0.01) < 1e-9, `g.p005=${m.g.p005}`)
    assert.ok(Math.abs(m.g.p995 - 1.99) < 1e-9, `g.p995=${m.g.p995}`)
    assert.equal(m.b.p005, 0.5)
    assert.equal(m.b.p995, 0.5)
})

test('noise-range cases cover exact scopeSets.noiseRange and synth3d/noise3d targets volumeCache', () => {
    const waves = readW25Waves(REPO_ROOT)
    const casesDoc = readNoiseRangeCases(REPO_ROOT)
    const caseIds = Object.keys(casesDoc.cases).sort()
    assert.deepEqual(caseIds, waves.scopeSets.noiseRange)
    assert.equal(casesDoc.cases['synth3d/noise3d'].measureTarget, 'volumeCache')
    assert.ok(Array.isArray(casesDoc.seeds) && casesDoc.seeds.length >= 3)
    assert.deepEqual(casesDoc.channels, ['r', 'g', 'b'])
    assert.deepEqual(casesDoc.percentiles, { low: 0.005, high: 0.995 })

        // Template rendering substitutes seed, octaves, and ridges cleanly,
        // and every case's first grid entry is the reference setting (1 octave, no ridges).
    for (const [id, spec] of Object.entries(casesDoc.cases)) {
        if (spec.dslTemplate.includes('{octaves}')) {
            assert.equal(spec.octaves[0], 1, `${id}: first octave entry must be reference 1`)
        }
        if (spec.dslTemplate.includes('{ridges}')) {
            assert.equal(spec.ridges[0], false, `${id}: first ridges entry must be reference false`)
        }
        const dsl = renderNoiseCaseDsl(spec, {
            seed: casesDoc.seeds[0],
            octaves: spec.octaves[0],
            ridges: spec.ridges[0],
        })
        assert.equal(/\{(?:seed|octaves|ridges)\}/.test(dsl), false, `unsubstituted placeholder in ${id}`)
    }
    // Render probe packages normalize cleanly with flat definition + shaders[program].
    for (const [func, scaled] of [['octaveScaleProbe', true], ['cleanRangeProbe', false]]) {
        const pkg = buildProbePackage({ func, scaled })
        const norm = normalizePortableDefinition(pkg, { loadedShaders: true })
        assert.deepEqual(norm.diagnostics, [], `${func}: ${JSON.stringify(norm.diagnostics)}`)
        assert.equal(norm.definition.func, func)
        assert.deepEqual(Object.keys(norm.definition.shaders), ['main'])
        assert.equal(typeof norm.definition.shaders.main.glsl, 'string')
        assert.equal(typeof norm.definition.shaders.main.wgsl, 'string')
    }
})

test('mutation fixture: octave-scaled distribution fails check while normalized distribution passes', () => {
    const { reference, tolerances } = computeReferenceTolerance(MUTATION.referenceSeeds, ['r', 'g', 'b'])
    assert.ok(tolerances.r.p005Spread > 0 && tolerances.r.p995Spread > 0)

    const cleanVerdict = evaluateNoiseRangeGrid({
        reference,
        tolerances,
        gridMeasurements: MUTATION.cleanGrid,
        channels: ['r', 'g', 'b'],
    })
    assert.equal(cleanVerdict.passed, true, JSON.stringify(cleanVerdict.violations))

    const mutatedVerdict = evaluateNoiseRangeGrid({
        reference,
        tolerances,
        gridMeasurements: MUTATION.mutatedOctaveScaleGrid,
        channels: ['r', 'g', 'b'],
    })
    assert.equal(mutatedVerdict.passed, false)
    assert.ok(
        mutatedVerdict.violations.some((v) => v.setting.octaves === 4 && v.metric === 'p995'),
        `expected octave-4 p995 violation, got: ${JSON.stringify(mutatedVerdict.violations)}`,
    )
})

test('noiseRangeTolerances ratchet fails when any recorded tolerance widens and passes when tightened or equal', async () => {
    const tf = MUTATION.toleranceGrowthFixture
    const baseTol = tf.boundary
    const widenedTol = tf.widened
    const tightenedTol = tf.tightened
    const errRe = new RegExp(tf.expectedErrorMatch)

    assert.deepEqual(validateNoiseRangeTolerances(baseTol, baseTol, 'boundary'), [])
    assert.deepEqual(validateNoiseRangeTolerances(tightenedTol, baseTol, 'boundary'), [])
    const directProblems = validateNoiseRangeTolerances(widenedTol, baseTol, 'boundary')
    assert.ok(
        directProblems.some((p) => errRe.test(p)),
        `expected tolerance growth failure, got: ${directProblems.join('; ')}`,
    )

    // Full git-backed ratchet test in a temp repo.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-noise-tol-ratchet-'))
    try {
        git(dir, ['init', '-b', '2.x'])
        git(dir, ['config', 'user.name', 'Test Author'])
        git(dir, ['config', 'user.email', 'test@example.com'])
        const baseWave = {
            schemaVersion: 1,
            through: null,
            waves: { A: ['synth/noise'], B: [], C: [], D: [], E: [] },
            awaiting: [],
            expectedFailures: { noiseRange: [] },
            noiseRangeTolerances: baseTol,
        }
        writeJson(path.join(dir, W25_WAVES_RELATIVE), baseWave)
        writeJson(path.join(dir, BASELINE_RELATIVE), { explainedDifferences: [] })
        git(dir, ['add', '.'])
        git(dir, ['commit', '-m', 'Initial W25 boundary with noiseRangeTolerances'])

        // Tightening tolerances passes.
        writeJson(path.join(dir, W25_WAVES_RELATIVE), { ...baseWave, noiseRangeTolerances: tightenedTol })
        const tightProblems = await validateW25Ratchet(dir, { skipScopeCheck: true })
        assert.deepEqual(tightProblems, [])

        // Widening any tolerance fails.
        writeJson(path.join(dir, W25_WAVES_RELATIVE), { ...baseWave, noiseRangeTolerances: widenedTol })
        const wideProblems = await validateW25Ratchet(dir, { skipScopeCheck: true })
        assert.ok(
            wideProblems.some((p) => errRe.test(p)),
            `expected git-backed tolerance growth failure, got: ${wideProblems.join('; ')}`,
        )

        // Deleting a recorded tolerance fails.
        const deletedWave = { ...baseWave }
        delete deletedWave.noiseRangeTolerances
        writeJson(path.join(dir, W25_WAVES_RELATIVE), deletedWave)
        const delProblems = await validateW25Ratchet(dir, { skipScopeCheck: true })
        assert.ok(
            delProblems.some((p) => p.includes('noiseRangeTolerances.synth/noise was removed')),
            `expected tolerance deletion failure, got: ${delProblems.join('; ')}`,
        )

        // Recording tolerances AFTER a boundary without them, then widening in a later commit, fails.
        const dirAfter = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-noise-tol-after-'))
        try {
            git(dirAfter, ['init', '-b', '2.x'])
            git(dirAfter, ['config', 'user.name', 'Test Author'])
            git(dirAfter, ['config', 'user.email', 'test@example.com'])
            const noTolWave = { ...baseWave }
            delete noTolWave.noiseRangeTolerances
            writeJson(path.join(dirAfter, W25_WAVES_RELATIVE), noTolWave)
            writeJson(path.join(dirAfter, BASELINE_RELATIVE), { explainedDifferences: [] })
            git(dirAfter, ['add', '.'])
            git(dirAfter, ['commit', '-m', 'Boundary without noiseRangeTolerances'])

            // First recording commit passes.
            writeJson(path.join(dirAfter, W25_WAVES_RELATIVE), { ...noTolWave, noiseRangeTolerances: baseTol })
            git(dirAfter, ['commit', '-am', 'Record noiseRangeTolerances'])
            assert.deepEqual(await validateW25Ratchet(dirAfter, { skipScopeCheck: true }), [])

            // Widening in a subsequent commit fails.
            writeJson(path.join(dirAfter, W25_WAVES_RELATIVE), { ...noTolWave, noiseRangeTolerances: widenedTol })
            git(dirAfter, ['commit', '-am', 'Widen recorded tolerance'])
            const afterWide = await validateW25Ratchet(dirAfter, { skipScopeCheck: true })
            assert.ok(
                afterWide.some((p) => errRe.test(p)),
                `expected post-boundary tolerance growth failure, got: ${afterWide.join('; ')}`,
            )
        } finally {
            fs.rmSync(dirAfter, { recursive: true, force: true })
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('missing recorded tolerance fails closed when table exists and git failure fails closed', async () => {
    const measured = { r: { p005Spread: 0.01, p995Spread: 0.01 } }
    const missingAllowed = resolveActiveTolerances('synth/noise', 'webgl2', {
        recordedTolerances: null,
        measuredTolerances: measured,
        requireRecordedTolerance: false,
    })
    assert.equal(missingAllowed.ok, true)
    assert.deepEqual(missingAllowed.tolerances, measured)

    const missingRequired = resolveActiveTolerances('synth/newEffect', 'webgl2', {
        recordedTolerances: null,
        measuredTolerances: measured,
        requireRecordedTolerance: true,
    })
    assert.equal(missingRequired.ok, false)
    assert.equal(missingRequired.violation.kind, 'missing-tolerance')
    assert.match(missingRequired.violation.message, /missing recorded noiseRangeTolerances for synth\/newEffect \(webgl2\)/)

    const doc = readNoiseRangeCases(REPO_ROOT)
    for (const [id, spec] of Object.entries(doc.cases)) {
        const bindings = parseStepPlaceholderBindings(spec.dslTemplate)
        assert.ok(Array.isArray(bindings) && bindings.length >= 2, `${id}: expected placeholder bindings`)
    }
    const reverbBindings = parseStepPlaceholderBindings(doc.cases['filter/reverb'].dslTemplate)
    assert.deepEqual(reverbBindings, [
        { stepKey: 'step_0', paramName: 'seed', placeholder: 'seed' },
        { stepKey: 'step_1', paramName: 'iterations', placeholder: 'octaves' },
        { stepKey: 'step_1', paramName: 'ridges', placeholder: 'ridges' },
    ])
    const requiredEffects = collectRequiredCatalogEffects(Object.keys(doc.cases), doc)
    assert.ok(requiredEffects.includes('synth/noise'))
    assert.ok(requiredEffects.includes('render/render3d'))
    assert.ok(requiredEffects.includes('synth3d/noise3d'))

    const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-noise-tol-gitfail-'))
    try {
        git(brokenDir, ['init', '-b', '2.x'])
        git(brokenDir, ['config', 'user.name', 'Test Author'])
        git(brokenDir, ['config', 'user.email', 'test@example.com'])
        const baseWave = {
            schemaVersion: 1,
            through: null,
            waves: { A: ['synth/noise'], B: [], C: [], D: [], E: [] },
            awaiting: [],
            expectedFailures: { noiseRange: [] },
            noiseRangeTolerances: MUTATION.toleranceGrowthFixture.boundary,
        }
        writeJson(path.join(brokenDir, W25_WAVES_RELATIVE), baseWave)
        writeJson(path.join(brokenDir, BASELINE_RELATIVE), { explainedDifferences: [] })
        git(brokenDir, ['add', '.'])
        git(brokenDir, ['commit', '-m', 'Initial commit'])
        const headSha = git(brokenDir, ['rev-parse', 'HEAD'])
        const objPath = path.join(brokenDir, '.git/objects', headSha.slice(0, 2), headSha.slice(2))
        fs.chmodSync(objPath, 0o644)
        fs.writeFileSync(objPath, 'corrupt')
        const problems = await validateW25Ratchet(brokenDir, { skipScopeCheck: true })
        assert.ok(
            problems.some((p) => /git rev-list exited/.test(p)),
            `expected fail-closed git rev-list error, got: ${problems.join('; ')}`,
        )
    } finally {
        fs.rmSync(brokenDir, { recursive: true, force: true })
    }
})
