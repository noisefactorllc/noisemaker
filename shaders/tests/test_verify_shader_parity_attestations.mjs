import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { changedEffectIds, comparePixelFrames, validateWgslTextureBindings } from '../../scripts/lib/shader-parity-attestation.mjs'
import { computeDirectoryGitTreeId } from '../../scripts/lib/effects-tree.mjs'
import {
    affectedParityEffectIds, computeEffectSourceHash, computeParitySourceHash, effectSourceFiles, paritySourceFiles,
} from '../../scripts/lib/shader-parity.mjs'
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

test('parity wrappers use verified external definitions and stable source names', t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-catalog-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const root = fs.realpathSync(tmp)
    const id = 'filter/blur'
    const parityCase = { effects: [id] }
    const shared = path.join(root, 'shaders/shared/common.wgsl')
    fs.mkdirSync(path.dirname(shared), { recursive: true })
    fs.writeFileSync(shared, '')
    const effectsRoot = path.join(root, 'external')
    const dir = path.join(effectsRoot, id)
    for (const lang of ['glsl', 'wgsl']) {
        fs.mkdirSync(path.join(dir, lang), { recursive: true })
        fs.writeFileSync(path.join(dir, lang, 'blur.' + lang), '')
    }
    fs.writeFileSync(path.join(dir, 'definition.js'), '')
    fs.writeFileSync(path.join(dir, 'definition.json'), JSON.stringify({ includes: ['shared/common.wgsl'] }))
    fs.writeFileSync(path.join(dir, 'parity-case.json'), JSON.stringify(parityCase))
    const options = { effectsRoot, effectsTreeId: computeDirectoryGitTreeId(effectsRoot).treeId }
    assert.deepEqual(affectedParityEffectIds(root, ['./shaders/shared/common.wgsl'], options), [id])
    for (const [read, hash, value] of [
        [effectSourceFiles, computeEffectSourceHash, id],
        [paritySourceFiles, computeParitySourceHash, parityCase],
    ]) {
        assert.throws(() => read(root, value, { effectsRoot }), /effectsTreeId/)
        assert.throws(() => hash(root, value, { effectsRoot }), /effectsTreeId/)
        const files = read(root, value, options)
        assert.ok(files.includes(shared))
        assert.ok(files.includes(path.join(dir, 'definition.json')))
        fs.cpSync(effectsRoot, path.join(root, 'shaders/effects'), { recursive: true })
        assert.equal(hash(root, value, options), hash(root, value))
        fs.rmSync(path.join(root, 'shaders/effects'), { recursive: true })
    }
})

test('texture validation reads class and instance bindings after a carriage return', t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'texture-bindings-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const dir = path.join(tmp, 'shaders', 'effects', 'filter', 'blur', 'wgsl')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'blur.wgsl'), '// inputs\r@group(0) @binding(1) var source: texture_2d<f32>;')
    class Blur {
        passes = [{ program: 'blur' }]
    }
    for (const definition of [new Blur(), Blur]) {
        const errors = validateWgslTextureBindings(tmp, 'filter/blur', definition)
        assert.equal(errors.length, 1)
        assert.match(errors[0], /texture source/)
    }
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

test('pixel comparison rejects an inherited channel from either backend', () => {
    const frame = { width: 1, height: 1, data: new Uint8Array(4) }
    const data = Array(4).fill(0)
    delete data[0]
    Object.setPrototypeOf(data, [0])
    const incomplete = { ...frame, data }
    assert.throws(() => comparePixelFrames(incomplete, frame), /frame/)
    assert.throws(() => comparePixelFrames(frame, incomplete), /frame/)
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
