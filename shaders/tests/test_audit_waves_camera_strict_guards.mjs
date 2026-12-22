import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    isAncestor,
    manifestEffectIds,
    metadataSnapshot,
    treeEffectFileIds,
} from '../../scripts/audit-portable-migration.mjs'
import {
    computeW25ScopeAndWaves,
    findLastBoundaryCommit,
    readW25Waves,
} from '../../scripts/lib/w25-waves.mjs'
import {
    auditCameraCatalog,
    auditCameraRenderer,
    readCameraRenderer,
    evaluateCameraFailures,
} from '../../scripts/lib/w25-camera.mjs'

test('audit-portable-migration.mjs rejects NUL-byte paths, flag-prefixed refs, and malformed snapshot inputs', () => {
    assert.throws(() => isAncestor('/tmp/repo\0bad', 'HEAD', 'HEAD'), /without NUL bytes/i)
    assert.throws(() => isAncestor('/tmp', '--all', 'HEAD'), /flag prefix|Invalid git ref/i)
    assert.throws(() => isAncestor('/tmp', 'HEAD', '--all'), /flag prefix|Invalid git ref/i)

    assert.throws(() => treeEffectFileIds('', 'definition.js', 'HEAD'), TypeError)
    assert.throws(() => treeEffectFileIds('/tmp/repo\0bad', 'definition.js', 'HEAD'), /without NUL bytes/i)
    assert.throws(() => treeEffectFileIds('/tmp', '', 'HEAD'), TypeError)
    assert.throws(() => treeEffectFileIds('/tmp', 'definition.js', '--all'), /flag prefix|Invalid git ref/i)

    assert.throws(() => manifestEffectIds(''), TypeError)
    assert.throws(() => manifestEffectIds('/tmp/repo\0bad'), /without NUL bytes/i)

    assert.throws(() => metadataSnapshot(null), TypeError)
    assert.throws(() => metadataSnapshot([]), TypeError)
    assert.throws(() => metadataSnapshot({ id: '', effect: { instance: {} }, engine: {} }), TypeError)
    assert.throws(() => metadataSnapshot({ id: 'synth/noise', effect: null, engine: {} }), TypeError)
    assert.throws(() => metadataSnapshot({ id: 'synth/noise', effect: { instance: {} }, engine: null }), TypeError)
})

test('w25-waves.mjs explicitly rejects NUL bytes in repoRoot, relativePath, and ref', async () => {
    await assert.rejects(() => computeW25ScopeAndWaves('/tmp/repo\0bad'), /without NUL bytes/i)
    assert.throws(() => readW25Waves('/tmp/repo\0bad'), /without NUL bytes/i)
    assert.throws(() => readW25Waves('/tmp', 'waves\0.json'), /without NUL bytes/i)
    assert.throws(() => findLastBoundaryCommit('/tmp/repo\0bad'), /without NUL bytes/i)
    assert.throws(() => findLastBoundaryCommit('/tmp', 'waves\0.json'), /without NUL bytes/i)
    assert.throws(() => findLastBoundaryCommit('/tmp', 'waves.json', 'HEAD\0'), /without NUL bytes/i)
})

test('w25-camera.mjs rejects non-string/blank/NUL-byte repoRoot across catalog and fixture helpers', () => {
    assert.throws(() => auditCameraCatalog('/tmp/repo\0bad'), /without NUL bytes/i)
    assert.throws(() => evaluateCameraFailures([], '/tmp/repo\0bad'), /without NUL bytes/i)
    assert.throws(() => readCameraRenderer('render/renderLit3d', ''), TypeError)
    assert.throws(() => readCameraRenderer('render/renderLit3d', '/tmp/repo\0bad'), /without NUL bytes/i)
})

