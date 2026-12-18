import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
    packWorkspace,
    unpackWorkspace,
    importSingleEffect,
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
