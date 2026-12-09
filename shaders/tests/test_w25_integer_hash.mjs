#!/usr/bin/env node
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { pathToFileURL } from 'node:url'

import { buildEffectBundle } from '../../scripts/bundle-effects.js'
import { APPROVED_DISCRETE_INT_PARAMS } from '../../scripts/check-w25-discrete-ints.mjs'
import { discreteIntProblems, scanCatalogFloatHashes } from '../../scripts/check-w25-integer-math.mjs'
import { readDefinitionJson } from '../../scripts/lib/portable-catalog.mjs'
import {
    REPO_ROOT,
    evaluateCheckResults,
    hasFloatHash,
    readW25Waves,
    validateW25Ratchet,
} from '../../scripts/lib/w25-waves.mjs'
import { buildPortableSchema } from '../scripts/generate-portable-schema.mjs'
import { buildManifest } from '../scripts/generate-shader-manifest.mjs'
import { normalizePortableDefinition } from '../src/portable/definition.js'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'
import {
    INCLUDE_DIGEST_DOMAIN,
    computeStageIncludeDigest,
    resolveStageIncludes,
    scanIncludeDirectives,
} from '../src/portable/includes.js'
import { loadPortablePackage, packageFiles } from '../src/portable/package.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { getEffect, unregisterEffect } from '../src/runtime/registry.js'

const HASH_GLSL = fs.readFileSync(path.join(REPO_ROOT, 'shaders/shared/hash.glsl'), 'utf8')
const HASH_WGSL = fs.readFileSync(path.join(REPO_ROOT, 'shaders/shared/hash.wgsl'), 'utf8')
const BITEXACT_FIXTURE = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/hash-bitexact.json'), 'utf8'),
)
const MUTATION_FIXTURE = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/mutations/integer-math-float-hash.json'), 'utf8'),
)

function buildIncludePackage({
    func = 'hashIncludeFixture',
    includes = ['shared/hash.glsl', 'shared/hash.wgsl'],
    glsl = '#version 300 es\nprecision highp float;\n#include "shared/hash.glsl"\nout vec4 fragColor;\nvoid main() {\n    uint h = nm_hash_u32(42u);\n    fragColor = vec4(nm_hash_to_unorm(h), 0.0, 0.0, 1.0);\n}\n',
    wgsl = '#include "shared/hash.wgsl"\n@fragment\nfn main() -> @location(0) vec4<f32> {\n    let h = nm_hash_u32(42u);\n    return vec4<f32>(nm_hash_to_unorm(h), 0.0, 0.0, 1.0);\n}\n',
    extraFiles = {},
} = {}) {
    const def = {
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        name: func,
        namespace: 'user',
        func,
        globals: {},
        passes: {
            main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } },
        },
    }
    if (includes !== undefined) def.includes = includes
    const files = new Map([
        ['definition.json', JSON.stringify(def, null, 2)],
        ['glsl/main.glsl', glsl],
        ['wgsl/main.wgsl', wgsl],
        ['shared/hash.glsl', HASH_GLSL],
        ['shared/hash.wgsl', HASH_WGSL],
    ])
    for (const [k, v] of Object.entries(extraFiles)) {
        if (v === null) files.delete(k)
        else files.set(k, v)
    }
    return files
}

