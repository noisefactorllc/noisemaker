import assert from 'node:assert/strict'
import test from 'node:test'

import {
    WORM_OVERLAY_RECIPES,
    checkWormOverlayRecipe,
    createWormOverlay,
    drawWormOverlay,
} from '../src/portable/providers/worm-overlay.js'
import {
    checkCapabilityDeclarations,
    normalizeCapabilityDescriptors,
    sameDescriptor,
} from '../src/portable/descriptor.js'
import {
    computeStageIncludeDigest,
    resolvePackageIncludes,
    resolveStageIncludes,
} from '../src/portable/includes.js'
import {
    loadPortablePackage,
    packageFiles,
} from '../src/portable/package.js'
import {
    effectFileMap,
    exportEffect,
    importSingleEffect,
    packWorkspace,
    replaceEffect,
    unpackWorkspace,
    workspaceFromEffect,
} from '../src/portable/workspace.js'

function createFakeHost() {
    return {
        createCanvas() {
            return {
                getContext() {
                    return {
                        clearRect() {},
                        beginPath() {},
                        moveTo() {},
                        lineTo() {},
                        stroke() {},
                        drawImage() {},
                    }
                },
            }
        },
    }
}

test('worm-overlay requires own properties on recipes, provider inputs, and parameters, and rejects sparse color.rgb', async () => {
    assert.throws(
        () => checkWormOverlayRecipe(Object.create(WORM_OVERLAY_RECIPES.scratches)),
        /worm overlay recipe is refused/
    )

    const sparseRgb = new Array(3)
    assert.throws(
        () => checkWormOverlayRecipe({
            ...WORM_OVERLAY_RECIPES.scratches,
            color: { rgb: sparseRgb, alpha: 1 },
        }),
        /color\.rgb holds three finite numbers/
    )

    assert.throws(
        () => createWormOverlay(Object.create({
            options: { recipe: WORM_OVERLAY_RECIPES.scratches },
            bindings: { parameters: { seed: 'seed' }, textures: { overlay: 'ov' } },
        })),
        /requires an options object/
    )

    assert.throws(
        () => createWormOverlay({
            options: { recipe: WORM_OVERLAY_RECIPES.scratches },
            bindings: { parameters: {}, textures: Object.create({ overlay: 'ov' }) },
        }),
        /requires a bindings\.textures\.overlay name/
    )

    const cache = { key: null, canvas: null }
    await drawWormOverlay(
        WORM_OVERLAY_RECIPES.strayHair,
        Object.create({ seed: 'seed', density: 'density' }),
        'overlayTex',
        {
            updateTexture() {},
            width: 8,
            height: 8,
            params: { seed: 42, density: 0.9 },
        },
        createFakeHost(),
        cache
    )
    assert.equal(cache.key, `8x8|1|${WORM_OVERLAY_RECIPES.strayHair.densityDefault}`)
})

test('descriptor validation reports sparse holes in descriptor lists, capability arrays, and array option values', () => {
    const descriptor = {
        id: 'acme/demo',
        version: 1,
        options: {
            weights: {
                type: 'array',
                items: { type: 'number' },
            },
        },
    }

    const sparseDescriptors = [descriptor]
    sparseDescriptors.length = 2
    const descResult = normalizeCapabilityDescriptors(sparseDescriptors)
    assert.equal(descResult.diagnostics.length, 1)
    assert.equal(descResult.diagnostics[0].code, 'invalid-value')
    assert.equal(descResult.diagnostics[0].path, 'capabilityDescriptors.1')

    const sparseCapabilities = []
    sparseCapabilities.length = 2
    const capResult = checkCapabilityDeclarations({ capabilities: sparseCapabilities }, [descriptor])
    assert.equal(capResult.complete, false)
    assert.deepEqual(
        capResult.diagnostics.map((d) => [d.code, d.path]),
        [['invalid-value', 'capabilities.0'], ['invalid-value', 'capabilities.1']]
    )

    const sparseWeights = [1]
    sparseWeights.length = 2
    const optResult = checkCapabilityDeclarations(
        {
            capabilities: [{ id: 'acme/demo', version: 1, options: { weights: sparseWeights } }],
        },
        [descriptor]
    )
    assert.equal(optResult.complete, false)
    assert.equal(optResult.diagnostics.length, 1)
    assert.equal(optResult.diagnostics[0].code, 'invalid-option')
    assert.equal(optResult.diagnostics[0].path, 'capabilities.0.options.weights.1')

    assert.equal(sameDescriptor(sparseWeights, [1, undefined]), false)
})

