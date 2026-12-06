#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { readPortableCatalog } from '../../scripts/lib/portable-catalog.mjs'
import { timelineTimes, validateParityCase } from '../../scripts/lib/shader-parity-attestation.mjs'
import {
    REPO_ROOT,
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
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'

const MUTATION = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/mutations/loop-non-periodic.json'), 'utf8'),
)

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

    // No catalog effect declares loopLevel: exact in F3.
    const catalog = await readPortableCatalog({ root: REPO_ROOT })
    const exactCatalog = catalog.filter((entry) => entry.definition.loopLevel === 'exact').map((entry) => entry.effectId)
    assert.deepEqual(exactCatalog, [])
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
    // points/physical's wander fbm(... + time * 0.5) is the known failure.
    const physicalHits = scanEffectLoopTerms(REPO_ROOT, 'points/physical')
    assert.ok(
        physicalHits.some((hit) => hit.rule === 'linear-time-in-noise-or-hash' && /fbm\(.*time \* 0\.5/.test(hit.snippet)),
        `expected points/physical fbm(... + time * 0.5) finding, got: ${JSON.stringify(physicalHits)}`,
    )

    const scan = await scanCatalogLoopTerms(REPO_ROOT)
    assert.ok(scan.failingIds.includes('points/physical'))

    const waveFile = readW25Waves(REPO_ROOT)
    const expectedLooping = waveFile.expectedFailures.looping
    assert.ok(Array.isArray(expectedLooping), 'expectedFailures.looping must be an array')
    assert.ok(expectedLooping.includes('points/physical'), 'expectedFailures.looping must include points/physical')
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
