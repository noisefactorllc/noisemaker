#!/usr/bin/env node
// CPU verification of the P3 shaders-pragma parity harness, case selection,
// floating-line release pinning, and epsilon-0 frame comparison.
import assert from 'node:assert/strict'
import test from 'node:test'

import {
    REPO_ROOT,
    compareExactRgbaFrames,
    injectShadersPragma,
    isUniformAllowed,
    loadP3Cases,
    parseUniformAllowedEntries,
    resolveLineRelease,
} from '../../scripts/lib/w25-p3.mjs'
import {
    CanvasRenderer,
    Effect,
    compile,
    extractShadersPragma,
    migrate,
    withLegacyEdition,
} from '../src/index.js'

test('loadP3Cases covers all original 1.x regression-corpus records without gamut, enforces 5 WebGL2-only custom-effect cases, and includes pinned + gamut cases', () => {
    const p3 = loadP3Cases(REPO_ROOT)

    assert.ok(p3.corpusCases.length >= 600, `expected >= 600 corpus cases, got ${p3.corpusCases.length}`)
    const groups = new Set(p3.corpusCases.map((c) => c.group))
    assert.deepEqual([...groups].sort(), ['basics', 'classic', 'curated', 'parity'])

    // Exact 5 GLSL-only custom-effect programs run on WebGL2 only.
    const webglOnly = p3.corpusCases.filter((c) => c.webgl2Only).map((c) => c.id).sort()
    assert.deepEqual(webglOnly, [
        'curated/7invow',
        'curated/b5obsa',
        'curated/d-mpwa',
        'curated/fui1ya',
        'curated/n2fcpa',
    ])

    // Every corpus case uses its pre-migration 1.x text, has no gamut directive,
    // injects `shaders 1` cleanly, and is left unchanged by `migrate()`.
    for (const c of p3.corpusCases) {
        assert.doesNotMatch(c.originalDsl, /^\s*migration\s+\d/m, `${c.id} must use original 1.x DSL`)
        assert.doesNotMatch(c.originalDsl, /^\s*gamut\b/m, `${c.id} must not declare gamut in P3`)
        assert.equal(extractShadersPragma(c.pragmaDsl), '1', c.id)
        assert.equal(migrate(c.pragmaDsl).changed, false, `${c.id} must not be migrated`)
    }

    // Explicit `shaders 1.0` and `shaders 1.0.353` cases are present and valid.
    const pinnedVersions = p3.pinnedCases.map((c) => c.pragmaVersion).sort()
    assert.deepEqual(pinnedVersions, ['1.0', '1.0.353'])
    for (const c of p3.pinnedCases) {
        assert.equal(extractShadersPragma(c.pragmaDsl), c.pragmaVersion, c.id)
        assert.equal(migrate(c.pragmaDsl).changed, false, c.id)
        assert.deepEqual(c.backends, ['webgl2', 'webgpu'], c.id)
    }

    // Explicit `shaders 1` + `gamut p3` present-step case is present.
    assert.equal(extractShadersPragma(p3.gamutCase.dslWithGamut), '1')
    assert.match(p3.gamutCase.dslWithGamut, /^\s*gamut\s+p3\b/m)
    assert.equal(extractShadersPragma(p3.gamutCase.dslWithoutGamut), '1')
    assert.doesNotMatch(p3.gamutCase.dslWithoutGamut, /^\s*gamut\b/m)
})

test('injectShadersPragma strips 2.x migration markers and preserves search/body cleanly', () => {
    const migrated = 'search synth, render\nmigration 1\nnoise().write(o0)\nrender(o0)'
    const injected = injectShadersPragma(migrated, '1.0.353')
    assert.equal(injected, 'search synth, render\nshaders 1.0.353\nnoise().write(o0)\nrender(o0)')
    assert.equal(extractShadersPragma(injected), '1.0.353')
    assert.equal(injectShadersPragma(injected, '1.0.353'), injected)
    assert.throws(() => injectShadersPragma(injected, '1'), /already declares shaders 1\.0\.353/)
})

