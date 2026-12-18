// Portable's developer tools in Noisemaker. The relocation map
// (shaders/tests/fixtures/portable/relocation-map.json) lists every path of
// Portable's tree at its recorded SHA, `git ls-tree -r --name-only <sha>`, each
// with its Noisemaker destination or the reason it has none. The vendored
// shade-mcp tree is one entry, vendor/shade-mcp/, because Noisemaker vendors
// shade-mcp itself and each shade-mcp release changes those paths.
//
// The catalog reader and the generated definition.js modules
// (scripts/lib/portable-catalog.mjs, scripts/migrate-portable-effects.mjs)
// are checked on the catalog itself and on a mixed fixture catalog
// (shaders/tests/fixtures/portable/catalog/): a version 2 definition.json with
// its generated module, which holds every field and pass control the reduced
// Shade projection used to drop, and a legacy definition.js. The fixture's
// generated definition.js is compared as text and never imported, because its
// relative import resolves only at shaders/effects/<namespace>/<name>/.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { build as esbuild } from 'esbuild'
import {
    EFFECTS_ROOT, GENERATED_HEADER, baselineExportShapes, definedMethods, generateWrapper, instantiateCatalogDefinition,
    legacyCatalogRetired, readCatalogMetadata, readDefinitionJson, readPortableCatalog,
} from '../../scripts/lib/portable-catalog.mjs'
import { buildManifest } from '../scripts/generate-shader-manifest.mjs'
import {
    PINNED_LEGACY_SHADE_PROJECTION_IDS, SHADE_PROJECTION_RELATIVE, exportReferenceSource, extractTarArchive,
    isolatedGitEnv, recordConsumers, recordEffects,
} from '../../scripts/audit-portable-migration.mjs'
import { convertEffects, wrapperDrift } from '../../scripts/migrate-portable-effects.mjs'
import { computeFileHash, computeParitySourceHash, paritySourceFiles } from '../../scripts/lib/shader-parity-attestation.mjs'
import { W25_WAVES_RELATIVE, readW25Waves } from '../../scripts/lib/w25-waves.mjs'
import { checkPinBatch, classifyPinReplacement, verifyPinReplacement } from '../scripts/pin-effect-pixels.mjs'
import { bundleResults } from './test_portable_bundle_render.mjs'
import { normalizePortableDefinition, toPortablePackage } from '../src/portable/definition.js'
import { capabilityUseOf } from '../src/portable/capabilities.js'
import { composeCatalogCapabilities } from '../src/portable/instantiate.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { auditSchemaLoss, definitionSchema, loadCompleteDefinition, loadUpstreamProjection } from './definition-schema.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const MAP = JSON.parse(fs.readFileSync(path.join(ROOT, 'shaders/tests/fixtures/portable/relocation-map.json'), 'utf8'))
const FIXTURE_CATALOG = path.join(ROOT, 'shaders/tests/fixtures/portable/catalog')
const BASELINE = JSON.parse(fs.readFileSync(path.join(ROOT, 'shaders/tests/fixtures/portable/catalog-baseline.json'), 'utf8'))
const FIXTURE_VOLUME = path.join(FIXTURE_CATALOG, 'filter3d/fixtureVolume')
const FIXTURE_SHAPES = new Map([['filter3d/fixtureVolume', { exportKind: 'instance' }]])

// A copy of a fixture effect under a temporary catalog root, as <root>/<id>/.
function copyEffect(root, id, from) {
    const to = path.join(root, ...id.split('/'))
    fs.cpSync(from, to, { recursive: true })
    return to
}

// A catalog effect's legacy directory, as the baseline's source holds it,
// under a temporary catalog root as <root>/<id>/.
function legacyEffect(root, id) {
    const archive = spawnSync('git', ['-C', ROOT, 'archive', '--format=tar', BASELINE.sourceSha, `shaders/effects/${id}`], { maxBuffer: 1 << 28 })
    assert.equal(archive.status, 0, `git archive of ${id}: ${archive.stderr}`)
    const extracted = fs.mkdtempSync(path.join(path.dirname(root), 'legacy-'))
    extractTarArchive(archive.stdout, extracted)
    return copyEffect(root, id, path.join(extracted, 'shaders/effects', ...id.split('/')))
}

// Import a generated module as the runtime would, with its imports of the
// engine pointed at this checkout from wherever the module is written.
async function importGenerated(text, dir) {
    const file = path.join(dir, `generated-${process.hrtime.bigint()}.mjs`)
    fs.writeFileSync(file, text.replace(/'\.\.\/\.\.\/\.\.\/src\/([^']+)'/g,
        (_, relative) => JSON.stringify(pathToFileURL(path.join(ROOT, 'shaders/src', relative)).href)))
    const exported = (await import(pathToFileURL(file).href)).default
    return typeof exported === 'function' ? new exported() : exported
}

test('the relocation map gives every Portable path a destination that exists, or the reason it has none', () => {
    assert.equal(MAP.source?.repository, 'https://github.com/noisefactorllc/portable')
    assert.match(MAP.source?.sha ?? '', /^[0-9a-f]{40}$/, 'the map records the Portable commit its paths are from')
    const entries = Object.entries(MAP.paths ?? {})
    assert.ok(entries.length > 0, 'the map lists paths')
    const problems = []
    for (const [source, entry] of entries) {
        const keys = Object.keys(entry ?? {}).sort()
        if (keys.length !== 1 || !['destination', 'reason'].includes(keys[0])) {
            problems.push(`${source}: has ${JSON.stringify(keys)}, not one destination or one reason`)
            continue
        }
        const value = entry[keys[0]]
        if (typeof value !== 'string' || value.trim() === '') {
            problems.push(`${source}: its ${keys[0]} is empty`)
            continue
        }
        if (keys[0] === 'destination') {
            const target = path.join(ROOT, value)
            const stat = fs.existsSync(target) ? fs.statSync(target) : null
            if (!stat) problems.push(`${source}: its destination ${value} does not exist`)
            else if (value.endsWith('/') ? !stat.isDirectory() : !stat.isFile()) {
                problems.push(`${source}: its destination ${value} is not a ${value.endsWith('/') ? 'directory' : 'file'}`)
            }
        }
    }
    assert.deepEqual(problems, [])
})

test('the relocation map holds the paths that other repositories consume, and Portable\'s workflows', () => {
    const paths = Object.keys(MAP.paths)
    // shade-mcp's CI reads the starter effect and the two-effect workspace.
    for (const file of ['definition.json', 'help.md', 'glsl/gradientSweep.glsl', 'wgsl/gradientSweep.wgsl']) {
        assert.ok(paths.includes(`effect/${file}`), `effect/${file}`)
    }
    assert.ok(paths.includes('fixtures/two-effect-workspace.json'))
    for (const workflow of ['pull-shade-mcp.yml', 'release-notify.yml', 'docs.yml', 'test.yml', 'dependabot-auto-merge.yml']) {
        assert.ok(paths.includes(`.github/workflows/${workflow}`), workflow)
    }
    assert.ok(paths.includes('.github/dependabot.yml'))
    const vendored = paths.filter(file => file.startsWith('vendor/'))
    assert.deepEqual(vendored, ['vendor/shade-mcp/'], 'the vendored tree is one entry')
})

