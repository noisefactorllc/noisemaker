import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
    packWorkspace,
    unpackWorkspace,
    importSingleEffect,
    exportEffect,
    replaceEffect,
} from '../portable/workspace.mjs'
import { buildManifest } from '../scripts/generate-shader-manifest.mjs'

function makeSampleWorkspace() {
    return {
        format: 'noisefactor-workspace',
        version: 1,
        id: 'ws-guards',
        revision: 0,
        effects: [{
            id: 'fx-one',
            files: {
                'definition.json': {
                    encoding: 'utf8',
                    data: JSON.stringify({
                        name: 'FxOne',
                        func: 'fxOne',
                        namespace: 'user',
                        defaultProgram: 'search user\nfxOne().write(o0)\nrender(o0)',
                    }),
                },
                'glsl/main.glsl': {
                    encoding: 'utf8',
                    data: 'void main() {}',
                },
            },
        }],
        assets: {},
        composition: {
            dsl: 'search user\nfxOne().write(o0)\nrender(o0)',
            effectIds: ['fx-one'],
        },
    }
}

test('unpackWorkspace validates binary input, EOCD/central/local bounds, sizes, and workspace.json JSON as TypeError', () => {
    assert.throws(() => unpackWorkspace(12345), TypeError)
    assert.throws(() => unpackWorkspace('not-binary'), TypeError)
    assert.throws(() => unpackWorkspace(null), TypeError)

    const valid = packWorkspace(makeSampleWorkspace())
    // Round-trip ArrayBuffer and DataView (non-Uint8Array ArrayBufferView)
    const fromBuf = unpackWorkspace(valid.buffer.slice(valid.byteOffset, valid.byteOffset + valid.byteLength))
    assert.equal(fromBuf.id, 'ws-guards')
    const fromView = unpackWorkspace(new DataView(valid.buffer, valid.byteOffset, valid.byteLength))
    assert.equal(fromView.id, 'ws-guards')

    // 1. Non-zero EOCD comment length
    const badComment = valid.slice()
    new DataView(badComment.buffer).setUint16(badComment.length - 2, 1, true)
    assert.throws(() => unpackWorkspace(badComment), TypeError)

    // 2. Disk vs total entry count mismatch
    const badDiskCount = valid.slice()
    new DataView(badDiskCount.buffer).setUint16(badDiskCount.length - 22 + 8, 99, true)
    assert.throws(() => unpackWorkspace(badDiskCount), TypeError)

    // 3. Out-of-bounds central directory offset (must throw TypeError, not RangeError)
    const badDirOffset = valid.slice()
    new DataView(badDirOffset.buffer).setUint32(badDirOffset.length - 22 + 16, 0x7fffffff, true)
    assert.throws(() => unpackWorkspace(badDirOffset), TypeError)

    // 4. Out-of-bounds local header offset inside central directory
    const badLocalOffset = valid.slice()
    const view4 = new DataView(badLocalOffset.buffer)
    const dirStart = view4.getUint32(badLocalOffset.length - 22 + 16, true)
    view4.setUint32(dirStart + 42, 0x7fffffff, true)
    assert.throws(() => unpackWorkspace(badLocalOffset), TypeError)

    // 5. Mismatched uncompressedSize vs compressed size in central directory
    const badUncomp = valid.slice()
    const view5 = new DataView(badUncomp.buffer)
    const dirStart5 = view5.getUint32(badUncomp.length - 22 + 16, true)
    view5.setUint32(dirStart5 + 24, view5.getUint32(dirStart5 + 20, true) + 1, true)
    assert.throws(() => unpackWorkspace(badUncomp), TypeError)

    // 6. Non-zero compression method in local header
    const badLocalMethod = valid.slice()
    const view6 = new DataView(badLocalMethod.buffer)
    const dirStart6 = view6.getUint32(badLocalMethod.length - 22 + 16, true)
    const localStart6 = view6.getUint32(dirStart6 + 42, true)
    view6.setUint16(localStart6 + 8, 8, true)
    assert.throws(() => unpackWorkspace(badLocalMethod), TypeError)

    // 7. Invalid JSON in workspace.json must throw TypeError (not SyntaxError)
    const badJsonZip = valid.slice()
    const view7 = new DataView(badJsonZip.buffer)
    const dirStart7 = view7.getUint32(badJsonZip.length - 22 + 16, true)
    const localStart7 = view7.getUint32(dirStart7 + 42, true)
    const nameLen7 = view7.getUint16(localStart7 + 26, true)
    const extraLen7 = view7.getUint16(localStart7 + 28, true)
    const dataStart7 = localStart7 + 30 + nameLen7 + extraLen7
    const dataSize7 = view7.getUint32(dirStart7 + 20, true)
    badJsonZip[dataStart7] = 0x58 // 'X' invalidates JSON
    // Recompute CRC32 so it reaches JSON.parse
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
        return c >>> 0
    })
    let crc = 0xffffffff
    for (let i = 0; i < dataSize7; i++) crc = crcTable[(crc ^ badJsonZip[dataStart7 + i]) & 0xff] ^ (crc >>> 8)
    crc = (crc ^ 0xffffffff) >>> 0
    view7.setUint32(dirStart7 + 16, crc, true)
    view7.setUint32(localStart7 + 14, crc, true)
    assert.throws(() => unpackWorkspace(badJsonZip), TypeError)
})

