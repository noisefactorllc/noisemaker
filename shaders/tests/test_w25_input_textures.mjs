#!/usr/bin/env node
/**
 * Unit and contract tests for the input-texture naming scheme, surface control,
 * unset behavior declarations, parameter alias resolution, migration rules,
 * draw-key preservation on both paths, and catalog ratchet check.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
    CanvasRenderer,
    compile,
    registerStarterOps,
    normalizePortableDefinition,
    loadPortablePackage,
    fileMapFromZip,
    getPrimarySurfaceParam,
    hasTexSurfaceParam,
    hasExplicitTexParam,
} from '../src/index.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { ALIAS_EOL_DATE } from '../src/lang/paramAliases.js'
import { buildManifest } from '../scripts/generate-shader-manifest.mjs'
import { ops, registerOp } from '../src/lang/ops.js'
import { migrate, MIGRATION_ENTRIES, drawKeyEffectName, drawKeyParamName } from '../src/lang/migration.js'
import { packagePortable } from '../../scripts/package-portable.mjs'
import {
    checkDefinitionInputTextures,
    checkCatalogInputTextures,
} from '../../scripts/check-w25-input-textures.mjs'
import { REPO_ROOT, validateW25Ratchet } from '../../scripts/lib/w25-waves.mjs'

import noise from '../effects/synth/noise/definition.js'
import solid from '../effects/synth/solid/definition.js'
import gradient from '../effects/synth/gradient/definition.js'
import blendMode from '../effects/mixer/blendMode/definition.js'
import coalesce from '../effects/mixer/coalesce/definition.js'
import distortion from '../effects/mixer/distortion/definition.js'
import mashup from '../effects/mixer/mashup/definition.js'
import lighting from '../effects/filter/lighting/definition.js'
import cellularAutomata from '../effects/synth/cellularAutomata/definition.js'
import remap from '../effects/synth/remap/definition.js'
import heightmap3d from '../effects/synth3d/heightmap3d/definition.js'

const renderer = new CanvasRenderer()
for (const [namespace, name, instance] of [
    ['synth', 'Noise', noise],
    ['synth', 'Solid', solid],
    ['synth', 'Gradient', gradient],
    ['mixer', 'BlendMode', blendMode],
    ['mixer', 'Coalesce', coalesce],
    ['mixer', 'Distortion', distortion],
    ['mixer', 'Mashup', mashup],
    ['filter', 'Lighting', lighting],
    ['synth', 'CellularAutomata', cellularAutomata],
    ['synth', 'Remap', remap],
    ['synth3d', 'Heightmap3d', heightmap3d],
]) {
    renderer.registerEffectWithRuntime({ namespace, name, instance })
}
registerStarterOps([
    'synth.noise', 'synth.solid', 'synth.gradient',
    'mixer.mashup', 'synth.cellularAutomata', 'synth.remap', 'synth3d.heightmap3d',
])

function makePortablePackage(globalSpec) {
    return {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Probe',
        namespace: 'user',
        func: 'probe',
        globals: { blendTex: globalSpec },
        passes: {
            render: {
                program: 'main',
                inputs: { inputTex: 'inputTex', tex: 'blendTex' },
                outputs: { fragColor: 'outputTex' },
            },
        },
        tiling: 'exact',
    }
}

test('Portable v2 schema and validator accept valid unset/surface-control declarations and reject invalid combinations', () => {
    const validCases = [
        { type: 'surface', default: 'none', unset: 'black', ui: { label: 'b', category: 'input', control: 'surface' } },
        { type: 'surface', default: 'none', unset: 'own', colorModeUniform: 'hasTex', ui: { label: 'b', category: 'input', control: 'surface' } },
        { type: 'surface', default: 'inputTex', unset: 'chain', ui: { label: 'b', category: 'input', control: 'surface' } },
        { type: 'surface', default: 'none', unset: 'chain', colorModeUniform: 'hasTex', ui: { label: 'b', category: 'input', control: 'surface' } },
        { type: 'volume', default: 'vol0', unset: 'named', ui: { label: 'v', category: 'input', control: 'surface' } },
        { type: 'geometry', default: 'geo0', unset: 'named', ui: { label: 'g', category: 'input', control: 'surface' } },
    ]
    for (const spec of validCases) {
        const res = normalizePortableDefinition(makePortablePackage(spec))
        assert.deepEqual(res.diagnostics, [], JSON.stringify(spec))
        assert.deepEqual(validateEffectDefinition(res.definition), [], JSON.stringify(spec))
    }

    const invalidCases = [
        // Unknown unset behavior
        { type: 'surface', default: 'none', unset: 'repeat', ui: { category: 'input', control: 'surface' } },
        // unset on non-texture type
        { type: 'float', default: 1, unset: 'black', ui: { control: 'slider' } },
        // ui.control: "surface" on non-texture type
        { type: 'float', default: 1, ui: { control: 'surface' } },
        // unset: "named" with default "none"
        { type: 'volume', default: 'none', unset: 'named', ui: { category: 'input', control: 'surface' } },
        // unset: "black" with default "inputTex"
        { type: 'surface', default: 'inputTex', unset: 'black', ui: { category: 'input', control: 'surface' } },
        // unset: "chain" with default "none" and no colorModeUniform
        { type: 'surface', default: 'none', unset: 'chain', ui: { category: 'input', control: 'surface' } },
    ]
    for (const spec of invalidCases) {
        const res = normalizePortableDefinition(makePortablePackage(spec))
        assert.ok(res.diagnostics.length > 0, `expected diagnostic for ${JSON.stringify(spec)}`)
    }
})

test('packagePortable strips catalog-only paramAliases while loadPortablePackage still rejects paramAliases', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'input-tex-pkg-'))
    try {
        const zipPath = path.join(tmp, 'blendMode.zip')
        const effectDir = path.join(REPO_ROOT, 'shaders/effects/mixer/blendMode')
        const rawCatalog = JSON.parse(fs.readFileSync(path.join(effectDir, 'definition.json'), 'utf8'))
        assert.equal(rawCatalog.paramAliases?.tex, 'blendTex', 'catalog definition holds paramAliases')

        packagePortable(effectDir, zipPath)
        const { files, diagnostics: zipDiags } = await fileMapFromZip(fs.readFileSync(zipPath))
        assert.deepEqual(zipDiags, [], JSON.stringify(zipDiags))
        const defBytes = files.get('definition.json')
        const packagedJson = JSON.parse(typeof defBytes === 'string' ? defBytes : Buffer.from(defBytes).toString('utf8'))
        assert.equal('paramAliases' in packagedJson, false, 'packaged ZIP strips catalog-only paramAliases')

        const loaded = await loadPortablePackage(files)
        assert.deepEqual(loaded.diagnostics, [], JSON.stringify(loaded.diagnostics))
        assert.equal(loaded.definition.globals.blendTex.unset, 'black')

        // Direct Portable package containing paramAliases is still refused.
        const badFiles = new Map(files)
        badFiles.set('definition.json', JSON.stringify({ ...packagedJson, paramAliases: { tex: 'blendTex' } }))
        const refused = await loadPortablePackage(badFiles)
        assert.ok(refused.diagnostics.some(d => d.path === 'paramAliases'), JSON.stringify(refused.diagnostics))
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('ALIAS_EOL_DATE is 2028-06-01 and primary surface helpers follow role-named surface globals', () => {
    assert.equal(ALIAS_EOL_DATE, '2028-06-01')
    assert.equal(getPrimarySurfaceParam({ instance: blendMode }), 'blendTex')
    assert.equal(hasTexSurfaceParam({ instance: blendMode }), true)
    assert.equal(hasExplicitTexParam({ instance: blendMode }), true)
    assert.equal(getPrimarySurfaceParam({ instance: distortion }), 'displacementTex')
    assert.equal(getPrimarySurfaceParam({ instance: lighting }), 'heightTex')
    assert.equal(hasTexSurfaceParam({ instance: lighting }), true)
    assert.equal(hasExplicitTexParam({ instance: lighting }), false)
    assert.equal(getPrimarySurfaceParam({ instance: noise }), null)
    assert.equal(hasTexSurfaceParam({ instance: noise }), false)
})

test('migrate() rewrites all 45 renamed input-texture parameters cleanly and idempotently', () => {
    const renameEntries = MIGRATION_ENTRIES.filter(e => e.revision === 4 && e.kind === 'renameParam')
    assert.equal(renameEntries.length, 45)

    for (const entry of renameEntries) {
        const [ns, func] = entry.op.split('.')
        const src = `search synth, ${ns}\nnoise().write(o1)\nnoise().${func}(${entry.from}: read(o1)).write(o0)\nrender(o0)`
        const first = migrate(src)
        assert.equal(first.changed, true, `${entry.op}.${entry.from} should migrate`)
        assert.match(first.source, new RegExp(`\\b${entry.to}: read\\(o1\\)`), `${entry.op}: ${first.source}`)
        assert.equal(first.source.includes(`${entry.from}:`), false, `${entry.op}: old name removed`)
        assert.ok(first.report.some(r => r.kind === 'renameParam' && r.op === entry.op && r.from === entry.from && r.to === entry.to))

        const second = migrate(first.source)
        assert.equal(second.changed, false, `${entry.op}.${entry.from} migration must be idempotent`)
        assert.equal(second.source, first.source)
    }

    // Combined namespace-move and input-texture-rename migration from 1.x classicNoisedeck.coalesce(tex: ...)
    const legacyMovedRenamed = 'search synth, classicNoisedeck\nnoise().write(o1)\nnoise().coalesce(tex: read(o1)).write(o0)\nrender(o0)'
    const combined = migrate(legacyMovedRenamed)
    assert.match(combined.source, /from\(mixer, coalesce\(blendTex: read\(o1\)\)\)/)
    assert.equal(migrate(combined.source).changed, false)
})

test('draw keys preserve the first name in the rename chain on both forward-migrated and S007-aliased paths', () => {
    assert.equal(drawKeyEffectName('mixer.coalesce'), 'classicNoisedeck.coalesce')
    assert.equal(drawKeyParamName('mixer.coalesce', 'blendTex'), 'tex')
    assert.equal(drawKeyParamName('mixer.blendMode', 'blendTex'), 'tex')
    assert.equal(drawKeyParamName('mixer.mashup', 'layer0Tex'), 'layer0_tex')
    assert.equal(drawKeyParamName('filter.lighting', 'heightTex'), 'heightMap')

    // Case 1: Inline Call / Chain surface argument with random draws inside,
    // plus pick() selecting between effects for the renamed surface parameter.
    const aliasedInline = [
        'search synth, mixer',
        'seed 42',
        'noise(scaleX: rand(1, 50)).blendMode(tex: noise(scaleX: rand(1, 50))).write(o0)',
        'render(o0)',
    ].join('\n')
    const migratedInline = migrate(aliasedInline).source
    assert.match(migratedInline, /blendTex: noise/)

    const compiledAliasInline = compile(aliasedInline)
    const compiledMigratedInline = compile(migratedInline)
    assert.ok(compiledAliasInline.diagnostics.some(d => d.code === 'S007'))
    assert.ok(!compiledMigratedInline.diagnostics.some(d => d.code === 'S007'))
    assert.deepEqual(
        compiledMigratedInline.plans[0].chain.map(s => ({ op: s.op, args: s.args })),
        compiledAliasInline.plans[0].chain.map(s => ({ op: s.op, args: s.args })),
        'inline Call argument under renamed surface param draws identically on both paths'
    )

    // Case 2: pick() of effects bound directly to the renamed surface parameter (both paths).
    const aliasedPick = [
        'search synth, mixer',
        'seed 77',
        'noise().blendMode(tex: pick(noise(scaleX: rand(1, 20)), gradient(rotation: rand(0, 360)))).write(o0)',
        'render(o0)',
    ].join('\n')
    const migratedPick = migrate(aliasedPick).source
    assert.match(migratedPick, /blendTex: pick/)

    const compiledAliasPick = compile(aliasedPick)
    const compiledMigratedPick = compile(migratedPick)
    assert.ok(compiledAliasPick.diagnostics.some(d => d.code === 'S007'))
    assert.ok(!compiledMigratedPick.diagnostics.some(d => d.code === 'S007'))
    assert.deepEqual(
        compiledMigratedPick.plans[0].chain.map(s => ({ op: s.op, args: s.args })),
        compiledAliasPick.plans[0].chain.map(s => ({ op: s.op, args: s.args })),
        'pick() random draw on renamed surface param draws identically on both paths'
    )

    // Case 3: moved and input-renamed effect (coalesce) with inline Chain arg.
    const aliasedCoalesce = [
        'search synth, mixer, filter',
        'seed 123',
        'noise().coalesce(tex: noise(scaleX: rand(1, 30)).lighting(heightMap: solid(color: #ffffff))).write(o0)',
        'render(o0)',
    ].join('\n')
    const migratedCoalesce = migrate(aliasedCoalesce).source
    assert.match(migratedCoalesce, /blendTex: noise/)
    assert.match(migratedCoalesce, /heightTex: solid/)

    const compiledAliasCoalesce = compile(aliasedCoalesce)
    const compiledMigratedCoalesce = compile(migratedCoalesce)
    assert.ok(compiledAliasCoalesce.diagnostics.filter(d => d.code === 'S007').length >= 2)
    assert.equal(compiledMigratedCoalesce.diagnostics.filter(d => d.code === 'S007').length, 0)
    assert.deepEqual(
        compiledMigratedCoalesce.plans[0].chain.map(s => ({ op: s.op, args: s.args })),
        compiledAliasCoalesce.plans[0].chain.map(s => ({ op: s.op, args: s.args })),
        'chained namespace-moved and input-renamed inline subchain draws identically on both paths'
    )
})

test('mutation fixture with role-less tex fails the input-texture check', () => {
    const mutated = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'MutatedMixer',
        namespace: 'mixer',
        func: 'mutatedMixer',
        globals: {
            tex: {
                type: 'surface',
                default: 'none',
                unset: 'black',
                ui: { label: 'source b', category: 'input', control: 'surface' },
            },
        },
        passes: {
            render: {
                program: 'mutated',
                inputs: { inputTex: 'inputTex', tex: 'tex' },
                outputs: { fragColor: 'outputTex' },
            },
        },
    }
    const result = checkDefinitionInputTextures('mixer/mutatedMixer', mutated)
    assert.ok(result.problems.some(p => p.includes("disallowed role-less parameter name 'tex'")), JSON.stringify(result.problems))
})

test('migrateInputTextures respects search-order shadowing for user effects', () => {
    // 1. Registered user effect shadowing mixer.blendMode stops rename in `search user, mixer`
    registerOp('user.blendMode', { name: 'blendMode', args: [{ name: 'tex', type: 'surface', default: 'none' }] })
    try {
        const shadowed = migrate(
            'search user, synth, mixer\n' +
            'migration 3\n' +
            'noise().write(o1)\n' +
            'noise().blendMode(tex: read(o1)).write(o0)\n' +
            'render(o0)'
        )
        assert.match(shadowed.source, /blendMode\(tex: read\(o1\)\)/, 'shadowed user.blendMode keeps tex')
        assert.doesNotMatch(shadowed.source, /blendTex:/, 'shadowed user.blendMode is not rewritten to blendTex')

        // 2. Explicit from(mixer, ...) still renames even when user.blendMode is registered
        const explicitCore = migrate(
            'search user, synth, mixer\n' +
            'migration 3\n' +
            'noise().write(o1)\n' +
            'noise().from(mixer, blendMode(tex: read(o1))).write(o0)\n' +
            'render(o0)'
        )
        assert.match(explicitCore.source, /from\(mixer, blendMode\(blendTex: read\(o1\)\)\)/)

        // 3. Core namespace before user still renames to blendTex
        const coreFirst = migrate(
            'search synth, mixer, user\n' +
            'migration 3\n' +
            'noise().write(o1)\n' +
            'noise().blendMode(tex: read(o1)).write(o0)\n' +
            'render(o0)'
        )
        assert.match(coreFirst.source, /blendMode\(blendTex: read\(o1\)\)/)
    } finally {
        delete ops['user.blendMode']
    }

    // 4. Offline migrate() with no registered ops does not blindly rename when custom namespace precedes core
    const saved = { ...ops }
    for (const k of Object.keys(ops)) delete ops[k]
    try {
        const offlineShadowed = migrate(
            'search user, synth, mixer\n' +
            'migration 3\n' +
            'noise().write(o1)\n' +
            'noise().blendMode(tex: read(o1)).write(o0)\n' +
            'render(o0)'
        )
        assert.match(offlineShadowed.source, /blendMode\(tex: read\(o1\)\)/)
    } finally {
        Object.assign(ops, saved)
    }
})

test('live catalog input-texture check passes against waves.json expectedFailures.inputTextures', async () => {
    const report = await checkCatalogInputTextures(REPO_ROOT)
    assert.deepEqual(report.globalProblems, [])
    assert.equal(report.checkedParams, 186)
    assert.equal(report.checkedEffects.filter(id => id.startsWith('flows/')).length, 100)
    assert.deepEqual(report.failingEffects, [
        'classicNoisedeck/shapeMixer',
        'classicNoisedeck/shapes3d',
    ])
    const ratchetProblems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { inputTextures: report.failingEffects },
        skipGitCheck: true,
    })
    assert.deepEqual(ratchetProblems, [])
})

test('generate-shader-manifest reproduces the committed manifest.json exactly and preserves hasTex across renamed tex aliases', async () => {
    const built = await buildManifest(path.join(REPO_ROOT, 'shaders/effects'))
    const committed = fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/manifest.json'), 'utf8')
    assert.equal(JSON.stringify(built), committed)
    for (const id of [
        'mixer/alphaMask',
        'mixer/blendMode',
        'mixer/distortion',
        'render/pointsBillboardRender',
        'synth/cellularAutomata',
        'synth/navierStokes',
        'synth3d/heightmap3d',
    ]) {
        assert.equal(built[id]?.hasTex, true, `${id} should preserve hasTex: true`)
    }
    for (const id of [
        'filter/lighting',
        'filter/parallax',
        'mixer/channelCombine',
        'mixer/mashup',
        'points/attractor',
        'points/life',
        'render/pointsEmit',
        'synth/remap',
    ]) {
        assert.equal(built[id]?.hasTex, undefined, `${id} should not gain hasTex`)
    }
})