test('shared integer hash library passes integer-math scan, forbids #version/enable, and matches bitexact fixture', () => {
    assert.equal(hasFloatHash(HASH_GLSL), false, 'shared/hash.glsl must have no float hash')
    assert.equal(hasFloatHash(HASH_WGSL), false, 'shared/hash.wgsl must have no float hash')

    const glslScan = scanIncludeDirectives(HASH_GLSL, 'glsl', 'shared/hash.glsl', { isIncluded: true })
    assert.deepEqual(glslScan.diagnostics, [])
    const wgslScan = scanIncludeDirectives(HASH_WGSL, 'wgsl', 'shared/hash.wgsl', { isIncluded: true })
    assert.deepEqual(wgslScan.diagnostics, [])

    // Verify JS 32-bit unsigned reference reproduces every vector in hash-bitexact.json.
    const u32 = (x) => (x >>> 0)
    const imul32 = (a, b) => Math.imul(a >>> 0, b >>> 0) >>> 0
    const nmHashU32 = (u) => {
        const state = u32(imul32(u, 747796405) + 2891336453)
        const shift = ((state >>> 28) + 4) >>> 0
        const word = imul32(((state >>> shift) ^ state) >>> 0, 277803737)
        return ((word >>> 22) ^ word) >>> 0
    }
    for (const entry of BITEXACT_FIXTURE.hash_u32) {
        assert.equal(nmHashU32(entry.input), entry.output)
        assert.equal(Math.fround((entry.output >>> 8) * (1 / 16777216)), entry.unorm)
    }
    const nmHashUvec2 = (x, y) => nmHashU32((x ^ nmHashU32(y)) >>> 0)
    const f32Bits = (v) => {
        const buf = new ArrayBuffer(4)
        const dv = new DataView(buf)
        dv.setFloat32(0, Math.fround(v), true)
        return dv.getUint32(0, true)
    }
    for (const entry of BITEXACT_FIXTURE.seed_u32) {
        assert.equal(u32(entry.input), entry.output)
    }
    for (const entry of BITEXACT_FIXTURE.rand_u32) {
        assert.equal(nmHashUvec2(entry.seed, entry.index), entry.output)
    }
    for (const entry of BITEXACT_FIXTURE.rand_f32) {
        const val = Math.fround((nmHashUvec2(entry.seed, entry.index) >>> 8) * (1 / 16777216))
        assert.equal(val, entry.output)
        assert.equal(f32Bits(val), entry.f32_bits)
    }
    for (const entry of BITEXACT_FIXTURE.lattice_i32) {
        const i = Math.floor(entry.input) | 0
        assert.equal(i, entry.output)
        assert.equal(u32(i), entry.u32_bits)
    }
    for (const entry of BITEXACT_FIXTURE.lattice_ivec3) {
        const cell = entry.coord.map((v) => Math.floor(v) | 0)
        assert.deepEqual(cell, entry.cell)
        const hash = nmHashU32((u32(cell[0]) ^ nmHashU32((u32(cell[1]) ^ nmHashU32((u32(cell[2]) ^ nmHashU32(entry.seed)) >>> 0)) >>> 0)) >>> 0)
        assert.equal(hash, entry.output)
    }
    assert.ok(BITEXACT_FIXTURE.pcg3d.length >= 4)
    assert.ok(BITEXACT_FIXTURE.cell_hash2.length >= 4)
    assert.ok(BITEXACT_FIXTURE.lattice_floor2.length >= 4)
})

