#!/usr/bin/env node
/**
 * CPU-only unit tests for the coordinate reference images, 8-dihedral
 * orientation oracle, remap authored-mapping oracles, manifest-validated
 * exemptions, symbolic wrap overrides, full 210-effect catalog plan, and
 * ratchet integration.
 *
 *   node --test shaders/tests/test_w25_coordinates.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import {
    COORDINATE_EXEMPTIONS,
    COORDINATE_PARAM_EXEMPTIONS,
    DIHEDRAL_RECT,
    DIHEDRAL_SQUARE,
    MANIFEST_RELATIVE,
    ORIENTATION_FLOOR,
    ORIENTATION_MARGIN,
    REMAP_ORACLES,
    REPO_ROOT,
    buildCatalogCoordinatePlan,
    classifyOrientation,
    createMirrorMutationEffect,
    evaluateCoordinateFailures,
    generateAsymmetricCubeReference,
    generateAsymmetricReference,
    orientationScores,
    remapOrientationScores,
    transformImage,
    validateCoordinateExemptions,
    wrapOverrideForDefinition,
} from '../../scripts/lib/w25-coordinates.mjs'
import { readW25Waves } from '../../scripts/lib/w25-waves.mjs'

test('asymmetric reference image breaks all 8 dihedral symmetries on square frames and all 4 on non-square frames', () => {
    for (const size of [128, 256]) {
        const ref = generateAsymmetricReference(size)
        const scores = orientationScores(ref, ref)
        assert.deepEqual(Object.keys(scores), [...DIHEDRAL_SQUARE])
        assert.ok(scores.authored > 0.99, `size ${size}: authored self-score ${scores.authored}`)
        for (const name of DIHEDRAL_SQUARE) {
            if (name === 'authored') continue
            assert.ok(
                scores[name] < ORIENTATION_FLOOR,
                `size ${size}: ${name} score ${scores[name]} must stay below ${ORIENTATION_FLOOR}`,
            )
        }
        assert.equal(classifyOrientation(scores), 'upright')

        // Every non-identity dihedral mutation must be detected as FLIPPED.
        for (const name of DIHEDRAL_SQUARE) {
            if (name === 'authored') continue
            const mutated = transformImage(ref, name)
            const mutatedScores = orientationScores(mutated, ref)
            const verdict = classifyOrientation(mutatedScores)
            assert.ok(
                verdict.startsWith('FLIPPED:'),
                `size ${size}: mutated ${name} must be rejected (got ${verdict}, scores ${JSON.stringify(mutatedScores)})`,
            )
        }
    }

    for (const [w, h] of [[256, 128], [128, 256]]) {
        const ref = generateAsymmetricReference(w, h)
        const scores = orientationScores(ref, ref)
        assert.deepEqual(Object.keys(scores), [...DIHEDRAL_RECT])
        assert.equal(classifyOrientation(scores), 'upright')
        for (const name of ['mirrorX', 'flipY', 'rotate180']) {
            const mutated = transformImage(ref, name)
            assert.equal(classifyOrientation(orientationScores(mutated, ref)), `FLIPPED:${name}`)
        }
    }
})

test('asymmetric cube reference breaks all 8 dihedral symmetries with distinct quadrants', () => {
    const cube = generateAsymmetricCubeReference(64)
    const scores = orientationScores(cube, cube)
    assert.ok(scores.authored > 0.99)
    // Top-left magenta, top-right white, bottom-left red, bottom-right yellow
    const px = (x, y) => Array.from(cube.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 3))
    assert.deepEqual(px(16, 16), [255, 0, 255])
    assert.deepEqual(px(48, 16), [255, 255, 255])
    assert.deepEqual(px(16, 48), [255, 0, 0])
    assert.deepEqual(px(48, 48), [255, 255, 0])
    for (const name of DIHEDRAL_SQUARE) {
        if (name === 'authored') continue
        const mutated = transformImage(cube, name)
        const tl = Array.from(mutated.data.subarray((16 * 64 + 16) * 4, (16 * 64 + 16) * 4 + 3))
        const tr = Array.from(mutated.data.subarray((16 * 64 + 48) * 4, (16 * 64 + 48) * 4 + 3))
        const bl = Array.from(mutated.data.subarray((48 * 64 + 16) * 4, (48 * 64 + 16) * 4 + 3))
        const br = Array.from(mutated.data.subarray((48 * 64 + 48) * 4, (48 * 64 + 48) * 4 + 3))
        assert.notDeepEqual(
            [tl, tr, bl, br],
            [[255, 0, 255], [255, 255, 255], [255, 0, 0], [255, 255, 0]],
            `cube transform ${name} must change corner quadrant layout`,
        )
    }
})

test('CPU remap oracles distinguish upright inputs from every dihedral transform', () => {
    const ref = generateAsymmetricReference(128)
    for (const [id, remapFn] of Object.entries(REMAP_ORACLES)) {
        const expected = remapFn(ref)
        const scores = remapOrientationScores(expected, ref, remapFn)
        const bestOther = Math.max(...Object.entries(scores).filter(([k]) => k !== 'authored').map(([, v]) => v))
        assert.ok(scores.authored > 0.99, `${id}: authored remap score ${scores.authored}`)
        assert.ok(
            scores.authored - bestOther >= ORIENTATION_MARGIN,
            `${id}: authored (${scores.authored}) must separate from best other (${bestOther})`,
        )
        assert.equal(classifyOrientation(scores), 'upright', `${id}: ${JSON.stringify(scores)}`)

        // A flipped input fed through the remap must be rejected.
        for (const axis of DIHEDRAL_SQUARE.filter(name => name !== 'authored')) {
            const flippedOut = remapFn(transformImage(ref, axis))
            const flippedScores = remapOrientationScores(flippedOut, ref, remapFn)
            assert.equal(
                classifyOrientation(flippedScores),
                `FLIPPED:${axis}`,
                `${id} with ${axis} input must fail as FLIPPED:${axis} (got ${JSON.stringify(flippedScores)})`,
            )
        }
    }
})

test('coordinate exemptions match the exact approved list and fail closed on unknown IDs', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, MANIFEST_RELATIVE), 'utf8'))
    const validated = validateCoordinateExemptions(manifest)
    assert.deepEqual(validated, [
        'filter/flipMirror',
        'filter/lensFlare',
        'filter/tile',
        'mixer/split',
    ])
    assert.deepEqual(Object.keys(COORDINATE_PARAM_EXEMPTIONS), ['synth/media'])
    assert.equal(COORDINATE_PARAM_EXEMPTIONS['synth/media'].param, 'flip')
    assert.throws(
        () => validateCoordinateExemptions(manifest, { ...COORDINATE_EXEMPTIONS, 'filter/nonexistent': 'bad' }),
        /missing from manifest\.json/,
    )
    assert.throws(
        () => validateCoordinateExemptions(manifest, COORDINATE_EXEMPTIONS, { ...COORDINATE_PARAM_EXEMPTIONS, 'filter/nonexistent': { param: 'flip', reason: 'bad' } }),
        /missing from manifest\.json/,
    )
})

test('wrapOverrideForDefinition picks symbolic clamp or repeat and fails closed when neither exists', () => {
    assert.equal(wrapOverrideForDefinition({ globals: {} }), null)
    assert.equal(wrapOverrideForDefinition({ globals: { wrap: { choices: { repeat: 0, clamp: 1 } } } }), null)
    assert.equal(wrapOverrideForDefinition({ globals: { wrap: { choices: { mirror: 0, repeat: 1, clamp: 2 } } } }), 'clamp')
    assert.equal(wrapOverrideForDefinition({ globals: { wrap: { choices: { hide: 0, mirror: 1, repeat: 2, clamp: 3 } } } }), 'clamp')
    assert.equal(wrapOverrideForDefinition({ globals: { wrap: { choices: { mirror: 0, repeat: 1 } } } }), 'repeat')
    assert.throws(
        () => wrapOverrideForDefinition({ namespace: 'user', func: 'bad', globals: { wrap: { choices: { mirror: 0 } } } }),
        /neither clamp nor repeat/,
    )
})

test('catalog coordinate plan covers all live catalog effects and resolves all mirror-wrap overrides', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, MANIFEST_RELATIVE), 'utf8'))
    const plan = await buildCatalogCoordinatePlan(REPO_ROOT)
    assert.equal(plan.allIds.length, Object.keys(manifest).length)
    const covered = new Set(plan.cases.map(c => c.id))
    assert.deepEqual([...covered].sort(), [...plan.allIds].sort())
    assert.equal(Object.keys(plan.wrapOverrides).length, 23)
    const exemptCases = plan.cases.filter(c => c.kind === 'exempt-agree').map(c => c.id).sort()
    assert.deepEqual(exemptCases, [
        'filter/flipMirror',
        'filter/lensFlare',
        'filter/tile',
        'mixer/split',
    ])
    for (const name of ['endlessPrint', 'irisRelay', 'liquidSplice', 'prismSwarm', 'spectralAccordion', 'timeMosaic']) {
        const id = `vj/${name}`
        const mapped = plan.cases.find(c => c.id === id && c.kind === 'remap')
        assert.equal(mapped?.remapId, id, `${id} requires an independent source mapping`)
        assert.equal(typeof REMAP_ORACLES[id], 'function')
    }

    const effectsCase = plan.cases.find(c => c.id === 'classicNoisedeck/effects')
    assert.equal(effectsCase?.kind, 'image')
    assert.match(effectsCase?.dsl || '', /\.effects\(\)\.write\(o0\)/)
    const mediaCase = plan.cases.find(c => c.id === 'synth/media')
    assert.equal(mediaCase?.kind, 'image')
    assert.match(mediaCase?.dsl || '', /media\(imageSize: \[\d+, \d+\]\)\.write\(o0\)/)
    assert.equal(plan.wrapOverrides['filter/cellRefract'], 'repeat')
    for (const [id, choice] of Object.entries(plan.wrapOverrides)) {
        if (id === 'filter/cellRefract') continue
        assert.equal(choice, 'clamp', `${id} must override mirror wrap to clamp`)
    }
    // Mirror-mutation probes use flat Portable definition shape.
    for (const axis of ['x', 'y']) {
        const probe = createMirrorMutationEffect(axis)
        assert.equal(probe.namespace, 'user')
        assert.ok(typeof probe.shaders.main.glsl === 'string' && probe.shaders.main.glsl.includes('1.0 - uv.'))
        assert.ok(typeof probe.shaders.main.wgsl === 'string' && probe.shaders.main.wgsl.includes('1.0 - uv.'))
    }
})

test('ratchet evaluation fails on unexpected coordinate failures and accepts listed expectedFailures.coordinates', () => {
    const liveWave = readW25Waves(REPO_ROOT)
    assert.ok(liveWave, 'wave file must exist')
    const sampleWave = {
        ...liveWave,
        expectedFailures: {
            ...liveWave.expectedFailures,
            coordinates: ['render/meshRender'],
        },
    }
    assert.equal(evaluateCoordinateFailures(['render/meshRender'], REPO_ROOT, sampleWave).ok, true)
    const failed = evaluateCoordinateFailures(['render/meshRender', 'filter/blur'], REPO_ROOT, sampleWave)
    assert.equal(failed.ok, false)
    assert.deepEqual(failed.unexpected, ['filter/blur'])
    assert.deepEqual(failed.expected, ['render/meshRender'])
})
