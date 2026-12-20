import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as surfaceMod from '../scripts/check-scene-composition-surface.mjs'
const {
    parseSurfaceCheckArgs,
    runSceneCompositionSurfaceCheck,
} = surfaceMod
import {
    DEFAULT_EFFECTS_DIR,
    analyzeUnusedShaders,
} from '../../scripts/find-unused-shaders.js'

test('check-scene-composition-surface rejects prototype feature selectors and flag-like values', () => {
    assert.throws(() => parseSurfaceCheckArgs([]), /--feature is required/)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', '--ports']), /Unknown or incomplete argument/)
    assert.throws(() => parseSurfaceCheckArgs(['--feature', 'fog', '--ports']), /Unknown or incomplete argument/)

    const proto = runSceneCompositionSurfaceCheck({ feature: 'toString', ports: 'maintained', kits: 'universal' })
    assert.equal(proto.errors.length, 1)
    assert.match(proto.errors[0], /Unknown feature selector 'toString'/)

    const all = runSceneCompositionSurfaceCheck({ feature: 'all', ports: 'maintained', kits: 'universal' })
    assert.deepEqual(all.errors, [])
})

test('check-scene-composition-surface checks regular files safely and guards isDirectEntry argv1', () => {
    assert.equal(typeof surfaceMod.isRegularFile, 'function')
    assert.equal(typeof surfaceMod.isDirectEntry, 'function')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-surface-regfile-'))
    try {
        const f = path.join(tmp, 'f.dsl')
        const d = path.join(tmp, 'd')
        fs.writeFileSync(f, 'render(o0)\n')
        fs.mkdirSync(d)
        assert.equal(surfaceMod.isRegularFile(f), true)
        assert.equal(surfaceMod.isRegularFile(d), false)
        assert.equal(surfaceMod.isRegularFile(path.join(tmp, 'missing.dsl')), false)
        assert.equal(surfaceMod.isRegularFile('/tmp/bad\0.dsl'), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(surfaceMod.isDirectEntry(path.resolve('shaders/scripts/check-scene-composition-surface.mjs')), true)
    assert.equal(surfaceMod.isDirectEntry(path.resolve('scripts/bundle.js')), false)
    assert.equal(surfaceMod.isDirectEntry(''), false)
    assert.equal(surfaceMod.isDirectEntry(null), false)
    assert.equal(surfaceMod.isDirectEntry(123), false)
    assert.equal(surfaceMod.isDirectEntry('/tmp/surface\0.mjs'), false)
})

test('find-unused-shaders resolves catalog root independent of cwd and reports unused WGSL files', async () => {
    assert.equal(fs.existsSync(DEFAULT_EFFECTS_DIR), true)
    assert.equal(DEFAULT_EFFECTS_DIR.endsWith(path.join('shaders', 'effects')), true)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-unused-shaders-'))
    try {
        const fxDir = path.join(tmp, 'synth', 'noise')
        fs.cpSync(path.join(DEFAULT_EFFECTS_DIR, 'synth', 'noise'), fxDir, { recursive: true })
        const orphan = path.join(fxDir, 'wgsl', 'orphan_unused.wgsl')
        fs.writeFileSync(orphan, '// unused shader\n')

        const report = await analyzeUnusedShaders(tmp)
        assert.ok(report.usedWgslFiles.size >= 1)
        assert.deepEqual(report.unused, [orphan])
        assert.deepEqual(report.missingPrograms, [])
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