test('Portable v2 includes schema, validation, comment-aware scanning, splicing, and error diagnostics', () => {
    const schema = buildPortableSchema()
    assert.deepEqual(schema.properties.includes, {
        type: 'array',
        items: { type: 'string', pattern: '^shared/.+\\.(?:glsl|wgsl)$' },
    })

    // Valid include-bearing package loads, expands both languages, excludes shared/ from assets, preserves files.
    const files = buildIncludePackage({ extraFiles: { 'assets/note.txt': 'hello' } })
    const loaded = loadPortablePackage(files)
    assert.deepEqual(loaded.diagnostics, [])
    assert.equal(loaded.shaders.main.glsl.includes('#include'), false)
    assert.equal(loaded.shaders.main.glsl.includes('uint nm_hash_u32'), true)
    assert.equal(loaded.shaders.main.wgsl.includes('#include'), false)
    assert.equal(loaded.shaders.main.wgsl.includes('fn nm_hash_u32'), true)
    assert.equal(loaded.assets.has('shared/hash.glsl'), false)
    assert.equal(loaded.assets.has('shared/hash.wgsl'), false)
    assert.equal(loaded.assets.has('assets/note.txt'), true)
    const roundTrip = packageFiles(loaded)
    assert.equal(roundTrip.has('shared/hash.glsl'), true)
    assert.equal(new TextDecoder().decode(roundTrip.get('glsl/main.glsl')).includes('#include "shared/hash.glsl"'), true)

    // Backend-filtered load still checks unused/missing across ALL languages.
    const webgpuOnly = loadPortablePackage(files, { backend: 'webgpu' })
    assert.deepEqual(webgpuOnly.diagnostics, [])

    // Unsorted includes rejected.
    const unsorted = normalizePortableDefinition({
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        func: 'unsortedTest',
        includes: ['shared/hash.wgsl', 'shared/hash.glsl'],
        passes: { main: { program: 'main' } },
    })
    assert.ok(unsorted.diagnostics.some((d) => d.code === 'unsorted-includes'))

    // Commented #include is ignored; malformed #include forms are rejected.
    const wgslNestedComment = '/* outer\n/* inner */\n#include "shared/ghost.wgsl"\n*/\n/*/*/\n#include "shared/ghost.wgsl"\n*/*/\n// #include "shared/hash.wgsl"\n@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n'
    const commented = loadPortablePackage(buildIncludePackage({
        includes: [],
        glsl: '#version 300 es\n// #include "shared/hash.glsl"\n/*\n#include "shared/hash.glsl"\n*/\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n',
        wgsl: wgslNestedComment,
        extraFiles: { 'shared/hash.glsl': null, 'shared/hash.wgsl': null },
    }))
    assert.deepEqual(commented.diagnostics, [])
    assert.equal(commented.shaders.main.wgsl, wgslNestedComment)

    // GLSL block comments do not nest (GLSL ES 3.00 section 3.2): first `*/` ends the comment.
    const glslNonNested = loadPortablePackage(buildIncludePackage({
        includes: [],
        glsl: '#version 300 es\n/* outer /* inner */\n#include "shared/ghost.glsl"\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n',
        wgsl: '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n',
        extraFiles: { 'shared/hash.glsl': null, 'shared/hash.wgsl': null },
    }))
    assert.ok(glslNonNested.diagnostics.some((d) => d.code === 'undeclared-include'))

    for (const badLine of [
        '#include <shared/hash.glsl>',
        "#include 'shared/hash.glsl'",
        '#include "shared/hash.glsl" // trailing',
        '#include "other/hash.glsl"',
        '#include "shared/../hash.glsl"',
        '#  include "shared/hash.glsl"',
        '#\tinclude "shared/hash.glsl"',
        '#/*c*/include "shared/hash.glsl"',
        '#include/*c*/foo',
    ]) {
        const res = scanIncludeDirectives(`#version 300 es\n${badLine}\nvoid main() {}\n`, 'glsl', 'glsl/main.glsl')
        assert.ok(res.diagnostics.length > 0, `expected failure for ${badLine}`)
        if (badLine === '#  include "shared/hash.glsl"' || badLine === '#\tinclude "shared/hash.glsl"' || badLine === '#/*c*/include "shared/hash.glsl"' || badLine === '#include/*c*/foo') {
            assert.ok(res.diagnostics.some((d) => d.code === 'invalid-include'), `expected invalid-include for ${badLine}`)
        }
    }

    // Wrong language mismatch rejected.
    const wrongLang = loadPortablePackage(buildIncludePackage({
        glsl: '#version 300 es\n#include "shared/hash.wgsl"\nvoid main() {}\n',
    }))
    assert.ok(wrongLang.diagnostics.some((d) => d.code === 'include-language-mismatch'))

    // Duplicate/diamond inclusion in one stage rejected; cycle rejected.
    const diamond = resolveStageIncludes({
        stagePath: 'glsl/main.glsl',
        language: 'glsl',
        declaredIncludes: ['shared/a.glsl', 'shared/b.glsl', 'shared/c.glsl'],
        source: '#version 300 es\n#include "shared/a.glsl"\n#include "shared/b.glsl"\n',
        fileMap: new Map([
            ['shared/a.glsl', '#include "shared/c.glsl"\nfloat a() { return c(); }\n'],
            ['shared/b.glsl', '#include "shared/c.glsl"\nfloat b() { return c(); }\n'],
            ['shared/c.glsl', 'float c() { return 1.0; }\n'],
        ]),
    })
    assert.ok(diamond.diagnostics.some((d) => d.code === 'duplicate-include'))

    const cycle = resolveStageIncludes({
        stagePath: 'glsl/main.glsl',
        language: 'glsl',
        declaredIncludes: ['shared/a.glsl', 'shared/b.glsl'],
        source: '#version 300 es\n#include "shared/a.glsl"\n',
        fileMap: new Map([
            ['shared/a.glsl', '#include "shared/b.glsl"\n'],
            ['shared/b.glsl', '#include "shared/a.glsl"\n'],
        ]),
    })
    assert.ok(cycle.diagnostics.some((d) => d.code === 'include-cycle'))

    // Forbidden directives inside included files rejected (#version in GLSL, enable/requires in WGSL).
    for (const versionLine of ['#version 300 es', '# version 300 es', '# \t version 300 es', '#/* c */version 300 es', '#version/*c*/300 es']) {
        const badVer = loadPortablePackage(buildIncludePackage({
            extraFiles: { 'shared/hash.glsl': `${versionLine}\nuint f() { return 1u; }\n` },
        }))
        assert.ok(badVer.diagnostics.some((d) => d.code === 'forbidden-include-directive'), `expected forbidden-include-directive for ${versionLine}`)
    }
    const commentedVer = loadPortablePackage(buildIncludePackage({
        extraFiles: {
            'shared/hash.glsl': '// # version 300 es\nuint f() { return 1u; }\n',
            'shared/hash.wgsl': '/* outer /* inner */\nenable f16;\n*/\nfn f() -> u32 { return 1u; }\n',
        },
    }))
    assert.deepEqual(commentedVer.diagnostics, [])
    for (const wgslDir of [
        'enable f16;',
        'enable/*c*/f16;',
        'enable/* outer /* inner */ */f16;',
        'requires/*c*/unrestricted_pointer_parameters;',
    ]) {
        const badWgslDir = loadPortablePackage(buildIncludePackage({
            extraFiles: { 'shared/hash.wgsl': `${wgslDir}\nfn f() -> u32 { return 1u; }\n` },
        }))
        assert.ok(badWgslDir.diagnostics.some((d) => d.code === 'forbidden-include-directive'), `expected forbidden-include-directive for ${wgslDir}`)
    }

    // Undeclared file under shared/ rejected; unused declared include rejected.
    const undeclaredShared = loadPortablePackage(buildIncludePackage({
        extraFiles: { 'shared/stray.glsl': 'float x() { return 0.0; }\n' },
    }))
    assert.ok(undeclaredShared.diagnostics.some((d) => d.code === 'undeclared-shared-file'))

    const unusedDecl = loadPortablePackage(buildIncludePackage({
        includes: ['shared/extra.glsl', 'shared/hash.glsl', 'shared/hash.wgsl'],
        extraFiles: { 'shared/extra.glsl': 'float x() { return 0.0; }\n' },
    }))
    assert.ok(unusedDecl.diagnostics.some((d) => d.code === 'unused-include'))

    // Exact CRLF/LF newline splicing rule.
    const noTrailingLf = resolveStageIncludes({
        stagePath: 'glsl/main.glsl',
        language: 'glsl',
        declaredIncludes: ['shared/a.glsl'],
        source: '#version 300 es\r\n#include "shared/a.glsl"\r\nvoid main() {}\r\n',
        fileMap: new Map([['shared/a.glsl', 'float a() { return 1.0; }']]),
    })
    assert.deepEqual(noTrailingLf.diagnostics, [])
    assert.equal(noTrailingLf.expanded, '#version 300 es\r\nfloat a() { return 1.0; }\r\nvoid main() {}\r\n')

    const withTrailingLf = resolveStageIncludes({
        stagePath: 'glsl/main.glsl',
        language: 'glsl',
        declaredIncludes: ['shared/a.glsl'],
        source: '#version 300 es\n#include "shared/a.glsl"\nvoid main() {}\n',
        fileMap: new Map([['shared/a.glsl', 'float a() { return 1.0; }\n']]),
    })
    assert.deepEqual(withTrailingLf.diagnostics, [])
    assert.equal(withTrailingLf.expanded, '#version 300 es\nfloat a() { return 1.0; }\nvoid main() {}\n')
})