test('packWorkspace enforces ZIP32 filename limit and importSingleEffect/replaceEffect normalize null options', () => {
    const ws = makeSampleWorkspace()
    ws.assets['a'.repeat(65530)] = { encoding: 'utf8', data: 'x' }
    assert.throws(() => packWorkspace(ws), TypeError)

    assert.throws(
        () => importSingleEffect({
            'definition.json': JSON.stringify({ name: 'Demo', func: 'demo', defaultProgram: 'search user\ndemo().write(o0)\nrender(o0)' }),
            'glsl/main.glsl': 'void main() {}',
        }, null),
        /workspace\.id must be a stable identifier/
    )

    const base = makeSampleWorkspace()
    assert.throws(
        () => replaceEffect(base, 'fx-one', base.effects[0].files, null),
        /workspace revision conflict/
    )

    // Symbol and null-prototype effect IDs throw clean unknown effect TypeErrors
    assert.throws(() => exportEffect(base, Symbol('missing')), /unknown effect: Symbol\(missing\)/)
    assert.throws(() => exportEffect(base, Object.create(null)), /unknown effect: \[object Object\]/)
    assert.throws(
        () => replaceEffect(base, Symbol('missing'), base.effects[0].files, { expectedRevision: 0 }),
        /unknown effect: Symbol\(missing\)/
    )
})

test('unpackWorkspace rejects multi-disk ZIPs, encrypted/data-descriptor flags, trailing directory bytes, and central/local header mismatches', () => {
    const valid = packWorkspace(makeSampleWorkspace())

    // 1. Multi-disk EOCD diskNumber / startDisk
    const multiDisk = valid.slice()
    new DataView(multiDisk.buffer).setUint16(multiDisk.length - 22 + 4, 1, true)
    assert.throws(() => unpackWorkspace(multiDisk), /single-disk ZIP archive/)

    const multiStartDisk = valid.slice()
    new DataView(multiStartDisk.buffer).setUint16(multiStartDisk.length - 22 + 6, 1, true)
    assert.throws(() => unpackWorkspace(multiStartDisk), /single-disk ZIP archive/)

    // 2. Non-zero entry diskStart in central directory
    const entryDisk = valid.slice()
    const vEntryDisk = new DataView(entryDisk.buffer)
    const dirStartDisk = vEntryDisk.getUint32(entryDisk.length - 22 + 16, true)
    vEntryDisk.setUint16(dirStartDisk + 34, 1, true)
    assert.throws(() => unpackWorkspace(entryDisk), /single-disk ZIP archive/)

    // 3. Trailing bytes between central directory and EOCD
    const trailingBetween = new Uint8Array(valid.length + 4)
    const eocdOff = valid.length - 22
    trailingBetween.set(valid.subarray(0, eocdOff), 0)
    trailingBetween.set([0xde, 0xad, 0xbe, 0xef], eocdOff)
    trailingBetween.set(valid.subarray(eocdOff), eocdOff + 4)
    assert.throws(() => unpackWorkspace(trailingBetween), /out-of-bounds directory/)

    // 4. Encrypted (0x0001) and data-descriptor (0x0008) flags in central and local headers
    for (const bit of [0x0001, 0x0008]) {
        const badCentralFlag = valid.slice()
        const vc = new DataView(badCentralFlag.buffer)
        const dirStart = vc.getUint32(badCentralFlag.length - 22 + 16, true)
        vc.setUint16(dirStart + 8, vc.getUint16(dirStart + 8, true) | bit, true)
        assert.throws(() => unpackWorkspace(badCentralFlag), /encrypted or use data descriptors/)

        const badLocalFlag = valid.slice()
        const vl = new DataView(badLocalFlag.buffer)
        const localStart = vl.getUint32(vl.getUint32(badLocalFlag.length - 22 + 16, true) + 42, true)
        vl.setUint16(localStart + 6, vl.getUint16(localStart + 6, true) | bit, true)
        assert.throws(() => unpackWorkspace(badLocalFlag), /encrypted or use data descriptors/)
    }

    // 5. Mismatched local header filename
    const badLocalName = valid.slice()
    badLocalName[30] ^= 0x01
    assert.throws(() => unpackWorkspace(badLocalName), /mismatched local filename/)

    // 6. Mismatched local header CRC
    const badLocalCrc = valid.slice()
    const vCrc = new DataView(badLocalCrc.buffer)
    vCrc.setUint32(14, (vCrc.getUint32(14, true) ^ 0xffffffff) >>> 0, true)
    assert.throws(() => unpackWorkspace(badLocalCrc), /mismatched header checksum/)

    // 7. Mismatched local header size
    const badLocalSize = valid.slice()
    const vSize = new DataView(badLocalSize.buffer)
    vSize.setUint32(18, vSize.getUint32(18, true) + 1, true)
    assert.throws(() => unpackWorkspace(badLocalSize), /mismatched header sizes/)
})

