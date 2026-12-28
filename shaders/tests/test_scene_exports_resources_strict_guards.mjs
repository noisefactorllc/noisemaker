import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const EXPORTS_URL = pathToFileURL(path.join(TESTS_DIR, 'run_scene_composition_exports.mjs')).href
const RESOURCES_URL = pathToFileURL(path.join(TESTS_DIR, 'run_scene_composition_resources.mjs')).href

test('Phase 2 lifecycle uses the export scenes and refuses the edited call in each', async () => {
    const { phaseTwoLifecycleCases } = await import(RESOURCES_URL)
    const { FORWARD_MIRROR, PHASE_TWO_EXPORT } = await import(EXPORTS_URL)
    const cases = phaseTwoLifecycleCases()
    assert.deepEqual(cases.map(c => c.dsl), [PHASE_TWO_EXPORT, FORWARD_MIRROR])
    for (const { dsl, refused, diagnostic } of cases) {
        const program = compile(dsl)
        assert.deepEqual(program.diagnostics, [])
        assert.ok(compileScene(program).nodes.length)
        assert.throws(() => compileScene(compile(refused)), error => error.message.includes(diagnostic))
    }
})

test('cube references distinguish image filters from signals and earlier chains', async () => {
    const { hasSceneFilter, PHASE_TWO_EXPORT } = await import(EXPORTS_URL)
    assert.equal(hasSceneFilter(PHASE_TWO_EXPORT), false)
    const source = PHASE_TWO_EXPORT.replace('search synth', 'search synth, filter')
    assert.equal(hasSceneFilter(source.replace('scene(', 'gradient().smooth().write(o1)\nscene(')), false)
    assert.equal(hasSceneFilter(source.replace('.write(o0)', '.smooth().write(o0)')), true)
})

test('surface inputs must change the geometry in both the main view and the cube', async () => {
    const { surfaceInputFixtures, checkSurfaceInputs, needsCubemapPriming } = await import(EXPORTS_URL)
    const fixtures = surfaceInputFixtures()
    const summary = {}
    for (const { name, dsl } of fixtures) {
        assert.equal(needsCubemapPriming(dsl), true, name)
        const upper = name === 'input-height-1' ? 2 : Number(name.endsWith('-1'))
        const lower = name === 'input-deform-0' ? 1 : 0
        summary[name] = { coverage: { direct: { upper, lower }, cube: { upper, lower } } }
    }
    checkSurfaceInputs(summary)
    for (const view of ['direct', 'cube']) {
        for (const [target, source, reason] of [
            ['deform-1', 'deform-0', /raised box/],
            ['mask-0', 'mask-1', /empty mask/],
            ['mask-1', 'mask-0', /place a box/],
            ['height-0', 'height-1', /empty height/],
            ['height-1', 'mask-1', /move the box closer/],
            ['points-0', 'points-1', /dead slot/],
            ['points-1', 'deform-0', /live slot above origin/],
            ['volume-0', 'volume-1', /empty volume/],
            ['volume-1', 'volume-0', /occupied volume/]
        ]) {
            const copy = structuredClone(summary)
            copy['input-' + target].coverage[view] = copy['input-' + source].coverage[view]
            assert.throws(() => checkSurfaceInputs(copy), reason)
        }
    }
})

test('forward mirror comparison requires both direct draws and rejects reflected changes', async () => {
    const { checkForwardMirror } = await import(EXPORTS_URL)
    const control = new Uint8Array(128 * 128 * 4)
    const frame = control.slice()
    assert.throws(() => checkForwardMirror(control, frame.subarray(4)), /full mirror frame/)
    assert.throws(() => checkForwardMirror(control, frame), /alpha/)
    frame[(18 * 128 + 32) * 4 + 1] = 200
    assert.throws(() => checkForwardMirror(control, frame), /additive/)
    frame[(18 * 128 + 96) * 4 + 1] = 200
    assert.deepEqual(checkForwardMirror(control, frame), { mirrorMaxDelta: 0, alphaPixels: 1, additivePixels: 1 })
    frame[(109 * 128 + 96) * 4 + 1] = 1
    assert.throws(() => checkForwardMirror(control, frame), /mirror unchanged/)
})

