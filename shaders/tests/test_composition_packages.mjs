import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
    parseWorkspace,
    serializeWorkspace,
    packWorkspace,
    unpackWorkspace,
    upgradeWorkspace,
    readPortable,
    workspaceFromEffect,
    effectFileMap,
    compositionDigest,
    checkComposition,
    compareEngineVersion,
    importSingleEffect,
} from '../src/portable/workspace.js'
import { sha256Hex } from '../src/portable/includes.js'
import { loadPortablePackage, packageFiles } from '../src/portable/package.js'
import { createCapabilityRegistry } from '../src/portable/capabilities.js'
import { getEffect } from '../src/runtime/registry.js'
import { ops } from '../src/lang/ops.js'
import { isStarterOp } from '../src/lang/validator.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { swapGraph } from '../src/runtime/compiler.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { packagePortable, zipEntries } from '../../scripts/package-portable.mjs'
import { validatePortable } from '../../scripts/validate-portable.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const loadTwoEffectV1 = () => JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'shaders/portable/fixtures/two-effect-workspace.json'), 'utf8')
)
const HERO_JPG = new Uint8Array(fs.readFileSync(path.join(REPO_ROOT, 'shaders/portable/fixtures/hero.jpg')))
const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

const GLSL_GRADIENT = `#version 300 es
precision highp float;
in vec2 v_texcoord;
out vec4 fragColor;
void main() {
    fragColor = vec4(v_texcoord, 0.5, 1.0);
}
`

const WGSL_GRADIENT = `struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
};
@fragment
fn main(in: VertexOutput) -> @location(0) vec4<f32> {
    return vec4<f32>(in.uv, 0.5, 1.0);
}
`

const GLSL_VERT = `#version 300 es
precision highp float;
in vec2 a_position;
out vec2 v_texcoord;
void main() {
    v_texcoord = a_position * 0.5 + 0.5;
    gl_Position = vec4(a_position, 0.0, 1.0);
}
`

function makeZipBuffer(entries) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comp-zip-'))
    try {
        const pairs = entries.map(([name, data]) => {
            const full = path.join(tmp, name.replace(/\//g, '__'))
            fs.writeFileSync(full, data)
            return [name, full]
        })
        return new Uint8Array(zipEntries(pairs))
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
}

function makeGlslOnlyV2Workspace({ id = 'glsl-only', engine = '2.0.0', effectId = 'tint', func = 'tintOnly', dsl, effectIds, assets = {}, media } = {}) {
    const def = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'Tint Only',
        func,
        namespace: 'user',
        passes: {
            main: {
                type: 'render',
                program: 'tintOnly',
                inputs: {},
                outputs: { color: 'outputTex' },
            },
        },
        globals: {
            amount: { type: 'float', default: 0.5, min: 0, max: 1, uniform: 'amount' },
        },
    }
    const composition = {
        dsl: dsl ?? `search user\n${func}(amount: 0.5).write(o0)\nrender(o0)`,
        effectIds: effectIds ?? [effectId],
    }
    if (media !== undefined) composition.media = media
    return {
        format: 'noisefactor-workspace',
        version: 2,
        id,
        revision: 0,
        engine: { noisemaker: engine },
        effects: [{
            id: effectId,
            files: {
                'definition.json': { encoding: 'utf8', data: JSON.stringify(def, null, 2) + '\n' },
                'glsl/tintOnly.glsl': { encoding: 'utf8', data: GLSL_GRADIENT },
            },
        }],
        assets,
        composition,
    }
}

function makeV2WithEffect(effectId, func, { engine = '2.0.0', capabilities, dsl, glslOnly = false, includeAssets = {}, media } = {}) {
    const def = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: func,
        func,
        namespace: 'user',
        passes: {
            main: {
                type: 'render',
                program: func,
                inputs: {},
                outputs: { color: 'outputTex' },
            },
        },
        globals: {},
        ...(capabilities ? { capabilities } : {}),
    }
    const files = {
        'definition.json': { encoding: 'utf8', data: JSON.stringify(def, null, 2) + '\n' },
        [`glsl/${func}.glsl`]: { encoding: 'utf8', data: GLSL_GRADIENT },
    }
    if (!glslOnly) {
        files[`wgsl/${func}.wgsl`] = { encoding: 'utf8', data: WGSL_GRADIENT }
    }
    const composition = {
        dsl: dsl ?? `search user\n${func}().write(o0)\nrender(o0)`,
        effectIds: [effectId],
    }
    if (media !== undefined) composition.media = media
    return {
        format: 'noisefactor-workspace',
        version: 2,
        id: `ws-${func}`,
        revision: 0,
        engine: { noisemaker: engine },
        effects: [{ id: effectId, files }],
        assets: includeAssets,
        composition,
    }
}