test('workspace pack/unpack/export/replace detach Buffer and SharedArrayBuffer binary data and reject detached buffers as TypeError', () => {
    const ws = makeSampleWorkspace()
    ws.assets['bin.dat'] = { encoding: 'binary', data: new Uint8Array([1, 2, 3, 4]) }
    ws.effects[0].files['tex.bin'] = { encoding: 'binary', data: new Uint8Array([10, 20, 30, 40]) }
    const packed = packWorkspace(ws)

    // 1. Node Buffer input must not alias caller memory via Buffer.prototype.slice
    const buf = Buffer.from(packed)
    const fromBuf = unpackWorkspace(buf)
    buf.fill(0xff)
    assert.equal(Buffer.isBuffer(fromBuf.assets['bin.dat'].data), false)
    assert.deepEqual(Array.from(fromBuf.assets['bin.dat'].data), [1, 2, 3, 4])
    assert.deepEqual(Array.from(fromBuf.effects[0].files['tex.bin'].data), [10, 20, 30, 40])

    // 2. SharedArrayBuffer and SAB-backed views unpack cleanly to non-shared detached Uint8Arrays
    const sabPacked = new SharedArrayBuffer(packed.length + 8)
    new Uint8Array(sabPacked, 4, packed.length).set(packed)
    const sabView = new Uint8Array(sabPacked, 4, packed.length)
    const fromSabView = unpackWorkspace(sabView)
    sabView.fill(0)
    assert.ok(fromSabView.assets['bin.dat'].data.buffer instanceof ArrayBuffer)
    assert.deepEqual(Array.from(fromSabView.assets['bin.dat'].data), [1, 2, 3, 4])

    const sabExact = new SharedArrayBuffer(packed.length)
    new Uint8Array(sabExact).set(packed)
    assert.throws(() => unpackWorkspace(sabExact), /packed workspace must be binary data/)

    // Non-canonical workspace key order must preserve manifest key order when packing
    const reorderedWs = {
        composition: ws.composition,
        assets: ws.assets,
        effects: ws.effects.map((e) => ({ files: e.files, id: e.id })),
        revision: ws.revision,
        id: ws.id,
        version: ws.version,
        format: ws.format,
    }
    const packedReordered = packWorkspace(reorderedWs)
    const reorderedText = new TextDecoder('utf-8').decode(packedReordered)
    assert.ok(reorderedText.indexOf('"composition"') < reorderedText.indexOf('"format"'))

    // 3. Detached ArrayBuffer and detached view reject cleanly with TypeError
    const abDetach1 = packed.buffer.slice(0)
    const detachedView = new Uint8Array(abDetach1)
    structuredClone(abDetach1, { transfer: [abDetach1] })
    assert.throws(
        () => unpackWorkspace(detachedView),
        (err) => err instanceof TypeError && /buffer is detached/.test(err.message),
    )
    assert.throws(
        () => unpackWorkspace(abDetach1),
        (err) => err instanceof TypeError && /buffer is detached/.test(err.message),
    )

    // 4. Detached binary file.data throws TypeError (not DataCloneError) in pack/export/replace
    const abDetach2 = new ArrayBuffer(4)
    const detachedBinary = new Uint8Array(abDetach2)
    structuredClone(abDetach2, { transfer: [abDetach2] })
    const wsDetached = makeSampleWorkspace()
    wsDetached.assets['bin.dat'] = { encoding: 'binary', data: detachedBinary }
    assert.throws(
        () => packWorkspace(wsDetached),
        (err) => err instanceof TypeError && /data buffer is detached/.test(err.message),
    )
    assert.throws(
        () => exportEffect(wsDetached, 'fx-one'),
        (err) => err instanceof TypeError && /data buffer is detached/.test(err.message),
    )
    const filesDetached = {
        ...ws.effects[0].files,
        'tex.bin': { encoding: 'binary', data: detachedBinary },
    }
    assert.throws(
        () => replaceEffect(ws, 'fx-one', filesDetached, { expectedRevision: 0 }),
        (err) => err instanceof TypeError && /data buffer is detached/.test(err.message),
    )

    // 5. exportEffect, replaceEffect, and packWorkspace detach SharedArrayBuffer-backed binary files
    const sabAsset = new SharedArrayBuffer(8)
    const assetView = new Uint8Array(sabAsset, 2, 4)
    assetView.set([5, 6, 7, 8])
    const sabEffect = new SharedArrayBuffer(8)
    const effectView = new Uint8Array(sabEffect, 1, 4)
    effectView.set([11, 12, 13, 14])
    const sabRepl = new SharedArrayBuffer(4)
    const replView = new Uint8Array(sabRepl)
    replView.set([21, 22, 23, 24])

    const wsSab = makeSampleWorkspace()
    wsSab.assets['bin.dat'] = { encoding: 'binary', data: assetView }
    wsSab.effects[0].files['tex.bin'] = { encoding: 'binary', data: effectView }

    const exported = exportEffect(wsSab, 'fx-one')
    const replFiles = {
        ...wsSab.effects[0].files,
        'tex.bin': { encoding: 'binary', data: replView },
    }
    const candidate = replaceEffect(wsSab, 'fx-one', replFiles, { expectedRevision: 0 })

    // packWorkspace must not require structuredClone of SharedArrayBuffer binary buffers
    const origStructuredClone = globalThis.structuredClone
    globalThis.structuredClone = () => {
        throw new Error('structuredClone should not be called by packWorkspace')
    }
    let packedSab
    try {
        packedSab = packWorkspace(wsSab)
    } finally {
        globalThis.structuredClone = origStructuredClone
    }

    // Mutating all original shared buffers must not mutate exported, candidate, or packedSab
    assetView.fill(99)
    effectView.fill(99)
    replView.fill(99)

    assert.ok(exported['tex.bin'].data.buffer instanceof ArrayBuffer)
    assert.deepEqual(Array.from(exported['tex.bin'].data), [11, 12, 13, 14])
    assert.ok(candidate.assets['bin.dat'].data.buffer instanceof ArrayBuffer)
    assert.deepEqual(Array.from(candidate.assets['bin.dat'].data), [5, 6, 7, 8])
    assert.ok(candidate.effects[0].files['tex.bin'].data.buffer instanceof ArrayBuffer)
    assert.deepEqual(Array.from(candidate.effects[0].files['tex.bin'].data), [21, 22, 23, 24])

    const unpackedSab = unpackWorkspace(packedSab)
    assert.deepEqual(Array.from(unpackedSab.assets['bin.dat'].data), [5, 6, 7, 8])
    assert.deepEqual(Array.from(unpackedSab.effects[0].files['tex.bin'].data), [11, 12, 13, 14])
})