test('deterministic nm-include-v1 SHA-256 framing counts UTF-8 bytes and matches Node crypto', () => {
    const stagePath = 'glsl/main.glsl'
    const sourceText = '#version 300 es\n// café π\n#include "shared/hash.glsl"\n'
    const depPath = 'shared/hash.glsl'
    const depText = '// μ-hash\nuint f() { return 1u; }\n'
    const sourceBytes = new TextEncoder().encode(sourceText)
    const depBytes = new TextEncoder().encode(depText)

    const digest = computeStageIncludeDigest({
        stagePath,
        sourceBytes,
        reachableIncludes: [depPath],
        fileMap: new Map([[depPath, depBytes]]),
    })

    const frame = (bytes) => {
        const len = Buffer.alloc(8)
        len.writeBigUInt64BE(BigInt(bytes.byteLength), 0)
        return Buffer.concat([len, Buffer.from(bytes)])
    }
    const expected = crypto.createHash('sha256')
        .update(Buffer.from(INCLUDE_DIGEST_DOMAIN, 'ascii'))
        .update(frame(Buffer.from(stagePath, 'utf8')))
        .update(frame(sourceBytes))
        .update(frame(Buffer.from(depPath, 'utf8')))
        .update(frame(depBytes))
        .digest('hex')
    assert.equal(digest, expected)
})

