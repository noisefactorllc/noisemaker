import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import {
    evaluateParticleHeightmapComparison,
    matchesNearHost,
    measureParticleHeightmapFrameDiff,
} from '../../scripts/lib/particle-heightmap-near.mjs'
import { fileFor } from '../../scripts/lib/portable-viewer-server.mjs'

test('particle-heightmap-near rejects empty or NaN buffers and guards null host/options/metrics', () => {
    assert.equal(matchesNearHost(null, { platform: 'darwin' }), false)
    assert.throws(() => measureParticleHeightmapFrameDiff(null, new Uint8Array(4)), TypeError)
    assert.throws(() => measureParticleHeightmapFrameDiff(new Uint8Array(0), new Uint8Array(0)), /Invalid RGBA frame lengths/)
    assert.throws(() => measureParticleHeightmapFrameDiff([Number.NaN, 0, 0, 255], [0, 0, 0, 255]), /Non-finite RGBA channel/)
    assert.throws(() => measureParticleHeightmapFrameDiff([0, 0, 0, Number.NaN], [0, 0, 0, 255]), /Non-finite alpha channel/)

    const ok = measureParticleHeightmapFrameDiff(new Uint8Array([1, 2, 3, 255]), new Uint8Array([1, 2, 3, 255]), null)
    assert.equal(ok.changedChannels, 0)

    assert.throws(() => evaluateParticleHeightmapComparison(null), TypeError)
    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'test',
            metrics: { changedChannels: Number.NaN, changedPixels: 0, maxChannelDelta: 0 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
        }),
        /finite diff metrics/,
    )
})

test('portable-viewer-server fileFor rejects malformed URIs, null bytes, and escapes while normalizing relative paths', () => {
    assert.equal(fileFor(null), null)
    assert.equal(fileFor(''), null)
    assert.equal(fileFor('/%E0%A4%A'), null)
    assert.equal(fileFor('/package.json\0.txt'), null)
    assert.equal(fileFor('/%00package.json'), null)
    assert.equal(fileFor('/../../etc/passwd'), null)

    const resolvedRel = fileFor('package.json')
    assert.ok(resolvedRel && resolvedRel.endsWith(`${path.sep}package.json`))
    const resolvedAlias = fileFor('/effect/README.md')
    assert.ok(resolvedAlias && resolvedAlias.endsWith(path.join('shaders', 'portable', 'examples', 'gradient-sweep', 'README.md')))
})

test('particle-heightmap-near matchesNearHost rejects blank platform, non-boolean requireHardwareWebgpu, and whitespace renderer patterns', () => {
    const validIdentity = {
        platform: 'win32',
        webgl2Renderer: 'ANGLE (NVIDIA)',
        webgpu: { vendor: 'nvidia', fallback: false },
    }
    const validSpec = {
        platform: 'win32',
        webgl2RendererPatterns: ['NVIDIA'],
        webgpuVendor: 'nvidia',
        requireHardwareWebgpu: true,
    }
    assert.equal(matchesNearHost(validSpec, validIdentity), true)

    assert.equal(
        matchesNearHost({ ...validSpec, platform: '   ' }, { ...validIdentity, platform: '   ' }),
        false,
    )
    assert.equal(
        matchesNearHost({ ...validSpec, platform: '' }, { ...validIdentity, platform: '' }),
        false,
    )

    const { requireHardwareWebgpu: _omitted, ...missingRequire } = validSpec
    assert.equal(matchesNearHost(missingRequire, validIdentity), false)
    assert.equal(matchesNearHost({ ...validSpec, requireHardwareWebgpu: 0 }, validIdentity), false)
    assert.equal(matchesNearHost({ ...validSpec, requireHardwareWebgpu: 'true' }, validIdentity), false)
    assert.equal(matchesNearHost({ ...validSpec, requireHardwareWebgpu: null }, validIdentity), false)

    assert.equal(matchesNearHost({ ...validSpec, webgl2RendererPatterns: [' '] }, validIdentity), false)
    assert.equal(matchesNearHost({ ...validSpec, webgl2RendererPatterns: ['   '] }, validIdentity), false)
})

test('particle-heightmap-near rejects non-boolean rotatedSprite and faintDefocus options', () => {
    const a = new Uint8Array([255, 0, 0, 1])
    const b = new Uint8Array([0, 0, 0, 1])
    for (const bad of ['false', 1, null, {}]) {
        assert.throws(
            () => measureParticleHeightmapFrameDiff(a, b, { rotatedSprite: bad }),
            (err) => err instanceof TypeError && /rotatedSprite must be a boolean/.test(err.message),
        )
        assert.throws(
            () => measureParticleHeightmapFrameDiff(a, b, { faintDefocus: bad }),
            (err) => err instanceof TypeError && /faintDefocus must be a boolean/.test(err.message),
        )
    }
})