test('resolveLineRelease pins floating /1/ and /1.0/ lines once from deployment-meta.json', async () => {
    const requested = []
    const mockFetch = async (url) => {
        requested.push(url)
        if (url === 'https://cdn.example.test/1/deployment-meta.json') {
            return { ok: true, status: 200, json: async () => ({ version: '1.5.47', git_hash: 'b018cf57' }) }
        }
        if (url === 'https://cdn.example.test/1.0/deployment-meta.json') {
            return { ok: true, status: 200, json: async () => ({ version: '1.0.359', git_hash: 'bd38cd7f' }) }
        }
        return { ok: false, status: 404 }
    }

    const r1 = await resolveLineRelease('1', { origin: 'https://cdn.example.test/', fetchImpl: mockFetch })
    assert.equal(r1.resolvedVersion, '1.5.47')
    assert.equal(r1.gitHash, 'b018cf57')
    assert.equal(r1.pinnedBaseUrl, 'https://cdn.example.test/1.5.47')

    const r10 = await resolveLineRelease('1.0', { origin: 'https://cdn.example.test', fetchImpl: mockFetch })
    assert.equal(r10.resolvedVersion, '1.0.359')
    assert.equal(r10.gitHash, 'bd38cd7f')
    assert.equal(r10.pinnedBaseUrl, 'https://cdn.example.test/1.0.359')

    assert.deepEqual(requested, [
        'https://cdn.example.test/1/deployment-meta.json',
        'https://cdn.example.test/1.0/deployment-meta.json',
    ])
})

test('compareExactRgbaFrames enforces epsilon-0, rejects uniform frames unless allowed, and honors acceptedDifferences only when listed', () => {
    // 2x2 RGBA frame: row 0 = [10,20,30,255 | 40,50,60,255], row 1 = [70,80,90,255 | 100,110,120,255]
    const ref = new Uint8Array([
        10, 20, 30, 255, 40, 50, 60, 255,
        70, 80, 90, 255, 100, 110, 120, 255,
    ])
    const same = new Uint8Array(ref)
    const exact = compareExactRgbaFrames(ref, same, { width: 2, height: 2 })
    assert.equal(exact.exact, true)
    assert.equal(exact.passed, true)
    assert.equal(exact.diffPixels, 0)

    // 1-LSB mutation fails epsilon-0 when not in acceptedDifferences.
    const mutated = new Uint8Array(ref)
    mutated[5] = 51
    const fail = compareExactRgbaFrames(ref, mutated, { width: 2, height: 2, caseId: 'curated/test' })
    assert.equal(fail.exact, false)
    assert.equal(fail.passed, false)
    assert.equal(fail.diffPixels, 1)
    assert.equal(fail.maxChannelDelta, 1)
    assert.deepEqual(fail.firstDiff, { x: 1, y: 0, ref: [40, 50, 60, 255], cand: [40, 51, 60, 255] })

    // Same 1-LSB mutation passes only when explicitly listed in acceptedDifferences.
    const accepted = compareExactRgbaFrames(ref, mutated, {
        width: 2,
        height: 2,
        caseId: 'curated/test',
        acceptedDifferences: new Map([['curated/test', { id: 'curated/test', reason: '1-LSB rounding difference across GPU drivers' }]]),
    })
    assert.equal(accepted.exact, false)
    assert.equal(accepted.passed, true)
    assert.equal(accepted.accepted.reason, '1-LSB rounding difference across GPU drivers')

    // Vertically flipped frames fail epsilon-0 unconditionally (no row-flip option).
    const flipped = new Uint8Array([
        70, 80, 90, 255, 100, 110, 120, 255,
        10, 20, 30, 255, 40, 50, 60, 255,
    ])
    const flippedCmp = compareExactRgbaFrames(ref, flipped, { width: 2, height: 2 })
    assert.equal(flippedCmp.exact, false)
    assert.equal(flippedCmp.passed, false)

    // Identical uniform frames are rejected unless allowUniform: true is set.
    const uniform = new Uint8Array([
        0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0,
    ])
    const uniformFail = compareExactRgbaFrames(uniform, new Uint8Array(uniform), { width: 2, height: 2 })
    assert.equal(uniformFail.exact, true)
    assert.equal(uniformFail.refUniform, true)
    assert.equal(uniformFail.uniformRejected, true)
    assert.equal(uniformFail.passed, false)

    const uniformAllowed = compareExactRgbaFrames(uniform, new Uint8Array(uniform), { width: 2, height: 2, allowUniform: true })
    assert.equal(uniformAllowed.exact, true)
    assert.equal(uniformAllowed.refUniform, true)
    assert.equal(uniformAllowed.uniformRejected, false)
    assert.equal(uniformAllowed.passed, true)
})