test('registerPortableEffect enforces { files } for include-bearing packages and rejects raw #include otherwise', async () => {
    const func = 'f1IncludeRegProbe'
    const files = buildIncludePackage({ func })
    const loaded = loadPortablePackage(files)
    assert.deepEqual(loaded.diagnostics, [])
    const renderer = new CanvasRenderer()

    try {
        // Missing { files } rejects with missing-dependency-files before registry mutation.
        await assert.rejects(
            () => renderer.registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders }),
            (err) => err?.diagnostics?.some((d) => d.code === 'missing-dependency-files'),
        )
        assert.equal(getEffect(`user.${func}`), undefined)

        // Tampered shader text mismatches authoritative files and rejects before registry mutation.
        await assert.rejects(
            () => renderer.registerPortableEffect(
                { ...loaded.definition, shaders: { main: { ...loaded.shaders.main, glsl: `${loaded.shaders.main.glsl}\n// tampered` } } },
                { files: loaded.files },
            ),
            (err) => err?.diagnostics?.some((d) => d.code === 'shader-mismatch'),
        )
        assert.equal(getEffect(`user.${func}`), undefined)

        // Include-free package with raw #include line rejects even without { files }.
        await assert.rejects(
            () => renderer.registerPortableEffect({
                format: PORTABLE_FORMAT,
                version: PORTABLE_VERSION,
                name: 'f1RawIncludeReject',
                func: 'f1RawIncludeReject',
                namespace: 'user',
                globals: {},
                passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
                shaders: { main: { glsl: '#version 300 es\n#include "shared/hash.glsl"\nvoid main() {}\n' } },
            }),
            (err) => err?.diagnostics?.some((d) => d.code === 'undeclared-include'),
        )
        assert.equal(getEffect('user.f1RawIncludeReject'), undefined)

        // Valid two-argument handoff succeeds and excludes `includes` from runtime Effect instance.
        const registered = await renderer.registerPortableEffect(
            { ...loaded.definition, shaders: loaded.shaders },
            { files: loaded.files },
        )
        assert.equal(registered.instance.includes, undefined)
        assert.equal(getEffect(`user.${func}`), registered.instance)
    } finally {
        unregisterEffect(func)
        unregisterEffect(`user.${func}`)
        unregisterEffect(`user/${func}`)
    }
})