test('run_scene_composition_exports imports cleanly and rejects NaN or short RGBA buffers in computeTiledDeltas and checkCubemapEdges', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(EXPORTS_URL)}).then((m) => process.stdout.write(typeof m.isDirectEntry + ':' + typeof m.computeTiledDeltas + ':' + typeof m.checkCubemapEdges + ':' + typeof m.edgeFixture))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing run_scene_composition_exports.mjs must not parse CLI or launch browser: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function:function')

    const exportsRunner = await import(EXPORTS_URL)
    assert.throws(() => exportsRunner.computeTiledDeltas(null, new Uint8Array(16), 2, 2, 1, 1), TypeError)
    assert.throws(() => exportsRunner.computeTiledDeltas(new Uint8Array(12), new Uint8Array(16), 2, 2, 1, 1), RangeError)
    assert.throws(() => exportsRunner.computeTiledDeltas(new Uint8Array(16), new Uint8Array(16), 0, 2, 1, 1), RangeError)
    assert.throws(
        () => exportsRunner.computeTiledDeltas(
            [NaN, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255],
            [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255],
            2, 2, 1, 1
        ),
        RangeError
    )
    assert.throws(
        () => exportsRunner.computeTiledDeltas(
            [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255],
            [0, Infinity, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255],
            2, 2, 1, 1
        ),
        RangeError
    )

    const a = new Uint8Array(4 * 4 * 4)
    const b = new Uint8Array(4 * 4 * 4)
    b[0] = 3
    assert.deepEqual(exportsRunner.computeTiledDeltas(a, b, 4, 4, 2, 2), {
        fullMaxDelta: 3,
        seamMaxDelta: 3,
        interiorMaxDelta: 0,
    })

    const cubeFaces = [
        { forward: [1, 0, 0], up: [0, 1, 0] },
        { forward: [-1, 0, 0], up: [0, 1, 0] },
        { forward: [0, 1, 0], up: [0, 0, -1] },
        { forward: [0, -1, 0], up: [0, 0, 1] },
        { forward: [0, 0, 1], up: [0, 1, 0] },
        { forward: [0, 0, -1], up: [0, 1, 0] },
    ]
    const faceRight = () => [0, 0, 1]
    const markers = exportsRunner.edgeFixture().markers
    const nanFace = new Array(64 * 64 * 4).fill(NaN)
    assert.throws(
        () => exportsRunner.checkCubemapEdges(markers, Array(6).fill(nanFace), cubeFaces, faceRight),
        RangeError
    )
    assert.throws(
        () => exportsRunner.checkCubemapEdges(markers, Array(6).fill(new Uint8Array(16)), cubeFaces, faceRight),
        RangeError
    )
})

test('run_scene_composition_resources imports cleanly and rejects non-finite or negative texture dimensions in computeResourceSnapshot', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(RESOURCES_URL)}).then((m) => process.stdout.write(typeof m.isDirectEntry + ':' + typeof m.formatBytesPerPixel + ':' + typeof m.computeResourceSnapshot))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing run_scene_composition_resources.mjs must not parse CLI or launch browser: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function')

    const resourcesRunner = await import(RESOURCES_URL)
    assert.throws(() => resourcesRunner.computeResourceSnapshot(null), TypeError)
    assert.throws(() => resourcesRunner.computeResourceSnapshot({
        textures: new Map([['bad', { width: 'nope', height: 4, format: 'rgba8' }]]),
    }), RangeError)
    assert.throws(() => resourcesRunner.computeResourceSnapshot({
        textures: new Map([['neg', { width: -4, height: 4, format: 'rgba8' }]]),
    }), RangeError)
    assert.throws(() => resourcesRunner.computeResourceSnapshot({
        textures: new Map([['inf', { width: Infinity, height: 4, format: 'rgba16f' }]]),
    }), RangeError)

    const snap = resourcesRunner.computeResourceSnapshot({
        textures: new Map([
            ['t1', { width: 4, height: 4, format: 'rgba16f' }],
            ['cube', { size: 8, cube: true, format: 'rgba32f' }],
        ]),
        programs: new Map([['p1', {}]]),
    })
    assert.equal(snap.textures, 2)
    assert.equal(snap.textureBytes, 4 * 4 * 1 * 8 + 8 * 8 * 6 * 16)
    assert.equal(snap.programs, 1)

    assert.equal(resourcesRunner.formatBytesPerPixel(undefined), 4)
    assert.equal(resourcesRunner.formatBytesPerPixel(null), 4)
    assert.throws(() => resourcesRunner.formatBytesPerPixel(123), TypeError)
    assert.throws(() => resourcesRunner.formatBytesPerPixel(Symbol('rgba8')), TypeError)
    assert.throws(() => resourcesRunner.formatBytesPerPixel('rgba8\0'), TypeError)

    assert.throws(() => resourcesRunner.computeResourceSnapshot({
        textures: new Map([['frac', { width: 1.5, height: 4, format: 'rgba8' }]]),
    }), RangeError)
    assert.throws(() => resourcesRunner.computeResourceSnapshot({
        textures: new Map([['unsafeDim', { width: Number.MAX_SAFE_INTEGER + 1, height: 1, format: 'rgba8' }]]),
    }), RangeError)
    assert.throws(() => resourcesRunner.computeResourceSnapshot({
        textures: new Map([['overflowBytes', { width: 100_000_000, height: 100_000_000, format: 'rgba32f' }]]),
    }), RangeError)
    assert.throws(() => resourcesRunner.computeResourceSnapshot({
        textures: { values: () => 42, size: 0 },
    }), TypeError)
})