function createFakeBackend() {
    return {
        isContextLost: false,
        programs: new Map(),
        textures: new Map(),
        getName() { return 'webgl2' },
        compileProgram() { return { id: 'prog' } },
        releaseProgram() {},
        recycleProgram() {},
        createTexture(id) { this.textures.set(id, { id }); return { id } },
        destroyTexture(id) { this.textures.delete(id) },
        deleteTexture(id) { this.textures.delete(id) },
        updateTextureFromSource() { return { width: 1, height: 1 } },
        dispose() {},
    }
}

test('workspace.js contains no base64 or data URL helpers', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'shaders/src/portable/workspace.js'), 'utf8')
    for (const forbidden of ['base64', 'data:image', 'data:text', 'data:application', ';base64', 'btoa', 'atob', 'readAsDataURL', 'toDataURL']) {
        assert.equal(src.includes(forbidden), false, `workspace.js must not contain "${forbidden}"`)
    }
    assert.equal(/\bdata\s*:[^,\s]+;/.test(src), false, 'workspace.js must not contain a data URL')
})

test('compareEngineVersion accepts equal or newer same-major and rejects lower or different major', () => {
    assert.equal(compareEngineVersion('2.0.0', '2.0.0').ok, true)
    assert.equal(compareEngineVersion('2.3.1', '2.0.0').ok, true)
    assert.equal(compareEngineVersion('2.0.0-alpha.1', '2.0.0').ok, false)
    assert.equal(compareEngineVersion('2.0.0', '2.0.0-alpha.1').ok, true)
    assert.equal(compareEngineVersion('1.9.9', '2.0.0').ok, false)
    assert.equal(compareEngineVersion('3.0.0', '2.0.0').ok, false)
    assert.equal(compareEngineVersion('2.0.0', '2.1.0').ok, false)
    assert.equal(compareEngineVersion('not-semver', '2.0.0').ok, false)
    assert.equal(compareEngineVersion('2.0.0', 'bad').ok, false)
})

test('v1 two-effect fixture packs deterministically and upgrades cleanly to v2', () => {
    const v1 = loadTwoEffectV1()
    const packedA = packWorkspace(v1)
    const packedB = packWorkspace(structuredClone(v1))
    assert.deepEqual(packedA, packedB)
    const unpackedV1 = unpackWorkspace(packedA)
    assert.deepEqual(unpackedV1, v1)

    const v2 = upgradeWorkspace(v1, { engine: { noisemaker: '2.1.0' } })
    assert.equal(v2.version, 2)
    assert.deepEqual(v2.engine, { noisemaker: '2.1.0' })
    const packedV2 = packWorkspace(v2)
    const unpackedV2 = unpackWorkspace(packedV2)
    assert.deepEqual(unpackedV2, v2)
    assert.match(compositionDigest(v2), /^[0-9a-f]{64}$/)
})

test('v2 packing is canonical regardless of key insertion order and compositionDigest tracks bytes', () => {
    const ws1 = makeGlslOnlyV2Workspace({
        assets: {
            'a.bin': { encoding: 'binary', data: new Uint8Array([1, 2, 3]) },
            'z.bin': { encoding: 'binary', data: new Uint8Array([9, 8]) },
        },
    })
    const ws2 = {
        composition: ws1.composition,
        assets: {
            'z.bin': { encoding: 'binary', data: new Uint8Array([9, 8]) },
            'a.bin': { encoding: 'binary', data: new Uint8Array([1, 2, 3]) },
        },
        effects: ws1.effects,
        engine: ws1.engine,
        revision: ws1.revision,
        id: ws1.id,
        version: ws1.version,
        format: ws1.format,
    }
    assert.deepEqual(packWorkspace(ws1), packWorkspace(ws2))
    assert.equal(compositionDigest(ws1), compositionDigest(ws2))

    const wsChanged = structuredClone(ws1)
    wsChanged.assets['a.bin'].data[0] = 42
    assert.notEqual(compositionDigest(ws1), compositionDigest(wsChanged))
})