test('GLSL-only user.* custom-effect starter (curated/7invow) compiles cleanly inside isolated shaders 1 edition', async () => {
    const p3 = loadP3Cases(REPO_ROOT)
    const customCase = p3.corpusCases.find((c) => c.id === 'curated/7invow')
    assert.ok(customCase)
    assert.equal(customCase.webgl2Only, true)
    assert.ok(customCase.userEffects.length >= 1)

    const renderer = new CanvasRenderer({
        legacyShadersProvider: {
            '1': { manifest: {}, loadEffect: async () => null },
        },
    })
    for (const def of customCase.userEffects) {
        const inst = new Effect(def)
        renderer._loadedEffects.set(`user/${inst.func || def.name}`, {
            namespace: 'user',
            name: def.name,
            instance: inst,
        })
    }
    const edition = await renderer._ensureLegacyEditionForDsl('1', customCase.pragmaDsl)
    const compiled = withLegacyEdition(edition, () => compile(customCase.pragmaDsl), {
        userEffects: renderer._loadedEffects,
    })
    assert.deepEqual(compiled.diagnostics.filter((d) => d.severity === 'error'), [])
    assert.equal(compiled.shaders, '1')
})

test('loadP3Cases keeps pre-rename 1.x original DSLs for all 17 renamed parity cases', () => {
    const p3 = loadP3Cases(REPO_ROOT)
    const byId = new Map(p3.corpusCases.map((c) => [c.id, c]))
    const expected1xTexIds = [
        'parity/filter/adjust',
        'parity/filter/grade',
        'parity/filter/invert',
        'parity/filter/tint',
        'parity/mixer/alphaMask',
        'parity/mixer/applyMode',
        'parity/mixer/blendMode',
        'parity/mixer/cellSplit',
        'parity/mixer/centerMask',
        'parity/mixer/focusBlur',
        'parity/mixer/patternMix',
        'parity/mixer/shadow',
        'parity/mixer/shapeMask',
        'parity/mixer/uvRemap',
        'parity/synth/navierStokes',
        'parity/synth/reactionDiffusion',
    ]
    for (const id of expected1xTexIds) {
        const entry = byId.get(id)
        assert.ok(entry, `missing P3 case ${id}`)
        assert.match(entry.originalDsl, /\btex:/, `${id} must retain 1.x tex: argument`)
        assert.doesNotMatch(entry.originalDsl, /\b(blendTex|maskTex|seedTex|sourceTex|heightTex):/, `${id} must not pass 2.x canonical input names to 1.x`)
    }
    const remapCase = byId.get('parity/synth/remap')
    assert.ok(remapCase, 'missing P3 case parity/synth/remap')
    assert.match(remapCase.originalDsl, /\bzone0_tex:/, 'parity/synth/remap must retain 1.x zone0_tex:')
    assert.doesNotMatch(remapCase.originalDsl, /\bzone0Tex:/, 'parity/synth/remap must not pass 2.x zone0Tex: to 1.x')
})

test('uniformAllowedIds enforces per-backend scope for classic/edgy-fractal and rejects bare strings or missing reasons', () => {
    const p3 = loadP3Cases(REPO_ROOT)

    // Both-backend uniform 1.x references are admitted on both WebGL2 and WebGPU with non-empty reasons.
    for (const id of ['classic/eyewiggle', 'classic/wily-refraction', 'curated/kllh1a']) {
        assert.equal(isUniformAllowed(p3, id, 'webgl2'), true, `${id} webgl2`)
        assert.equal(isUniformAllowed(p3, id, 'webgpu'), true, `${id} webgpu`)
        assert.ok(p3.uniformAllowedReasons.get(id)?.length > 0, `${id} reason`)
    }

    // classic/edgy-fractal is allowed ONLY on WebGPU; WebGL2 stays strict.
    assert.equal(isUniformAllowed(p3, 'classic/edgy-fractal', 'webgpu'), true)
    assert.equal(isUniformAllowed(p3, 'classic/edgy-fractal', 'webgl2'), false)
    assert.ok(p3.uniformAllowedReasons.get('classic/edgy-fractal:webgpu')?.length > 0)

    const blackUniform = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
    const webgpuCmp = compareExactRgbaFrames(blackUniform, new Uint8Array(blackUniform), {
        width: 2,
        height: 2,
        caseId: 'classic/edgy-fractal',
        allowUniform: isUniformAllowed(p3, 'classic/edgy-fractal', 'webgpu'),
    })
    assert.equal(webgpuCmp.passed, true)
    assert.equal(webgpuCmp.uniformRejected, false)

    const webgl2Cmp = compareExactRgbaFrames(blackUniform, new Uint8Array(blackUniform), {
        width: 2,
        height: 2,
        caseId: 'classic/edgy-fractal',
        allowUniform: isUniformAllowed(p3, 'classic/edgy-fractal', 'webgl2'),
    })
    assert.equal(webgl2Cmp.passed, false)
    assert.equal(webgl2Cmp.uniformRejected, true)

    // Validation rejects bare strings, missing/empty reasons, unknown keys, bad backends, and duplicates.
    assert.throws(() => parseUniformAllowedEntries(['classic/eyewiggle']), /must be an object/)
    assert.throws(() => parseUniformAllowedEntries([{ id: 'classic/eyewiggle' }]), /non-empty reason/)
    assert.throws(() => parseUniformAllowedEntries([{ id: 'classic/eyewiggle', reason: '   ' }]), /non-empty reason/)
    assert.throws(() => parseUniformAllowedEntries([{ id: 'classic/eyewiggle', reason: 'ok', backend: 'metal' }]), /invalid backend/)
    assert.throws(() => parseUniformAllowedEntries([{ id: 'classic/eyewiggle', reason: 'ok', extra: true }]), /Unknown key/)
    assert.throws(() => parseUniformAllowedEntries([
        { id: 'classic/edgy-fractal', backend: 'webgpu', reason: 'a' },
        { id: 'classic/edgy-fractal', backend: 'webgpu', reason: 'b' },
    ]), /Duplicate/)
})

