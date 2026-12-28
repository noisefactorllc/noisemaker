import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'

import {
    evaluateParticleHeightmapComparison,
    matchesNearHost,
    measureParticleHeightmapFrameDiff,
} from '../../scripts/lib/particle-heightmap-near.mjs'
import { fileFor, resolveServedFile } from '../../scripts/lib/portable-viewer-server.mjs'

test('particle helpers read flow behaviors only from the requested catalog', async t => {
    const manifest = path.resolve('catalog', 'shaders/effects/manifest.json')
    const readFile = fs.readFileSync
    const requested = []
    t.mock.method(fs, 'readFileSync', (file, ...args) => {
        if (typeof file !== 'string' || !file.endsWith(path.join('effects', 'manifest.json'))) {
            return readFile(file, ...args)
        }
        requested.push(file)
        return JSON.stringify({ 'flows/curl': {}, 'synth/noise': {} })
    })
    const particles = await import('../../scripts/check-w25-particles.mjs')
    assert.deepEqual(requested, [])
    const ids = particles.readParticleBehaviors(path.resolve('catalog'))
    assert.deepEqual(requested, [manifest])
    assert.ok(ids.includes('flows/curl'))
    assert.ok(ids.includes('points/life'))
    assert.ok(!ids.includes('synth/noise'))
})

test('particle reports retain failure details only when the wave check fails', async () => {
    const { particleProblems } = await import('../../scripts/check-w25-particles.mjs')
    const { evaluateCheckResults } = await import('../../scripts/lib/w25-waves.mjs')
    const report = { violations: [{ id: 'flows/curl', problems: ['field mismatch'] }] }
    const failures = { particles: ['flows/curl'] }
    const expected = evaluateCheckResults({ expectedFailures: failures }, failures)
    assert.deepEqual(particleProblems(report, expected), [])
    const unexpected = evaluateCheckResults({ expectedFailures: {} }, failures)
    assert.deepEqual(particleProblems(report, unexpected), ['flows/curl: field mismatch', ...unexpected])
    assert.deepEqual(particleProblems({ violations: [] }, ['invalid wave']), ['invalid wave'])
})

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

test('portable-viewer-server resolves only normalized files inside the selected root', () => {
    const root = 'shaders/portable/examples/gradient-sweep'
    for (const pathname of ['/effect/../index.html', '/effect/%2e%2e/index.html', '/x/../dist/effects/definition.json']) {
        assert.equal(fileFor(pathname), null)
        assert.equal(resolveServedFile(pathname, root), null)
    }
    const definition = fs.realpathSync(path.join(root, 'definition.json'))
    assert.equal(resolveServedFile('/./effect/definition.json'), definition)
    assert.equal(resolveServedFile('/dist//effects/definition.json', root), definition)
    assert.equal(resolveServedFile('/dist/effects/definition.json', 'missing-root'), null)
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