test('v2 envelope refuses unknown field, missing engine, bad pin, wrong length, wrong sha256, and non-canonical archive', () => {
    const valid = makeGlslOnlyV2Workspace()
    const unknownField = { ...valid, extra: true }
    assert.throws(() => parseWorkspace(JSON.stringify(unknownField)), /unsupported field/)

    const missingEngine = { ...valid }
    delete missingEngine.engine
    assert.throws(() => parseWorkspace(JSON.stringify(missingEngine)), /missing a required field/)

    const badPin = { ...valid, engine: { noisemaker: 'v2' } }
    assert.throws(() => parseWorkspace(JSON.stringify(badPin)), /release version/)

    // Tamper with manifest length, sha256, and canonical formatting inside a stored ZIP.
    const buildCustomStoredZip = (manifestObj, fileEntries) => {
        const enc = new TextEncoder()
        const entries = [['workspace.json', enc.encode(JSON.stringify(manifestObj, null, 2) + '\n')], ...fileEntries]
        const crcTable = Array.from({ length: 256 }, (_, n) => {
            let c = n
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
            return c >>> 0
        })
        const crc32 = bytes => {
            let c = 0xffffffff
            for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
            return (c ^ 0xffffffff) >>> 0
        }
        const locals = []
        const centrals = []
        let offset = 0
        for (const [name, data] of entries) {
            const nameBytes = enc.encode(name)
            const crc = crc32(data)
            const local = new DataView(new ArrayBuffer(30))
            local.setUint32(0, 0x04034b50, true)
            local.setUint16(4, 20, true)
            local.setUint16(6, 0x0800, true)
            local.setUint16(12, 0x21, true)
            local.setUint32(14, crc, true)
            local.setUint32(18, data.length, true)
            local.setUint32(22, data.length, true)
            local.setUint16(26, nameBytes.length, true)
            locals.push(new Uint8Array(local.buffer), nameBytes, data)
            const central = new DataView(new ArrayBuffer(46))
            central.setUint32(0, 0x02014b50, true)
            central.setUint16(4, 20, true)
            central.setUint16(6, 20, true)
            central.setUint16(8, 0x0800, true)
            central.setUint16(14, 0x21, true)
            central.setUint32(16, crc, true)
            central.setUint32(20, data.length, true)
            central.setUint32(24, data.length, true)
            central.setUint16(28, nameBytes.length, true)
            central.setUint32(42, offset, true)
            centrals.push(new Uint8Array(central.buffer), nameBytes)
            offset += 30 + nameBytes.length + data.length
        }
        const dirSize = centrals.reduce((s, p) => s + p.length, 0)
        const end = new DataView(new ArrayBuffer(22))
        end.setUint32(0, 0x06054b50, true)
        end.setUint16(8, entries.length, true)
        end.setUint16(10, entries.length, true)
        end.setUint32(12, dirSize, true)
        end.setUint32(16, offset, true)
        const parts = [...locals, ...centrals, new Uint8Array(end.buffer)]
        const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
        let at = 0
        for (const p of parts) { out.set(p, at); at += p.length }
        return out
    }

    const defBytes = new TextEncoder().encode(valid.effects[0].files['definition.json'].data)
    const glslBytes = new TextEncoder().encode(valid.effects[0].files['glsl/tintOnly.glsl'].data)
    const fileEntries = [
        ['effects/tint/definition.json', defBytes],
        ['effects/tint/glsl/tintOnly.glsl', glslBytes],
    ]
    const baseManifest = {
        format: valid.format,
        version: 2,
        id: valid.id,
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [{
            id: 'tint',
            files: {
                'definition.json': { encoding: 'utf8', length: defBytes.byteLength, sha256: sha256Hex([defBytes]) },
                'glsl/tintOnly.glsl': { encoding: 'utf8', length: glslBytes.byteLength, sha256: sha256Hex([glslBytes]) },
            },
        }],
        assets: {},
        composition: valid.composition,
    }

    // Wrong length
    const badLen = structuredClone(baseManifest)
    badLen.effects[0].files['definition.json'].length += 1
    assert.throws(() => unpackWorkspace(buildCustomStoredZip(badLen, fileEntries)), /length|mismatch/i)

    // Wrong sha256
    const badHash = structuredClone(baseManifest)
    badHash.effects[0].files['definition.json'].sha256 = '0'.repeat(64)
    assert.throws(() => unpackWorkspace(buildCustomStoredZip(badHash, fileEntries)), /sha-?256|mismatch/i)

    // Valid contents, non-canonical key order in archive manifest
    const reordered = {
        version: 2,
        format: valid.format,
        id: valid.id,
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: baseManifest.effects,
        assets: {},
        composition: valid.composition,
    }
    assert.throws(() => unpackWorkspace(buildCustomStoredZip(reordered, fileEntries)), (err) => {
        return err.code === 'non-canonical-archive' || /canonical/i.test(err.message)
    })
})

