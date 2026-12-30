import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
    PointAttributeLayoutError,
    checkPointAttributeLayoutCompatibility,
    normalizePointAttributeLayout,
    validatePackagePointAttributePayloads,
} from '../src/portable/point-attribute-layout.js'
import { createNoisemakerPipeline } from '../src/index.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(proto, key)])
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const desc = descriptors[key]
        const isPropDesc = desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
            (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value'))
        Object.defineProperty(proto, key, isPropDesc
            ? { configurable: true, ...desc }
            : { value: desc, writable: true, enumerable: false, configurable: true })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const entry = saved[i]
            const key = entry[0]
            const prev = entry[1]
            if (prev === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, prev)
            }
        }
    }
}

function makeHostileArray(lengthValue) {
    return new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return lengthValue
            if (prop === '0') throw new Error(`unbounded loop accessed index 0 on length=${String(lengthValue)}`)
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop probed index 0 on length=${String(lengthValue)}`)
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
        has(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop checked index 0 on length=${String(lengthValue)}`)
            return Reflect.has(target, prop)
        }
    })
}

function makeMinimalLayout() {
    return {
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: [
            { name: 'xyz', format: 'rgba32f', asset: 'assets/xyz.bin' },
            { name: 'vel', format: 'rgba32f', asset: 'assets/vel.bin' },
            { name: 'legacyRgba', format: 'rgba8', asset: 'assets/rgba.bin' },
            { name: 'ids', format: 'rgba32f', asset: 'assets/ids.bin' },
        ]
    }
}

test('point-attribute-layout: rejects Infinity-length Proxy arrays and cross-realm ArrayBuffer views as options/layouts', () => {
    const err = new PointAttributeLayoutError(makeHostileArray(Infinity))
    assert.equal(err.diagnostics.length, 1)
    assert.equal(err.code, 'invalid-point-attribute-layout')

    const payloadDiags = validatePackagePointAttributePayloads({ attributes: makeHostileArray(Infinity) }, new Map())
    assert.equal(payloadDiags.length, 1)
    assert.equal(payloadDiags[0].code, 'invalid-value')

    const compatInfCurrent = checkPointAttributeLayoutCompatibility(
        { version: 1, kind: 'points', attributes: makeHostileArray(Infinity) },
        makeMinimalLayout()
    )
    assert.equal(compatInfCurrent.ok, false)

    const compatInfCand = checkPointAttributeLayoutCompatibility(
        makeMinimalLayout(),
        { version: 1, kind: 'points', attributes: makeHostileArray(Infinity) }
    )
    assert.equal(compatInfCand.ok, false)

    const foreignOpts = vm.runInNewContext('const a = new Float32Array(2); a.basePath = "evilPath"; a.requireAllPayloads = true; a')
    const normRes = normalizePointAttributeLayout({ version: 99 }, foreignOpts)
    assert.equal(normRes.diagnostics[0].path, 'pointAttributeLayout.version')

    const foreignLayout = vm.runInNewContext('const d = new DataView(new ArrayBuffer(8)); d.attributes = []; d')
    const payloadForeign = validatePackagePointAttributePayloads(foreignLayout, new Map(), foreignOpts)
    assert.equal(payloadForeign[0].path, 'pointAttributeLayout')
})

test('point-attribute-layout: survives Array.prototype pollution across normalize, validatePayloads, checkCompatibility, and Error', () => {
    const raw = makeMinimalLayout()
    const assets = new Map([
        ['assets/xyz.bin', new Uint8Array(64)],
        ['assets/vel.bin', new Uint8Array(64)],
        ['assets/rgba.bin', new Uint8Array(16)],
        ['assets/ids.bin', new Uint8Array(64)],
    ])
    let norm
    let payloadDiags
    let compat
    let err
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        some() { throw new Error('Array.prototype.some poisoned') },
        includes() { throw new Error('Array.prototype.includes poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } }
    }, () => {
        norm = normalizePointAttributeLayout(raw)
        payloadDiags = validatePackagePointAttributePayloads(norm.layout, assets)
        compat = checkPointAttributeLayoutCompatibility(norm.layout, norm.layout)
        err = new PointAttributeLayoutError([{ code: 'e1', path: 'p1', message: 'm1' }])
    })
    assert.equal(norm.diagnostics.length, 0)
    assert.equal(payloadDiags.length, 0)
    assert.equal(compat.ok, true)
    assert.equal(err.code, 'e1')
})

test('index.js: createNoisemakerPipeline rejects ArrayBuffer views as canvas and ignores cross-realm/same-realm Object.prototype width/height', async () => {
    const foreignCanvas = vm.runInNewContext('new Float32Array(2)')
    await assert.rejects(() => createNoisemakerPipeline(foreignCanvas, 'solid()'), TypeError)

    const foreignDv = vm.runInNewContext('new DataView(new ArrayBuffer(8))')
    await assert.rejects(() => createNoisemakerPipeline(foreignDv, 'solid()'), TypeError)

    let preferReads = 0
    const foreignOpts = vm.runInNewContext('new Float32Array(2)')
    Object.defineProperty(foreignOpts, 'preferWebGPU', {
        enumerable: true,
        configurable: true,
        get() {
            preferReads++
            return false
        }
    })
    const fakeCanvas = {
        getContext() { return null }
    }
    await assert.rejects(() => createNoisemakerPipeline(fakeCanvas, 'solid()', foreignOpts))
    assert.equal(preferReads, 0)
})
