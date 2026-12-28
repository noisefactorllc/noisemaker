import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { changedEffectIds, comparePixelFrames, validateWgslTextureBindings } from '../../scripts/lib/shader-parity-attestation.mjs'
import { affectedParityEffectIds } from '../../scripts/lib/shader-parity.mjs'
import { parseVerifierArgs } from '../../scripts/verify-shader-parity-attestations.mjs'

test('parity helpers normalize relative paths and preserve split catalog options', t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-paths-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const paths = ['.\\shaders\\effects\\synth\\noise\\definition.json', './shaders/effects/filter/blur/glsl/blur.glsl']
    const ids = ['filter/blur', 'synth/noise']
    assert.deepEqual(changedEffectIds(paths), ids)
    assert.deepEqual(affectedParityEffectIds(tmp, paths), ids)
})

test('parity selection validates a split catalog before reading files', () => {
    assert.throws(() => affectedParityEffectIds(process.cwd(), [], { effectsRoot: 'effects' }), /effectsTreeId/)
})

test('texture validation reads bindings after a carriage return', t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'texture-bindings-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const dir = path.join(tmp, 'shaders', 'effects', 'filter', 'blur', 'wgsl')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'blur.wgsl'), '// inputs\r@group(0) @binding(1) var source: texture_2d<f32>;')
    const errors = validateWgslTextureBindings(tmp, 'filter/blur', { passes: [{ program: 'blur' }] })
    assert.equal(errors.length, 1)
    assert.match(errors[0], /texture source/)
})

test('texture validation handles either attribute order and restricts programs to the shader directory', t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'texture-programs-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const dir = path.join(tmp, 'shaders', 'effects', 'filter', 'blur', 'wgsl')
    fs.mkdirSync(dir, { recursive: true })
    const check = program => validateWgslTextureBindings(tmp, 'filter/blur', { passes: [{ program }] })
    fs.writeFileSync(path.join(dir, 'blur.wgsl'), [
        '@binding(0) @group(1) var other: texture_2d<f32>;',
        '@binding(2) /* sampled */ @group(0) var source: texture_2d<f32>;',
    ].join('\n'))
    assert.deepEqual(check('blur'), ['blur.wgsl declares texture source, but pass blur inputs are (none)'])
    fs.writeFileSync(path.join(dir, '..', 'outside.wgsl'), '')
    for (const name of ['../outside', '..\\outside', '/outside']) {
        assert.match(check(name)[0], /invalid program/)
    }
})

test('pixel comparison requires complete finite RGBA frames', () => {
    const frame = { width: 1, height: 1, data: new Uint8Array(4) }
    assert.equal(comparePixelFrames(frame, frame).maxDiff, 0)
    for (const bad of [
        { width: 0 }, { width: -1, height: -1 }, { height: 1.5 }, { data: [0] },
        { data: new Uint8Array(8) }, { data: [0, 1, NaN, 3] },
    ]) {
        const invalid = { ...frame, ...bad }
        assert.throws(() => comparePixelFrames(invalid, invalid), /frame/)
    }
})

test('parity verification matches the Hub pin and shader sources by repository path', () => {
    const shader = 'shaders/effects/synth/noise/glsl/noise.glsl'
    const shared = 'shaders/shared/hash.glsl'
    const expected = ['hub.json', shader, shared]
    const absolute = expected.map(file => fileURLToPath(new URL('../../' + file, import.meta.url)))
    for (const args of [
        ['--files', './hub.json,./' + shader + ',shaders/effects/../shared/hash.glsl'],
        ['--files', '.\\hub.json,shaders\\effects\\synth\\noise\\glsl\\noise.glsl,shaders\\effects\\..\\shared\\hash.glsl'],
        ['--files=' + absolute.join(',')],
        ['--files', expected.join(',')],
    ]) {
        const { files } = parseVerifierArgs(args)
        assert.deepEqual(files, expected)
        assert.deepEqual(changedEffectIds(files), ['synth/noise'])
    }
})
