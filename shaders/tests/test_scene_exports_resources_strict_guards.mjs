import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const EXPORTS_URL = pathToFileURL(path.join(TESTS_DIR, 'run_scene_composition_exports.mjs')).href
const RESOURCES_URL = pathToFileURL(path.join(TESTS_DIR, 'run_scene_composition_resources.mjs')).href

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
