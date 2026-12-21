import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import {
    EFFECTS_ROOT,
    legacyCatalogRetired,
    assertNativeCatalogIfRetired,
    readDefinitionJson,
    instantiateCatalogDefinition,
    generateWrapper,
    readEffectDefinition,
    readCatalogMetadata,
    baselineExportShapes,
    readPortableCatalog,
} from '../scripts/lib/portable-catalog.mjs'
import * as marcher from '../shaders/scripts/generate-marcher-shaders.mjs'

function withProtoProps(entries, fn) {
    const keys = Object.keys(entries)
    for (const key of keys) {
        Object.defineProperty(Object.prototype, key, {
            value: entries[key],
            writable: true,
            configurable: true,
            enumerable: true,
        })
    }
    try {
        return fn()
    } finally {
        for (const key of keys) {
            delete Object.prototype[key]
        }
    }
}

test('portable-catalog ignores inherited Object.prototype options, metadata, capabilities, starter, and includes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-unith-cat-'))
    try {
        const pkgDir = path.join(tmp, 'pkg')
        fs.mkdirSync(path.join(pkgDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(pkgDir, 'wgsl'), { recursive: true })
        const def = JSON.parse(fs.readFileSync(path.resolve('shaders/portable/examples/gradient-sweep/definition.json'), 'utf8'))
        def.includes = ['shared/does-not-exist.glsl']
        fs.writeFileSync(path.join(pkgDir, 'definition.json'), JSON.stringify(def))
        fs.cpSync(path.resolve('shaders/portable/examples/gradient-sweep/glsl'), path.join(pkgDir, 'glsl'), { recursive: true })
        fs.cpSync(path.resolve('shaders/portable/examples/gradient-sweep/wgsl'), path.join(pkgDir, 'wgsl'), { recursive: true })

        const baselinePath = path.join(tmp, 'baseline.json')
        fs.writeFileSync(baselinePath, JSON.stringify({
            effectIds: ['synth/noise'],
            exportKinds: [['synth/noise', 'instance']],
            metadata: {},
        }))

        const wavesPath = path.join(tmp, 'waves.json')
        fs.writeFileSync(wavesPath, JSON.stringify({}))

        const minimalDef = readDefinitionJson(path.resolve('shaders/effects/synth/noise'), { catalog: true }).definition
        const plainDef = structuredClone(minimalDef)
        delete plainDef.starter
        delete plainDef.capabilities

        withProtoProps(
            {
                through: 'E',
                allowLegacyCatalog: true,
                catalog: true,
                includes: ['shared/does-not-exist-polluted.glsl'],
                'synth/noise': { classes: ['PollutedSubclass'] },
                classes: ['PollutedClass'],
            },
            () => {
                assert.equal(legacyCatalogRetired(wavesPath), false)
                assert.doesNotThrow(() => assertNativeCatalogIfRetired(EFFECTS_ROOT, {}))

                const nonCatalog = readDefinitionJson(pkgDir, {})
                assert.deepEqual(nonCatalog.diagnostics, [])

                const catalogRead = readDefinitionJson(path.resolve('shaders/effects/synth/noise'), { catalog: true })
                assert.deepEqual(catalogRead.diagnostics, [])

                const { shapes } = baselineExportShapes(baselinePath)
                assert.equal(shapes.get('synth/noise')?.className, undefined)
            },
        )

        withProtoProps(
            {
                capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
                starter: true,
                className: 'PollutedNamedEffect',
            },
            () => {
                const wrapper = generateWrapper({ definition: plainDef, exportKind: 'instance' })
                assert.doesNotMatch(wrapper, /PollutedNamedEffect/)
                assert.doesNotMatch(wrapper, /composeCatalogCapabilities/)
                assert.doesNotMatch(wrapper, /super\(\{"starter":true\}\)/)

                const inst = instantiateCatalogDefinition({ definition: plainDef, exportKind: 'instance' })
                assert.equal(inst.constructor.name, 'Effect')
            },
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('portable-catalog fails closed on malformed waves, baseline metadata, and non-object options/shapes', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-unith-fail-'))
    try {
        const arrayWaves = path.join(tmp, 'waves-array.json')
        fs.writeFileSync(arrayWaves, '[]')
        assert.throws(() => legacyCatalogRetired(arrayWaves), TypeError)

        const badClassesBaseline = path.join(tmp, 'baseline-bad-classes.json')
        fs.writeFileSync(badClassesBaseline, JSON.stringify({
            effectIds: ['synth/noise'],
            exportKinds: [['synth/noise', 'instance']],
            metadata: { 'synth/noise': { classes: 'NotAnArray' } },
        }))
        assert.throws(() => baselineExportShapes(badClassesBaseline), TypeError)

        const badMetaBaseline = path.join(tmp, 'baseline-bad-meta.json')
        fs.writeFileSync(badMetaBaseline, JSON.stringify({
            effectIds: ['synth/noise'],
            exportKinds: [['synth/noise', 'instance']],
            metadata: ['not-an-object'],
        }))
        assert.throws(() => baselineExportShapes(badMetaBaseline), TypeError)

        const missingKindsBaseline = path.join(tmp, 'baseline-missing-kinds.json')
        fs.writeFileSync(missingKindsBaseline, JSON.stringify({ effectIds: [] }))
        withProtoProps({ exportKinds: [['synth/noise', 'instance']] }, () => {
            assert.throws(() => baselineExportShapes(missingKindsBaseline), TypeError)
        })

        assert.throws(() => assertNativeCatalogIfRetired(EFFECTS_ROOT, null), TypeError)
        assert.throws(() => assertNativeCatalogIfRetired(EFFECTS_ROOT, []), TypeError)
        assert.throws(() => readDefinitionJson(path.resolve('shaders/effects/synth/noise'), null), TypeError)
        assert.throws(() => readEffectDefinition(path.resolve('shaders/effects/synth/noise'), []), TypeError)
        await assert.rejects(() => readCatalogMetadata(path.resolve('shaders/effects/synth/noise'), null), TypeError)
        await assert.rejects(() => readPortableCatalog([]), TypeError)
        assert.throws(() => instantiateCatalogDefinition(null), TypeError)
        assert.throws(() => generateWrapper([]), TypeError)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate-marcher-shaders rejects inherited recipe fields, sparse sections, and invalid CLI flags', () => {
    withProtoProps(
        {
            header: '/* inherited */',
            sections: ['void main() {}'],
        },
        () => {
            assert.throws(() => marcher.emitGLSL({}), TypeError)
            assert.throws(() => marcher.emitWGSL({}), TypeError)
        },
    )

    assert.throws(() => marcher.emitGLSL(null), TypeError)
    assert.throws(() => marcher.emitWGSL([]), TypeError)

    const sparse = new Array(2)
    sparse[0] = 'void main() {}'
    assert.throws(() => marcher.emitGLSL({ header: '/* h */', sections: sparse }), TypeError)
    assert.throws(() => marcher.emitWGSL({ header: '/* h */', sections: sparse }), TypeError)

    assert.equal(typeof marcher.parseMarcherArgs, 'function')
    assert.throws(() => marcher.parseMarcherArgs('not-an-array'), TypeError)
    const sparseArgv = new Array(1)
    assert.throws(() => marcher.parseMarcherArgs(sparseArgv), TypeError)
    const sparseOutDir = ['--out-dir']
    sparseOutDir.length = 2
    assert.throws(() => marcher.parseMarcherArgs(sparseOutDir), TypeError)
    assert.throws(() => marcher.parseMarcherArgs([42]), TypeError)
    assert.throws(() => marcher.parseMarcherArgs(['--out-dir', 42]), TypeError)
    assert.throws(() => marcher.parseMarcherArgs(['--check', '--check']), /Duplicate/)
    assert.throws(() => marcher.parseMarcherArgs(['--out-dir', 'a', '--out-dir=b']), /Duplicate/)
    assert.throws(() => marcher.parseMarcherArgs(['--out-dir', '--check']), /--out-dir/)
    assert.throws(() => marcher.parseMarcherArgs(['--out-dir=--check']), /--out-dir/)
    assert.throws(() => marcher.parseMarcherArgs(['--out-dir=   ']), /--out-dir/)
    assert.throws(() => marcher.parseMarcherArgs(['--out-dir', 'bad\0dir']), /NUL/)
    assert.throws(() => marcher.parseMarcherArgs(['--bogus']), /Unknown/)

    assert.throws(() => marcher.parseMarcherArgs([]), /--out-dir/)
    assert.throws(() => marcher.parseMarcherArgs(['--out-dir', new URL('../', import.meta.url).pathname]), /--out-dir/)
    assert.equal(marcher.parseMarcherArgs(['--check']).checkOnly, true)
    const parsed = marcher.parseMarcherArgs(['--check', '--out-dir=tmp-out'])
    assert.equal(parsed.checkOnly, true)
    assert.equal(parsed.outDir, path.resolve('tmp-out'))

    const missingOut = spawnSync(
        process.execPath,
        ['shaders/scripts/generate-marcher-shaders.mjs', '--out-dir'],
        { encoding: 'utf8' },
    )
    assert.equal(missingOut.status, 2, `expected exit 2 for missing --out-dir value, got ${missingOut.status}: ${missingOut.stderr}`)

    const unknownFlag = spawnSync(
        process.execPath,
        ['shaders/scripts/generate-marcher-shaders.mjs', '--unknown-flag'],
        { encoding: 'utf8' },
    )
    assert.equal(unknownFlag.status, 2, `expected exit 2 for unknown flag, got ${unknownFlag.status}: ${unknownFlag.stderr}`)

    const duplicateFlag = spawnSync(
        process.execPath,
        ['shaders/scripts/generate-marcher-shaders.mjs', '--check', '--check'],
        { encoding: 'utf8' },
    )
    assert.equal(duplicateFlag.status, 2, `expected exit 2 for duplicate --check, got ${duplicateFlag.status}: ${duplicateFlag.stderr}`)
})

test('portable-catalog rejects sparse arrays in baselineExportShapes, generateWrapper, and readDefinitionJson', (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-cat-sparse-'))
    try {
        const baselinePath = path.join(tmp, 'baseline.json')
        fs.writeFileSync(baselinePath, '{}')
        const realParse = JSON.parse
        const sparseKinds = new Array(1)
        const sparsePair = new Array(2)
        sparsePair[1] = 'instance'
        const sparseClasses = new Array(1)
        const sparseEffectIds = new Array(1)
        const def = JSON.parse(fs.readFileSync(path.resolve('shaders/portable/examples/gradient-sweep/definition.json'), 'utf8'))
        const sparseIncludes = new Array(1)
        const cases = [
            { effectIds: ['synth/noise'], exportKinds: sparseKinds, metadata: {} },
            { effectIds: ['synth/noise'], exportKinds: [sparsePair], metadata: {} },
            { effectIds: ['synth/noise'], exportKinds: [['synth/noise', 'instance']], metadata: { 'synth/noise': { classes: sparseClasses } } },
            { effectIds: sparseEffectIds, exportKinds: [['synth/noise', 'instance']], metadata: {} },
        ]
        let idx = 0
        t.mock.method(JSON, 'parse', (...args) => {
            if (args[0] === '{}') return cases[idx++]
            if (args[0] === '{"marker":"sparse-inc"}') return { ...def, includes: sparseIncludes }
            return realParse(...args)
        })
        withProtoProps({ 0: ['synth/noise', 'instance'] }, () => {
            assert.throws(() => baselineExportShapes(baselinePath), TypeError)
            assert.throws(() => baselineExportShapes(baselinePath), TypeError)
        })
        withProtoProps({ 0: 'PollutedClass' }, () => {
            const { shapes } = baselineExportShapes(baselinePath)
            assert.equal(shapes.get('synth/noise')?.className, undefined)
        })
        withProtoProps({ 0: 'synth/polluted' }, () => {
            assert.throws(() => baselineExportShapes(baselinePath), TypeError)
        })
        const sparseArr = new Array(600).fill('repeated-payload-entry')
        delete sparseArr[0]
        const wrapper = generateWrapper({
            exportKind: 'instance',
            definition: { func: 'testFx', globals: {}, arr: sparseArr },
        })
        assert.ok(!wrapper.includes('(() => {'), 'sparse arrays must not be compacted by generateWrapper')
        const sparseIncludesPkg = path.join(tmp, 'pkg-sparse-inc')
        fs.mkdirSync(path.join(sparseIncludesPkg, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(sparseIncludesPkg, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(sparseIncludesPkg, 'definition.json'), '{"marker":"sparse-inc"}')
        fs.cpSync(path.resolve('shaders/portable/examples/gradient-sweep/glsl'), path.join(sparseIncludesPkg, 'glsl'), { recursive: true })
        fs.cpSync(path.resolve('shaders/portable/examples/gradient-sweep/wgsl'), path.join(sparseIncludesPkg, 'wgsl'), { recursive: true })
        withProtoProps({ 0: 'shared/polluted-sparse.glsl' }, () => {
            const loaded = readDefinitionJson(sparseIncludesPkg, { catalog: true })
            assert.equal(loaded.diagnostics.some(d => d.path === 'shared/polluted-sparse.glsl'), false)
        })
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate-marcher-shaders exports isDirectEntry with string/NUL guards and preflights non-directory outDir and directory targets', () => {
    assert.equal(typeof marcher.isDirectEntry, 'function')
    assert.equal(marcher.isDirectEntry(123), false)
    assert.equal(marcher.isDirectEntry(null), false)
    assert.equal(marcher.isDirectEntry(''), false)
    assert.equal(marcher.isDirectEntry(Buffer.from('shaders/scripts/generate-marcher-shaders.mjs')), false)
    assert.equal(marcher.isDirectEntry(new URL('file:///tmp/generate-marcher-shaders.mjs')), false)
    assert.equal(marcher.isDirectEntry('/tmp/generate-marcher-shaders\0.mjs'), false)
    assert.equal(marcher.isDirectEntry(path.resolve('shaders/scripts/generate-marcher-shaders.mjs')), true)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-marcher-preflight-'))
    try {
        const fileOut = path.join(tmp, 'not-a-dir')
        fs.writeFileSync(fileOut, 'block')
        const fileOutRes = spawnSync(
            process.execPath,
            ['shaders/scripts/generate-marcher-shaders.mjs', '--out-dir', fileOut],
            { encoding: 'utf8' },
        )
        assert.equal(fileOutRes.status, 2, `expected exit 2 for file-backed --out-dir, got ${fileOutRes.status}: ${fileOutRes.stderr}`)
        assert.match(fileOutRes.stderr, /not a directory/i)

        const dirTargetRoot = path.join(tmp, 'dir-target')
        const targetDir = path.join(dirTargetRoot, 'shaders/effects/render/render3d/glsl/render3d.glsl')
        fs.mkdirSync(targetDir, { recursive: true })
        const dirTargetRes = spawnSync(
            process.execPath,
            ['shaders/scripts/generate-marcher-shaders.mjs', '--check', '--out-dir', dirTargetRoot],
            { encoding: 'utf8' },
        )
        assert.equal(dirTargetRes.status, 2, `expected exit 2 for directory target in --check, got ${dirTargetRes.status}: ${dirTargetRes.stderr}`)
        assert.match(dirTargetRes.stderr, /not a regular file/i)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