test('the catalog reader reads a definition.json first, and a legacy definition.js only when allowed and listed', async () => {
    const entries = await readPortableCatalog({ effectsRoot: FIXTURE_CATALOG, allowLegacyCatalog: true, legacyIds: ['synth/fixtureLegacy'], exportShapes: FIXTURE_SHAPES })
    assert.deepEqual(entries.map(entry => [entry.effectId, entry.source, entry.exportKind]),
        [['filter3d/fixtureVolume', 'json', 'instance'], ['synth/fixtureLegacy', 'legacy', 'instance']], 'sorted by ID')
    const volume = entries[0]
    for (const field of ['textures', 'outputTex3d', 'outputGeo', 'uniformLayout', 'uniformLayouts', 'defaultProgram']) {
        assert.ok(volume.definition[field] !== undefined, `the JSON effect's metadata keeps ${field}`)
    }
    assert.deepEqual(Object.keys(volume.shaders).sort(), ['fill', 'splat'])
    await assert.rejects(() => readPortableCatalog({ effectsRoot: FIXTURE_CATALOG, exportShapes: FIXTURE_SHAPES }),
        /synth\/fixtureLegacy: has no definition\.json, and the legacy catalog is not allowed/)
    await assert.rejects(() => readPortableCatalog({ effectsRoot: FIXTURE_CATALOG, allowLegacyCatalog: true, legacyIds: [], exportShapes: FIXTURE_SHAPES }),
        /synth\/fixtureLegacy: its definition\.js is not one of the catalog's own, so it is not run/)
    const catalog = await readPortableCatalog(legacyCatalogRetired() ? {} : { allowLegacyCatalog: true })
    assert.deepEqual(catalog.map(entry => entry.effectId), baselineExportShapes().effectIds.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        'the repository catalog reads as the baseline lists it')
})

test('a definition.js beside a definition.json must be the module generated from it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-catalog-'))
    try {
        const dir = copyEffect(root, 'filter3d/fixtureVolume', FIXTURE_VOLUME)
        assert.deepEqual(wrapperDrift({ effectsRoot: root, shapes: FIXTURE_SHAPES }), [], 'the fixture module is current')
        await readPortableCatalog({ effectsRoot: root, exportShapes: FIXTURE_SHAPES })
        fs.appendFileSync(path.join(dir, 'definition.js'), '// an edit by hand\n')
        assert.deepEqual(wrapperDrift({ effectsRoot: root, shapes: FIXTURE_SHAPES }).map(entry => entry.effectId), ['filter3d/fixtureVolume'])
        await assert.rejects(() => readPortableCatalog({ effectsRoot: root, exportShapes: FIXTURE_SHAPES }),
            /filter3d\/fixtureVolume: definition\.js is not the module generated from definition\.json/)
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('the generated module of a definition embeds it as a literal, imports no JSON, and exports the effect the reader reads', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-generated-'))
    try {
        const read = readDefinitionJson(FIXTURE_VOLUME)
        assert.deepEqual(read.diagnostics, [])
        for (const exportKind of ['instance', 'class']) {
            const shape = { exportKind, className: exportKind === 'class' ? 'FixtureVolume' : undefined }
            const text = generateWrapper({ definition: read.definition, ...shape })
            assert.doesNotMatch(text, /\.json['"]|with\s*\{\s*type/, 'no JSON module is imported')
            const instance = await importGenerated(text, root)
            assert.equal(exportKind === 'class' ? Object.getPrototypeOf(instance).constructor.name : 'Effect', exportKind === 'class' ? 'FixtureVolume' : instance.constructor.name)
            assert.deepEqual(definitionSchema(instance), definitionSchema(instantiateCatalogDefinition({ definition: read.definition, ...shape })), `${exportKind}: the module and the reader agree`)
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('each catalog effect that converts reads the same from its version 2 JSON as from its definition.js', async () => {
    const { shapes, effectIds } = baselineExportShapes()
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-convert-'))
    const refused = {}
    try {
        for (const id of effectIds) {
            const dir = path.join(EFFECTS_ROOT, ...id.split('/'))
            const exported = (await import(pathToFileURL(path.join(dir, 'definition.js')).href)).default
            const instance = typeof exported === 'function' ? new exported() : exported
            const spatial = instance.feature === 'effects.spatialCamera'
            const methods = definedMethods(instance)
            if (spatial) {
                assert.deepEqual(methods, ['onUpdate'], `${id}: only the generated camera hook`)
            } else if (methods.length) { refused[id] = 'methods'; continue }
            const before = definitionSchema(instance)
            const out = path.join(root, ...id.split('/'))
            fs.mkdirSync(out, { recursive: true })
            for (const language of ['glsl', 'wgsl']) {
                if (fs.existsSync(path.join(dir, language))) fs.cpSync(path.join(dir, language), path.join(out, language), { recursive: true })
            }
            const json = toPortablePackage(structuredClone(before))
            if (before.paramAliases !== undefined) json.paramAliases = before.paramAliases
            const nativeJsonPath = path.join(dir, 'definition.json')
            assert.ok(!spatial || fs.existsSync(nativeJsonPath), `${id}: spatial effects require a native declaration`)
            if (fs.existsSync(nativeJsonPath)) {
                const nativeJson = JSON.parse(fs.readFileSync(nativeJsonPath, 'utf8'))
                if (Array.isArray(nativeJson.includes) && nativeJson.includes.length > 0) json.includes = nativeJson.includes
                // The provider consumes the declaration when it installs onUpdate.
                // Carry it through the round trip alongside the live fields.
                if (spatial) {
                    assert.deepEqual(nativeJson.capabilities, [{ id: 'noisemaker/program-camera', version: 1 }], id)
                    json.capabilities = nativeJson.capabilities
                }
            }
            fs.writeFileSync(path.join(out, 'definition.json'), JSON.stringify(json, null, 4))
            const read = readDefinitionJson(out, { catalog: true })
            if (read.diagnostics.length) { refused[id] = 'does not load'; continue }
            const after = definitionSchema(instantiateCatalogDefinition({ definition: read.definition, ...shapes.get(id) }))
            if (!isDeepStrictEqual(after, before)) {
                refused[id] = Object.keys({ ...before, ...after }).filter(key => !isDeepStrictEqual(before[key], after[key])).sort().join(',')
                continue
            }
            const generated = await importGenerated(generateWrapper({ definition: read.definition, ...shapes.get(id) }), out)
            assert.deepEqual(definitionSchema(generated), before, `${id}: its generated module exports the same effect`)
            if (spatial) {
                assert.deepEqual(definedMethods(generated), methods, id)
                for (const effect of [instance, generated]) {
                    assert.throws(() => effect.onUpdate({ uniforms: {} }), {
                        code: 'ERR_PORTABLE_EXECUTION_CAPABILITY', capability: 'noisemaker/program-camera', uniform: 'viewMatrix',
                    }, `${id}: the camera guard survives conversion`)
                }
            }
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
    // Provider behavior in prototype methods remains outside the JSON declaration.
    assert.deepEqual(refused, {
        'render/meshRender': 'methods',
        'render/pointsBillboardRender': 'methods',
        'render/pointsRender': 'methods',
        'render/renderLandscape3d': 'methods',
        'render/renderLit3d': 'methods',
        'synth/media': 'methods',
    })
})

test('the particle effects convert with their deprecated parameter names, which only the catalog context accepts', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-aliases-'))
    try {
        // A copy of the engine's source beside the effects, as their modules import it.
        fs.cpSync(path.join(ROOT, 'shaders/src'), path.join(root, 'shaders/src'), { recursive: true })
        const effectsRoot = path.join(root, 'shaders/effects')
        const ids = ['points/dla', 'points/flow', 'points/physarum']
        const before = {}
        for (const id of ids) {
            const dir = legacyEffect(effectsRoot, id)
            const exported = (await import(`${pathToFileURL(path.join(dir, 'definition.js')).href}?${process.hrtime.bigint()}`)).default
            before[id] = definitionSchema(typeof exported === 'function' ? new exported() : exported)
            assert.deepEqual(before[id].paramAliases, { fieldTex: 'heightTex' }, `${id} keeps saved programs that name fieldTex working`)
        }
        const { shapes } = baselineExportShapes()
        assert.deepEqual(await convertEffects(ids, { effectsRoot, shapes }), ids)
        for (const id of ids) {
            const dir = path.join(effectsRoot, ...id.split('/'))
            const json = JSON.parse(fs.readFileSync(path.join(dir, 'definition.json'), 'utf8'))
            assert.equal(json.version, 2)
            assert.deepEqual(json.paramAliases, { fieldTex: 'heightTex' }, `${id}: the JSON carries the alias`)
            const exported = (await import(`${pathToFileURL(path.join(dir, 'definition.js')).href}?${process.hrtime.bigint()}`)).default
            const expected = structuredClone(before[id])
            for (const tex of Object.values(expected.textures ?? {})) {
                for (const dim of [tex?.width, tex?.height]) {
                    if (dim && typeof dim === 'object') delete dim.inherit
                }
            }
            for (const tex of Object.values(json.textures ?? {})) {
                for (const dim of [tex?.width, tex?.height]) {
                    if (dim && typeof dim === 'object') assert.equal(dim.inherit, undefined, `${id}: inert inherit stripped from definition.json`)
                }
            }
            assert.deepEqual(definitionSchema(typeof exported === 'function' ? new exported() : exported), expected, `${id}: the generated module is the same effect with inert inherit stripped and aliases included`)
            assert.deepEqual(readDefinitionJson(dir).diagnostics.map(entry => `${entry.code}@${entry.path}`), ['unsupported-field@paramAliases'],
                `${id}: as a package from anyone else, it is refused for the alias`)
        }
        assert.deepEqual(wrapperDrift({ effectsRoot, shapes }), [])
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('the generated module of an effect that declares capabilities has the legacy class, methods, fields and capability use', async () => {
    // The version 2 packages of the four built-ins whose behavior is a
    // provider's, from the provider pin check, read as catalog definitions in
    // their own namespaces. The catalog itself is not converted.
    const { shapes } = baselineExportShapes()
    const chain = value => {
        const names = []
        for (let proto = Object.getPrototypeOf(value); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) names.push(proto.constructor.name)
        return names
    }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-providers-'))
    try {
        for (const [fixture, id] of [['filter-fibers', 'filter/fibers'], ['filter-scratches', 'filter/scratches'], ['filter-strayHair', 'filter/strayHair'], ['synth-media', 'synth/media']]) {
            const read = readDefinitionJson(path.join(ROOT, 'shaders/tests/fixtures/portable/providers', fixture), { catalog: true })
            assert.deepEqual(read.diagnostics, [], fixture)
            const definition = { ...read.definition, namespace: id.split('/')[0] }
            const shape = { definition, ...shapes.get(id) }
            const text = generateWrapper(shape)
            assert.doesNotMatch(text, /\.json['"]/, `${id}: no JSON module is imported`)
            const generatedExport = await (async () => {
                const file = path.join(root, `${fixture}.mjs`)
                fs.writeFileSync(file, text.replace(/'\.\.\/\.\.\/\.\.\/src\/([^']+)'/g,
                    (_, relative) => JSON.stringify(pathToFileURL(path.join(ROOT, 'shaders/src', relative)).href)))
                return (await import(pathToFileURL(file).href)).default
            })()
            const generated = typeof generatedExport === 'function' ? new generatedExport() : generatedExport
            const instantiated = instantiateCatalogDefinition(shape)
            assert.deepEqual(definitionSchema(instantiated), definitionSchema(generated), `${id}: the reader builds what the module exports`)
            assert.deepEqual(definedMethods(instantiated), definedMethods(generated))
            assert.deepEqual(Object.keys(instantiated), Object.keys(generated), `${id}: the reader's own properties, in the same order`)
            if (id === 'synth/media') {
                const exported = (await import(pathToFileURL(path.join(EFFECTS_ROOT, ...id.split('/'), 'definition.js')).href)).default
                assert.equal(typeof generatedExport, typeof exported, `${id}: the same export kind`)
                const legacy = typeof exported === 'function' ? new exported() : exported
                assert.deepEqual(chain(generated), chain(legacy), `${id}: the same class chain`)
                assert.deepEqual(definedMethods(generated), definedMethods(legacy), `${id}: the same methods`)
                assert.deepEqual(definitionSchema(generated), definitionSchema(legacy), `${id}: the same fields`)
                assert.deepEqual(Object.keys(generated), Object.keys(legacy), `${id}: the same own properties, in the same order`)
                assert.deepEqual(capabilityUseOf(generated), capabilityUseOf(legacy), `${id}: the same capability use`)
                // The provider's method and hooks act on the effect as the legacy class's do.
                for (const effect of [generated, legacy]) {
                    effect.onInit()
                    effect.setMediaDimensions(320, 180)
                }
                assert.deepEqual(generated.onUpdate({}), legacy.onUpdate({}), 'media: the same uniforms after setMediaDimensions')
                assert.deepEqual(generated.state, legacy.state, 'media: the same state')
            } else {
                assert.deepEqual(definedMethods(generated), ['asyncInit'], `${id}: provider fixture exposes asyncInit`)
                assert.deepEqual(capabilityUseOf(generated), { dependencies: ['seed', 'density'], resources: [] }, `${id}: provider fixture capability use`)
            }
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

// A copy of the engine's source and data beside an effects tree, as the
// effects' modules import them.
function engineTree(prefix) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    try {
        fs.cpSync(path.join(ROOT, 'shaders/src'), path.join(root, 'shaders/src'), { recursive: true })
        fs.cpSync(path.join(ROOT, 'share'), path.join(root, 'share'), { recursive: true })
    } catch (error) {
        fs.rmSync(root, { recursive: true, force: true })
        throw error
    }
    return { root, effectsRoot: path.join(root, 'shaders/effects') }
}

for (const [id, fixtureDir, providerId, absentProvider] of [
    ['synth/media', path.join(EFFECTS_ROOT, 'synth/media'), 'noisemaker/media-dimensions', 'worm-overlay'],
    ['filter/fibers', path.join(ROOT, 'shaders/tests/fixtures/portable/providers/filter-fibers'), 'noisemaker/worm-overlay', 'media-dimensions'],
    ['filter/scratches', path.join(ROOT, 'shaders/tests/fixtures/portable/providers/filter-scratches'), 'noisemaker/worm-overlay', 'media-dimensions'],
    ['filter/strayHair', path.join(ROOT, 'shaders/tests/fixtures/portable/providers/filter-strayHair'), 'noisemaker/worm-overlay', 'media-dimensions'],
]) {
    test(`a generated capability shim imports only its declared provider: ${id}`, async () => {
        const { root, effectsRoot } = engineTree('portable-provider-import-')
        try {
            fs.rmSync(path.join(root, 'shaders/src/portable/providers', `${absentProvider}.js`))
            if (absentProvider === 'worm-overlay') fs.rmSync(path.join(root, 'shaders/src/cpu/wormTracer.js'))
            const read = readDefinitionJson(fixtureDir, { catalog: true })
            assert.deepEqual(read.diagnostics, [])
            const definition = { ...read.definition, namespace: id.split('/')[0] }
            const text = generateWrapper({ definition, ...baselineExportShapes().shapes.get(id) })
            const directory = path.join(effectsRoot, id)
            fs.mkdirSync(directory, { recursive: true })
            const file = path.join(directory, 'definition.js')
            fs.writeFileSync(file, text)
            const exported = (await import(pathToFileURL(file).href)).default
            const effect = typeof exported === 'function' ? new exported() : exported
            const { defaultCapabilityRegistry, capabilityUseOf: useOf } = await import(pathToFileURL(path.join(root, 'shaders/src/portable/capabilities.js')).href)
            assert.deepEqual(defaultCapabilityRegistry.list().map(({ id, version }) => [id, version]), [[providerId, 1]])
            const registered = defaultCapabilityRegistry.get(providerId, 1)
            const duplicate = path.join(directory, 'definition-again.js')
            fs.writeFileSync(duplicate, text)
            await import(pathToFileURL(duplicate).href)
            assert.equal(defaultCapabilityRegistry.get(providerId, 1), registered, 'another shim keeps the registered provider')
            if (id === 'synth/media') {
                effect.onInit()
                effect.setMediaDimensions(320, 180)
                assert.deepEqual(effect.onUpdate({}), { imageSize: [320, 180] })
                assert.equal(useOf(effect), null)
            } else {
                assert.equal(typeof effect.asyncInit, 'function')
                assert.deepEqual(useOf(effect), { dependencies: ['seed', 'density'], resources: [] })
            }
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })
}

test('generated capability shims preserve pre-registered providers and the engine index in either import order', async () => {
    for (const coreFirst of [false, true]) {
        const { root, effectsRoot } = engineTree('portable-provider-order-')
        try {
            const source = relative => pathToFileURL(path.join(root, 'shaders/src', relative)).href
            const { defaultCapabilityRegistry } = await import(source('portable/capabilities.js'))
            const { mediaDimensionsProvider } = await import(source('portable/providers/media-dimensions.js'))
            let creations = 0
            const registered = defaultCapabilityRegistry.register({ ...mediaDimensionsProvider, create(input) {
                creations++
                return mediaDimensionsProvider.create(input)
            } })
            const index = source('portable/providers/index.js')
            if (coreFirst) await import(index)
            const read = readDefinitionJson(path.join(EFFECTS_ROOT, 'synth/media'), { catalog: true })
            assert.deepEqual(read.diagnostics, [])
            const directory = path.join(effectsRoot, 'synth/media')
            fs.mkdirSync(directory, { recursive: true })
            const file = path.join(directory, 'definition.js')
            fs.writeFileSync(file, generateWrapper({ definition: read.definition, ...baselineExportShapes().shapes.get('synth/media') }))
            const Media = (await import(pathToFileURL(file).href)).default
            const effect = new Media()
            assert.equal(creations, 1, 'the shim composes the existing provider')
            effect.onInit()
            effect.setMediaDimensions(97, 41)
            assert.deepEqual(effect.onUpdate({}), { imageSize: [97, 41] })
            if (!coreFirst) await import(index)
            assert.equal(defaultCapabilityRegistry.get('noisemaker/media-dimensions', 1), registered)
            assert.deepEqual(defaultCapabilityRegistry.list().map(({ id }) => id).sort(),
                ['noisemaker/media-dimensions', 'noisemaker/program-camera', 'noisemaker/worm-overlay'])
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    }
})

test('channelCombine keeps starter: false from either form, without a new key, and --convert writes it', async () => {
    const { root, effectsRoot } = engineTree('portable-starter-')
    try {
        const id = 'mixer/channelCombine'
        const dir = legacyEffect(effectsRoot, id)
        const { shapes } = baselineExportShapes()
        const {
            tiling: _tiling,
            tilingReason: _tilingReason,
            samplingRadius: _samplingRadius,
            loopLevel: _loopLevel,
            globals: recordedGlobals,
            ...recordedRest
        } = BASELINE.metadata[id].definition
        // Strip Portable v2 input-texture metadata added after the pinned 1.x legacy snapshot.
        const recorded = {
            ...recordedRest,
            globals: Object.fromEntries(Object.entries(recordedGlobals).map(([k, spec]) => {
                if (spec.type !== 'surface') return [k, spec]
                const { unset: _unset, ui, ...rest } = spec
                if (!ui) return [k, rest]
                const { category: _cat, control: _ctrl, ...restUi } = ui
                return [k, { ...rest, ui: restUi }]
            })),
        }
        const load = async () => {
            const exported = (await import(`${pathToFileURL(path.join(dir, 'definition.js')).href}?${process.hrtime.bigint()}`)).default
            return typeof exported === 'function' ? new exported() : exported
        }
        for (const form of ['legacy', 'generated']) {
            if (form === 'generated') {
                assert.deepEqual(await convertEffects([id], { effectsRoot, shapes }), [id])
                const json = JSON.parse(fs.readFileSync(path.join(dir, 'definition.json'), 'utf8'))
                assert.equal(json.starter, false, '--convert writes the declared starter')
            }
            const instance = await load()
            assert.equal(instance.starter, false, `${form}: the effect declares it is not a starter`)
            assert.ok(!Object.keys(instance).includes('starter'), `${form}: starter is not one of its own keys`)
            assert.deepEqual(definitionSchema(instance), recorded, `${form}: its schema is the baseline's`)
            assert.deepEqual(structuredClone(instance).starter, undefined, `${form}: a clone of it carries no starter`)
            assert.equal((await readCatalogMetadata(dir, { exportShapes: shapes })).starter, false, `${form}: its metadata holds starter`)
            assert.equal((await buildManifest(effectsRoot, { exportShapes: shapes }))[id].starter, false, `${form}: the manifest lists it as no starter`)
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('--convert refuses an effect whose Effect config holds a key that the effect does not keep, and names it', async () => {
    const { root, effectsRoot } = engineTree('portable-dropped-')
    try {
        const dir = copyEffect(effectsRoot, 'synth/fixtureLegacy', path.join(FIXTURE_CATALOG, 'synth/fixtureLegacy'))
        const file = path.join(dir, 'definition.js')
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
            .replace("'../../../../../../src/runtime/effect.js'", "'../../../src/runtime/effect.js'")
            .replace("    func: 'fixtureLegacy',", "    func: 'fixtureLegacy',\n    unkept: 'a key the Effect constructor does not copy',"))
        const shapes = new Map([['synth/fixtureLegacy', { exportKind: 'instance' }]])
        const before = fs.readFileSync(file, 'utf8')
        await assert.rejects(convertEffects(['synth/fixtureLegacy'], { effectsRoot, shapes }),
            /synth\/fixtureLegacy: its Effect config holds unkept, which the effect does not keep, so it is not converted/)
        assert.equal(fs.existsSync(path.join(dir, 'definition.json')), false, 'no definition.json is written')
        assert.equal(fs.readFileSync(file, 'utf8'), before, 'its definition.js is unchanged')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('--convert refuses a module with what a definition.json does not hold, and leaves nothing behind when a read-back fails', async () => {
    const { root, effectsRoot } = engineTree('portable-shape-')
    try {
        const passes = "passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }]"
        const legacy = path.join(FIXTURE_CATALOG, 'synth/fixtureLegacy')
        const cases = {
            // A named export beside the default one.
            'synth/namedExport': ["import { Effect } from '../../../src/runtime/effect.js'",
                `export default new Effect({ name: 'Named', namespace: 'synth', func: 'namedExport', ${passes} })`,
                'export const RECIPE = 1'],
            // A static member of an exported class.
            'synth/staticMember': ["import { Effect } from '../../../src/runtime/effect.js'",
                `export default class StaticMember extends Effect { static VERSION = 1; name = 'Static'; namespace = 'synth'; func = 'staticMember'; ${passes.replace(':', ' =')} }`],
            // An accessor, which is no method and no field.
            'synth/accessor': ["import { Effect } from '../../../src/runtime/effect.js'",
                `export default class Accessor extends Effect { name = 'Accessor'; namespace = 'synth'; func = 'accessor'; ${passes.replace(':', ' =')}; get description() { return 'computed' } }`],
            // An own property that is not enumerable.
            'synth/hiddenField': ["import { Effect } from '../../../src/runtime/effect.js'",
                `const effect = new Effect({ name: 'Hidden', namespace: 'synth', func: 'hiddenField', ${passes} })`,
                "Object.defineProperty(effect, 'secret', { value: 1, enumerable: false })",
                'export default effect'],
        }
        const expected = { 'synth/namedExport': 'RECIPE', 'synth/staticMember': 'VERSION', 'synth/accessor': 'description', 'synth/hiddenField': 'secret' }
        const shapes = new Map([
            ['synth/namedExport', { exportKind: 'instance' }],
            ['synth/staticMember', { exportKind: 'class', className: 'StaticMember' }],
            ['synth/accessor', { exportKind: 'class', className: 'Accessor' }],
            ['synth/hiddenField', { exportKind: 'instance' }],
            // An instance export recorded as a class with no name: the
            // definition.json reads back, and the module cannot be built.
            ['synth/fixtureLegacy', { exportKind: 'class' }],
        ])
        for (const [id, lines] of Object.entries(cases)) {
            const dir = path.join(effectsRoot, ...id.split('/'))
            fs.cpSync(path.join(legacy, 'glsl'), path.join(dir, 'glsl'), { recursive: true })
            fs.cpSync(path.join(legacy, 'wgsl'), path.join(dir, 'wgsl'), { recursive: true })
            fs.writeFileSync(path.join(dir, 'definition.js'), `${lines.join('\n')}\n`)
        }
        const fixture = copyEffect(effectsRoot, 'synth/fixtureLegacy', legacy)
        fs.writeFileSync(path.join(fixture, 'definition.js'), fs.readFileSync(path.join(fixture, 'definition.js'), 'utf8')
            .replace("'../../../../../../src/runtime/effect.js'", "'../../../src/runtime/effect.js'"))
        for (const id of [...Object.keys(cases), 'synth/fixtureLegacy']) {
            const dir = path.join(effectsRoot, ...id.split('/'))
            const before = fs.readFileSync(path.join(dir, 'definition.js'), 'utf8')
            const reason = expected[id] ? new RegExp(`${id}: its module has [^,]*\\b${expected[id]}\\b.*which a definition\\.json does not hold`) : /class name/
            await assert.rejects(convertEffects([id], { effectsRoot, shapes }), reason, id)
            assert.equal(fs.existsSync(path.join(dir, 'definition.json')), false, `${id}: no definition.json is left`)
            assert.equal(fs.readFileSync(path.join(dir, 'definition.js'), 'utf8'), before, `${id}: its definition.js is unchanged`)
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('the conversion and bundle-render tools refuse arguments with no value, and an empty list', () => {
    const cases = path.join(ROOT, 'shaders/tests/fixtures/portable/render-cases.json')
    const bundles = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-args-'))
    try {
        fs.mkdirSync(path.join(bundles, 'effects'))
        for (const [script, args, message] of [
            ['scripts/migrate-portable-effects.mjs', ['--convert'], /--convert needs one or more <namespace\/effect> IDs/],
            ['scripts/migrate-portable-effects.mjs', ['--convert', 'synth/noise', '--check'], /--convert and --check are separate runs/],
            ['scripts/migrate-portable-effects.mjs', ['--effects-root'], /--effects-root needs a directory/],
            ['shaders/scripts/pin-effect-pixels.mjs', ['--case', cases, '--entries', 'synth/noise', '--pins'], /--pins: no value given/],
            ['shaders/scripts/pin-effect-pixels.mjs', ['--case', cases, '--entries', ',', '--pins', bundles], /Usage:/],
            ['shaders/tests/test_portable_bundle_render.mjs', ['--bundles', bundles, '--backend', 'webgl2', '--effects', ','], /--effects needs one or more IDs/],
        ]) {
            const run = spawnSync(process.execPath, [path.join(ROOT, script), ...args], { cwd: ROOT, encoding: 'utf8' })
            assert.notEqual(run.status, 0, `${script} ${args.join(' ')} fails`)
            assert.match(`${run.stdout}${run.stderr}`, message, `${script} ${args.join(' ')}`)
            assert.doesNotMatch(`${run.stdout}${run.stderr}`, /TypeError|Regenerated|Converted/, `${script} ${args.join(' ')} does nothing`)
        }
    } finally {
        fs.rmSync(bundles, { recursive: true, force: true })
    }
})

test('the retired definition writers and readers fail on start, name the replacement, and change no file', () => {
    // Each writer would change this effect: its seed is a float, which
    // standardize-params.js makes an int, and no global maps a uniform, which
    // fix_uniform_mappings.py adds. generate_shader_manifest.py would write
    // shaders/effects/manifest.json.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-writers-'))
    try {
        for (const file of ['shaders/scripts/standardize-params.js', 'shaders/scripts/param-rename-map.js', 'scripts/fix_uniform_mappings.py', 'shaders/scripts/generate_shader_manifest.py']) {
            fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
            fs.copyFileSync(path.join(ROOT, file), path.join(root, file))
        }
        const effect = path.join(root, 'shaders/effects/synth/writerProbe')
        fs.mkdirSync(effect, { recursive: true })
        fs.writeFileSync(path.join(effect, 'definition.js'), [
            "import { Effect } from '../../../src/runtime/effect.js'",
            '',
            'export default new Effect({',
            '  name: "WriterProbe",',
            '  namespace: "synth",',
            '  func: "writerProbe",',
            '  globals: {',
            '    seed: {',
            '      type: "float",',
            '      default: 1',
            '    }',
            '  },',
            '  passes: []',
            '})',
            '',
        ].join('\n'))
        const snapshot = () => {
            const files = {}
            const walk = dir => {
                for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                    const full = path.join(dir, entry.name)
                    if (entry.isDirectory()) walk(full)
                    else files[path.relative(root, full)] = fs.readFileSync(full, 'utf8')
                }
            }
            walk(root)
            return files
        }
        const before = snapshot()
        const python = process.platform === 'win32' ? 'python' : 'python3'
        const writerReplacement = [
            /edit the effect's definition\.json/,
            /node scripts\/migrate-portable-effects\.mjs --convert <namespace\/effect>/,
            /node scripts\/migrate-portable-effects\.mjs --check/,
        ]
        for (const [command, args, replacement] of [
            [process.execPath, [path.join(root, 'shaders/scripts/standardize-params.js')], writerReplacement],
            [process.execPath, [path.join(root, 'shaders/scripts/standardize-params.js'), '--dry-run'], writerReplacement],
            [python, [path.join(root, 'scripts/fix_uniform_mappings.py')], writerReplacement],
            [python, [path.join(root, 'shaders/scripts/generate_shader_manifest.py')], [/npm run manifest/]],
        ]) {
            const run = spawnSync(command, args, { cwd: root, encoding: 'utf8' })
            const name = path.basename(args[0])
            assert.notEqual(run.status, 0, `${name} fails`)
            for (const pattern of replacement) assert.match(run.stderr, pattern, `${name} names the replacement`)
            assert.equal(run.stdout, '', `${name} reads no definition`)
            assert.deepEqual(snapshot(), before, `${name} changes no file`)
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('an effect that declares capabilities keeps its declared starter, in the reader and in its generated module', async () => {
    const { root, effectsRoot } = engineTree('portable-capability-starter-')
    try {
        const { shapes } = baselineExportShapes()
        const id = 'synth/media'
        const dir = copyEffect(effectsRoot, id, path.join(ROOT, 'shaders/tests/fixtures/portable/providers/synth-media'))
        const file = path.join(dir, 'definition.json')
        const json = JSON.parse(fs.readFileSync(file, 'utf8'))
        fs.writeFileSync(file, `${JSON.stringify({ ...json, namespace: 'synth', starter: true }, null, 4)}\n`)
        const read = readDefinitionJson(dir, { catalog: true })
        assert.deepEqual(read.diagnostics, [])
        const shape = { definition: read.definition, ...shapes.get(id) }
        assert.equal(instantiateCatalogDefinition(shape).starter, true, 'the reader builds it with its starter')
        fs.writeFileSync(path.join(dir, 'definition.js'), generateWrapper(shape))
        const exported = (await import(pathToFileURL(path.join(dir, 'definition.js')).href)).default
        const generated = typeof exported === 'function' ? new exported() : exported
        assert.equal(generated.starter, true, 'the generated module keeps it')
        assert.ok(!Object.keys(generated).includes('starter'), 'and not as one of its own keys')
        assert.equal((await readCatalogMetadata(dir, { exportShapes: shapes })).starter, true, 'its metadata holds it')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('named-subclass and capability-composed catalog effects omit package-only includes from Effect instances', async () => {
    const { root, effectsRoot } = engineTree('portable-includes-strip-')
    try {
        const validateInstance = (instance, label) => {
            assert.equal(instance.includes, undefined, `${label}: instance.includes is undefined`)
            assert.ok(!Object.keys(instance).includes('includes'), `${label}: includes is not an own key`)
            const declaration = Object.fromEntries(
                Object.entries(instance).filter(([key]) => key !== 'state' && key !== 'uniforms'),
            )
            const normalized = normalizePortableDefinition(toPortablePackage(declaration))
            assert.deepEqual(normalized.diagnostics, [], `${label}: normalizes cleanly`)
            const { starter: _starter, ...effectDef } = normalized.definition
            assert.deepEqual(validateEffectDefinition(effectDef), [], `${label}: passes validateEffectDefinition`)
        }

        // Named Effect subclass without capabilities, declaring includes.
        const subclassDef = {
            name: 'Sample',
            namespace: 'filter',
            func: 'sample',
            description: 'Sample',
            tags: ['noise'],
            globals: {},
            passes: [{ name: 'main', program: 'sample', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }],
            includes: ['shared/hash.glsl', 'shared/hash.wgsl'],
            tiling: 'exact',
            loopLevel: 'exact',
        }
        const subDir = path.join(effectsRoot, 'filter/sample')
        fs.mkdirSync(subDir, { recursive: true })
        for (const exportKind of ['instance', 'class']) {
            const shape = { definition: subclassDef, exportKind, className: 'Sample' }
            validateInstance(instantiateCatalogDefinition(shape), `subclass ${exportKind} reader`)
            const wrapper = generateWrapper(shape)
            assert.ok(!wrapper.includes('"includes" ='), `subclass ${exportKind} wrapper omits includes field`)
            const outFile = path.join(subDir, `definition-${exportKind}.js`)
            fs.writeFileSync(outFile, wrapper)
            const exported = (await import(pathToFileURL(outFile).href)).default
            const generated = typeof exported === 'function' ? new exported() : exported
            validateInstance(generated, `subclass ${exportKind} generated`)
        }

        // Capability-composed catalog effect declaring includes.
        fs.cpSync(path.join(ROOT, 'shaders/shared'), path.join(root, 'shaders/shared'), { recursive: true })
        const { shapes } = baselineExportShapes()
        const id = 'synth/media'
        const capDir = copyEffect(effectsRoot, id, path.join(ROOT, 'shaders/tests/fixtures/portable/providers/synth-media'))
        const glslFile = path.join(capDir, 'glsl/mediaInput.glsl')
        fs.writeFileSync(glslFile, `#include "shared/hash.glsl"\n${fs.readFileSync(glslFile, 'utf8')}`)
        const wgslFile = path.join(capDir, 'wgsl/mediaInput.wgsl')
        fs.writeFileSync(wgslFile, `#include "shared/hash.wgsl"\n${fs.readFileSync(wgslFile, 'utf8')}`)
        const capFile = path.join(capDir, 'definition.json')
        const capJson = JSON.parse(fs.readFileSync(capFile, 'utf8'))
        fs.writeFileSync(capFile, `${JSON.stringify({ ...capJson, namespace: 'synth', includes: ['shared/hash.glsl', 'shared/hash.wgsl'] }, null, 4)}\n`)
        const read = readDefinitionJson(capDir, { catalog: true })
        assert.deepEqual(read.diagnostics, [])
        const composed = composeCatalogCapabilities(read.definition)
        assert.equal(composed.fields.includes, undefined, 'composeCatalogCapabilities strips includes from fields')
        const capShape = { definition: read.definition, ...shapes.get(id) }
        validateInstance(instantiateCatalogDefinition(capShape), 'capability reader')
        fs.writeFileSync(path.join(capDir, 'definition.js'), generateWrapper(capShape))
        const capExported = (await import(pathToFileURL(path.join(capDir, 'definition.js')).href)).default
        const capGenerated = typeof capExported === 'function' ? new capExported() : capExported
        validateInstance(capGenerated, 'capability generated')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('a conversion writes a version 2 definition.json and its module, and refuses an effect whose class defines methods', async () => {
    const { root, effectsRoot } = engineTree('portable-convert-')
    try {
        const dir = copyEffect(effectsRoot, 'synth/fixtureLegacy', path.join(FIXTURE_CATALOG, 'synth/fixtureLegacy'))
        const legacyFile = path.join(dir, 'definition.js')
        fs.writeFileSync(legacyFile, fs.readFileSync(legacyFile, 'utf8').replace("'../../../../../../src/runtime/effect.js'", "'../../../src/runtime/effect.js'"))
        const shapes = new Map([['synth/fixtureLegacy', { exportKind: 'instance' }]])
        const before = definitionSchema((await import(pathToFileURL(legacyFile).href)).default)
        assert.deepEqual(await convertEffects(['synth/fixtureLegacy'], { effectsRoot, shapes }), ['synth/fixtureLegacy'])
        const json = JSON.parse(fs.readFileSync(path.join(dir, 'definition.json'), 'utf8'))
        assert.equal(json.format, 'noisemaker-portable-effect')
        assert.equal(json.version, 2)
        const generated = fs.readFileSync(legacyFile, 'utf8')
        assert.match(generated, /^\/\/ Generated from definition\.json/)
        assert.deepEqual(definitionSchema(await importGenerated(generated, dir)), before, 'the converted effect is the same effect')
        assert.deepEqual(wrapperDrift({ effectsRoot, shapes }), [])
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
    // In a copy, so that a regression of the refusal cannot write to the checkout. The legacy
    // modules come from the baseline's source, so that the check holds once the catalog holds
    // their definition.json.
    for (const [id, reason] of Object.entries(CONVERSION_REFUSED)) {
        const legacy = engineTree('portable-refused-')
        try {
            const dir = legacyEffect(legacy.effectsRoot, id)
            const before = fs.readFileSync(path.join(dir, 'definition.js'), 'utf8')
            await assert.rejects(() => convertEffects([id], { effectsRoot: legacy.effectsRoot }), reason, id)
            assert.equal(fs.existsSync(path.join(dir, 'definition.json')), false, `${id}: nothing is written for a refused effect`)
            assert.equal(fs.readFileSync(path.join(dir, 'definition.js'), 'utf8'), before, id)
        } finally {
            fs.rmSync(legacy.root, { recursive: true, force: true })
        }
    }
})

test('the complete reader keeps what the Shade projection loses, and the loss audit reports it', async () => {
    const complete = await loadCompleteDefinition(FIXTURE_VOLUME)
    const projection = await loadUpstreamProjection(FIXTURE_VOLUME)
    assert.equal(auditSchemaLoss(complete, projection).lossy, false, 'the version 2 fixture reads in full on both sides')
    const reduced = structuredClone(projection)
    delete reduced.textures
    delete reduced.passes[0].viewport
    const audit = auditSchemaLoss(complete, reduced)
    assert.ok(complete.textures && complete.passes[0].viewport, 'the complete side keeps the fields')
    assert.equal(audit.lossy, true)
    assert.deepEqual(audit.droppedTopLevelFields, ['textures'])
    assert.deepEqual(audit.truncatedPasses, [{ index: 0, droppedFields: ['viewport'] }])
})

test('Shade\'s vendored reader keeps every field of a version 2 catalog definition, and reads a 1.x definition.js as before', async () => {
    const { loadEffectDefinition } = await import('../../vendor/shade-mcp/formats/index.js')
    const declared = JSON.parse(fs.readFileSync(path.join(FIXTURE_VOLUME, 'definition.json'), 'utf8'))
    const read = await loadEffectDefinition(FIXTURE_VOLUME)
    for (const field of ['textures', 'outputTex3d', 'outputGeo', 'uniformLayout', 'uniformLayouts', 'defaultProgram']) {
        assert.deepEqual(read[field], declared[field], `${field} survives`)
    }
    for (const [name, pass] of Object.entries(declared.passes)) {
        const readPass = read.passes.find(entry => entry.name === name)
        for (const [control, value] of Object.entries(pass)) {
            assert.deepEqual(readPass?.[control], value, `pass ${name}: ${control} survives`)
        }
    }
    const projections = JSON.parse(fs.readFileSync(path.join(ROOT, SHADE_PROJECTION_RELATIVE), 'utf8'))
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-shade-legacy-'))
    const legacyRoot = path.join(scratch, 'effects')
    try {
        for (const id of PINNED_LEGACY_SHADE_PROJECTION_IDS) {
            const dir = legacyEffect(legacyRoot, id)
            assert.equal(fs.existsSync(path.join(dir, 'definition.json')), false, `${id}: pinned legacy baseline has no definition.json`)
            const legacy = await loadEffectDefinition(dir)
            const { effectDir, ...projection } = legacy
            assert.ok(effectDir, `${id} reads from its directory`)
            assert.deepEqual(JSON.parse(JSON.stringify(projection)), projections[id], `${id}: the 1.x definition.js reads as Task 1's fixture recorded it`)
        }
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
})

test('Shade\'s 1.x legacy-reader fixture stays pinned to the baseline after a named effect is converted', async () => {
    const { loadEffectDefinition } = await import('../../vendor/shade-mcp/formats/index.js')
    const projections = JSON.parse(fs.readFileSync(path.join(ROOT, SHADE_PROJECTION_RELATIVE), 'utf8'))
    const { shapes } = baselineExportShapes()
    const { root, effectsRoot } = engineTree('portable-shade-converted-')
    try {
        const id = PINNED_LEGACY_SHADE_PROJECTION_IDS[0]
        const convertedDir = copyEffect(effectsRoot, id, path.join(EFFECTS_ROOT, ...id.split('/')))
        if (!fs.existsSync(path.join(convertedDir, 'definition.json'))) {
            assert.deepEqual(await convertEffects([id], { effectsRoot, shapes }), [id])
        }
        const converted = await loadEffectDefinition(convertedDir)
        const { effectDir: convertedEffectDir, ...convertedProjection } = converted
        assert.ok(convertedEffectDir, `${id}: converted directory reads from its directory`)
        assert.equal(convertedProjection.format, 'json', `${id}: converted directory reads as native definition.json`)
        assert.notDeepEqual(JSON.parse(JSON.stringify(convertedProjection)), projections[id],
            `${id}: converted definition.json differs from the 1.x JS projection fixture`)

        const pinnedDir = legacyEffect(path.join(root, 'pinned-legacy'), id)
        assert.equal(fs.existsSync(path.join(pinnedDir, 'definition.json')), false, `${id}: pinned legacy copy has no definition.json`)
        const { effectDir, ...projection } = await loadEffectDefinition(pinnedDir)
        assert.ok(effectDir, `${id} reads from its pinned legacy directory`)
        assert.deepEqual(JSON.parse(JSON.stringify(projection)), projections[id],
            `${id}: pinned 1.x legacy definition.js still matches Task 1's fixture after conversion`)
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('recordEffects and recordConsumers keep pinned 1.x Shade projections while updating unpinned effects', async () => {
    const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'portable-shade-pins-'))
    const home = path.join(scratch, 'home')
    fs.mkdirSync(home)
    const env = isolatedGitEnv(home)
    const clone = path.join(scratch, 'clone')
    const git = (...args) => execFileSync('git', ['-c', 'user.name=portable test', '-c', 'user.email=portable-test@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { cwd: clone, env, encoding: 'utf8' }).trim()
    try {
        execFileSync('git', ['clone', '-q', '--shared', ROOT, clone], { env })
        const mainHead = execFileSync('git', ['-C', ROOT, 'rev-parse', 'origin/main'], { env, encoding: 'utf8' }).trim()
        git('update-ref', 'refs/remotes/origin/main', mainHead)

        const projectionPath = path.join(clone, SHADE_PROJECTION_RELATIVE)
        const before = JSON.parse(fs.readFileSync(projectionPath, 'utf8'))
        const pinnedId = PINNED_LEGACY_SHADE_PROJECTION_IDS[0]
        const unpinnedId = 'filter/invert'
        assert.equal(before[pinnedId].format, 'js', `${pinnedId}: fixture starts as 1.x JS projection`)

        const touchDescription = (id, suffix) => {
            const defPath = path.join(clone, 'shaders/effects', ...id.split('/'), 'definition.json')
            const def = JSON.parse(fs.readFileSync(defPath, 'utf8'))
            def.description = `${def.description}${suffix}`
            fs.writeFileSync(defPath, `${JSON.stringify(def, null, 2)}\n`)
            return def.description
        }
        touchDescription(pinnedId, ' (pinned probe)')
        const updatedDescription = touchDescription(unpinnedId, ' (unpinned probe)')
        git('commit', '-q', '-a', '-m', 'touch pinned and unpinned definitions')
        const effectCommit = git('rev-parse', 'HEAD')

        await recordEffects(clone, { ids: [pinnedId, unpinnedId], commit: effectCommit, reason: 'probe pinned shade projections' })
        const afterEffects = JSON.parse(fs.readFileSync(projectionPath, 'utf8'))
        assert.deepEqual(afterEffects[pinnedId], before[pinnedId], `${pinnedId}: --record --effects preserves pinned 1.x JS projection`)
        assert.equal(afterEffects[unpinnedId].format, 'json', `${unpinnedId}: --record --effects writes fresh native projection`)
        assert.equal(afterEffects[unpinnedId].description, updatedDescription, `${unpinnedId}: fresh projection reflects updated definition`)

        git('commit', '-q', '-a', '-m', 'record effect baseline')
        const shadeIndex = path.join(clone, 'vendor/shade-mcp/formats/index.js')
        fs.writeFileSync(shadeIndex, `${fs.readFileSync(shadeIndex, 'utf8')}\n// consumer probe\n`)
        git('commit', '-q', '-a', '-m', 'touch vendored shade parser')

        await recordConsumers(clone)
        const afterConsumers = JSON.parse(fs.readFileSync(projectionPath, 'utf8'))
        for (const id of PINNED_LEGACY_SHADE_PROJECTION_IDS) {
            assert.deepEqual(afterConsumers[id], before[id], `${id}: --record --consumers preserves pinned 1.x JS projection`)
        }
        assert.equal(afterConsumers[unpinnedId].format, 'json', `${unpinnedId}: --record --consumers writes native projection`)
        assert.equal(afterConsumers[unpinnedId].description, updatedDescription, `${unpinnedId}: consumer projection reflects updated definition`)
        assert.equal(afterConsumers['filter/adjust'].format, 'json', 'filter/adjust: --record --consumers updates unpinned entries')
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
})

// The role of each file that names an effect's definition files, in the
// relocation map:
// - catalog-reader: reads definitions through scripts/lib/portable-catalog.mjs,
//   the same from either form;
// - generated-module: imports an effect's definition.js, which a converted
//   effect keeps as its generated module;
// - discovery: finds effects by their definition.js;
// - source-hash: hashes an effect's definition files;
// - text-reader: reads a definition.js as text, for a field no catalog
//   definition declares;
// - writer and retired: the definition writer, and the tools it replaces;
// - portable-package: reads or writes a package's definition.json;
// - engine-module: names the Portable module shaders/src/portable/definition.js;
// - comment and fixture: a mention, and test data.
const CONSUMER_ROLES = new Set([
    'catalog-reader', 'generated-module', 'discovery', 'source-hash', 'text-reader', 'writer', 'retired',
    'portable-package', 'engine-module', 'comment', 'fixture',
])

test('the relocation map gives a role to every file that names definition.js or definition.json', () => {
    const named = spawnSync('git', ['-C', ROOT, 'grep', '-lE', 'definition\\.js|definition\\.json', '--', 'scripts', 'shaders', 'demo', ':!shaders/effects/**'], { encoding: 'utf8' })
    assert.equal(named.status, 0, named.stderr)
    const files = named.stdout.split('\n').filter(Boolean).sort()
    const consumers = MAP.definitionConsumers ?? {}
    assert.deepEqual(Object.keys(consumers).sort(), files, 'the map lists exactly the files that name them')
    for (const [file, entry] of Object.entries(consumers)) {
        assert.ok(CONSUMER_ROLES.has(entry.role), `${file}: ${JSON.stringify(entry.role)} is a known role`)
    }
    // A file that reads a definition's text through a pattern is a defect
    // once its effect is converted, unless the map says why it is not.
    for (const [file, entry] of Object.entries(consumers)) {
        if (entry.role === 'text-reader' || entry.role === 'writer' || entry.role === 'retired' || entry.role === 'source-hash') {
            assert.ok(typeof entry.note === 'string' && entry.note.length > 0, `${file}: a ${entry.role} says what it does`)
        }
    }
})

// What a Phase 4 conversion must leave unchanged: the derived outputs and the
// readers of every definition, run in a copy of the tree before and after
// each convertible catalog effect is converted with --convert.
const CONVERSION_REFUSED = {
    'filter/fibers': /its class defines asyncInit/,
    'filter/scratches': /its class defines asyncInit/,
    'filter/strayHair': /its class defines asyncInit/,
    'synth/media': /its class defines onInit, onUpdate, setMediaDimensions/,
}
const DERIVED_OUTPUTS = [
    ['npm run manifest', ['shaders/scripts/generate-shader-manifest.mjs'], 'shaders/effects/manifest.json'],
    ['npm run strings', ['shaders/scripts/generate-effect-strings.mjs'], 'shaders/effects/strings.en.json'],
    ['the unused shader list', ['scripts/find-unused-shaders.js'], null],
]
// The harness's structure-only result for each effect, without its timings.
function harnessResults(stdout) {
    const results = new Map()
    let current = null
    for (const line of stdout.replace(/\s*\[\d+(\.\d+)?m?s\]/g, '').split('\n')) {
        const effect = /^(✓|❌) ([A-Za-z0-9]+\/[A-Za-z0-9]+)/.exec(line)
        if (effect) {
            current = effect[2]
            results.set(current, { passed: effect[1] === '✓', lines: [line] })
        } else if (current && /^\s+\S/.test(line)) {
            results.get(current).lines.push(line)
        } else {
            current = null
        }
    }
    return results
}
const DEFINITION_READERS = [
    'shaders/tests/test_effect_help_params.mjs',
    'shaders/tests/test_effect_tags.js',
    'shaders/tests/test_array_literal_additive.mjs',
    'shaders/tests/test_definition_schema.js',
]

test('converting the catalog leaves the manifest, the strings, the effect lists and the definition readers as they were', async () => {
    // The copy is under the checkout's node_modules, so that its modules
    // resolve the checkout's packages.
    fs.mkdirSync(path.join(ROOT, 'node_modules/.cache'), { recursive: true })
    const root = fs.mkdtempSync(path.join(ROOT, 'node_modules/.cache/portable-catalog-'))
    try {
        for (const part of ['shaders/effects', 'shaders/shared', 'shaders/src', 'shaders/scripts', 'shaders/tests', 'scripts', 'share', 'vendor']) {
            fs.cpSync(path.join(ROOT, part), path.join(root, part), { recursive: true })
        }
        const effectsRoot = path.join(root, 'shaders/effects')
        const run = args => {
            const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
            assert.equal(result.status, 0, `node ${args.join(' ')} fails in the copy:\n${result.stdout.slice(-2000)}\n${result.stderr.slice(-2000)}`)
            return result.stdout
        }
        const outputs = () => DERIVED_OUTPUTS.map(([name, args, file]) => {
            const stdout = run(args)
            return [name, file ? fs.readFileSync(path.join(root, file), 'utf8') : stdout]
        })
        const harness = () => harnessResults(spawnSync(process.execPath, ['shaders/tests/test-harness.js', '--structure-only', '--webgl2'],
            { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout)
        const before = outputs()
        const harnessBefore = harness()
        assert.ok(harnessBefore.size > 0, 'the harness lists the effects')
        assert.deepEqual([...harnessBefore].filter(([, result]) => !result.passed).map(([id]) => id), [], 'every effect passes the structure check before the conversion')

        const { shapes, effectIds } = baselineExportShapes()
        const isNative = id => fs.existsSync(path.join(effectsRoot, id, 'definition.json'))
        const native = effectIds.filter(isNative)
        const legacy = effectIds.filter(id => !isNative(id))
        assert.deepEqual(wrapperDrift({ effectsRoot, shapes }), [], 'already-converted effects have current generated modules')
        const convertible = legacy.filter(id => !(id in CONVERSION_REFUSED))
        assert.deepEqual(await convertEffects(convertible, { effectsRoot, shapes }), convertible, 'every eligible legacy effect converts')
        // A refused effect that is still legacy is refused here. One whose definition.json is in
        // the catalog was authored in the capability form, and its refusal is checked on its
        // legacy module above.
        for (const [id, reason] of Object.entries(CONVERSION_REFUSED)) {
            if (native.includes(id)) continue
            await assert.rejects(convertEffects([id], { effectsRoot, shapes }), reason, id)
        }
        assert.deepEqual(effectIds.filter(isNative), [...native, ...convertible].sort(), 'the existing and new native effects are all present')
        assert.deepEqual(wrapperDrift({ effectsRoot, shapes }), [], 'every generated module is current')

        const after = outputs()
        for (const [index, [name, text]] of after.entries()) assert.equal(text, before[index][1], `${name} is the same after the conversion`)
        const harnessAfter = harness()
        assert.deepEqual([...harnessAfter.keys()], [...harnessBefore.keys()], 'the harness lists the same effects')
        for (const [id, result] of harnessAfter) {
            assert.deepEqual(result, harnessBefore.get(id), `${id}: the same structure result`)
        }
        for (const reader of DEFINITION_READERS) run([reader])
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

// Recursive equality check that asserts exact Object.is leaf values and exact
// property insertion order on every nested plain object.
function assertExactStructure(actual, expected, at = 'root') {
    if (Array.isArray(expected)) {
        assert.ok(Array.isArray(actual), `${at}: expected array`)
        assert.equal(actual.length, expected.length, `${at}: array length`)
        for (let index = 0; index < expected.length; index++) {
            assertExactStructure(actual[index], expected[index], `${at}[${index}]`)
        }
        return
    }
    if (expected !== null && typeof expected === 'object') {
        assert.ok(actual !== null && typeof actual === 'object' && !Array.isArray(actual), `${at}: expected object`)
        const actualKeys = Object.keys(actual)
        const expectedKeys = Object.keys(expected)
        assert.deepEqual(actualKeys, expectedKeys, `${at}: property order`)
        for (const key of expectedKeys) {
            assertExactStructure(actual[key], expected[key], `${at}.${key}`)
        }
        return
    }
    assert.ok(Object.is(actual, expected), `${at}: expected ${String(expected)}, got ${String(actual)}`)
}

test('generateWrapper compacts synth/remap while preserving exact values, property order and mutable independence', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-compact-remap-'))
    try {
        const remapDir = path.join(EFFECTS_ROOT, 'synth/remap')
        const read = readDefinitionJson(remapDir, { catalog: true })
        assert.deepEqual(read.diagnostics, [])
        const shape = { definition: read.definition, ...baselineExportShapes().shapes.get('synth/remap') }
        const text = generateWrapper(shape)
        assert.ok(text.startsWith(`${GENERATED_HEADER}\n`), 'generated module keeps the generated header')
        assert.doesNotMatch(text, /\.json['"]|with\s*\{\s*type/, 'no JSON module is imported')
        assert.ok(Buffer.byteLength(text, 'utf8') < 12000,
            `synth/remap wrapper should compact below 12 KB, got ${Buffer.byteLength(text, 'utf8')} bytes`)

        const generated = await importGenerated(text, root)
        const expected = instantiateCatalogDefinition(shape)
        assert.equal(Object.getPrototypeOf(generated).constructor.name, Object.getPrototypeOf(expected).constructor.name)
        assertExactStructure(definitionSchema(generated), definitionSchema(expected), 'synth/remap')

        // Mutating nested objects and arrays in one generated entry must not leak to siblings.
        generated.globals.zone0_v0.default[0] = 99
        generated.globals.zone0_v0.ui.label = 'mutated'
        generated.globals.zone0Tex.ui.enabledBy.gt = 999
        generated.uniformLayout.zone0_v0.slot = -1
        assert.equal(generated.globals.zone0_v1.default[0], 0, 'sibling vertex array stays independent')
        assert.equal(generated.globals.zone1_v0.default[0], 0, 'cross-zone vertex array stays independent')
        assert.equal(generated.globals.zone0_v1.ui.label, 'verts 2–3', 'sibling ui object stays independent')
        assert.equal(generated.globals.zone1_v0.ui.label, 'verts 0–1', 'cross-zone ui object stays independent')
        assert.equal(generated.globals.zone1Tex.ui.enabledBy.gt, 1, 'cross-zone enabledBy stays independent')
        assert.equal(generated.uniformLayout.zone0_v1.slot, 11, 'sibling uniformLayout entry stays independent')
        assert.equal(generated.uniformLayout.zone1_v0.slot, 42, 'cross-zone uniformLayout entry stays independent')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('generateWrapper compaction preserves class independence, tricky values and small-definition literals', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-compact-edge-'))
    try {
        const globals = {
            leadIn: { type: 'int', default: 1 },
            padded01: { type: 'string', default: '01' },
            padded02: { type: 'string', default: '02' },
            padded03: { type: 'string', default: '03' },
            negZeroRun0: { type: 'float', default: -0 },
            negZeroRun1: { type: 'float', default: 0 },
            negZeroRun2: { type: 'float', default: 1 },
        }
        for (let b = 0; b < 6; b++) {
            globals[`bank${b}_head`] = {
                type: 'vec4',
                default: [0, 0, 1, 1],
                ui: {
                    label: `raw \`\${tag}\` \\${b + 1}\r\nline`,
                    note: `$${b}`,
                    meta: { bank: b, negZero: -0 },
                },
            }
            for (let k = 0; k < 20; k++) {
                globals[`bank${b}_slot${k}`] = {
                    type: 'vec4',
                    default: [0, 0, 0, 0],
                    slot: 100 + 20 * b + k,
                    ui: {
                        label: `pair ${2 * k}-${2 * k + 1}`,
                        category: `bank ${b + 1}`,
                        meta: { tag: `b${b}k${k}` },
                    },
                }
            }
        }
        globals.trailing = { type: 'float', default: 0.5, ui: { label: 'after loop' } }
        const definition = {
            name: 'SyntheticGrid',
            namespace: 'synth',
            func: 'syntheticGrid',
            globals,
            passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        }
        const shape = { definition, exportKind: 'class', className: 'SyntheticGrid' }
        const plainSize = Buffer.byteLength(JSON.stringify(definition, null, 4), 'utf8')
        const text = generateWrapper(shape)
        assert.doesNotMatch(text, /\.json['"]|with\s*\{\s*type/, 'no JSON module is imported')
        assert.ok(Buffer.byteLength(text, 'utf8') < plainSize * 0.25,
            `compacted class wrapper should shrink well below plain JSON (${Buffer.byteLength(text, 'utf8')} vs ${plainSize})`)

        const file = path.join(root, 'synthetic-grid.mjs')
        fs.writeFileSync(file, text.replace(/'\.\.\/\.\.\/\.\.\/src\/([^']+)'/g,
            (_, relative) => JSON.stringify(pathToFileURL(path.join(ROOT, 'shaders/src', relative)).href)))
        const Exported = (await import(pathToFileURL(file).href)).default
        assert.equal(typeof Exported, 'function', 'class exportKind exports a constructor')
        const first = new Exported()
        const second = new Exported()
        assertExactStructure(first.globals, definition.globals, 'SyntheticGrid first.globals')
        assertExactStructure(second.globals, definition.globals, 'SyntheticGrid second.globals')

        // Independent instances and independent loop iterations.
        first.globals.bank0_slot0.default[0] = 123
        first.globals.bank0_slot0.ui.meta.tag = 'changed'
        first.globals.bank0_head.ui.meta.bank = 999
        assert.equal(first.globals.bank0_slot1.default[0], 0, 'sibling slot array stays independent')
        assert.equal(first.globals.bank1_slot0.default[0], 0, 'cross-bank slot array stays independent')
        assert.equal(second.globals.bank0_slot0.default[0], 0, 'second instance array stays independent')
        assert.equal(second.globals.bank0_slot0.ui.meta.tag, 'b0k0', 'second instance nested object stays independent')
        assert.equal(second.globals.bank0_head.ui.meta.bank, 0, 'second instance header object stays independent')

        // Small definitions stay plain literals without loop builders.
        const small = generateWrapper({ definition: readDefinitionJson(FIXTURE_VOLUME).definition, exportKind: 'instance' })
        assert.doesNotMatch(small, /\bfor\s*\(/, 'small definitions stay plain literals')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('generateWrapper compaction preserves signed zero and safe-integer operation order in emitted arithmetic', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-compact-arith-'))
    try {
        // Descending array starting at +0 must not emit `-i` (which evaluates to -0 at i === 0).
        const descending = Array.from({ length: 10 }, (_, i) => ({
            value: i === 0 ? 0 : -i,
            negStep: i === 0 ? 0 : -2 * i,
            padding: 'x'.repeat(1000),
        }))
        // 2D object whose base cancels stepI * i before adding j must preserve base-first evaluation order.
        const grid = {}
        for (let i = 0; i < 2; i++) {
            for (let j = 0; j < 3; j++) {
                grid[`row${i}_col${j}`] = {
                    value: -Number.MAX_SAFE_INTEGER + Number.MAX_SAFE_INTEGER * i + j,
                    negJ: j === 0 ? 0 : -j,
                    padding: 'x'.repeat(2000),
                }
            }
        }
        // Sequence whose intermediate `step * i` exceeds MAX_SAFE_INTEGER must not miscompile.
        const wideStep = [
            { value: -Number.MAX_SAFE_INTEGER, padding: 'x'.repeat(2000) },
            { value: -2, padding: 'x'.repeat(2000) },
            { value: Number.MAX_SAFE_INTEGER - 4, padding: 'x'.repeat(2000) },
        ]
        const definition = {
            name: 'ArithmeticEdge',
            namespace: 'synth',
            func: 'arithmeticEdge',
            globals: { ...grid, wideStep },
            passes: descending,
        }
        const text = generateWrapper({ definition, exportKind: 'instance' })
        const plainSize = Buffer.byteLength(JSON.stringify(definition, null, 4), 'utf8')
        assert.ok(Buffer.byteLength(text, 'utf8') < plainSize * 0.5, 'arithmetic edge fixtures still compact')
        const generated = await importGenerated(text, root)
        assertExactStructure(generated.passes, descending, 'descending array preserves +0 at index 0')
        assertExactStructure(generated.globals, { ...grid, wideStep }, 'grid and unsafe-product fallback preserve exact arithmetic')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('generateWrapper compacts render/pointsBillboardRender while preserving exact values, property order and mutable independence', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-compact-billboard-'))
    try {
        const dir = path.join(EFFECTS_ROOT, 'render/pointsBillboardRender')
        const read = readDefinitionJson(dir, { catalog: true })
        assert.deepEqual(read.diagnostics, [])
        const shape = { definition: read.definition, ...baselineExportShapes().shapes.get('render/pointsBillboardRender') }
        const text = generateWrapper(shape)
        assert.ok(text.startsWith(`${GENERATED_HEADER}\n`), 'generated module keeps the generated header')
        assert.doesNotMatch(text, /\.json['"]|with\s*\{\s*type/, 'no JSON module is imported')
        assert.ok(Buffer.byteLength(text, 'utf8') < 28000,
            `render/pointsBillboardRender wrapper should compact below 28 KB, got ${Buffer.byteLength(text, 'utf8')} bytes`)

        const generated = await importGenerated(text, root)
        const expected = instantiateCatalogDefinition(shape)
        assert.equal(Object.getPrototypeOf(generated).constructor.name, Object.getPrototypeOf(expected).constructor.name)
        assertExactStructure(definitionSchema(generated), definitionSchema(expected), 'render/pointsBillboardRender')

        // Mutating nested objects and arrays in compacted passes must not leak to sibling passes.
        generated.passes[2].conditions.runIf[0].equals = 99
        generated.passes[2].inputs.orderTex = 'mutated'
        generated.passes[2].uniforms.runLength = -1
        generated.passes[31].uniforms.seed = 'mutated'
        generated.passes[34].blend[0] = 'ZERO'
        assert.equal(generated.passes[3].conditions.runIf[0].equals, 1, 'sibling depthMerge conditions stay independent')
        assert.equal(generated.passes[3].inputs.orderTex, 'depthOrderB', 'sibling depthMerge inputs stay independent')
        assert.equal(generated.passes[4].inputs.orderTex, 'depthOrderA', 'next even depthMerge inputs stay independent')
        assert.equal(generated.passes[3].uniforms.runLength, 2, 'sibling depthMerge uniforms stay independent')
        assert.equal(generated.passes[23].uniforms.runLength, 2097152, 'final depthMerge runLength matches 2**21')
        assert.equal(generated.passes[32].uniforms.seed, 'seed', 'sibling deposit uniforms stay independent')
        assert.equal(generated.passes[35].blend[0], 'ONE', 'sibling deposit_alpha blend array stays independent')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('provider effect bundles tree-shake unused grammar tables and test-only recipe data', async () => {
    for (const id of ['synth/media', 'filter/fibers']) {
        const bundled = await esbuild({
            entryPoints: [path.join(EFFECTS_ROOT, ...id.split('/'), 'definition.js')],
            bundle: true,
            platform: 'browser',
            target: ['es2020'],
            legalComments: 'none',
            logLevel: 'silent',
            format: 'esm',
            minify: false,
            write: false,
        })
        const text = bundled.outputFiles[0].text
        assert.doesNotMatch(text, /\bgrammar_exports\b/, `${id}: does not emit a grammar namespace shim`)
        assert.doesNotMatch(text, /\bvar WORM_OVERLAY_RECIPES\b/, `${id}: drops test-only WORM_OVERLAY_RECIPES`)
        for (const table of ['RESOURCE_FORMS', 'PASS_KEYS', 'FORMATS', 'GLOBAL_SPEC_KEYS', 'DECLARATIVE_TOP_LEVEL_KEYS']) {
            assert.doesNotMatch(text, new RegExp(`\\bvar ${table}\\b`), `${id}: drops unused grammar table ${table}`)
        }
    }
})

function makeTarEntry({ name, typeFlag = '0', content = Buffer.alloc(0), mode = 0o644, prefix = '' }) {
    const header = Buffer.alloc(512, 0)
    const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    header.write(name, 0, 100, 'utf8')
    header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header[156] = typeFlag.charCodeAt(0)
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    if (prefix) header.write(prefix, 345, 155, 'utf8')
    let sum = 0
    for (let i = 0; i < 512; i++) sum += header[i]
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    const pad = (512 - (body.length % 512)) % 512
    return Buffer.concat([header, body, Buffer.alloc(pad, 0)])
}

function makePaxRecord(key, value) {
    const tail = ` ${key}=${value}\n`
    let length = Buffer.byteLength(tail) + 1
    while (String(length).length + Buffer.byteLength(tail) !== length) {
        length = String(length).length + Buffer.byteLength(tail)
    }
    return Buffer.from(`${length}${tail}`, 'utf8')
}

test('extractTarArchive handles ustar, PAX long paths, GNU long names, and rejects unsafe archives without system tar', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-tar-'))
    const previousPath = process.env.PATH
    try {
        const longPath = `deep/${'segment-'.repeat(16)}file.txt`
        const gnuLongPath = `gnu/${'nested-'.repeat(16)}entry.txt`
        const archive = Buffer.concat([
            makeTarEntry({ name: 'pax_global_header', typeFlag: 'g', content: makePaxRecord('comment', '0'.repeat(40)) }),
            makeTarEntry({ name: 'sub/', typeFlag: '5', mode: 0o755 }),
            makeTarEntry({ name: 'sub/hello.txt', content: 'hello world\n', mode: 0o755 }),
            makeTarEntry({ name: 'pax', typeFlag: 'x', content: makePaxRecord('path', longPath) }),
            makeTarEntry({ name: 'truncated', content: 'from-pax' }),
            makeTarEntry({ name: '././@LongLink', typeFlag: 'L', content: `${gnuLongPath}\0` }),
            makeTarEntry({ name: 'truncated-gnu', content: 'from-gnu' }),
            Buffer.alloc(1024, 0),
        ])
        const outDir = path.join(root, 'extracted')
        extractTarArchive(archive, outDir)
        assert.equal(fs.readFileSync(path.join(outDir, 'sub/hello.txt'), 'utf8'), 'hello world\n')
        assert.equal(fs.readFileSync(path.join(outDir, ...longPath.split('/')), 'utf8'), 'from-pax')
        assert.equal(fs.readFileSync(path.join(outDir, ...gnuLongPath.split('/')), 'utf8'), 'from-gnu')
        if (process.platform !== 'win32') {
            assert.notEqual(fs.statSync(path.join(outDir, 'sub/hello.txt')).mode & 0o111, 0)
        }

        for (const [label, badArchive, pattern] of [
            ['traversal', Buffer.concat([makeTarEntry({ name: '../escape.txt', content: 'x' }), Buffer.alloc(1024, 0)]), /escapes destination/],
            ['absolute', Buffer.concat([makeTarEntry({ name: '/abs.txt', content: 'x' }), Buffer.alloc(1024, 0)]), /must be relative/],
            ['drive', Buffer.concat([makeTarEntry({ name: 'C:/drive.txt', content: 'x' }), Buffer.alloc(1024, 0)]), /must be relative/],
            ['symlink', Buffer.concat([makeTarEntry({ name: 'link', typeFlag: '2' }), Buffer.alloc(1024, 0)]), /Unsupported tar entry type/],
        ]) {
            assert.throws(() => extractTarArchive(badArchive, path.join(root, `bad-${label}`)), pattern, label)
        }
        const corrupt = Buffer.from(makeTarEntry({ name: 'ok.txt', content: 'abc' }))
        corrupt[0] ^= 0xff
        assert.throws(() => extractTarArchive(corrupt, path.join(root, 'bad-sum')), /Invalid tar header checksum/)

        // Verify exportReferenceSource does not invoke any system tar binary on PATH.
        const poisonBin = path.join(root, 'poison-bin')
        fs.mkdirSync(poisonBin)
        fs.writeFileSync(path.join(poisonBin, 'tar'), '#!/bin/sh\necho poisoned-tar >&2\nexit 99\n', { mode: 0o755 })
        fs.writeFileSync(path.join(poisonBin, 'tar.cmd'), '@echo poisoned-tar 1>&2\r\n@exit /b 99\r\n')
        const repo = path.join(root, 'repo')
        const home = path.join(root, 'home')
        fs.mkdirSync(repo)
        fs.mkdirSync(home)
        const gitEnv = { ...isolatedGitEnv(home), PATH: `${poisonBin}${path.delimiter}${previousPath || ''}` }
        execFileSync('git', ['init', '-q', '--template='], { cwd: repo, env: gitEnv })
        fs.writeFileSync(path.join(repo, '.gitattributes'), '* -text\n')
        fs.mkdirSync(path.join(repo, 'nested'))
        fs.writeFileSync(path.join(repo, 'nested/sample.txt'), 'archived-ok\n')
        execFileSync('git', ['add', '-A'], { cwd: repo, env: gitEnv })
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { cwd: repo, env: gitEnv })
        const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, env: gitEnv, encoding: 'utf8' }).trim()
        process.env.PATH = `${poisonBin}${path.delimiter}${previousPath || ''}`
        const exported = exportReferenceSource(repo, sha, path.join(root, 'exported'))
        assert.equal(fs.readFileSync(path.join(exported, 'nested/sample.txt'), 'utf8'), 'archived-ok\n')
    } finally {
        process.env.PATH = previousPath
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('bundle checks count only successful pin comparisons as renders', async () => {
    const pending = 'filter/source'
    const dependent = 'filter/consumer'
    const direct = 'synth/independent'
    const verify = async id => {
        const effects = id === dependent ? [id, pending] : [id]
        const mode = classifyPinReplacement(id, { effects }, new Set([pending]))
        return mode ? { ...mode, replaced: true, ok: true } : { replaced: false }
    }
    for (const [ids, renders, awaiting, dependents] of [
        [[pending, dependent], 0, 1, 1],
        [[pending, direct, dependent], 1, 1, 1],
        [[direct], 1, 0, 0],
    ]) {
        const draws = []
        const lines = []
        const ok = await checkPinBatch(ids, verify, async id => draws.push(id), line => lines.push(line))
        assert.equal(ok, true)
        assert.deepEqual(draws, ids.filter(id => id === direct))
        const result = bundleResults(ids, { status: 0, stdout: lines.join('\r\n') })
        assert.deepEqual(result.problems, [])
        assert.deepEqual(result.rendered, draws)
        assert.deepEqual(result.awaiting, ids.filter(id => id === pending))
        assert.deepEqual(result.dependent, ids.filter(id => id === dependent))
        const replacements = `awaiting replacements=${awaiting}, dependent replacements=${dependents}`
        assert.equal(result.summary, `bundle renders=${renders}, ${replacements}`)
        assert.equal(lines.at(-1), `${ids.length} of ${ids.length} checks passed (matching pins=${renders}, ${replacements})`)
        if (ids.includes(pending)) {
            assert.ok(lines.includes(`ok ${pending} (awaiting replacement)`))
            assert.ok(lines.includes(`ok ${dependent} (dependent awaiting replacement: ${pending})`))
        }
    }
})

test('bundle checks fail on bad replacements, changed pins and incomplete batch output', async () => {
    const ids = ['filter/source', 'filter/consumer']
    const lines = []
    const ok = await checkPinBatch(ids,
        async id => id === ids[0] ? { replaced: true, kind: 'awaiting', ok: false, errors: ['stale'] } : { replaced: false },
        async () => { throw new Error('changed pin') }, line => lines.push(line))
    assert.equal(ok, false)
    const failed = bundleResults(ids, { status: 1, stdout: lines.join('\n') })
    assert.deepEqual(failed.rendered, [])
    assert.match(failed.problems.join('\n'), /stale/)
    assert.match(failed.problems.join('\n'), /changed pin/)
    const success = ids.map(id => `ok ${id}`).join('\n')
    for (const result of [
        { status: 0, stdout: `ok ${ids[0]}` },
        { status: 0, stdout: success + '\nok ' + ids[0] },
        { status: 0, stdout: success + '\nok other/unlisted' },
        { status: 0, stdout: success + '\nok filter/consumer (unknown)' },
        { status: 0, stdout: success + '\nFAILED ' + ids[1] + ': unavailable bundle' },
        { status: 2, stdout: success },
        { status: null, signal: 'SIGTERM' },
    ]) assert.ok(bundleResults(ids, result).problems.length, JSON.stringify(result))
})

test('pin-effect-pixels checks dependent awaiting cases by replacement and keeps independent cases on their pins', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-dependent-awaiting-'))
    const dir = path.join(root, 'repo')
    const home = path.join(root, 'home')
    fs.mkdirSync(dir)
    fs.mkdirSync(home)
    const gitEnv = isolatedGitEnv(home)
    const git = (args) => execFileSync('git', ['-C', dir, ...args], { env: gitEnv, encoding: 'utf8' })
    const writeJson = (filePath, value) => {
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`)
    }
    try {
        git(['init', '-q', '--template='])
        git(['config', 'user.name', 'Test'])
        git(['config', 'user.email', 'test@example.com'])
        fs.writeFileSync(path.join(dir, '.gitattributes'), '* -text\n')

        const copyEffectWithSources = (id) => {
            const srcDir = path.join(ROOT, 'shaders/effects', id)
            const dstDir = path.join(dir, 'shaders/effects', id)
            fs.cpSync(srcDir, dstDir, { recursive: true })
            const parityCase = JSON.parse(fs.readFileSync(path.join(srcDir, 'parity-case.json'), 'utf8'))
            for (const absFile of paritySourceFiles(ROOT, parityCase)) {
                const rel = path.relative(ROOT, absFile)
                const dst = path.join(dir, rel)
                if (!fs.existsSync(dst)) {
                    fs.mkdirSync(path.dirname(dst), { recursive: true })
                    fs.copyFileSync(absFile, dst)
                }
            }
        }
        const rehashAttestation = (id) => {
            const effectDir = path.join(dir, 'shaders/effects', id)
            const caseFile = path.join(effectDir, 'parity-case.json')
            const attFile = path.join(effectDir, 'parity-attestation.json')
            const parityCase = JSON.parse(fs.readFileSync(caseFile, 'utf8'))
            const att = JSON.parse(fs.readFileSync(attFile, 'utf8'))
            att.sourceHash = computeParitySourceHash(dir, parityCase)
            att.caseHash = computeFileHash(caseFile)
            writeJson(attFile, att)
        }

        const fixtureIds = ['render/renderLit3d', 'synth3d/flythrough3d', 'synth3d/noise3d', 'synth/solid']
        for (const id of fixtureIds) copyEffectWithSources(id)

        const allCases = JSON.parse(fs.readFileSync(path.join(ROOT, 'shaders/tests/fixtures/portable/render-cases.json'), 'utf8')).cases
        const flyCase = structuredClone(allCases['synth3d/flythrough3d'])
        const litCase = structuredClone(allCases['render/renderLit3d'])
        const solidCase = structuredClone(allCases['synth/solid'])
        assert.ok(flyCase.effects.includes('render/renderLit3d'))
        assert.ok(!solidCase.effects.includes('render/renderLit3d'))

        writeJson(path.join(dir, 'shaders/tests/fixtures/portable/catalog-baseline.json'), {
            effectIds: fixtureIds,
            exportKinds: BASELINE.exportKinds.filter(([id]) => fixtureIds.includes(id)),
            metadata: Object.fromEntries(fixtureIds.map((id) => [id, BASELINE.metadata[id]])),
        })
        writeJson(path.join(dir, 'shaders/tests/fixtures/portable/render-cases.json'), {
            cases: {
                'render/renderLit3d': litCase,
                'synth3d/flythrough3d': flyCase,
                'synth3d/noise3d': structuredClone(allCases['synth3d/noise3d']),
                'synth/solid': solidCase,
            },
        })

        const boundaryWaves = structuredClone(readW25Waves(ROOT))
        boundaryWaves.through = null
        boundaryWaves.awaiting = []
        writeJson(path.join(dir, W25_WAVES_RELATIVE), boundaryWaves)
        git(['add', '-A'])
        for (const id of ['render/renderLit3d', 'synth3d/flythrough3d']) rehashAttestation(id)
        git(['add', '-A'])
        git(['commit', '-q', '-m', 'Boundary commit'])

        // Modify only render/renderLit3d and record it in awaiting while leaving synth3d/flythrough3d and synth/solid unchanged.
        const litGlsl = path.join(dir, 'shaders/effects/render/renderLit3d/glsl/renderLit3d.glsl')
        fs.appendFileSync(litGlsl, '\n// camera migration change\n')
        for (const id of ['render/renderLit3d', 'synth3d/flythrough3d']) rehashAttestation(id)
        const postWaves = structuredClone(boundaryWaves)
        postWaves.awaiting = ['render/renderLit3d']
        writeJson(path.join(dir, W25_WAVES_RELATIVE), postWaves)
        git(['add', '-A'])
        git(['commit', '-q', '-m', 'Mark renderLit3d awaiting'])

        const awaitingSet = new Set(postWaves.awaiting)

        // Dependent case routes to shared verifyDependentAwaitingReplacement and passes when unchanged.
        assert.equal(classifyPinReplacement('synth3d/flythrough3d', flyCase, awaitingSet)?.kind, 'dependent')
        const depPass = await verifyPinReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(depPass.replaced, true)
        assert.equal(depPass.kind, 'dependent')
        assert.equal(depPass.ok, true, depPass.errors.join('; '))
        assert.deepEqual(depPass.awaitingDeps, ['render/renderLit3d'])

        // Direct awaiting case routes to shared verifyAwaitingReplacement and passes.
        const directPass = await verifyPinReplacement(dir, 'render/renderLit3d', litCase)
        assert.equal(directPass.replaced, true)
        assert.equal(directPass.kind, 'awaiting')
        assert.equal(directPass.ok, true, directPass.errors.join('; '))

        // Independent case with no awaiting dependency stays on its pixel pin (never replaced).
        assert.equal(classifyPinReplacement('synth/solid', solidCase, awaitingSet), null)
        const independent = await verifyPinReplacement(dir, 'synth/solid', solidCase)
        assert.equal(independent.replaced, false)
        assert.equal(independent.kind, null)

        // Standalone scene pin (entry === null) stays on its pixel pin even when its effects include an awaiting effect.
        assert.equal(classifyPinReplacement(null, flyCase, awaitingSet), null)
        const scenePin = await verifyPinReplacement(dir, null, flyCase)
        assert.equal(scenePin.replaced, false)

        // Historical renamed effect dependencies resolve to canonical IDs before matching awaitingSet.
        const renamedDep = classifyPinReplacement(
            'synth/solid',
            { effects: ['synth/solid', 'classicNoisedeck/refract'], dsl: 'search synth, classicNoisedeck\n\nsolid().refract().write(o0)\nrender(o0)' },
            new Set(['filter/refract']),
        )
        assert.equal(renamedDep?.kind, 'dependent')
        assert.deepEqual(renamedDep?.awaitingDeps, ['filter/refract'])

        // Mutating the dependent producer's own shader must fail closed, even with refreshed attestation.
        const flyGlsl = path.join(dir, 'shaders/effects/synth3d/flythrough3d/glsl/precompute.glsl')
        fs.appendFileSync(flyGlsl, '\n// unauthorized producer change\n')
        rehashAttestation('synth3d/flythrough3d')
        const depFail = await verifyPinReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(depFail.replaced, true)
        assert.equal(depFail.kind, 'dependent')
        assert.equal(depFail.ok, false, 'mutating dependent producer shader must fail closed')
        assert.ok(
            depFail.errors.some((e) => /non-awaiting effect synth3d\/flythrough3d modified/.test(e)),
            depFail.errors.join('; '),
        )
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})