test('a CR-terminated include preserves the following blank line in an LF or CRLF stage', () => {
    for (const language of ['glsl', 'wgsl']) {
        const dependency = 'shared/header.' + language
        for (const eol of ['\n', '\r\n']) {
            const result = resolveStageIncludes({
                language,
                stagePath: language + '/main.' + language,
                source: '#include "' + dependency + '"' + eol + eol + '// main',
                declaredIncludes: [dependency],
                fileMap: new Map([[dependency, '// header\r']]),
            })
            assert.deepEqual(result.diagnostics, [])
            assert.equal(result.expanded, '// header\r\n' + eol + '// main')
        }
    }
})

test('nested shader includes preserve physical line numbers with each line ending', () => {
    for (const language of ['glsl', 'wgsl']) {
        const outer = 'shared/outer.' + language
        const inner = 'shared/inner.' + language
        const stagePath = language + '/main.' + language
        for (const eol of ['\r', '\r\n', '\n']) {
            for (const finalEol of [eol, '']) {
                const result = resolveStageIncludes({
                    language,
                    stagePath,
                    source: '#include "' + outer + '"' + eol + '// main',
                    declaredIncludes: [outer, inner],
                    fileMap: new Map([
                        [outer, '#include "' + inner + '"' + eol + '// outer' + finalEol],
                        [inner, new TextEncoder().encode('// inner' + finalEol)],
                    ]),
                })
                assert.deepEqual(result.diagnostics, [])
                assert.equal(result.expanded, ['// inner', '// outer', '// main'].join(eol))
            }
        }
    }
})

test('package include resolution diagnoses invalid declarations before dependency lookup', () => {
    const name = 'shared/a.wgsl'
    const result = resolvePackageIncludes({
        declaredIncludes: [Symbol('bad'), '../outside.wgsl', name, name],
        stageEntries: [{ stagePath: 'wgsl/main.wgsl', language: 'wgsl', source: `#include "${name}"` }],
        fileMap: new Map([[name, `#include "${name}"`]]),
    })
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.path]), [
        ['invalid-value', 'includes.0'],
        ['invalid-include-path', 'includes.1'],
        ['duplicate-include', 'includes.3'],
        ['include-cycle', name],
    ])
})

test('includes helpers require own option and stage-entry properties and ignore sparse holes in digest deps', () => {
    const inheritedStage = resolveStageIncludes(Object.create({
        stagePath: 'glsl/a.glsl',
        source: '#include "shared/missing.glsl"\n',
        language: 'glsl',
        declaredIncludes: [],
        fileMap: new Map(),
    }))
    assert.deepEqual(inheritedStage, { expanded: '', reachable: [], diagnostics: [] })

    const inheritedPkg = resolvePackageIncludes(Object.create({
        declaredIncludes: ['shared/missing.glsl'],
        stageEntries: [],
        fileMap: new Map(),
    }))
    assert.deepEqual(inheritedPkg.diagnostics, [])

    const inheritedEntryPkg = resolvePackageIncludes({
        stageEntries: [Object.create({
            stagePath: 'glsl/a.glsl',
            source: '#include "shared/missing.glsl"\n',
            language: 'glsl',
        })],
        declaredIncludes: [],
        fileMap: new Map(),
    })
    assert.deepEqual(inheritedEntryPkg.diagnostics, [])

    const inheritedDigest = computeStageIncludeDigest(Object.create({
        stagePath: 'glsl/a.glsl',
        sourceBytes: 'void main() {}',
    }))
    assert.equal(inheritedDigest, computeStageIncludeDigest({}))

    const sparseDeps = ['shared/a.glsl']
    sparseDeps.length = 2
    const fileMap = new Map([['shared/a.glsl', 'float a() { return 1.0; }']])
    const sparseDigest = computeStageIncludeDigest({
        stagePath: 'glsl/a.glsl',
        sourceBytes: 'void main() {}',
        reachableIncludes: sparseDeps,
        fileMap,
    })
    const denseDigest = computeStageIncludeDigest({
        stagePath: 'glsl/a.glsl',
        sourceBytes: 'void main() {}',
        reachableIncludes: ['shared/a.glsl'],
        fileMap,
    })
    assert.equal(sparseDigest, denseDigest)
})

function packedEffect() {
    return packWorkspace(importSingleEffect({
        'definition.json': JSON.stringify({ func: 'sample', defaultProgram: 'sample().write(o0)' }),
        'glsl/main.glsl': 'void main(){}',
    }, { effectId: 'probe', workspaceId: 'demo' }))
}

test('stored workspace rejects Unix link metadata before loading files', () => {
    const zip = packedEffect()
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    const central = view.getUint32(zip.length - 6, true)
    for (const platform of [3, 19]) {
        view.setUint8(central + 5, platform)
        view.setUint32(central + 38, 0o120777 << 16, true)
        assert.throws(() => unpackWorkspace(zip), /link/)
        view.setUint32(central + 38, 0o100644 << 16, true)
        assert.equal(unpackWorkspace(zip).version, 1)
    }
})

