import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
    evaluateParticleHeightmapComparison,
    matchesNearHost,
    measureParticleHeightmapFrameDiff,
    readParticleHeightmapNearPolicy,
    selectParticleHeightmapNearPolicy,
    validateParticleHeightmapNearPolicy,
} from '../../scripts/lib/particle-heightmap-near.mjs'
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'
import { parseLoopSeamArgs } from '../../scripts/loop-seam.mjs'

function withPrototypePollution(entries, fn) {
    const saved = []
    for (const [target, key, value] of entries) {
        const had = Object.hasOwn(target, key)
        const desc = had ? Object.getOwnPropertyDescriptor(target, key) : null
        saved.push([target, key, had, desc])
        Object.defineProperty(target, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    const restore = () => {
        for (let i = saved.length - 1; i >= 0; i--) {
            const [target, key, had, desc] = saved[i]
            if (had) Object.defineProperty(target, key, desc)
            else delete target[key]
        }
    }
    let result
    try {
        result = fn()
    } catch (err) {
        restore()
        throw err
    }
    if (result && typeof result.then === 'function') {
        return result.finally(restore)
    }
    restore()
    return result
}

test('particle-heightmap-near enforces own-property host/policy/options reads and sparse pixel/array guards', () => {
    const validHostSpec = {
        platform: 'darwin',
        webgl2RendererPatterns: ['Apple'],
        webgpuVendor: 'apple',
        requireHardwareWebgpu: true,
    }
    const validHostIdentity = {
        platform: 'darwin',
        webgl2Renderer: 'Apple M4',
        webgpu: { vendor: 'apple', architecture: 'metal-4', device: '', description: '', fallback: false },
    }
    assert.equal(matchesNearHost(validHostSpec, validHostIdentity), true)

    // Inherited hostSpec or hostIdentity fields must not spoof a near-host match
    assert.equal(matchesNearHost(Object.create(validHostSpec), validHostIdentity), false)
    assert.equal(matchesNearHost(validHostSpec, Object.create(validHostIdentity)), false)
    assert.equal(
        matchesNearHost(validHostSpec, { ...validHostIdentity, webgpu: Object.create(validHostIdentity.webgpu) }),
        false,
    )
    // Array hostSpec / hostIdentity must be rejected
    assert.equal(matchesNearHost(Object.assign([], validHostSpec), validHostIdentity), false)
    assert.equal(matchesNearHost(validHostSpec, Object.assign([], validHostIdentity)), false)

    // selectParticleHeightmapNearPolicy ignores inherited policy/entries/entry fields
    const realEntry = { case: 'caseA', host: validHostSpec }
    assert.equal(selectParticleHeightmapNearPolicy(Object.create({ entries: [realEntry] }), 'caseA', validHostIdentity), null)
    assert.equal(selectParticleHeightmapNearPolicy({ entries: [Object.create(realEntry)] }, 'caseA', validHostIdentity), null)

    // Sparse webgl2RendererPatterns in validateParticleHeightmapNearPolicy rejected under Array.prototype[0] pollution
    withPrototypePollution([[Array.prototype, 0, 'Apple']], () => {
        const sparsePatterns = new Array(1)
        const badPolicy = {
            schemaVersion: 1,
            test: 'shaders/tests/test_particle_heightmap.mjs',
            entries: [{
                case: 'caseA',
                mechanism: 'edge-tie',
                cause: 'cause',
                review: 'rev',
                host: { ...validHostSpec, webgl2RendererPatterns: sparsePatterns },
                measured: { resolution: [64, 64], changedChannels: 1, changedPixels: 1, maxChannelDelta: 1 },
                bounds: { maxChangedChannels: 1, maxChangedPixels: 1, maxChannelDelta: 1 },
            }],
        }
        assert.throws(() => validateParticleHeightmapNearPolicy(badPolicy), /Invalid webgl2RendererPattern/)
    })

    // measureParticleHeightmapFrameDiff ignores inherited rotatedSprite/faintDefocus and rejects sparse pixel buffers
    const diffOpts = Object.create({ rotatedSprite: true, faintDefocus: true })
    const diff = measureParticleHeightmapFrameDiff([255, 0, 0, 1], [0, 0, 0, 1], diffOpts)
    assert.equal(diff.changedChannels, 1)
    assert.equal(diff.faintEdgeChannels, 0)

    withPrototypePollution([[Array.prototype, 0, 0], [Array.prototype, 3, 255]], () => {
        const sparseBuf = new Array(4)
        sparseBuf[1] = 0
        sparseBuf[2] = 0
        assert.throws(
            () => measureParticleHeightmapFrameDiff(sparseBuf, [0, 0, 0, 255]),
            /Non-finite (alpha|RGBA) channel/,
        )
    })

    // evaluateParticleHeightmapComparison ignores inherited nearEntry / metrics fields
    const spoofedNear = {
        mechanism: 'spoof',
        bounds: { maxChangedChannels: 100, maxChangedPixels: 100, maxChannelDelta: 255 },
    }
    const evalOpts = Object.create({ nearEntry: spoofedNear })
    evalOpts.name = 'probe'
    evalOpts.metrics = { changedChannels: 10, changedPixels: 5, maxChannelDelta: 20 }
    evalOpts.strictMaxChannels = 0
    evalOpts.strictMaxDelta = 0
    const res = evaluateParticleHeightmapComparison(evalOpts)
    assert.equal(res.ok, false)
    assert.equal(res.mode, 'strict')

    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'probe',
            metrics: Object.create({ changedChannels: 0, changedPixels: 0, maxChannelDelta: 0 }),
            strictMaxChannels: 0,
            strictMaxDelta: 0,
        }),
        /finite diff metrics/,
    )
    assert.throws(
        () => evaluateParticleHeightmapComparison({
            name: 'probe',
            metrics: { changedChannels: 1, changedPixels: 1, maxChannelDelta: 5 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
            nearEntry: Object.create(spoofedNear),
        }),
        TypeError,
    )
})

