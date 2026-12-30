import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { Backend } from '../src/runtime/backend.js'
import {
    GAUSSIAN_PLY_PROFILE,
    GAUSSIAN_PLY_PROPERTIES,
    GAUSSIAN_SOURCE_METADATA_ASSET,
    GAUSSIAN_SOURCE_METADATA_VERSION,
    GaussianPlyError,
    computeGaussianStorageDimensions,
    decodeGaussianPly,
    encodeGaussianPly,
    exportGaussianSourcePackage,
    generateProceduralGaussians,
    importGaussianSourcePackage,
    normalizeGaussianRawVertex,
} from '../src/runtime/gaussian-ply.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(proto, key)]
    }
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

async function withPrototypePollutionAsync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(proto, key)]
    }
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
        return await fn()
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
        },
    })
}

test('backend.js: rejects cross-realm ArrayBuffer views, unbounded Proxy arrays, and cyclic/deep prototypes', () => {
    const backend = new Backend(null)
    backend._resolveUniformAlias = (name, uniforms) => uniforms?.[name]

    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.type = "byte";
        a.layout = [];
        a.offset = 0; a.size = 16; a.name = "u"; a.components = 1;
        a;
    `)
    assert.equal(backend._byteLayoutEntries(foreignView), null)
    assert.equal(backend._isByteLayout(foreignView), false)
    assert.equal(backend._byteLayoutSize([foreignView]), 16)

    for (const badLen of [Infinity, 0x100000000, -1, Number.NaN]) {
        assert.equal(backend._byteLayoutSize(makeHostileArray(badLen)), 16)
        const dv = new DataView(new ArrayBuffer(32))
        assert.doesNotThrow(() => backend._writeByteUniforms(dv, {}, makeHostileArray(badLen)))
        assert.doesNotThrow(() => backend._writeByteUniforms(dv, { u: makeHostileArray(badLen) }, [
            { name: 'u', type: 'vec4', offset: 0, size: 16 },
        ]))
        let passCalls = 0
        backend.executePass = () => { passCalls += 1 }
        backend.executePasses(makeHostileArray(badLen), {})
        assert.equal(passCalls, 0)
    }

    const cyclic = new Proxy({}, {
        getPrototypeOf() { return cyclic },
    })
    assert.doesNotThrow(() => backend._writeByteUniforms(cyclic, { u: 1 }, [
        { name: 'u', type: 'float', offset: 0, size: 4 },
    ]))
    let cyclicCalls = 0
    backend.executePass = () => { cyclicCalls += 1 }
    assert.doesNotThrow(() => backend.executePasses(cyclic, {}))
    assert.equal(cyclicCalls, 0)

    const infiniteProto = () => new Proxy({}, {
        getPrototypeOf() { return infiniteProto() },
    })
    assert.doesNotThrow(() => backend._writeByteUniforms(infiniteProto(), { u: 1 }, [
        { name: 'u', type: 'float', offset: 0, size: 4 },
    ]))
})

test('backend.js: executePasses ignores Object.prototype[Symbol.iterator] and _writeByteUniforms reads TypedArray via intrinsic at()', () => {
    const backend = new Backend(null)
    backend._resolveUniformAlias = (name, uniforms) => uniforms?.[name]

    const executed = []
    backend.executePass = (pass) => executed.push(pass)
    withPrototypePollutionSync(Object.prototype, {
        [Symbol.iterator]() { throw new Error('Object.prototype[Symbol.iterator] leaked') },
    }, () => {
        backend.executePasses({}, {})
        backend.executePasses(new Set(['p1', 'p2']), {})
    })
    assert.deepEqual(executed, ['p1', 'p2'])

    const dv = new DataView(new ArrayBuffer(16))
    const vec = new Float32Array([1.5, 2.5, 3.5, 4.5])
    const buf = new ArrayBuffer(16)
    const liveVec = new Float32Array(buf)
    liveVec.set([10, 20, 30, 40])
    backend._writeByteUniforms(dv, { v: vec }, [
        { name: 'v', type: 'vec4', offset: 0, size: 16 },
    ])
    assert.deepEqual([dv.getFloat32(0, true), dv.getFloat32(4, true), dv.getFloat32(8, true), dv.getFloat32(12, true)], [1.5, 2.5, 3.5, 4.5])

    // Detaching TypedArray buffer mid-write does not crash.
    const detachView = {
        byteLength: 16,
        setFloat32(off, val) {
            if (off === 0 && typeof buf.transfer === 'function') buf.transfer()
            dv.setFloat32(off, val, true)
        },
    }
    assert.doesNotThrow(() => backend._writeByteUniforms(detachView, { v: liveVec }, [
        { name: 'v', type: 'vec4', offset: 0, size: 16 },
    ]))
    assert.equal(dv.getFloat32(0, true), 10)
})

test('gaussian-ply.js: rejects cross-realm ArrayBuffer views as options, vertices, and source specs', async () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.profile = "bad-profile";
        a.seed = 99;
        a.count = 1;
        a.width = 4; a.height = 4;
        a.kind = "procedural";
        a.x = 0; a.y = 0; a.z = 0;
        a.f_dc_0 = 0; a.f_dc_1 = 0; a.f_dc_2 = 0;
        a.opacity = 0;
        a.scale_0 = -1; a.scale_1 = -1; a.scale_2 = -1;
        a.rot_0 = 1; a.rot_1 = 0; a.rot_2 = 0; a.rot_3 = 0;
        a;
    `)
    assert.throws(() => normalizeGaussianRawVertex(foreignView), GaussianPlyError)
    assert.throws(() => encodeGaussianPly([foreignView]), GaussianPlyError)

    const gen = generateProceduralGaussians(foreignView)
    assert.equal(gen.seed, 1)
    assert.equal(gen.count, 8)

    const dims = computeGaussianStorageDimensions(4, foreignView)
    assert.deepEqual(dims, { width: 2, height: 2 })

    const bytes = encodeGaussianPly(gen.rawVertices, foreignView)
    const decoded = decodeGaussianPly(bytes, foreignView)
    assert.equal(decoded.count, 8)

    const fakeRes = { disposed: false, kind: 'gaussians', objectId: 0, localTransform: new Float32Array(16) }
    await assert.rejects(() => exportGaussianSourcePackage(fakeRes, {}, foreignView), GaussianPlyError)
    await assert.rejects(() => exportGaussianSourcePackage(foreignView, {}, { kind: 'procedural', seed: 1 }), GaussianPlyError)
})