test('w25-camera.mjs formats throwing Symbol.toStringTag values safely and guards directory/non-object definition and shader paths', () => {
    const hostile = {
        toString() { throw new Error('str-boom') },
        toJSON() { throw new Error('json-boom') },
        get [Symbol.toStringTag]() { throw new Error('tag-boom') },
    }
    const res = auditCameraRenderer('render/custom', {
        definition: {
            capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
            globals: {
                rotation: { type: 'vec3', min: hostile, max: 360, ui: { control: hostile } },
                translation: { type: 'vec3', ui: { control: 'vector3' } },
                zoom: { type: 'float' },
            },
        },
        shaders: { main: { glsl: 'viewMatrix', wgsl: 'viewMatrix' } },
    })
    assert.equal(res.ok, false)
    assert.ok(res.problems.some(p => p.includes('got [unformattable]')), res.problems.join('\n'))
    assert.ok(res.problems.some(p => p.includes('got [[unformattable], 360]')), res.problems.join('\n'))

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-camera-types-'))
    try {
        const fileRoot = path.join(tmp, 'file-root')
        fs.writeFileSync(fileRoot, 'not a dir\n')
        assert.throws(() => auditCameraCatalog(fileRoot), /existing directory/)
        assert.throws(() => readCameraRenderer('render/renderLit3d', fileRoot), /existing directory/)

        const repoDir = path.join(tmp, 'repo')
        const meshDir = path.join(repoDir, 'shaders', 'effects', 'render', 'meshRender')
        fs.mkdirSync(path.join(meshDir, 'definition.json'), { recursive: true })
        assert.throws(() => auditCameraCatalog(repoDir), /Missing or invalid camera renderer definition/)

        const litDir = path.join(repoDir, 'shaders', 'effects', 'render', 'renderLit3d')
        fs.mkdirSync(path.join(litDir, 'definition.json'), { recursive: true })
        fs.mkdirSync(path.join(litDir, 'glsl', 'renderLit3d.glsl'), { recursive: true })
        fs.mkdirSync(path.join(litDir, 'wgsl', 'renderLit3d.wgsl'), { recursive: true })
        assert.throws(() => readCameraRenderer('render/renderLit3d', repoDir), /Missing or invalid camera renderer definition: .*renderLit3d/)

        fs.rmSync(path.join(litDir, 'definition.json'), { recursive: true, force: true })
        fs.writeFileSync(path.join(litDir, 'definition.json'), 'null\n')
        assert.throws(() => readCameraRenderer('render/renderLit3d', repoDir), /Missing or invalid renderLit3d GLSL shader/)

        fs.rmSync(path.join(litDir, 'glsl', 'renderLit3d.glsl'), { recursive: true, force: true })
        fs.writeFileSync(path.join(litDir, 'glsl', 'renderLit3d.glsl'), 'const float TAU = 6.28;\n// Prevent FMA contraction\n')
        assert.throws(() => readCameraRenderer('render/renderLit3d', repoDir), /Missing or invalid renderLit3d WGSL shader/)

        fs.rmSync(path.join(litDir, 'wgsl', 'renderLit3d.wgsl'), { recursive: true, force: true })
        fs.writeFileSync(path.join(litDir, 'wgsl', 'renderLit3d.wgsl'), 'const TAU: f32 = 6.28;\n// Prevent FMA contraction\n')
        assert.throws(() => readCameraRenderer('render/renderLit3d', repoDir), /definition\.json must be a JSON object/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-camera.mjs formats function ui.control values without undefined and rejects NUL effectIds in audit and failure evaluation', () => {
    const res = auditCameraRenderer('render/custom', {
        definition: {
            capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
            globals: {
                rotation: { type: 'vec3', min: 0, max: 360, ui: { control: () => {} } },
                translation: { type: 'vec3', ui: { control: 'vector3' } },
                zoom: { type: 'float' },
            },
        },
        shaders: { main: { glsl: 'viewMatrix', wgsl: 'viewMatrix' } },
    })
    assert.equal(res.ok, false)
    assert.ok(res.problems.some(p => p.includes('got () => {}')), res.problems.join('\n'))

    assert.throws(
        () => auditCameraRenderer('render/custom\0bad', {}),
        (err) => err instanceof TypeError && /without NUL bytes/i.test(err.message),
    )
    assert.throws(
        () => evaluateCameraFailures(['render/meshRender\0bad'], undefined, { expectedFailures: { camera: [] } }),
        (err) => err instanceof TypeError && /without NUL bytes/i.test(err.message),
    )
    assert.throws(
        () => evaluateCameraFailures(new Set(['render/meshRender\0bad']), undefined, { expectedFailures: { camera: [] } }),
        (err) => err instanceof TypeError && /without NUL bytes/i.test(err.message),
    )
})

test('w25-camera.mjs rejects blank/NUL spec rule entries and fails closed on missing repoRoot or non-object waves.json', () => {
    const validDef = {
        capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
        globals: {
            rotation: { type: 'vec3', min: 0, max: 360, ui: { control: 'vector3' } },
            zoom: { type: 'float' },
            orbitSpeed: { type: 'int' },
        },
    }
    const validShaders = { main: { glsl: 'viewMatrix', wgsl: 'viewMatrix' } }
    const rules = ['forbiddenLegacy', 'requiredVec3', 'requiredFloats', 'requiredInts', 'requiredViewGlobals']
    for (const badEntry of ['   ', 'bad\0key']) {
        for (const rule of rules) {
            const spec = {
                forbiddenLegacy: [],
                requiredVec3: ['rotation'],
                requiredFloats: ['zoom'],
                requiredInts: ['orbitSpeed'],
                requiredViewGlobals: ['viewMatrix'],
                rotationRange: [0, 360],
                [rule]: [badEntry],
            }
            const res = auditCameraRenderer('render/custom', {
                definition: validDef,
                shaders: validShaders,
                spec,
            })
            assert.equal(res.ok, false, `expected failure for ${rule}=${JSON.stringify(badEntry)}`)
            assert.ok(
                res.problems.some((p) => p.includes(`spec.${rule} entries must be non-empty strings without NUL bytes`)),
                `expected spec.${rule} validation problem, got: ${res.problems.join('; ')}`,
            )
        }
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-camera-eval-'))
    try {
        const fileRoot = path.join(tmp, 'file-root')
        const missingRoot = path.join(tmp, 'missing-root')
        const emptyDir = path.join(tmp, 'empty-dir')
        const arrayWavesDir = path.join(tmp, 'array-waves-dir')
        const validWavesDir = path.join(tmp, 'valid-waves-dir')
        fs.writeFileSync(fileRoot, 'not a dir\n')
        fs.mkdirSync(emptyDir)
        fs.mkdirSync(path.join(arrayWavesDir, 'shaders', 'tests', 'fixtures', 'w25'), { recursive: true })
        fs.writeFileSync(path.join(arrayWavesDir, 'shaders', 'tests', 'fixtures', 'w25', 'waves.json'), '[]\n')
        fs.mkdirSync(path.join(validWavesDir, 'shaders', 'tests', 'fixtures', 'w25'), { recursive: true })
        fs.writeFileSync(
            path.join(validWavesDir, 'shaders', 'tests', 'fixtures', 'w25', 'waves.json'),
            JSON.stringify({ expectedFailures: { camera: [] } }),
        )

        assert.throws(() => evaluateCameraFailures([], fileRoot), /existing repoRoot directory/)
        assert.throws(() => evaluateCameraFailures([], missingRoot), /existing repoRoot directory/)
        assert.throws(() => evaluateCameraFailures([], arrayWavesDir), /wave file must be a JSON object/)
        assert.equal(evaluateCameraFailures([], emptyDir).ok, true)
        assert.equal(evaluateCameraFailures([], validWavesDir).ok, true)
        assert.equal(evaluateCameraFailures([], fileRoot, { expectedFailures: { camera: [] } }).ok, true)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-camera.mjs evaluateCameraFailures rejects malformed waveFile expectedFailures shapes and entries', () => {
    for (const badExpectedFailures of [[], 'bad', 123]) {
        assert.throws(
            () => evaluateCameraFailures([], undefined, { expectedFailures: badExpectedFailures }),
            { name: 'TypeError', message: /expectedFailures must be a plain object/ },
        )
    }
    for (const badCamera of ['render/meshRender', {}, 123]) {
        assert.throws(
            () => evaluateCameraFailures([], undefined, { expectedFailures: { camera: badCamera } }),
            { name: 'TypeError', message: /expectedFailures.camera must be an array/ },
        )
    }
    for (const badEntry of [123, '', '   ', 'render/meshRender\0bad']) {
        assert.throws(
            () => evaluateCameraFailures([], undefined, { expectedFailures: { camera: [badEntry] } }),
            { name: 'TypeError', message: /expectedFailures.camera entries must be non-empty strings without NUL bytes/ },
        )
    }
})