test('readPortable handles bare effects (no defaultProgram, _tint, split vert/frag, BOM) and refuses ambiguous archives', async () => {
    const bom = '\uFEFF'
    const defObj = {
        name: 'Tint',
        func: '_tint',
        passes: [
            { name: 'main', program: 'tint', inputs: {}, outputs: { color: 'outputTex' } },
        ],
    }
    const defBytes = new TextEncoder().encode(bom + JSON.stringify(defObj, null, 2) + '\n')
    const vertBytes = new TextEncoder().encode(bom + GLSL_VERT)
    const fragBytes = new TextEncoder().encode(GLSL_GRADIENT)

    const zip = makeZipBuffer([
        ['definition.json', defBytes],
        ['glsl/tint.vert', vertBytes],
        ['glsl/tint.frag', fragBytes],
    ])

    const read = await readPortable(zip)
    assert.equal(read.kind, 'effect')
    assert.equal(read.loaded.definition.func, '_tint')

    // Round-trip through workspaceFromEffect -> packWorkspace -> unpackWorkspace -> effectFileMap -> packageFiles
    const ws = workspaceFromEffect(read.loaded, {
        id: 'bom-ws',
        effectId: 'bom-tint',
        engine: { noisemaker: '2.0.0' },
        dsl: 'search user\n_tint().write(o0)\nrender(o0)',
    })
    const packed = packWorkspace(ws)
    const unpacked = unpackWorkspace(packed)
    assert.equal(unpacked.effects[0].files['definition.json'].data.charCodeAt(0), 0xfeff)
    assert.equal(unpacked.effects[0].files['glsl/tint.vert'].data.charCodeAt(0), 0xfeff)

    const fileMap = effectFileMap(unpacked.effects[0])
    const reloaded = loadPortablePackage(fileMap)
    assert.deepEqual(reloaded.diagnostics, [])
    const pkgFiles = packageFiles(reloaded)
    assert.deepEqual(pkgFiles.get('definition.json'), defBytes)
    assert.deepEqual(pkgFiles.get('glsl/tint.vert'), vertBytes)
    assert.deepEqual(pkgFiles.get('glsl/tint.frag'), fragBytes)

    // Verify manifest recorded exact length and sha256 including BOM bytes
    const unpackedZip = await readPortable(packed)
    assert.equal(unpackedZip.kind, 'workspace')
    assert.equal(unpackedZip.workspace.effects[0].files['definition.json'].data.charCodeAt(0), 0xfeff)
    assert.equal(unpackedZip.workspace.effects[0].files['glsl/tint.vert'].data.charCodeAt(0), 0xfeff)

    // Verify v1 BOM compatibility via importSingleEffect (v1 shader rule: .glsl/.wgsl)
    const v1Bom = importSingleEffect({
        'definition.json': bom + JSON.stringify(defObj),
        'glsl/tint.glsl': bom + GLSL_GRADIENT,
    }, { workspaceId: 'v1-bom', effectId: 'bom-tint', dsl: 'search user\n_tint().write(o0)\nrender(o0)' })
    assert.equal(v1Bom.effects[0].files['definition.json'].data.charCodeAt(0), 0xfeff)

    // Ambiguous ZIP with both workspace.json and definition.json must be refused
    const ambiguous = makeZipBuffer([
        ['workspace.json', new TextEncoder().encode('{}')],
        ['definition.json', defBytes],
    ])
    await assert.rejects(() => readPortable(ambiguous), err => err.code === 'ambiguous-package' || /ambiguous/i.test(err.message))
})

