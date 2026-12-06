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

test('committed particle-heightmap NEAR policy loads, validates, and keys default-landscape to fma-contraction', () => {
    const record = readParticleHeightmapNearPolicy()
    assert.match(record.sha256, /^[0-9a-f]{64}$/)
    assert.equal(record.policy.entries.length, 1)
    const entry = record.policy.entries[0]
    assert.equal(entry.case, 'default-landscape')
    assert.equal(entry.mechanism, 'fma-contraction')
    assert.deepEqual(entry.measured, {
        resolution: [256, 256],
        changedChannels: 88,
        changedPixels: 59,
        maxChannelDelta: 19,
    })
    assert.ok(entry.bounds.maxChangedChannels >= entry.measured.changedChannels)
    assert.ok(entry.bounds.maxChangedPixels >= entry.measured.changedPixels)
    assert.ok(entry.bounds.maxChannelDelta >= entry.measured.maxChannelDelta)
})

test('host matching admits only Windows NVIDIA ANGLE D3D11 + hardware WebGPU for default-landscape; other hosts stay strict', () => {
    const record = readParticleHeightmapNearPolicy()
    const matched = selectParticleHeightmapNearPolicy(record, 'default-landscape', WINDOWS_NVIDIA_D3D11)
    assert.ok(matched)
    assert.equal(matched.mechanism, 'fma-contraction')

    // Other cases on Windows NVIDIA stay strict (no NEAR entry).
    for (const otherCase of ['rotation-y', 'rotation-z', 'landscape', 'isolated-sharp', 'state-red-height']) {
        assert.equal(selectParticleHeightmapNearPolicy(record, otherCase, WINDOWS_NVIDIA_D3D11), null, otherCase)
    }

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
        assert.equal(selectParticleHeightmapNearPolicy(record, 'default-landscape', host), null, label)
        assert.equal(matchesNearHost(matched.host, host), false, label)
    }
})

test('comparison enforces strict limits on non-matching hosts and all three NEAR bounds on Windows NVIDIA', () => {
    const record = readParticleHeightmapNearPolicy()
    const winEntry = selectParticleHeightmapNearPolicy(record, 'default-landscape', WINDOWS_NVIDIA_D3D11)
    const macEntry = selectParticleHeightmapNearPolicy(record, 'default-landscape', MACOS_APPLE_M4)

    const measuredWin = { changedChannels: 88, changedPixels: 59, maxChannelDelta: 19, faintEdgeChannels: 0 }

    // Exact and within-strict frames pass everywhere without NEAR.
    const exactRes = evaluateParticleHeightmapComparison({
        name: 'default-landscape',
        metrics: { changedChannels: 0, changedPixels: 0, maxChannelDelta: 0 },
        strictMaxChannels: 16,
        strictMaxDelta: 5,
        nearEntry: winEntry,
    })
    assert.equal(exactRes.ok, true)
    assert.equal(exactRes.mode, 'exact')

    const strictRes = evaluateParticleHeightmapComparison({
        name: 'default-landscape',
        metrics: { changedChannels: 16, changedPixels: 12, maxChannelDelta: 5 },
        strictMaxChannels: 16,
        strictMaxDelta: 5,
        nearEntry: macEntry,
    })
    assert.equal(strictRes.ok, true)
    assert.equal(strictRes.mode, 'strict')

    // Measured Windows NVIDIA envelope fails on macOS M4 (strict limit preserved) and passes via NEAR on Windows NVIDIA.
    const macFail = evaluateParticleHeightmapComparison({
        name: 'default-landscape',
        metrics: measuredWin,
        strictMaxChannels: 16,
        strictMaxDelta: 5,
        nearEntry: macEntry,
    })
    assert.equal(macFail.ok, false)
    assert.equal(macFail.mode, 'strict')
    assert.match(macFail.message, /88 channels in 59 px; max 19/)

    const winPass = evaluateParticleHeightmapComparison({
        name: 'default-landscape',
        metrics: measuredWin,
        strictMaxChannels: 16,
        strictMaxDelta: 5,
        nearEntry: winEntry,
    })
    assert.equal(winPass.ok, true)
    assert.equal(winPass.mode, 'near')
    assert.match(winPass.message, /NEAR \(fma-contraction\)/)

    // Exceeding any single axis (channels, pixels, or max delta) fails on Windows NVIDIA.
    const { maxChangedChannels, maxChangedPixels, maxChannelDelta } = winEntry.bounds
    for (const [label, badMetrics] of [
        ['channels over bound', { changedChannels: maxChangedChannels + 1, changedPixels: 59, maxChannelDelta: 19 }],
        ['pixels over bound', { changedChannels: maxChangedPixels + 1, changedPixels: maxChangedPixels + 1, maxChannelDelta: 19 }],
        ['delta over bound', { changedChannels: 88, changedPixels: 59, maxChannelDelta: maxChannelDelta + 1 }],
    ]) {
        const res = evaluateParticleHeightmapComparison({
            name: 'default-landscape',
            metrics: badMetrics,
            strictMaxChannels: 16,
            strictMaxDelta: 5,
            nearEntry: winEntry,
        })
        assert.equal(res.ok, false, label)
        assert.equal(res.mode, 'near', label)
        assert.match(res.message, /exceeds NEAR \(fma-contraction\) bounds/, label)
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
