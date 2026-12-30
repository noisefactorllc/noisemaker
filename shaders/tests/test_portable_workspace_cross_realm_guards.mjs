import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import {
    fileMapFromZip,
    loadPortablePackage,
    packageFiles,
    readFileMap,
} from '../src/portable/package.js'
import {
    decodePointAttributePayload,
    encodePointAttributePayload,
    normalizePointAttributeLayout,
    validatePackagePointAttributePayloads,
} from '../src/portable/point-attribute-layout.js'
import {
    inferEffectTilingRestrictions,
    validateSamplingRadius,
} from '../src/portable/tiling-spec.js'
import {
    isImageBytes,
    packWorkspace,
    unpackWorkspace,
} from '../src/portable/workspace.js'

test('package.js accepts cross-realm Map, Uint8Array, and ArrayBuffer inputs while rejecting detached cross-realm buffers', async () => {
    const defText = JSON.stringify({
        name: 'CrossRealm',
        func: 'crossRealm',
        namespace: 'user',
        globals: {},
        passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
    })
    const shaderBytes = Array.from(new TextEncoder().encode('void main() {}'))
    const crossShaderBytes = vm.runInNewContext('(arr) => new Uint8Array(arr)')(shaderBytes)
    const crossMap = vm.runInNewContext('(d, s) => new Map([["definition.json", d], ["glsl/main.glsl", s]])')(defText, crossShaderBytes)

    const read = readFileMap(crossMap)
    assert.deepEqual(read.diagnostics, [])
    assert.ok(read.files instanceof Map)

    const loaded = loadPortablePackage(crossMap)
    assert.deepEqual(loaded.diagnostics, [])
    const defBytes = Array.from(new TextEncoder().encode(defText))
    const crossBytesMap = vm.runInNewContext('(d, s) => new Map([["definition.json", new Uint8Array(d)], ["glsl/main.glsl", new Uint8Array(s)]])')(defBytes, shaderBytes)
    const copied = packageFiles({ files: crossBytesMap })
    assert.equal(copied.size, 2)

    const ws = {
        format: 'noisefactor-workspace',
        version: 2,
        id: 'cross-zip',
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [],
        assets: {},
        composition: { dsl: 'search synth\nnoise().write(o0)\nrender(o0)', effectIds: [] },
    }
    const packed = packWorkspace(ws)
    const crossZipUint8 = vm.runInNewContext('(arr) => new Uint8Array(arr)')(Array.from(packed))
    const crossZipAb = crossZipUint8.buffer
    const fromCrossUint8 = await fileMapFromZip(crossZipUint8)
    assert.deepEqual(fromCrossUint8.diagnostics, [])
    assert.ok(fromCrossUint8.files.has('workspace.json'))
    const fromCrossAb = await fileMapFromZip(crossZipAb)
    assert.deepEqual(fromCrossAb.diagnostics, [])
    assert.ok(fromCrossAb.files.has('workspace.json'))

    const detachedCrossAb = vm.runInNewContext('const b = new ArrayBuffer(32); b.transfer(); b')
    const fromDetachedCrossAb = await fileMapFromZip(detachedCrossAb)
    assert.equal(fromDetachedCrossAb.files, null)
    assert.equal(fromDetachedCrossAb.diagnostics[0].code, 'not-an-archive')

    const detachedCrossBytes = vm.runInNewContext('const u = new Uint8Array(8); u.buffer.transfer(); u')
    assert.throws(() => packageFiles({ files: new Map([['a.bin', detachedCrossBytes]]) }), TypeError)

    const shrinkingDescriptors = [{ id: 'acme/a', version: 1 }, { id: 'acme/b', version: 1 }]
    Object.defineProperty(shrinkingDescriptors, 0, {
        enumerable: true,
        configurable: true,
        get() {
            shrinkingDescriptors.length = 1
            return { id: 'acme/a', version: 1 }
        },
    })
    const shrinkRes = loadPortablePackage(crossMap, { capabilityDescriptors: shrinkingDescriptors })
    assert.ok(shrinkRes.diagnostics.some(d => d.path === 'capabilityDescriptors.1'))

    const oobForeign = vm.runInNewContext('const b = new ArrayBuffer(8, { maxByteLength: 16 }); const u = new Uint8Array(b, 2, 4); b.resize(1); u')
    const oobCopyTrue = readFileMap({ 'a.bin': oobForeign }, { copy: true })
    assert.equal(oobCopyTrue.files, null)
    assert.equal(oobCopyTrue.diagnostics[0].code, 'invalid-file')
    const oobCopyFalse = readFileMap({ 'a.bin': oobForeign }, { copy: false })
    assert.equal(oobCopyFalse.files, null)
    assert.equal(oobCopyFalse.diagnostics[0].code, 'invalid-file')

    const spoofForeign = vm.runInNewContext('const u = new Uint8Array([3, 4]); Object.defineProperty(u, "byteLength", { get() { return 0 } }); Object.defineProperty(u, "buffer", { get() { throw new Error("spoofed buffer") } }); u')
    const spoofTrue = readFileMap({ 'a.bin': spoofForeign }, { copy: true })
    assert.deepEqual(Array.from(spoofTrue.files.get('a.bin')), [3, 4])
    const spoofFalse = readFileMap({ 'a.bin': spoofForeign }, { copy: false })
    assert.deepEqual(Array.from(spoofFalse.files.get('a.bin')), [3, 4])
})

