#!/usr/bin/env node
// Pure-CPU contract tests for the recorded particle-heightmap NEAR policy:
// schema validation, host-specific gating (non-matching hosts stay strict),
// three-axis envelope enforcement (changed channels, changed pixels, max delta),
// and frame diff metrics.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
    evaluateParticleHeightmapComparison,
    matchesNearHost,
    measureParticleHeightmapFrameDiff,
    readParticleHeightmapNearPolicy,
    selectParticleHeightmapNearPolicy,
    validateParticleHeightmapNearPolicy,
} from '../../scripts/lib/particle-heightmap-near.mjs'

const WINDOWS_NVIDIA_D3D11 = {
    platform: 'win32',
    webgl2Renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002489) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    webgpu: {
        vendor: 'nvidia',
        architecture: 'ampere',
        device: '',
        description: '',
        fallback: false,
    },
}

const MACOS_APPLE_M4 = {
    platform: 'darwin',
    webgl2Renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)',
    webgpu: {
        vendor: 'apple',
        architecture: 'metal-3',
        device: '',
        description: '',
        fallback: false,
    },
}

const LINUX_NVIDIA_VULKAN = {
    platform: 'linux',
    webgl2Renderer: 'ANGLE (NVIDIA, NVIDIA RTX GPU, Vulkan)',
    webgpu: {
        vendor: 'nvidia',
        architecture: 'ada',
        device: 'device',
        description: 'NVIDIA RTX GPU',
        fallback: false,
    },
}

const WINDOWS_WARP_FALLBACK = {
    platform: 'win32',
    webgl2Renderer: 'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)',
    webgpu: {
        vendor: 'nvidia',
        architecture: 'ampere',
        device: '',
        description: '',
        fallback: true,
    },
}

const EXPECTED_CASES = [
    {
        name: 'default-landscape',
        measured: { resolution: [256, 256], changedChannels: 88, changedPixels: 59, maxChannelDelta: 19 },
        bounds: { maxChangedChannels: 104, maxChangedPixels: 72, maxChannelDelta: 24 },
        strictMaxChannels: 16,
        strictMaxDelta: 5,
    },
    {
        name: 'landscape',
        measured: { resolution: [256, 256], changedChannels: 1, changedPixels: 1, maxChannelDelta: 2 },
        bounds: { maxChangedChannels: 2, maxChangedPixels: 2, maxChannelDelta: 3 },
        strictMaxChannels: 0,
        strictMaxDelta: 0,
    },
    {
        name: 'defocus',
        measured: { resolution: [256, 256], changedChannels: 1, changedPixels: 1, maxChannelDelta: 1 },
        bounds: { maxChangedChannels: 2, maxChangedPixels: 2, maxChannelDelta: 2 },
        strictMaxChannels: 0,
        strictMaxDelta: 0,
    },
    {
        name: 'brightness-fade',
        measured: { resolution: [256, 256], changedChannels: 1, changedPixels: 1, maxChannelDelta: 1 },
        bounds: { maxChangedChannels: 2, maxChangedPixels: 2, maxChannelDelta: 2 },
        strictMaxChannels: 0,
        strictMaxDelta: 0,
    },
    {
        name: 'rotation-x',
        measured: { resolution: [256, 256], changedChannels: 1, changedPixels: 1, maxChannelDelta: 1 },
        bounds: { maxChangedChannels: 2, maxChangedPixels: 2, maxChannelDelta: 2 },
        strictMaxChannels: 0,
        strictMaxDelta: 0,
    },
    {
        name: 'translation-x',
        measured: { resolution: [256, 256], changedChannels: 2, changedPixels: 2, maxChannelDelta: 1 },
        bounds: { maxChangedChannels: 4, maxChangedPixels: 4, maxChannelDelta: 2 },
        strictMaxChannels: 0,
        strictMaxDelta: 0,
    },
    {
        name: 'translation-y',
        measured: { resolution: [256, 256], changedChannels: 1, changedPixels: 1, maxChannelDelta: 2 },
        bounds: { maxChangedChannels: 2, maxChangedPixels: 2, maxChannelDelta: 3 },
        strictMaxChannels: 0,
        strictMaxDelta: 0,
    },
]