test('gaussian-ply.js: ignores Object.prototype[Symbol.iterator], .get, .limitBytes, and rejects sparse localTransform', async () => {
    const gen = generateProceduralGaussians({ seed: 2, count: 1 })
    withPrototypePollutionSync(Object.prototype, {
        [Symbol.iterator]() { return [1, 2, 3][Symbol.iterator]() },
    }, () => {
        assert.throws(() => generateProceduralGaussians({ center: {} }), RangeError)
        assert.throws(() => encodeGaussianPly(gen.rawVertices, { propertyOrder: {} }), GaussianPlyError)
    })

    const badTransformBytes = new TextEncoder().encode(JSON.stringify({
        version: GAUSSIAN_SOURCE_METADATA_VERSION,
        kind: 'procedural',
        profile: GAUSSIAN_PLY_PROFILE,
        seed: 1,
        localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, null],
    }))
    await withPrototypePollutionAsync(Array.prototype, {
        every() { return true },
    }, async () => {
        const fakeLoaded = {
            files: new Map(),
            diagnostics: [],
            definition: {},
            pointAttributeLayout: { kind: 'gaussians' },
            assets: new Map([[GAUSSIAN_SOURCE_METADATA_ASSET, badTransformBytes]]),
        }
        await assert.rejects(
            () => importGaussianSourcePackage(null, fakeLoaded),
            (err) => err instanceof GaussianPlyError && err.code === 'invalid-source-metadata'
        )
    })

    const metaBytes = new TextEncoder().encode(JSON.stringify({
        version: GAUSSIAN_SOURCE_METADATA_VERSION,
        kind: 'procedural',
        profile: GAUSSIAN_PLY_PROFILE,
        seed: 1,
    }))

    // Object.prototype.get must not supply missing assets.
    await withPrototypePollutionAsync(Object.prototype, {
        get() { return metaBytes },
    }, async () => {
        const fakeLoaded = {
            files: new Map(),
            diagnostics: [],
            definition: {},
            pointAttributeLayout: { kind: 'gaussians' },
            assets: {},
        }
        await assert.rejects(
            () => importGaussianSourcePackage(null, fakeLoaded),
            (err) => err instanceof GaussianPlyError && err.code === 'missing-source-metadata'
        )
    })

    // Object.prototype.limitBytes / liveBytes must not trigger gpu-budget-exceeded for a plain budget {}.
    const plyBytes = encodeGaussianPly(gen.rawVertices)
    const plyMetaBytes = new TextEncoder().encode(JSON.stringify({
        version: GAUSSIAN_SOURCE_METADATA_VERSION,
        kind: 'ply',
        profile: GAUSSIAN_PLY_PROFILE,
        sourceAsset: 'assets/gaussian-source.ply',
    }))
    await withPrototypePollutionAsync(Object.prototype, {
        limitBytes: 0,
        liveBytes: 0,
    }, async () => {
        const fakeLoaded = {
            files: new Map(),
            diagnostics: [],
            definition: {},
            pointAttributeLayout: { kind: 'gaussians' },
            assets: new Map([
                [GAUSSIAN_SOURCE_METADATA_ASSET, plyMetaBytes],
                ['assets/gaussian-source.ply', plyBytes],
            ]),
        }
        await assert.rejects(
            () => importGaussianSourcePackage(null, fakeLoaded, { budget: {} }),
            (err) => !(err instanceof GaussianPlyError && err.code === 'gpu-budget-exceeded')
        )
    })

    // Hostile NaN-length diagnostics array must be rejected instead of passing `length > 0`.
    const nanLoaded = {
        files: new Map(),
        diagnostics: makeHostileArray(Number.NaN),
        definition: {},
        pointAttributeLayout: { kind: 'gaussians' },
        assets: new Map([[GAUSSIAN_SOURCE_METADATA_ASSET, metaBytes]]),
    }
    await assert.rejects(
        () => importGaussianSourcePackage(null, nanLoaded),
        (err) => err instanceof GaussianPlyError && err.code === 'invalid-package'
    )
})

