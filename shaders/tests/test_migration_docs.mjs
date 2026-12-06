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
    compile,
    isStarterEffect,
    migrate,
    registerStarterOps,
} from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { expand } from '../src/runtime/expander.js'
import { normalizePortableDefinition } from '../src/portable/definition.js'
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
]

const VALID_MODES = new Set([
    'compile-2x',
    'migrate-then-compile-2x',
    'portable-v2-global',
    'portable-v2-tiling',
    'portable-v2-loop',
    'glsl-snippet',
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
    const normErrors = (normalized.diagnostics || []).filter((d) => d.severity === 'error')
    assert.deepEqual(normErrors, [], `${label}: Portable v2 normalization failed: ${JSON.stringify(normErrors)}`)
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

test('migration.rst declares all landed 2.x break anchors and tags every DSL/JSON/GLSL block', () => {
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
            compileAndExpand(block.body, id)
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
            assert.ok(Boolean(schema?.properties?.loopLevel), `${id}: portable-effect.schema.json must define loopLevel`)
            assert.ok(['noise', 'exact'].includes(partial.loopLevel), `${id}: loopLevel must be 'noise' or 'exact'`)
            validatePortableDocExample(partial, id)
            return
        }

        if (mode === 'glsl-snippet') {
            assert.ok(block.body.length > 0)
            assert.doesNotMatch(block.body, /\bvUv\b|\baspectRatio\b/, `${id}: must not use deprecated GLSL identifiers`)
            if (id === 'loop-glsl-after') {
                assert.match(block.body, /\bTAU\b/, `${id}: must demonstrate 1-periodic TAU wrapping`)
            }
            return
        }

        assert.fail(`Unhandled mode ${mode}`)
    })
}