test('committed particle-heightmap NEAR policy loads, validates, and keys all seven deposit.vert rotateXYZ cases to fma-contraction', () => {
    const record = readParticleHeightmapNearPolicy()
    assert.match(record.sha256, /^[0-9a-f]{64}$/)
    assert.deepEqual(
        record.policy.entries.map((e) => e.case),
        EXPECTED_CASES.map((c) => c.name),
    )
    for (const expected of EXPECTED_CASES) {
        const entry = record.policy.entries.find((e) => e.case === expected.name)
        assert.ok(entry, expected.name)
        assert.equal(entry.mechanism, 'fma-contraction', expected.name)
        assert.match(entry.cause, /deposit\.vert\s+rotateXYZ\(\)/, expected.name)
        assert.deepEqual(entry.measured, expected.measured, expected.name)
        assert.deepEqual(entry.bounds, expected.bounds, expected.name)
        assert.ok(entry.bounds.maxChangedChannels >= entry.measured.changedChannels, expected.name)
        assert.ok(entry.bounds.maxChangedPixels >= entry.measured.changedPixels, expected.name)
        assert.ok(entry.bounds.maxChannelDelta >= entry.measured.maxChannelDelta, expected.name)
    }
})

test('host matching admits only Windows NVIDIA ANGLE D3D11 + hardware WebGPU for policy cases; other cases and other hosts stay strict', () => {
    const record = readParticleHeightmapNearPolicy()
    for (const expected of EXPECTED_CASES) {
        const matched = selectParticleHeightmapNearPolicy(record, expected.name, WINDOWS_NVIDIA_D3D11)
        assert.ok(matched, expected.name)
        assert.equal(matched.mechanism, 'fma-contraction', expected.name)

        // Hosts that are exact or within strict limits today do not match and stay strict.
        for (const [label, host] of [
            ['macOS Apple M4', MACOS_APPLE_M4],
            ['Linux NVIDIA Vulkan', LINUX_NVIDIA_VULKAN],
            ['Windows WARP fallback', WINDOWS_WARP_FALLBACK],
            ['Windows masked renderer', { ...WINDOWS_NVIDIA_D3D11, webgl2Renderer: '' }],
            ['Windows missing webgpu info', { ...WINDOWS_NVIDIA_D3D11, webgpu: null }],
            ['Windows fallback adapter', { ...WINDOWS_NVIDIA_D3D11, webgpu: { ...WINDOWS_NVIDIA_D3D11.webgpu, fallback: true } }],
            ['null identity', null],
        ]) {
            assert.equal(selectParticleHeightmapNearPolicy(record, expected.name, host), null, `${expected.name}/${label}`)
            assert.equal(matchesNearHost(matched.host, host), false, `${expected.name}/${label}`)
        }
    }

    // Other cases on Windows NVIDIA stay strict (no NEAR entry).
    for (const otherCase of ['rotation-y', 'rotation-z', 'size-fade', 'wide-fov', 'z-flight', 'isolated-sharp', 'state-red-height']) {
        assert.equal(selectParticleHeightmapNearPolicy(record, otherCase, WINDOWS_NVIDIA_D3D11), null, otherCase)
    }
})

test('comparison rejects a channel delta beyond the RGBA byte range', () => {
    const check = maxChannelDelta => evaluateParticleHeightmapComparison({
        metrics: { changedChannels: 1, changedPixels: 1, maxChannelDelta },
        strictMaxChannels: 1,
        strictMaxDelta: 256,
    })
    assert.equal(check(255).ok, true)
    assert.throws(() => check(256), /inconsistent diff metrics/)
})

test('comparison rejects impossible RGBA counts before applying thresholds', () => {
    for (const [changedChannels, changedPixels] of [[1, 2], [5, 1], [1.5, 1], [2, 1.5]]) {
        assert.throws(() => evaluateParticleHeightmapComparison({
            metrics: { changedChannels, changedPixels, maxChannelDelta: 1 },
            strictMaxChannels: 5,
            strictMaxDelta: 1,
        }), /inconsistent diff metrics/)
    }
})

test('comparison rejects diff metrics that disagree on whether pixels changed', () => {
    for (const [changedChannels, changedPixels, maxChannelDelta] of [
        [0, 1, 255], [0, 1, 0], [0, 0, 1], [1, 0, 0], [1, 0, 1], [1, 1, 0],
    ]) {
        assert.throws(() => evaluateParticleHeightmapComparison({
            metrics: { changedChannels, changedPixels, maxChannelDelta },
            strictMaxChannels: 1,
            strictMaxDelta: 1,
        }), /inconsistent diff metrics/)
    }
})

