/**
 * Migration Documentation Example Test
 *
 * Extracts every code block from docs/shaders/migration.rst, asserts that all
 * landed 2.x break sections and before/after examples are present with an
 * explicit compilation context (zero silent skips), and compiles or validates
 * each example live against the 2.x runtime and Portable v2 effect validator.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    CanvasRenderer,
    DEFAULT_SHADERS_CDN_ORIGIN,
    Effect,
    compile,
    extractShadersPragma,
    isStarterEffect,
    migrate,
    parseShadersPragma,
    registerStarterOps,
    resolveShadersPragmaSource,
    withLegacyEdition,
} from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import {
    createLegacyEdition,
    registerLegacyEffectInEdition,
    registerLegacyManifestStarterOps,
} from '../src/runtime/shaders-pragma.js'
import { expand } from '../src/runtime/expander.js'
import { effectiveLoopLevel, normalizePortableDefinition } from '../src/portable/definition.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { readPortableCatalog } from '../../scripts/lib/portable-catalog.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
const MIGRATION_DOC = path.join(REPO_ROOT, 'docs/shaders/migration.rst')
const SCHEMA_PATH = path.join(REPO_ROOT, 'shaders/portable/portable-effect.schema.json')

const REQUIRED_ANCHORS = [
    'shader-migration-moved-effects',
    'shader-migration-input-textures',
    'shader-migration-dropdowns',
    'shader-migration-int-params',
    'shader-migration-loop-tiling',
    'shader-migration-particles',
    'shader-migration-mesh-lit-camera',
    'shader-migration-shaders-pragma',
    'shader-migration-inline-starters',
    'shader-migration-classic-noise-merge',
    'shader-migration-retired-classic-effects',
    'shader-migration-classic-shapes-merge',
    'shader-migration-classic-cellnoise-merge',
]

const VALID_MODES = new Set([
    'compile-2x',
    'migrate-then-compile-2x',
    'migrate-to-shaders-pragma-1x',
    'shaders-pragma-1x',
    'shaders-pragma-1x-retired',
    'portable-v2-global',
    'portable-v2-tiling',
    'portable-v2-loop',
    'portable-v2-cooperating',
])

function extractIndentedBody(lines, startIndex, baseIndent) {
    let index = startIndex + 1
    while (index < lines.length && /^\s+:[\w-]+:/.test(lines[index]) && lines[index].search(/\S/) > baseIndent) {
        index++
    }
    const body = []
    for (; index < lines.length; index++) {
        const line = lines[index]
        if (line.trim() !== '' && line.search(/\S/) <= baseIndent) break
        body.push(line)
    }
    const nonEmptyIndents = body.filter((line) => line.trim() !== '').map((line) => line.search(/\S/))
    const depth = nonEmptyIndents.length > 0 ? Math.min(...nonEmptyIndents) : 0
    return body.map((line) => line.slice(depth)).join('\n').trim()
}

function parseMigrationDoc(source) {
    const lines = source.split('\n')
    const anchors = new Set()
    const blocks = []
    let pendingMarker = null

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index]
        const anchorMatch = line.match(/^\.\. _([a-z0-9-]+):\s*$/)
        if (anchorMatch) {
            anchors.add(anchorMatch[1])
            continue
        }
        const markerMatch = line.match(/^\.\. migration-example\s+(\S+)\s+(\S+)\s*$/)
        if (markerMatch) {
            pendingMarker = { id: markerMatch[1], mode: markerMatch[2], line: index + 1 }
            continue
        }
        const codeMatch = line.match(/^(\s*)\.\. code-block::\s*(\S+)\s*$/)
        if (codeMatch) {
            const language = codeMatch[2]
            const body = extractIndentedBody(lines, index, codeMatch[1].length)
            blocks.push({
                language,
                body,
                line: index + 1,
                marker: pendingMarker,
            })
            pendingMarker = null
        } else if (line.trim() !== '' && pendingMarker) {
            throw new Error(`Dangling .. migration-example ${pendingMarker.id} at line ${pendingMarker.line}`)
        }
    }
    if (pendingMarker) {
        throw new Error(`Dangling .. migration-example ${pendingMarker.id} at line ${pendingMarker.line}`)
    }
    return { anchors, blocks }
}

async function registerFullCatalog() {
    const catalog = await readPortableCatalog({ root: REPO_ROOT })
    const renderer = new CanvasRenderer()
    const starters = []
    const byId = new Map()

    for (const entry of catalog) {
        const modPath = path.join(REPO_ROOT, 'shaders/effects', entry.effectId, 'definition.js')
        if (!fs.existsSync(modPath)) continue
        const { default: exported } = await import(pathToFileURL(modPath).href)
        const instance = typeof exported === 'function' ? new exported() : exported
        const [namespace] = entry.effectId.split('/')
        const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        if (isStarterEffect({ instance })) {
            starters.push(`${namespace}.${instance.func}`)
            if (namespace === 'synth' || namespace === 'synth3d') starters.push(instance.func)
        }
        byId.set(entry.effectId, instance)
    }
    registerStarterOps(starters)
    return { renderer, byId }
}

function compileAndExpand(source, label) {
    const compiled = compile(source)
    const errors = (compiled.diagnostics || []).filter((d) => d.severity === 'error')
    assert.deepEqual(errors, [], `${label}: expected zero compile errors, got ${JSON.stringify(errors)}`)
    const graph = expand(compiled)
    assert.deepEqual(graph.errors || [], [], `${label}: expected zero expand errors`)
    assert.ok(graph.passes.length > 0, `${label}: expected non-empty pass graph`)
    return { compiled, graph }
}

function validatePortableDocExample(overrides, label) {
    const raw = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Migration Example',
        namespace: 'user',
        func: 'migrationExample',
        description: 'Minimal Portable v2 effect used to validate migration documentation examples',
        tags: ['color'],
        globals: {},
        passes: {
            main: {
                program: 'main',
                inputs: { inputTex: 'inputTex' },
                outputs: { fragColor: 'outputTex' },
            },
        },
        textures: {},
        ...overrides,
    }
    const normalized = normalizePortableDefinition(raw)
    assert.deepEqual(
        normalized.diagnostics || [],
        [],
        `${label}: Portable v2 normalization failed: ${JSON.stringify(normalized.diagnostics)}`,
    )
    const errors = validateEffectDefinition(normalized.definition)
    assert.deepEqual(errors, [], `${label}: invalid Portable v2 definition: ${errors.join('; ')}`)
    return normalized.definition
}

const MIGRATED_DSL_PAIRS = new Map([
    ['moved-effects-before', 'moved-effects-after'],
    ['input-textures-dsl-before', 'input-textures-dsl-after'],
    ['dropdown-dsl-before', 'dropdown-dsl-after'],
    ['int-params-dsl-before', 'int-params-dsl-after'],
    ['tiling-dsl-before', 'tiling-dsl-after'],
    ['particles-dsl-before', 'particles-dsl-after'],
    ['mesh-camera-before', 'mesh-camera-after'],
    ['lit3d-camera-before', 'lit3d-camera-after'],
    ['classic-noise-merge-before', 'classic-noise-merge-after'],
    ['retired-classic-effects-before', 'retired-classic-effects-after'],
    ['classic-shapes-merge-before', 'classic-shapes-merge-after'],
    ['classic-cellnoise-merge-before', 'classic-cellnoise-merge-after'],
])

const CATALOG_GLOBAL_EXAMPLES = new Map([
    ['input-textures-def-after', { effectId: 'mixer/blendMode', param: 'blendTex' }],
    ['dropdown-def-after', { effectId: 'filter/dither', param: 'palette' }],
    ['int-params-def-after', { effectId: 'synth/modPattern', param: 'repeat1' }],
])

function readCatalogDefinitionJson(effectId) {
    const defPath = path.join(REPO_ROOT, 'shaders/effects', effectId, 'definition.json')
    return JSON.parse(fs.readFileSync(defPath, 'utf8'))
}

const docSource = fs.readFileSync(MIGRATION_DOC, 'utf8')
const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'))
const { anchors, blocks } = parseMigrationDoc(docSource)
const blocksById = new Map(blocks.filter((b) => b.marker).map((b) => [b.marker.id, b]))
await registerFullCatalog()

test('migration.rst declares all landed 2.x break anchors and tags every DSL and JSON block', () => {
    for (const anchor of REQUIRED_ANCHORS) {
        assert.ok(anchors.has(anchor), `Missing required section anchor .. _${anchor}: in docs/shaders/migration.rst`)
    }
    const seenIds = new Set()
    for (const block of blocks) {
        if (block.language === 'javascript') {
            assert.ok(block.body.includes('migrate('), `JavaScript snippet at line ${block.line} should demonstrate migrate()`)
            continue
        }
        assert.ok(block.marker, `Code block (${block.language}) at line ${block.line} must carry a .. migration-example marker`)
        assert.ok(VALID_MODES.has(block.marker.mode), `Unknown mode '${block.marker.mode}' on ${block.marker.id}`)
        assert.ok(!seenIds.has(block.marker.id), `Duplicate migration-example id '${block.marker.id}'`)
        seenIds.add(block.marker.id)
    }
    assert.ok(seenIds.size >= 24, `Expected full before/after example coverage, found ${seenIds.size}`)
})

for (const block of blocks) {
    if (!block.marker) continue
    const { id, mode } = block.marker

    test(`migration example [${id}] (${mode})`, () => {
        if (mode === 'compile-2x') {
            const { graph } = compileAndExpand(block.body, id)
            if (id === 'inline-starters-after') {
                const noiseOut = Object.values(graph.passes.find((p) => p.effectFunc === 'noise').outputs)[0]
                const caPass = graph.passes.find((p) => p.effectFunc === 'cellularAutomata' && p.inputs && 'tex' in p.inputs)
                assert.ok(caPass, `${id}: expected cellularAutomata pass receiving inline seedTex`)
                assert.equal(caPass.inputs.tex, noiseOut, `${id}: inline starter must receive upstream noise() output`)
                assert.equal(caPass.inlineInputs?.seedTex, noiseOut, `${id}: inlineInputs must bind seedTex`)
                assert.equal(
                    graph.elementKeys?.ca?.state?.global_ca_state,
                    'global_ca_state_id_ca@synth.cellularAutomata',
                    `${id}: expected element-keyed cellularAutomata state buffer`,
                )
            }
            if (id === 'state-scopes-dsl-after') {
                const ca2dState = graph.elementKeys?.ca2d?.state?.global_ca_state
                const ca3dState = graph.elementKeys?.ca3d?.state?.global_ca_state
                assert.equal(ca2dState, 'global_ca_state_id_ca2d@synth.cellularAutomata')
                assert.equal(ca3dState, 'global_ca_state_id_ca3d@synth3d.cellularAutomata3d')
                assert.notEqual(ca2dState, ca3dState, `${id}: 2D and 3D cellularAutomata must not share state`)
            }
            if (id.endsWith('-after') || id === 'particles-dsl-emitter') {
                const reMigrated = migrate(block.body)
                assert.equal(
                    reMigrated.changed,
                    false,
                    `${id}: 2.x DSL example must carry current migration directive and be idempotent under migrate()`,
                )
            }
            return
        }

        if (mode === 'migrate-then-compile-2x') {
            const migrated = migrate(block.body)
            if (id === 'input-textures-dsl-before') {
                // Verify deprecated alias acceptance (until 2028-06-01) before migration.
                compileAndExpand(block.body, `${id} (alias)`)
            }
            const pairedAfterId = MIGRATED_DSL_PAIRS.get(id)
            if (pairedAfterId) {
                const afterBlock = blocksById.get(pairedAfterId)
                assert.ok(afterBlock, `${id}: missing paired after block ${pairedAfterId}`)
                assert.equal(migrated.changed, true, `${id}: migrate() must rewrite 1.x program`)
                assert.equal(
                    migrated.source.trim(),
                    afterBlock.body.trim(),
                    `${id}: migrate(before).source must exactly match ${pairedAfterId}`,
                )
            }
            compileAndExpand(migrated.source, `${id} (migrated)`)
            return
        }

        if (mode === 'migrate-to-shaders-pragma-1x') {
            assert.equal(extractShadersPragma(block.body), null, `${id}: before block must not declare shaders pragma`)
            const migrated = migrate(block.body)
            assert.equal(migrated.changed, true, `${id}: migrate() must insert shaders 1`)
            assert.equal(migrated.report.some(e => e.kind === 'failed'), false, `${id}: migrate() must not record a failure`)
            assert.equal(extractShadersPragma(migrated.source), '1', `${id}: migrated source must declare shaders 1`)
            assert.doesNotMatch(migrated.source, /^\s*migration\s+\d/m, `${id}: must not write migration directive alongside shaders 1`)
            const pairedAfterId = MIGRATED_DSL_PAIRS.get(id)
            if (pairedAfterId) {
                const afterBlock = blocksById.get(pairedAfterId)
                assert.ok(afterBlock, `${id}: missing paired after block ${pairedAfterId}`)
                assert.equal(
                    migrated.source.trim(),
                    afterBlock.body.trim(),
                    `${id}: migrate(before).source must exactly match ${pairedAfterId}`,
                )
            }
            return
        }

        if (mode === 'shaders-pragma-1x' || mode === 'shaders-pragma-1x-retired') {
            const version = extractShadersPragma(block.body)
            assert.ok(version, `${id}: expected a shaders 1.x pragma directive`)
            const parsed = parseShadersPragma(version)
            assert.equal(parsed.pathSegment, `/${version}/`, `${id}: unexpected pragma pathSegment`)
            const resolved = resolveShadersPragmaSource(version)
            assert.equal(resolved.kind, 'cdn', `${id}: expected default CDN resolution`)
            assert.equal(
                resolved.manifestUrl,
                `${DEFAULT_SHADERS_CDN_ORIGIN}/${version}/effects/manifest.json`,
                `${id}: unexpected manifestUrl`,
            )
            const migrated = migrate(block.body)
            assert.equal(migrated.changed, false, `${id}: migrate() must leave shaders pragma programs unchanged`)
            assert.equal(migrated.source, block.body, `${id}: migrate() must preserve pragma program source verbatim`)
            if (mode === 'shaders-pragma-1x-retired') {
                // Retired classic effects are absent from 2.x and compile in an isolated 1.x edition store.
                const compiled2x = compile(block.body)
                const errors2x = (compiled2x.diagnostics || []).filter((d) => d.severity === 'error')
                assert.ok(errors2x.length > 0, `${id}: retired effect must not exist in 2.x catalog`)
                const edition = createLegacyEdition(version, resolved)
                edition.manifest = { 'classicNoisedeck/caustic': { starter: true } }
                registerLegacyManifestStarterOps(edition)
                const causticStub = new Effect({
                    name: 'Caustic',
                    namespace: 'classicNoisedeck',
                    func: 'caustic',
                    globals: {
                        scale: { type: 'float', default: 75, min: 1, max: 200, uniform: 'scale' },
                    },
                    passes: [
                        {
                            name: 'main',
                            program: 'main',
                            inputs: {},
                            outputs: { fragColor: 'outputTex' },
                        },
                    ],
                })
                registerLegacyEffectInEdition(edition, {
                    namespace: 'classicNoisedeck',
                    name: 'caustic',
                    instance: causticStub,
                })
                const { compiled } = withLegacyEdition(edition, () => compileAndExpand(block.body, id))
                assert.equal(compiled.shaders, version, `${id}: compiled.shaders must preserve version '${version}'`)
                return
            }
            const { compiled } = compileAndExpand(block.body, id)
            assert.equal(compiled.shaders, version, `${id}: compiled.shaders must preserve version '${version}'`)
            if (id === 'shaders-pragma-patch') {
                assert.equal(compiled.gamut, 'p3', `${id}: expected gamut p3 alongside shaders pragma`)
            }
            return
        }

        if (mode === 'portable-v2-global') {
            const globals = JSON.parse(block.body)
            validatePortableDocExample({ globals }, id)
            const catalogSpec = CATALOG_GLOBAL_EXAMPLES.get(id)
            if (catalogSpec) {
                const catalogDef = readCatalogDefinitionJson(catalogSpec.effectId)
                assert.deepEqual(
                    globals[catalogSpec.param],
                    catalogDef.globals[catalogSpec.param],
                    `${id}: JSON must match live ${catalogSpec.effectId} globals.${catalogSpec.param}`,
                )
            }
            return
        }

        if (mode === 'portable-v2-tiling') {
            const partial = JSON.parse(block.body)
            validatePortableDocExample(partial, id)
            return
        }

        if (mode === 'portable-v2-loop') {
            const partial = JSON.parse(block.body)
            assert.deepEqual(
                schema?.properties?.loopLevel?.enum,
                ['noise', 'exact'],
                `${id}: portable-effect.schema.json must define loopLevel enum`,
            )
            const def = validatePortableDocExample(partial, id)
            const expectedLevel = partial.loopLevel ?? 'noise'
            assert.equal(
                effectiveLoopLevel(def),
                expectedLevel,
                `${id}: effectiveLoopLevel() must return ${expectedLevel}`,
            )
            return
        }

        if (mode === 'portable-v2-cooperating') {
            const partial = JSON.parse(block.body)
            const def = validatePortableDocExample(partial, id)
            if (id === 'cooperating-groups-def-before') {
                assert.equal(def.cooperatingGroups, undefined, `${id}: before example must omit cooperatingGroups`)
            } else if (id === 'cooperating-groups-def-after') {
                const liveLoopEnd = readCatalogDefinitionJson('render/loopEnd')
                assert.deepEqual(
                    def.cooperatingGroups,
                    liveLoopEnd.cooperatingGroups,
                    `${id}: cooperatingGroups must match live render/loopEnd definition`,
                )
            }
            return
        }

        assert.fail(`Unhandled mode ${mode}`)
    })
}

test('migration.rst covers all three shaders pragma forms and verifies unpinned before block migrates', () => {
    const pragmaBlocks = blocks.filter((b) => b.marker?.mode === 'shaders-pragma-1x')
    const precisions = new Set(pragmaBlocks.map((b) => parseShadersPragma(extractShadersPragma(b.body)).precision))
    assert.deepEqual(
        [...precisions].sort(),
        ['major', 'minor', 'patch'],
        'shaders pragma section must demonstrate major (1), minor (1.0), and patch (1.0.353) forms',
    )
    const beforeBlock = blocksById.get('shaders-pragma-before')
    assert.ok(beforeBlock, 'missing shaders-pragma-before example')
    assert.equal(extractShadersPragma(beforeBlock.body), null, 'shaders-pragma-before must not declare a shaders pragma')
    assert.equal(migrate(beforeBlock.body).changed, true, 'unpinned shaders-pragma-before must migrate for 2.x')
})