test('readDefinitionJson materializes catalog shared/ files only in catalog mode', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-f1-cat-'))
    try {
        fs.mkdirSync(path.join(dir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(dir, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'definition.json'), JSON.stringify({
            format: PORTABLE_FORMAT,
            version: PORTABLE_VERSION,
            name: 'Catalog Hash Fixture',
            namespace: 'filter',
            func: 'catalogHashFixture',
            includes: ['shared/hash.glsl', 'shared/hash.wgsl'],
            globals: {},
            passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        }, null, 2))
        fs.writeFileSync(path.join(dir, 'glsl/main.glsl'), '#version 300 es\nprecision highp float;\n#include "shared/hash.glsl"\nout vec4 fragColor;\nvoid main() { fragColor = vec4(nm_hash_to_unorm(nm_hash_u32(1u))); }\n')
        fs.writeFileSync(path.join(dir, 'wgsl/main.wgsl'), '#include "shared/hash.wgsl"\n@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(nm_hash_to_unorm(nm_hash_u32(1u))); }\n')

        // Non-catalog mode: zero catalog fallback -> fails on missing shared/ files.
        const thirdParty = readDefinitionJson(dir, { catalog: false })
        assert.equal(thirdParty.definition, null)
        assert.ok(thirdParty.diagnostics.some((d) => d.code === 'missing-include'))

        // Catalog mode: materializes shaders/shared/hash.{glsl,wgsl} cleanly.
        const catalogRes = readDefinitionJson(dir, { catalog: true })
        assert.deepEqual(catalogRes.diagnostics, [])
        assert.ok(catalogRes.shaders.main.glsl.includes('uint nm_hash_u32'))
        assert.ok(catalogRes.shaders.main.wgsl.includes('fn nm_hash_u32'))
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('integer-math scan matches expectedFailures.integerMath and rejects fract(sin()) mutation', async () => {
    const scan = await scanCatalogFloatHashes(REPO_ROOT)
    const waves = readW25Waves(REPO_ROOT)
    assert.deepEqual(scan.failingIds, waves.scopeSets.integerMath.floatHashEffects)
    assert.deepEqual(waves.expectedFailures.integerMath, scan.failingIds)
    assert.equal(scan.failingIds.includes('synth/noise'), false)
    assert.equal(scan.failingIds.includes('synth/navierStokes'), false)
    assert.equal(scan.failingIds.includes('filter/cellRefract'), false)
    assert.equal(scan.failingIds.includes('filter/kaleido'), false)

    const ratchet = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { integerMath: scan.failingIds },
        skipGitCheck: true,
    })
    assert.deepEqual(ratchet, [])

    // Clean shader using shared/hash.glsl passes; fract(sin()) mutation fails scan & ratchet.
    assert.equal(hasFloatHash(MUTATION_FIXTURE.cleanGlsl), false)
    assert.equal(hasFloatHash(MUTATION_FIXTURE.mutatedGlsl), true)
    assert.equal(hasFloatHash('float h(float x) { return fract(-sin(x) * 43758.5); }'), true)
    assert.equal(hasFloatHash('fn h(x: f32) -> f32 { return fract(abs(sin(x)) * 1234.5); }'), true)
    const mutatedProblems = evaluateCheckResults(waves, {
        integerMath: [...scan.failingIds, MUTATION_FIXTURE.effectId],
    })
    assert.ok(mutatedProblems.some((p) => p.includes(`${MUTATION_FIXTURE.effectId} failed and is not in expectedFailures.integerMath`)))

    // Shared included file with a float hash is attributed to each effect that includes it.
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-f1-shared-scan-'))
    try {
        const effDir = path.join(tmpRepo, 'shaders/effects/synth/sharedHashProbe')
        fs.mkdirSync(path.join(effDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(tmpRepo, 'shaders/shared'), { recursive: true })
        fs.writeFileSync(path.join(tmpRepo, 'shaders/shared/bad.glsl'), 'float bad(float x) { return fract(-sin(x) * 999.0); }\n')
        fs.writeFileSync(path.join(effDir, 'definition.json'), JSON.stringify({
            format: PORTABLE_FORMAT,
            version: PORTABLE_VERSION,
            name: 'Shared Hash Probe',
            namespace: 'synth',
            func: 'sharedHashProbe',
            includes: ['shared/bad.glsl'],
            globals: {},
            passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        }, null, 2))
        fs.writeFileSync(path.join(effDir, 'glsl/main.glsl'), '#version 300 es\nprecision highp float;\n#include "shared/bad.glsl"\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n')
        const sharedScan = await scanCatalogFloatHashes(tmpRepo)
        assert.deepEqual(sharedScan.failingIds, ['synth/sharedHashProbe'])
        assert.deepEqual(sharedScan.hitsByEffect.get('synth/sharedHashProbe'), ['shaders/shared/bad.glsl'])
    } finally {
        fs.rmSync(tmpRepo, { recursive: true, force: true })
    }
})

test('integer-math check requires every approved discrete parameter to stay int', async () => {
    assert.deepEqual(await discreteIntProblems(REPO_ROOT), [])

    // An approved parameter that the catalog declares as float fails the check,
    // as one of the approved parameters changed back to float would.
    const { effectId } = APPROVED_DISCRETE_INT_PARAMS[0]
    const definition = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects', effectId, 'definition.json'), 'utf8'))
    const floatParam = Object.keys(definition.globals).find((name) => definition.globals[name]?.type === 'float')
    assert.ok(floatParam, `${effectId} has a float parameter`)
    const problems = await discreteIntProblems(REPO_ROOT, {
        approvedParams: [...APPROVED_DISCRETE_INT_PARAMS, { effectId, param: floatParam }],
    })
    assert.deepEqual(problems, [`discrete int ${effectId}.${floatParam}: approved discrete parameter '${floatParam}' has type 'float' instead of 'int'`])
})

test('catalog source path (buildManifest -> loadEffectShaders) and real bundle-effects.js build both expand includes', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-f1-build-'))
    const origFetch = globalThis.fetch
    try {
        const shadersRoot = path.join(tmpRoot, 'shaders')
        const effectsRoot = path.join(shadersRoot, 'effects')
        const effDir = path.join(effectsRoot, 'synth', 'bitExactHashProbe')
        const distRoot = path.join(tmpRoot, 'dist', 'effects')
        fs.mkdirSync(path.join(effDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(effDir, 'wgsl'), { recursive: true })
        fs.mkdirSync(path.join(shadersRoot, 'shared'), { recursive: true })
        fs.mkdirSync(path.join(shadersRoot, 'src', 'runtime'), { recursive: true })

        fs.copyFileSync(path.join(REPO_ROOT, 'shaders/shared/hash.glsl'), path.join(shadersRoot, 'shared/hash.glsl'))
        fs.copyFileSync(path.join(REPO_ROOT, 'shaders/shared/hash.wgsl'), path.join(shadersRoot, 'shared/hash.wgsl'))
        fs.copyFileSync(path.join(REPO_ROOT, 'shaders/src/runtime/effect.js'), path.join(shadersRoot, 'src/runtime/effect.js'))

        const defJson = {
            format: PORTABLE_FORMAT,
            version: PORTABLE_VERSION,
            name: 'BitExactHashProbe',
            namespace: 'synth',
            func: 'bitExactHashProbe',
            description: 'Include-bearing fixture for catalog source and bundle verification',
            tags: ['noise'],
            includes: ['shared/hash.glsl', 'shared/hash.wgsl'],
            globals: {},
            passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        }
        const glslSrc = '#version 300 es\nprecision highp float;\n#include "shared/hash.glsl"\nout vec4 fragColor;\nvoid main() { fragColor = vec4(nm_hash_to_unorm(nm_hash_u32(42u))); }\n'
        const wgslSrc = '#include "shared/hash.wgsl"\n@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(nm_hash_to_unorm(nm_hash_u32(42u))); }\n'

        fs.writeFileSync(path.join(effDir, 'definition.json'), JSON.stringify(defJson, null, 2))
        fs.writeFileSync(
            path.join(effDir, 'definition.js'),
            `import { Effect } from '../../../src/runtime/effect.js'\nexport default new Effect(${JSON.stringify({
                name: defJson.name,
                namespace: defJson.namespace,
                func: defJson.func,
                description: defJson.description,
                tags: defJson.tags,
                globals: {},
                passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
            }, null, 2)})\n`,
        )
        fs.writeFileSync(path.join(effDir, 'glsl/main.glsl'), glslSrc)
        fs.writeFileSync(path.join(effDir, 'wgsl/main.wgsl'), wgslSrc)

        // 1. Real manifest generator emits `includes`.
        const manifest = await buildManifest(effectsRoot)
        assert.deepEqual(manifest['synth/bitExactHashProbe']?.includes, ['shared/hash.glsl', 'shared/hash.wgsl'])

        // 2. Real bundle-effects.js esbuild pipeline expands includes and emits a runnable ESM bundle.
        const bundleFile = await buildEffectBundle('synth', 'bitExactHashProbe', manifest, false, {
            effectsRoot,
            sharedRoot: shadersRoot,
            outRoot: distRoot,
        })
        assert.equal(fs.existsSync(bundleFile), true)
        const bundleMod = await import(`${pathToFileURL(bundleFile).href}?t=${Date.now()}`)
        const bundledShaders = bundleMod.default?.shaders?.main
        assert.ok(bundledShaders?.glsl.includes('uint nm_hash_u32'))
        assert.equal(bundledShaders.glsl.includes('#include'), false)
        assert.ok(bundledShaders?.wgsl.includes('fn nm_hash_u32'))
        assert.equal(bundledShaders.wgsl.includes('#include'), false)

        // 3. Real catalog source path (manifest.includes -> CanvasRenderer.loadEffectShaders) expands identically.
        const fetchedUrls = []
        globalThis.fetch = async (url) => {
            const s = String(url)
            fetchedUrls.push(s)
            const rel = s.replace(/^https:\/\/fixture\.local\/shaders\//, '')
            const target = path.join(shadersRoot, rel)
            if (!fs.existsSync(target)) return { ok: false, status: 404 }
            const buf = fs.readFileSync(target)
            return {
                ok: true,
                status: 200,
                text: async () => buf.toString('utf8'),
                arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
            }
        }
        const renderer = new CanvasRenderer({ basePath: 'https://fixture.local/shaders' })
        renderer._manifest = manifest
        const effect = {
            namespace: 'synth',
            name: 'bitExactHashProbe',
            instance: { passes: [{ name: 'main', program: 'main' }] },
        }
        await renderer.loadEffectShaders(effect)
        assert.ok(fetchedUrls.includes('https://fixture.local/shaders/shared/hash.glsl'))
        assert.ok(fetchedUrls.includes('https://fixture.local/shaders/shared/hash.wgsl'))
        assert.equal(effect.instance.shaders.main.glsl, bundledShaders.glsl)
        assert.equal(effect.instance.shaders.main.wgsl, bundledShaders.wgsl)
    } finally {
        globalThis.fetch = origFetch
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