test('comparison enforces strict limits on non-matching hosts and per-case three-axis NEAR bounds on Windows NVIDIA', () => {
    const record = readParticleHeightmapNearPolicy()

    for (const expected of EXPECTED_CASES) {
        const winEntry = selectParticleHeightmapNearPolicy(record, expected.name, WINDOWS_NVIDIA_D3D11)
        const macEntry = selectParticleHeightmapNearPolicy(record, expected.name, MACOS_APPLE_M4)
        const measuredWin = {
            changedChannels: expected.measured.changedChannels,
            changedPixels: expected.measured.changedPixels,
            maxChannelDelta: expected.measured.maxChannelDelta,
            faintEdgeChannels: 0,
        }

        // Exact frames pass everywhere without NEAR.
        const exactRes = evaluateParticleHeightmapComparison({
            name: expected.name,
            metrics: { changedChannels: 0, changedPixels: 0, maxChannelDelta: 0 },
            strictMaxChannels: expected.strictMaxChannels,
            strictMaxDelta: expected.strictMaxDelta,
            nearEntry: winEntry,
        })
        assert.equal(exactRes.ok, true, `${expected.name}/exact`)
        assert.equal(exactRes.mode, 'exact', `${expected.name}/exact`)

        if (expected.strictMaxChannels > 0) {
            const strictRes = evaluateParticleHeightmapComparison({
                name: expected.name,
                metrics: { changedChannels: expected.strictMaxChannels, changedPixels: 12, maxChannelDelta: expected.strictMaxDelta },
                strictMaxChannels: expected.strictMaxChannels,
                strictMaxDelta: expected.strictMaxDelta,
                nearEntry: macEntry,
            })
            assert.equal(strictRes.ok, true, `${expected.name}/strict`)
            assert.equal(strictRes.mode, 'strict', `${expected.name}/strict`)
        }

        // Measured Windows NVIDIA envelope fails on macOS M4 (strict limit preserved) and passes via NEAR on Windows NVIDIA.
        const macFail = evaluateParticleHeightmapComparison({
            name: expected.name,
            metrics: measuredWin,
            strictMaxChannels: expected.strictMaxChannels,
            strictMaxDelta: expected.strictMaxDelta,
            nearEntry: macEntry,
        })
        assert.equal(macFail.ok, false, `${expected.name}/m4-strict`)
        assert.equal(macFail.mode, 'strict', `${expected.name}/m4-strict`)

        const winPass = evaluateParticleHeightmapComparison({
            name: expected.name,
            metrics: measuredWin,
            strictMaxChannels: expected.strictMaxChannels,
            strictMaxDelta: expected.strictMaxDelta,
            nearEntry: winEntry,
        })
        assert.equal(winPass.ok, true, `${expected.name}/win-near`)
        assert.equal(winPass.mode, 'near', `${expected.name}/win-near`)
        assert.match(winPass.message, /NEAR \(fma-contraction\)/, `${expected.name}/win-near`)

        // Exceeding any single axis (channels, pixels, or max delta) fails on Windows NVIDIA.
        const { maxChangedChannels, maxChangedPixels, maxChannelDelta } = winEntry.bounds
        for (const [label, badMetrics] of [
            ['channels over bound', { changedChannels: maxChangedChannels + 1, changedPixels: expected.measured.changedPixels, maxChannelDelta: expected.measured.maxChannelDelta }],
            ['pixels over bound', { changedChannels: maxChangedPixels + 1, changedPixels: maxChangedPixels + 1, maxChannelDelta: expected.measured.maxChannelDelta }],
            ['delta over bound', { changedChannels: expected.measured.changedChannels, changedPixels: expected.measured.changedPixels, maxChannelDelta: maxChannelDelta + 1 }],
        ]) {
            const res = evaluateParticleHeightmapComparison({
                name: expected.name,
                metrics: badMetrics,
                strictMaxChannels: expected.strictMaxChannels,
                strictMaxDelta: expected.strictMaxDelta,
                nearEntry: winEntry,
            })
            assert.equal(res.ok, false, `${expected.name}/${label}`)
            assert.equal(res.mode, 'near', `${expected.name}/${label}`)
            assert.match(res.message, /exceeds NEAR \(fma-contraction\) bounds/, `${expected.name}/${label}`)
        }
    }
})

