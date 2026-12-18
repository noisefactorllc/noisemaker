import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
    parseSurfaceCheckArgs,
    runSceneCompositionSurfaceCheck,
} from '../scripts/check-scene-composition-surface.mjs'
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