test('point-attribute-layout.js detects accessors under Object.prototype.value pollution and accepts cross-realm plain layouts, Maps, and typed payloads', () => {
    let getterCalled = 0
    const accessorLayout = {
        version: 1,
        kind: 'points',
        width: 1,
        height: 1,
        capacity: 1,
        attributes: [
            { name: 'xyz', format: 'rgba32f' },
            { name: 'vel', format: 'rgba32f' },
            { name: 'legacyRgba', format: 'rgba8' },
            { name: 'ids', format: 'rgba32f' },
        ],
    }
    Object.defineProperty(accessorLayout, 'space', {
        enumerable: true,
        configurable: true,
        get() {
            getterCalled += 1
            return 'world'
        },
    })
    Object.defineProperty(Object.prototype, 'value', {
        value: 'polluted',
        configurable: true,
        writable: true,
    })
    try {
        const res = normalizePointAttributeLayout(accessorLayout)
        assert.equal(getterCalled, 0)
        assert.equal(res.layout, null)
        assert.ok(res.diagnostics.some(d => d.code === 'accessor-value' && d.path === 'pointAttributeLayout.space'))
    } finally {
        delete Object.prototype.value
    }

    const crossLayout = vm.runInNewContext(`({
        version: 1,
        kind: 'points',
        width: 1,
        height: 1,
        capacity: 1,
        attributes: [
            { name: 'xyz', format: 'rgba32f', asset: 'assets/xyz.bin' },
            { name: 'vel', format: 'rgba32f', asset: 'assets/vel.bin' },
            { name: 'legacyRgba', format: 'rgba8', asset: 'assets/rgba.bin' },
            { name: 'ids', format: 'rgba32f', asset: 'assets/ids.bin' },
        ],
    })`)
    const norm = normalizePointAttributeLayout(crossLayout)
    assert.deepEqual(norm.diagnostics, [])

    const crossFloats = vm.runInNewContext('new Float32Array([1, 2, 3, 1])')
    const crossBytes = vm.runInNewContext('new Uint8Array([255, 0, 0, 255])')
    const encFloat = encodePointAttributePayload(crossFloats, 'rgba32f')
    const encByte = encodePointAttributePayload(crossBytes, 'rgba8')
    const decFloat = decodePointAttributePayload(vm.runInNewContext('(a) => new Uint8Array(a)')(Array.from(encFloat)), 'rgba32f', 1, 1)
    assert.deepEqual(Array.from(decFloat), [1, 2, 3, 1])
    const decByte = decodePointAttributePayload(vm.runInNewContext('(a) => new Uint8Array(a)')(Array.from(encByte)), 'rgba8', 1, 1)
    assert.deepEqual(Array.from(decByte), [255, 0, 0, 255])

    const crossAssets = vm.runInNewContext('(f, b) => new Map([["assets/xyz.bin", new Uint8Array(f)], ["assets/vel.bin", new Uint8Array(f)], ["assets/rgba.bin", new Uint8Array(b)], ["assets/ids.bin", new Uint8Array(f)]])')(
        Array.from(encFloat),
        Array.from(encByte),
    )
    assert.deepEqual(validatePackagePointAttributePayloads(norm.layout, crossAssets), [])

    const detachedCrossFloats = vm.runInNewContext('const f = new Float32Array(4); f.buffer.transfer(); f')
    assert.throws(() => encodePointAttributePayload(detachedCrossFloats, 'rgba32f'), TypeError)
    const detachedCrossU8 = vm.runInNewContext('const u = new Uint8Array(16); u.buffer.transfer(); u')
    assert.throws(() => decodePointAttributePayload(detachedCrossU8, 'rgba32f', 1, 1), TypeError)
    const oobCrossU8 = vm.runInNewContext('const b = new ArrayBuffer(20, { maxByteLength: 32 }); const u = new Uint8Array(b, 4, 16); b.resize(2); u')
    assert.throws(() => decodePointAttributePayload(oobCrossU8, 'rgba32f', 1, 1), /detached/)
    const spoofCrossU8 = vm.runInNewContext('const u = new Uint8Array([10, 20, 30, 40]); Object.defineProperty(u, "byteLength", { get() { return 0 } }); Object.defineProperty(u, "buffer", { get() { throw new Error("spoofed") } }); u')
    assert.deepEqual(Array.from(encodePointAttributePayload(spoofCrossU8, 'rgba8')), [10, 20, 30, 40])

    const nestedNullProto = Object.create(Object.create(null))
    assert.equal(normalizePointAttributeLayout(nestedNullProto).layout, null)
    assert.equal(normalizePointAttributeLayout(vm.runInNewContext('new Date()')).layout, null)
})