test('particle-heightmap-near rejects BigInt buffers, unsafe policy integers, and formats Symbol/null-proto/throwing values safely', () => {
    assert.throws(
        () => measureParticleHeightmapFrameDiff(new BigInt64Array(4), new Uint8Array(4)),
        TypeError,
    )
    assert.throws(
        () => measureParticleHeightmapFrameDiff(new Uint8Array(4), new BigUint64Array(4)),
        TypeError,
    )

    const validHostSpec = {
        platform: 'darwin',
        webgl2RendererPatterns: ['Apple'],
        webgpuVendor: 'apple',
        requireHardwareWebgpu: true,
    }
    const unsafePolicy = {
        schemaVersion: 1,
        test: 'shaders/tests/test_particle_heightmap.mjs',
        entries: [{
            case: 'caseA',
            mechanism: 'edge-tie',
            cause: 'cause',
            review: 'rev',
            host: validHostSpec,
            measured: { resolution: [Number.MAX_SAFE_INTEGER + 10, 64], changedChannels: 1, changedPixels: 1, maxChannelDelta: 1 },
            bounds: { maxChangedChannels: 1, maxChangedPixels: 1, maxChannelDelta: 1 },
        }],
    }
    assert.throws(() => validateParticleHeightmapNearPolicy(unsafePolicy), /measured envelope/)

    const validHostIdentity = {
        platform: 'darwin',
        webgl2Renderer: 'Apple M4',
        webgpu: { vendor: 'apple', architecture: 'metal-4', device: '', description: '', fallback: false },
    }
    const dupSym = Symbol('dupCase')
    const dupPolicy = {
        entries: [
            { case: dupSym, host: validHostSpec },
            { case: dupSym, host: validHostSpec },
        ],
    }
    assert.throws(
        () => selectParticleHeightmapNearPolicy(dupPolicy, dupSym, validHostIdentity),
        /Ambiguous near policy for Symbol\(dupCase\)/,
    )

    for (const toxic of [Symbol('s'), Object.create(null), { toString() { throw new Error('boom') } }]) {
        const resStrict = evaluateParticleHeightmapComparison({
            name: toxic,
            metrics: { changedChannels: 2, changedPixels: 1, maxChannelDelta: 5 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
        })
        assert.equal(resStrict.ok, false)
        assert.equal(typeof resStrict.message, 'string')

        const resNearPass = evaluateParticleHeightmapComparison({
            name: toxic,
            metrics: { changedChannels: 1, changedPixels: 1, maxChannelDelta: 1 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
            nearEntry: {
                mechanism: toxic,
                bounds: { maxChangedChannels: 2, maxChangedPixels: 2, maxChannelDelta: 5 },
            },
        })
        assert.equal(resNearPass.ok, true)
        assert.equal(typeof resNearPass.message, 'string')

        const resNearFail = evaluateParticleHeightmapComparison({
            name: toxic,
            metrics: { changedChannels: 5, changedPixels: 2, maxChannelDelta: 10 },
            strictMaxChannels: 0,
            strictMaxDelta: 0,
            nearEntry: {
                mechanism: toxic,
                bounds: { maxChangedChannels: 2, maxChangedPixels: 2, maxChannelDelta: 5 },
            },
        })
        assert.equal(resNearFail.ok, false)
        assert.equal(typeof resNearFail.message, 'string')
    }
})

test('check-w25-loops and loop-seam CLI enforce sparse-array guards under Array.prototype pollution', () => {
    withPrototypePollution([[Array.prototype, 0, '--scan']], () => {
        assert.throws(() => parseLoopCheckArgs(new Array(1)), TypeError)
    })
    withPrototypePollution([[Array.prototype, 1, 'webgl2']], () => {
        const sparseVal = ['--backend']
        sparseVal.length = 2
        assert.throws(() => parseLoopCheckArgs(sparseVal), /--backend requires a value/)
    })
    withPrototypePollution([[Array.prototype, 0, 'prog.dsl']], () => {
        assert.throws(() => parseLoopSeamArgs(new Array(1)), TypeError)
    })
})

test('particle-heightmap-near rejects directory policy paths and detached ArrayBuffer views explicitly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phnear-dir-'))
    try {
        assert.throws(
            () => readParticleHeightmapNearPolicy(dir),
            { name: 'Error', message: /readParticleHeightmapNearPolicy requires a regular file/ },
        )
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }

    const detach = (arr) => {
        structuredClone(arr.buffer, { transfer: [arr.buffer] })
        return arr
    }
    assert.throws(
        () => measureParticleHeightmapFrameDiff(detach(new Uint8Array(4)), new Uint8Array(4)),
        { name: 'TypeError', message: /measureParticleHeightmapFrameDiff buffers must not use a detached ArrayBuffer/ },
    )
    assert.throws(
        () => measureParticleHeightmapFrameDiff(new Uint8Array(4), detach(new Uint8Array(4))),
        { name: 'TypeError', message: /measureParticleHeightmapFrameDiff buffers must not use a detached ArrayBuffer/ },
    )
})