test('measureParticleHeightmapFrameDiff counts changed channels, changed pixels, max delta, rotated sprites, and faint defocus fringes', () => {
    // 2x1 RGBA frames:
    // pixel 0 differs in 2 channels (G by 1, A by 19); pixel 1 differs in 1 channel (R by 2).
    const gl = new Uint8Array([108, 175, 255, 125, 107, 173, 255, 50])
    const gpu = new Uint8Array([108, 176, 255, 106, 105, 173, 255, 50])
    const m = measureParticleHeightmapFrameDiff(gpu, gl)
    assert.deepEqual(m, {
        changedChannels: 3,
        changedPixels: 2,
        maxChannelDelta: 19,
        faintEdgeChannels: 0,
        totalChannels: 8,
    })

    // Faint alpha<=1 fringe channels are counted separately only when faintDefocus is enabled.
    const faintGl = new Uint8Array([0, 0, 0, 1])
    const faintGpu = new Uint8Array([255, 0, 0, 1])
    assert.equal(measureParticleHeightmapFrameDiff(faintGpu, faintGl, { faintDefocus: true }).faintEdgeChannels, 1)
    assert.equal(measureParticleHeightmapFrameDiff(faintGpu, faintGl, { faintDefocus: true }).changedChannels, 0)
    assert.equal(measureParticleHeightmapFrameDiff(faintGpu, faintGl, { faintDefocus: false }).changedChannels, 1)

    // Rotated sprite compares premultiplied RGB: alpha 0 hides unpremultiplied RGB differences.
    const rotGl = new Uint8Array([0, 0, 0, 0])
    const rotGpu = new Uint8Array([255, 128, 64, 0])
    assert.equal(measureParticleHeightmapFrameDiff(rotGpu, rotGl, { rotatedSprite: true }).changedChannels, 0)
})

test('policy validator rejects malformed entries, missing mechanisms, inconsistent bounds, and duplicate keys', () => {
    const base = readParticleHeightmapNearPolicy().policy
    assert.doesNotThrow(() => validateParticleHeightmapNearPolicy(structuredClone(base)))

    const cases = [
        ['bad mechanism', (p) => { p.entries[0].mechanism = 'FMA Contraction' }],
        ['bounds below measured channels', (p) => { p.entries[0].bounds.maxChangedChannels = 87 }],
        ['bounds below measured pixels', (p) => { p.entries[0].bounds.maxChangedPixels = 58 }],
        ['bounds below measured delta', (p) => { p.entries[0].bounds.maxChannelDelta = 18 }],
        ['pixels greater than channels', (p) => { p.entries[0].bounds.maxChangedPixels = 105 }],
        ['channels greater than 4*pixels', (p) => { p.entries[0].bounds.maxChangedChannels = 400 }],
        ['software webgpu vendor with requireHardwareWebgpu', (p) => { p.entries[0].host.webgpuVendor = 'swiftshader' }],
        ['duplicate entry', (p) => { p.entries.push(structuredClone(p.entries[0])) }],
        ['extra unknown key', (p) => { p.entries[0].extra = true }],
    ]
    for (const [label, mutate] of cases) {
        const copy = structuredClone(base)
        mutate(copy)
        assert.throws(() => validateParticleHeightmapNearPolicy(copy), label)
    }
})

test('policy validator rejects resolution overflow and normalized host duplicates, matchesNearHost tolerates non-string GPU fields, and evaluate rejects falsy non-null nearEntry', () => {
    const base = readParticleHeightmapNearPolicy().policy

    const overflow = structuredClone(base)
    overflow.entries[0].measured.resolution = [1_000_000_000, 1_000_000_000]
    assert.throws(() => validateParticleHeightmapNearPolicy(overflow), /measured envelope/)

    const reorderedDup = structuredClone(base)
    const origHost = reorderedDup.entries[0].host
    const clone = structuredClone(reorderedDup.entries[0])
    clone.host = {
        requireHardwareWebgpu: origHost.requireHardwareWebgpu,
        webgpuVendor: `  ${origHost.webgpuVendor.toUpperCase()}  `,
        webgl2RendererPatterns: [...origHost.webgl2RendererPatterns],
        platform: origHost.platform,
    }
    reorderedDup.entries.push(clone)
    assert.throws(() => validateParticleHeightmapNearPolicy(reorderedDup), /Duplicate particle heightmap near policy entry/)

    const matched = base.entries[0]
    const hostWithSymbolField = {
        platform: matched.host.platform,
        webgl2Renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0)',
        webgpu: {
            vendor: matched.host.webgpuVendor,
            architecture: Symbol('arch'),
            device: { toString() { throw new Error('boom') } },
            description: 'hardware gpu',
            fallback: false,
        },
    }
    assert.equal(matchesNearHost(matched.host, hostWithSymbolField), true)
    assert.equal(
        matchesNearHost(matched.host, {
            ...hostWithSymbolField,
            webgpu: { ...hostWithSymbolField.webgpu, description: 'swiftshader' },
        }),
        false
    )

    for (const badNear of [false, 0, '']) {
        assert.throws(
            () => evaluateParticleHeightmapComparison({
                name: 'bad-near',
                metrics: { changedChannels: 5, changedPixels: 2, maxChannelDelta: 4 },
                strictMaxChannels: 0,
                strictMaxDelta: 0,
                nearEntry: badNear,
            }),
            TypeError
        )
    }
})