test('pushSubsetIds is bounded and covers all affected cases and every pragma-isolated behavior', () => {
    const p3 = loadP3Cases(REPO_ROOT)
    const subsetCases = p3.corpusCases.filter((c) => p3.pushSubsetSet.has(c.id))
    assert.equal(subsetCases.length, p3.pushSubsetIds.length)

    const totalPairs = subsetCases.reduce((n, c) => n + c.backends.length, 0) +
        p3.pinnedCases.reduce((n, c) => n + c.backends.length, 0)
    assert.ok(totalPairs >= 40 && totalPairs <= 100, `expected bounded push subset pairs (40..100), got ${totalPairs}`)

    const groups = new Set(subsetCases.map((c) => c.group))
    assert.deepEqual([...groups].sort(), ['basics', 'classic', 'curated', 'parity'])

    for (const requiredId of [
        'curated/ayzavq',
        'curated/lcu5gq',
        'classic/eyewiggle',
        'classic/wily-refraction',
        'curated/kllh1a',
        'classic/edgy-fractal',
        'curated/7invow',
        'parity/render/meshRender',
        'parity/render/renderLit3d',
        'parity/render/pointsRender',
        'parity/render/pointsBillboardRender',
        'parity/render/renderLandscape3d',
        'parity/synth/reactionDiffusion',
        'parity/points/life',
        'parity/mixer/blendMode',
        'parity/synth/remap',
    ]) {
        assert.ok(p3.pushSubsetSet.has(requiredId), `pushSubsetIds must include ${requiredId}`)
    }
})

test('migrate() produces the exact P3 shaders 1 pragma DSL for all four retired classicNoisedeck corpus fixtures', () => {
    const p3 = loadP3Cases(REPO_ROOT)
    const byId = new Map(p3.corpusCases.map((c) => [c.id, c]))
    for (const [id, effectId] of [
        ['parity/classicNoisedeck/caustic', 'classicNoisedeck/caustic'],
        ['parity/classicNoisedeck/moodscape', 'classicNoisedeck/moodscape'],
        ['parity/classicNoisedeck/noise3d', 'classicNoisedeck/noise3d'],
        ['parity/classicNoisedeck/splat', 'classicNoisedeck/splat'],
        ['basics/noise-3d', 'classicNoisedeck/noise3d'],
    ]) {
        const entry = byId.get(id)
        assert.ok(entry, `missing P3 fixture ${id}`)
        const migrated = migrate(entry.originalDsl)
        assert.equal(migrated.changed, true, `${id}: migrate() must insert shaders 1`)
        assert.equal(extractShadersPragma(migrated.source), '1', `${id}: must declare shaders 1`)
        assert.equal(migrated.source, entry.pragmaDsl, `${id}: migrated source must match P3 pragma DSL byte-for-byte`)
        assert.ok(
            migrated.report.some((r) => r.kind === 'pragma' && r.effect === effectId),
            `${id}: report must name ${effectId}`,
        )
    }
})