test('gaussian-ply.js: survives Array.prototype method/iterator/setter pollution across generate, encode, decode, and errors', () => {
    let gen
    let bytes
    let decoded
    let customOrderBytes
    let missingErr
    const reversedOrder = [...GAUSSIAN_PLY_PROPERTIES].reverse()

    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        slice() { throw new Error('Array.prototype.slice poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        every() { throw new Error('Array.prototype.every poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 999 } },
    }, () => {
        gen = generateProceduralGaussians({ seed: 3, count: 2 })
        bytes = encodeGaussianPly(gen.rawVertices)
        decoded = decodeGaussianPly(bytes)
        customOrderBytes = encodeGaussianPly(gen.rawVertices, { propertyOrder: reversedOrder })
        const shortHeader = new TextEncoder().encode(
            'ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n'
        )
        try {
            decodeGaussianPly(shortHeader)
        } catch (err) {
            missingErr = err
        }
    })
    assert.equal(gen.count, 2)
    assert.equal(decoded.count, 2)
    assert.deepEqual(decoded.points[0].center, gen.points[0].center)
    assert.equal(decodeGaussianPly(customOrderBytes).count, 2)
    assert.ok(missingErr instanceof GaussianPlyError && missingErr.code === 'missing-property')
    assert.ok(missingErr.message.includes('y, z'))
})