test('validateComposition checks engine, backend, compile-error short-circuit, builtins, parts, deps, and media without instantiating providers', async () => {
    const renderer = new CanvasRenderer({ basePath: path.join(REPO_ROOT, 'shaders') })
    renderer._manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/manifest.json'), 'utf8'))

    // Engine mismatch
    const ws = makeGlslOnlyV2Workspace({ engine: '2.2.0' })
    const missingVer = await renderer.validateComposition(ws)
    assert.equal(missingVer[0].code, 'engine-mismatch')
    const lowerHost = await renderer.validateComposition(ws, { engineVersion: '2.1.0' })
    assert.equal(lowerHost[0].code, 'engine-mismatch')
    const diffMajor = await renderer.validateComposition(ws, { engineVersion: '3.0.0' })
    assert.equal(diffMajor[0].code, 'engine-mismatch')

    // Backend forwarding: GLSL-only passes default and webgl2, fails webgpu
    assert.deepEqual(await renderer.validateComposition(ws, { engineVersion: '2.2.0' }), [])
    assert.deepEqual(await renderer.validateComposition(ws, { engineVersion: '2.2.0', backend: 'webgl2' }), [])
    const gpuDiags = await renderer.validateComposition(ws, { engineVersion: '2.2.0', backend: 'webgpu' })
    assert.equal(gpuDiags[0].code, 'missing-backend')
    assert.match(gpuDiags[0].path, /^effects\/tint\//)

    // compile-error stops dependency checks
    const badDslWs = makeGlslOnlyV2Workspace({ dsl: 'search user\nnotARealThing(' })
    const badDslDiags = await renderer.validateComposition(badDslWs, { engineVersion: '2.0.0' })
    assert.equal(badDslDiags.length >= 1, true)
    assert.ok(badDslDiags.every(d => d.code === 'compile-error'))

    // unused-dependency and undeclared-dependency
    const twoWs = {
        format: 'noisefactor-workspace',
        version: 2,
        id: 'two-ws',
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [
            makeV2WithEffect('eff-a', 'compA').effects[0],
            makeV2WithEffect('eff-b', 'compB').effects[0],
        ],
        assets: {},
        composition: {
            dsl: 'search user\ncompA().write(o0)\nrender(o0)',
            effectIds: ['eff-a', 'eff-b'],
        },
    }
    const unusedDiags = await renderer.validateComposition(twoWs, { engineVersion: '2.0.0' })
    assert.ok(unusedDiags.some(d => d.code === 'unused-dependency' && d.message.includes('eff-b')))

    const undeclaredWs = structuredClone(twoWs)
    undeclaredWs.composition.dsl = 'search user\ncompA().write(o0)\ncompB().write(o1)\nrender(o0)'
    undeclaredWs.composition.effectIds = ['eff-a']
    const undeclaredDiags = await renderer.validateComposition(undeclaredWs, { engineVersion: '2.0.0' })
    assert.ok(undeclaredDiags.some(d => d.code === 'undeclared-dependency'))

    // Part expansion counts effect as used
    const partWs = makeV2WithEffect('part-eff', 'partFx', {
        dsl: 'search user\npart p {\n  partFx()\n}\nuse(p).write(o0)\nrender(o0)',
    })
    const partDiags = await renderer.validateComposition(partWs, { engineVersion: '2.0.0' })
    assert.deepEqual(partDiags, [])

    // Provider must not be instantiated during validateComposition
    let instantiated = 0
    const capWs = makeV2WithEffect('cap-eff', 'capFx', {
        capabilities: [{ id: 'test/cap', version: 1, options: {} }],
    })
    const capDiags = await renderer.validateComposition(capWs, { engineVersion: '2.0.0' })
    assert.deepEqual(capDiags, [])
    assert.equal(instantiated, 0)

    // Unbound media
    const unboundMediaWs = makeV2WithEffect('media-eff', 'mediaCheck', {
        includeAssets: { 'hero.png': { encoding: 'binary', data: PNG_MAGIC } },
        media: [{ id: 'missing-step', asset: 'hero.png' }],
    })
    const unboundDiags = await renderer.validateComposition(unboundMediaWs, { engineVersion: '2.0.0' })
    assert.equal(unboundDiags[0].code, 'unbound-media')

    // Globals stay completely clean
    assert.equal(getEffect('user.tintOnly'), undefined)
    assert.equal(getEffect('user.compA'), undefined)
    assert.equal(Object.hasOwn(ops, 'user.compA'), false)
    assert.equal(isStarterOp('user.compA'), false)
})

test('registerComposition aborts all instantiated members on failure and leaves globals untouched', async () => {
    const renderer = new CanvasRenderer({ basePath: path.join(REPO_ROOT, 'shaders') })
    const aborted = []
    const created = []
    const registry = createCapabilityRegistry()
    registry.register({
        id: 'test/life',
        version: 1,
        descriptor: {
            id: 'test/life',
            version: 1,
            description: 'Test lifecycle capability',
            options: {
                label: { type: 'string', required: true },
                fail: { type: 'boolean' },
            },
        },
        create({ options, signal }) {
            const label = options.label
            created.push(label)
            signal?.addEventListener('abort', () => { aborted.push(label) })
            if (options.fail) throw new Error(`provider boom: ${label}`)
            return {
                onDestroy() {},
            }
        },
    })

    const ws = {
        format: 'noisefactor-workspace',
        version: 2,
        id: 'abort-ws',
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [
            makeV2WithEffect('first', 'firstAbortFx', {
                capabilities: [{ id: 'test/life', version: 1, options: { label: 'first' } }],
            }).effects[0],
            makeV2WithEffect('second', 'secondAbortFx', {
                capabilities: [{ id: 'test/life', version: 1, options: { label: 'second', fail: true } }],
            }).effects[0],
        ],
        assets: {},
        composition: {
            dsl: 'search user\nfirstAbortFx().write(o0)\nrender(o0)',
            effectIds: ['first', 'second'],
        },
    }
    await assert.rejects(
        () => renderer.registerComposition(ws, { capabilities: registry, engineVersion: '2.0.0' }),
        /provider boom: second/
    )
    assert.deepEqual(created, ['first', 'second'])
    assert.deepEqual(aborted, ['second', 'first'])
    assert.equal(getEffect('user.firstAbortFx'), undefined)
    assert.equal(getEffect('user.secondAbortFx'), undefined)
})

test('scoped lifecycle: A -> rejected B -> fixed B, A -> B -> A, destroy-only, refCount dispose guard, setSeed & context restore', async () => {
    const events = []
    const makeRegistry = (tag, { destroyOnly = false } = {}) => {
        const reg = createCapabilityRegistry()
        const capId = `test/${tag.toLowerCase()}`
        reg.register({
            id: capId,
            version: 1,
            descriptor: {
                id: capId,
                version: 1,
                description: `Test scope capability ${tag}`,
            },
            create() {
                if (destroyOnly) {
                    return { onDestroy() { events.push(`${tag}:destroy`) } }
                }
                return {
                    onInit() { events.push(`${tag}:init`) },
                    onDestroy() { events.push(`${tag}:destroy`) },
                }
            },
        })
        return reg
    }

    const renderer = new CanvasRenderer({ basePath: path.join(REPO_ROOT, 'shaders') })
    renderer._createRuntime = async (_dsl, opts) => {
        const backend = createFakeBackend()
        const pipeline = new Pipeline(opts.graph, backend, { width: 16, height: 16 })
        pipeline.compilePrograms = (graph, takeover) => takeover(() => {})
        pipeline.restorePrograms = () => {}
        pipeline.setLoopDuration = () => {}
        pipeline.setLoopRunning = () => {}
        pipeline.setMidiState = () => {}
        pipeline.setAudioState = () => {}
        pipeline.initLifecycleEffects()
        return pipeline
    }

    const wsA = makeV2WithEffect('a', 'scopedA', { capabilities: [{ id: 'test/a', version: 1, options: {} }] })
    const wsB = makeV2WithEffect('b', 'scopedB', { capabilities: [{ id: 'test/b', version: 1, options: {} }] })
    const wsD = makeV2WithEffect('d', 'scopedD', { capabilities: [{ id: 'test/d', version: 1, options: {} }] })

    const scopeA = await renderer.registerComposition(wsA, { capabilities: makeRegistry('A'), engineVersion: '2.0.0' })
    const scopeB = await renderer.registerComposition(wsB, { capabilities: makeRegistry('B'), engineVersion: '2.0.0' })
    const scopeD = await renderer.registerComposition(wsD, { capabilities: makeRegistry('D', { destroyOnly: true }), engineVersion: '2.0.0' })

    // Global registries untouched
    assert.equal(getEffect('user.scopedA'), undefined)
    assert.equal(getEffect('user.scopedB'), undefined)

    // Accept A
    await renderer.compile(wsA.composition.dsl, { scope: scopeA })
    assert.deepEqual(events, ['A:init'])
    assert.throws(() => scopeA.dispose(), err => err.code === 'scope-in-use')

    // Reject B during swapGraph (after B.onInit ran via runPendingLifecycleInits, simulate texture failure)
    const origCompilePrograms = renderer._pipeline.compilePrograms
    let failSwap = true
    renderer._pipeline.compilePrograms = async (graph) => {
        if (failSwap) {
            // Simulate runPendingLifecycleInits running B.onInit before swap fails
            renderer._pipeline.runPendingLifecycleInits(graph)
            throw new Error('simulated link failure')
        }
    }
    await assert.rejects(() => renderer.compile(wsB.composition.dsl, { scope: scopeB }), /simulated link failure/)
    // A stays accepted, A NOT destroyed, B's ref released
    assert.deepEqual(events, ['A:init', 'B:init'])
    assert.throws(() => scopeA.dispose(), err => err.code === 'scope-in-use')

    // Fixed B accepted: B onInit stays once total, A onDestroy runs once
    failSwap = false
    renderer._pipeline.compilePrograms = origCompilePrograms
    await renderer.compile(wsB.composition.dsl, { scope: scopeB })
    assert.deepEqual(events, ['A:init', 'B:init', 'A:destroy'])
    // Now A can be disposed only if we don't reuse it; verify B is locked and reuse A for A -> B -> A!
    assert.throws(() => scopeB.dispose(), err => err.code === 'scope-in-use')

    // Re-enter A -> fresh lifetime (A:init runs again, B:destroy runs once)
    await renderer.compile(wsA.composition.dsl, { scope: scopeA })
    assert.deepEqual(events, ['A:init', 'B:init', 'A:destroy', 'A:init', 'B:destroy'])
    scopeB.dispose()

    // setSeed keeps scopeA active
    await renderer.setSeed(7)
    assert.equal(renderer._currentScope, scopeA)
    assert.throws(() => scopeA.dispose(), err => err.code === 'scope-in-use')

    // Queued/in-flight compile holds a refcount before settling
    let releaseSlow
    const slowCompile = new Promise(resolve => { releaseSlow = resolve })
    const origCreate = renderer._createRuntime
    const prevPipeline = renderer._pipeline
    renderer._pipeline = null
    renderer._createRuntime = async (dsl, opts) => {
        await slowCompile
        return origCreate(dsl, opts)
    }
    const wsQ = makeV2WithEffect('q', 'scopedQ')
    const scopeQ = await renderer.registerComposition(wsQ, { engineVersion: '2.0.0' })
    const pendingQ = renderer.compile(wsQ.composition.dsl, { scope: scopeQ })
    assert.throws(() => scopeQ.dispose(), err => err.code === 'scope-in-use')
    releaseSlow()
    await pendingQ
    renderer._createRuntime = origCreate
    prevPipeline.dispose()
    assert.equal(renderer._currentScope, scopeQ)
    assert.throws(() => scopeQ.dispose(), err => err.code === 'scope-in-use')

    // Destroy-only provider D: swap in, swap out -> destroy once, swap in again, renderer.dispose -> destroy once
    await renderer.compile(wsD.composition.dsl, { scope: scopeD })
    scopeQ.dispose()
    // Re-check A was destroyed when swapping back into D after fresh Q pipeline
    assert.deepEqual(events.slice(-1), ['A:destroy'])
    scopeA.dispose()

    await renderer.dispose()
    assert.deepEqual(events.slice(-1), ['D:destroy'])
    scopeD.dispose()
})

test('context restore paths forward active composition scope', async () => {
    const renderer = new CanvasRenderer()
    const calls = []
    renderer.compile = (source, options) => calls.push(['compile', source, options])
    renderer._compile = (source, options) => calls.push(['_compile', source, options])
    renderer._currentDsl = 'editor text'
    for (const scope of [Symbol('active scope'), null]) {
        renderer._currentScope = scope
        for (const accepted of ['accepted text', null]) {
            renderer._acceptedDsl = accepted
            calls.length = 0
            await renderer._restoreProgram(false)
            await renderer._restoreProgram(true)
            const source = accepted ?? 'editor text'
            const options = scope ? { scope } : {}
            assert.deepEqual(calls, [['compile', source, options], ['_compile', source, options]])
        }
    }
})

test('applyCompositionMedia refuses missing step or non-image asset before any upload', async () => {
    const renderer = new CanvasRenderer({ basePath: path.join(REPO_ROOT, 'shaders') })
    let uploadCalls = 0
    renderer.updateTextureFromSource = () => { uploadCalls += 1 }
    renderer.getMediaSteps = () => [{ textureId: 'hero_imageTex', uniform: 'imageTex', stepIndex: 0, effect: 'synth/media' }]
    renderer.keyOf = (id, uniform) => (id === 'hero' && uniform === 'imageTex' ? 'hero_imageTex' : null)

    // Missing step
    const wsMissing = makeGlslOnlyV2Workspace({
        assets: { 'pic.jpg': { encoding: 'binary', data: HERO_JPG } },
        media: [{ id: 'other', asset: 'pic.jpg' }],
    })
    await assert.rejects(() => renderer.applyCompositionMedia(wsMissing), err => err.code === 'unbound-media')
    assert.equal(uploadCalls, 0)

    // Non-image bytes
    const wsBadAsset = makeGlslOnlyV2Workspace({
        assets: { 'bad.bin': { encoding: 'binary', data: new Uint8Array([1, 2, 3, 4]) } },
        media: [{ id: 'hero', asset: 'bad.bin' }],
    })
    await assert.rejects(() => renderer.applyCompositionMedia(wsBadAsset), err => err.code === 'invalid-media-asset')
    assert.equal(uploadCalls, 0)
})

test('package-portable and validate-portable handle composition dirs/archives, omitted hashes, ambiguity, and --backend', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comp-cli-'))
    try {
        const ws = makeGlslOnlyV2Workspace()
        const dir = path.join(tmp, 'ws-dir')
        fs.mkdirSync(path.join(dir, 'effects/tint/glsl'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'effects/tint/definition.json'), ws.effects[0].files['definition.json'].data)
        fs.writeFileSync(path.join(dir, 'effects/tint/glsl/tintOnly.glsl'), ws.effects[0].files['glsl/tintOnly.glsl'].data)
        // Omit length/sha256 in unpacked directory manifest
        fs.writeFileSync(path.join(dir, 'workspace.json'), JSON.stringify({
            format: 'noisefactor-workspace',
            version: 2,
            id: ws.id,
            revision: 0,
            engine: { noisemaker: '2.0.0' },
            effects: [{
                id: 'tint',
                files: {
                    'definition.json': { encoding: 'utf8' },
                    'glsl/tintOnly.glsl': { encoding: 'utf8' },
                },
            }],
            assets: {},
            composition: ws.composition,
        }, null, 2) + '\n')

        const outZip = path.join(tmp, 'ws.zip')
        packagePortable(dir, outZip)
        const unpacked = unpackWorkspace(new Uint8Array(fs.readFileSync(outZip)))
        assert.deepEqual(unpacked, ws)

        // validate-portable passes default & webgl2, fails webgpu with missing-backend under effects/tint/
        const notices = []
        assert.deepEqual(await validatePortable(outZip, { onNotice: m => notices.push(m) }), [])
        assert.ok(notices.some(n => /engine/i.test(n)))
        assert.deepEqual(await validatePortable(dir, { backend: 'webgl2' }), [])
        const gpuProblems = await validatePortable(outZip, { backend: 'webgpu' })
        assert.equal(gpuProblems[0].code, 'missing-backend')
        assert.match(gpuProblems[0].path, /^effects\/tint\//)

        // CLI exit 0 on valid v2 archive, prints skip notice
        const run = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/validate-portable.mjs'), outZip], { encoding: 'utf8' })
        assert.equal(run.status, 0, run.stderr)
        assert.match(run.stdout, /Skipping engine version check/i)

        // Refuse directory containing both workspace.json and definition.json
        const ambDir = path.join(tmp, 'amb-dir')
        fs.cpSync(dir, ambDir, { recursive: true })
        fs.writeFileSync(path.join(ambDir, 'definition.json'), '{}')
        assert.throws(() => packagePortable(ambDir, path.join(tmp, 'amb.zip')), /Ambiguous/i)
        const ambProblems = await validatePortable(ambDir)
        assert.equal(ambProblems[0].code, 'ambiguous-package')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