test('stored workspace rejects overlapping records before checking payloads', () => {
    const zip = packedEffect()
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    const central = view.getUint32(zip.length - 6, true)
    const local = view.getUint32(central + 42, true)
    const size = view.getUint32(central + 20, true)
    for (const offset of [central + 20, central + 24, local + 18, local + 22]) {
        view.setUint32(offset, size + 1, true)
    }
    assert.throws(() => unpackWorkspace(zip), /shares archive bytes/)
})

test('effectFileMap returns the same text and bytes it validated', () => {
    for (const encoding of ['utf8', 'binary']) {
        const data = encoding === 'utf8' ? 'first' : new Uint8Array([1, 2])
        let reads = 0
        const file = { encoding, get data() { return ++reads === 1 ? data : null } }
        const actual = effectFileMap({ 'data.bin': file }).get('data.bin')
        assert.deepEqual(actual, data)
        assert.equal(reads, 1)
        if (encoding === 'binary') assert.notEqual(actual, data)
    }
})

function demoWorkspace(engine) {
    const loaded = loadPortablePackage({
        'definition.json': JSON.stringify({
            name: 'Demo', func: 'demo', namespace: 'user', globals: {},
            passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
        }),
        'glsl/main.glsl': 'void main() {}',
    })
    assert.deepEqual(loaded.diagnostics, [])
    return workspaceFromEffect(loaded, {
        id: 'project', effectId: 'demo', engine,
        dsl: 'search user\ndemo().write(o0)\nrender(o0)',
    })
}

test('workspaceFromEffect keeps the checked engine version and export ignores custom lookup', () => {
    let reads = 0
    const workspace = demoWorkspace({ get noisemaker() { return ++reads === 1 ? '2.0.0' : '2.0.1' } })
    assert.equal(workspace.engine.noisemaker, '2.0.0')
    assert.equal(reads, 1)
    workspace.effects.find = () => assert.fail('caller lookup')
    assert.equal(exportEffect(workspace, 'demo')['glsl/main.glsl'].data, 'void main() {}')
})

test('effect replacement uses the checked effect slots and replacement data', () => {
    const workspace = demoWorkspace({ noisemaker: '2.0.0' })
    const files = exportEffect(workspace, 'demo')
    const data = files['definition.json'].data
    let reads = 0
    Object.defineProperty(files['definition.json'], 'data', { get: () => ++reads === 1 ? data : null })
    workspace.effects.map = () => assert.fail('caller map')
    const next = replaceEffect(workspace, 'demo', files, { expectedRevision: 0 })
    assert.equal(next.revision, 1)
    assert.equal(next.effects[0].files['definition.json'].data, data)
    assert.equal(reads, 1)
})

test('a root file named "files" survives workspace export and reload', () => {
    const original = loadPortablePackage(new Map([
        ['definition.json', JSON.stringify({
            name: 'FileDemo',
            func: 'fileDemo',
            namespace: 'user',
            globals: {},
            passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
        })],
        ['glsl/main.glsl', '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){ fragColor = vec4(1.0); }\n'],
        ['files', new Uint8Array([0, 42, 255])],
    ]))
    assert.deepEqual(original.diagnostics, [])
    const workspace = workspaceFromEffect(original, {
        id: 'project', effectId: 'demo', engine: { noisemaker: '2.0.0' },
        dsl: 'search user\nfileDemo().write(o0)\nrender(o0)',
    })
    const restored = unpackWorkspace(packWorkspace(workspace))
    const exported = exportEffect(restored, 'demo')
    const files = effectFileMap(exported)
    assert.deepEqual(files, effectFileMap(restored.effects[0]))
    assert.deepEqual(packageFiles(loadPortablePackage(files)), packageFiles(original))
    files.get('files')[0] = 1
    assert.equal(exported.files.data[0], 0)
})

test('package loader and packageFiles require own option and loaded-package properties', () => {
    const files = new Map([
        ['definition.json', JSON.stringify({
            name: 'OwnPropDemo',
            func: 'ownPropDemo',
            namespace: 'synth',
            tags: ['synth'],
            globals: {},
            passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
        })],
        ['glsl/main.glsl', '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){ fragColor = vec4(1.0); }\n'],
    ])

    const inheritedBackend = loadPortablePackage(files, Object.create({ backend: 'webgpu' }))
    assert.deepEqual(inheritedBackend.diagnostics, [])
    assert.ok(inheritedBackend.definition)

    const inheritedDescriptors = loadPortablePackage(files, Object.create({ capabilityDescriptors: 'bad' }))
    assert.deepEqual(inheritedDescriptors.diagnostics, [])
    assert.ok(inheritedDescriptors.definition)

    assert.throws(
        () => packageFiles(Object.create({ files: inheritedBackend.files })),
        TypeError
    )
})
