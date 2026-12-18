import test from 'node:test'
import assert from 'node:assert/strict'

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
    createLegacy1xRenderLit3dEffect,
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
    assert.throws(() => createLegacy1xRenderLit3dEffect(''), TypeError)
    assert.throws(() => createLegacy1xRenderLit3dEffect('/tmp/repo\0bad'), /without NUL bytes/i)
})