test('tiling-spec.js reads samplingRadius px/param/min/max getters once and handles mutating viewport dim specs safely', () => {
    let pxReads = 0
    const pxSpec = {}
    Object.defineProperty(pxSpec, 'px', {
        enumerable: true,
        configurable: true,
        get() {
            pxReads += 1
            return pxReads === 1 ? 4 : -1
        },
    })
    assert.deepEqual(validateSamplingRadius(pxSpec), [])
    assert.equal(pxReads, 1)

    let paramReads = 0
    let minReads = 0
    let maxReads = 0
    const paramSpec = {}
    Object.defineProperty(paramSpec, 'param', {
        enumerable: true,
        configurable: true,
        get() {
            paramReads += 1
            return paramReads === 1 ? 'radius' : 'missing'
        },
    })
    Object.defineProperty(paramSpec, 'min', {
        enumerable: true,
        configurable: true,
        get() {
            minReads += 1
            return minReads === 1 ? 1 : -5
        },
    })
    Object.defineProperty(paramSpec, 'max', {
        enumerable: true,
        configurable: true,
        get() {
            maxReads += 1
            return maxReads === 1 ? 8 : -5
        },
    })
    assert.deepEqual(validateSamplingRadius(paramSpec, { radius: { type: 'float' } }), [])
    assert.equal(paramReads, 1)
    assert.equal(minReads, 1)
    assert.equal(maxReads, 1)

    let dimReads = 0
    let viewportDimReads = 0
    const dimObj = {}
    Object.defineProperty(dimObj, 'param', {
        enumerable: true,
        configurable: true,
        get() {
            dimReads += 1
            return dimReads === 1 ? 'size' : 'changed'
        },
    })
    const viewportDim = {}
    Object.defineProperty(viewportDim, 'param', {
        enumerable: true,
        configurable: true,
        get() {
            viewportDimReads += 1
            return viewportDimReads === 1 ? 'size' : 'changed'
        },
    })
    let outputReads = 0
    let drawModeReads = 0
    const singleReadPass = { viewport: { width: viewportDim, height: 10 } }
    Object.defineProperty(singleReadPass, 'outputs', {
        enumerable: true,
        configurable: true,
        get() {
            outputReads += 1
            return { out: 'work' }
        },
    })
    Object.defineProperty(singleReadPass, 'drawMode', {
        enumerable: true,
        configurable: true,
        get() {
            drawModeReads += 1
            return 'quad'
        },
    })
    const res = inferEffectTilingRestrictions({
        textures: { work: { width: dimObj, height: 10 } },
        passes: [singleReadPass],
    })
    assert.equal(res.requiresNone, false)
    assert.equal(dimReads, 1)
    assert.equal(viewportDimReads, 1)
    assert.equal(outputReads, 1)
    assert.equal(drawModeReads, 1)
})

test('workspace.js accepts cross-realm plain workspace records, ArrayBuffers, and Uint8Array image/file bytes', () => {
    const crossPng = vm.runInNewContext('new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])')
    assert.equal(isImageBytes(crossPng), true)

    const crossWs = vm.runInNewContext(`({
        format: 'noisefactor-workspace',
        version: 2,
        id: 'cross-ws',
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [],
        assets: {
            'img.png': {
                encoding: 'binary',
                data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            },
        },
        composition: { dsl: 'search synth\\nnoise().write(o0)\\nrender(o0)', effectIds: [] },
    })`)
    const packed = packWorkspace(crossWs)
    const crossPackedAb = vm.runInNewContext('(arr) => new Uint8Array(arr).buffer')(Array.from(packed))
    const unpacked = unpackWorkspace(crossPackedAb)
    assert.equal(unpacked.id, 'cross-ws')
    assert.equal(isImageBytes(unpacked.assets['img.png'].data), true)

    const detachedCrossAb = vm.runInNewContext('const b = new ArrayBuffer(32); b.transfer(); b')
    assert.throws(() => unpackWorkspace(detachedCrossAb), /detached/)
    const detachedCrossImg = vm.runInNewContext('const u = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); u.buffer.transfer(); u')
    assert.equal(isImageBytes(detachedCrossImg), false)
    const oobCrossDv = vm.runInNewContext('const b = new ArrayBuffer(16, { maxByteLength: 32 }); const d = new DataView(b, 4, 8); b.resize(2); d')
    assert.throws(() => unpackWorkspace(oobCrossDv), /detached/)
    const spoofCrossPng = vm.runInNewContext('const u = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); Object.defineProperty(u, "byteLength", { get() { return 0 } }); Object.defineProperty(u, "buffer", { get() { throw new Error("spoofed") } }); u')
    assert.equal(isImageBytes(spoofCrossPng), true)
    assert.throws(() => packWorkspace(Object.create(Object.create(null))), TypeError)
})