test('buildManifest preserves prototype-named vert/frag stems, normalizes null options, and uses own-property global lookups', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-manifest-guards-'))
    try {
        // Null options must not throw on destructuring
        const emptyManifest = await buildManifest(tmp, null)
        assert.deepEqual(emptyManifest, {})

        const fxDir = path.join(tmp, 'filter', 'protoStem')
        fs.mkdirSync(path.join(fxDir, 'glsl'), { recursive: true })
        fs.writeFileSync(path.join(fxDir, 'glsl', 'toString.vert'), 'void main() {}')
        fs.writeFileSync(path.join(fxDir, 'glsl', 'toString.frag'), 'void main() {}')
        fs.writeFileSync(path.join(fxDir, 'definition.js'), [
            'export default class ProtoStem {',
            '  name = "ProtoStem";',
            '  func = "protoStem";',
            '  namespace = "filter";',
            '  description = "Prototype stem guard fixture";',
            '  globals = Object.create({ tex: { type: "surface" } });',
            '  paramAliases = { tex: "toString" };',
            '  passes = [{ name: "render", program: "toString", inputs: { inputTex: "inputTex" }, outputs: { fragColor: "outputTex" } }];',
            '}',
        ].join('\n'))

        const manifest = await buildManifest(tmp, { allowLegacyCatalog: true })
        assert.ok(manifest['filter/protoStem'])
        assert.deepEqual(manifest['filter/protoStem'].glsl.toString, { f: 1, v: 1 })
        assert.equal(manifest['filter/protoStem'].hasTex, undefined)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
