import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    compareExactRgbaFrames,
    injectShadersPragma,
    loadP3Cases,
    parseLegacyStateSizeRefEntries,
    parseUniformAllowedEntries,
    resolveLineRelease,
} from '../../scripts/lib/w25-p3.mjs'

test('injectShadersPragma inserts shaders directive after multiline comma-continued search directive', () => {
    const multiline = [
        'search synth,',
        '  filter',
        'noise().write(o0)',
    ].join('\n')
    const injected = injectShadersPragma(multiline, '1')
    assert.equal(
        injected,
        [
            'search synth,',
            '  filter',
            'shaders 1',
            'noise().write(o0)',
        ].join('\n'),
    )
})

test('compareExactRgbaFrames rejects empty/invalid dimensions, null inputs/options, and NaN pixels', () => {
    assert.throws(() => compareExactRgbaFrames(null, new Uint8Array(4), { width: 1, height: 1 }), TypeError)
    assert.throws(() => compareExactRgbaFrames(new Uint8Array(0), new Uint8Array(0), { width: 0, height: 0, allowUniform: true }), /Invalid frame dimensions/)
    assert.throws(() => compareExactRgbaFrames(new Uint8Array(4), new Uint8Array(4), null), /Invalid frame dimensions/)
    assert.throws(
        () => compareExactRgbaFrames(
            [Number.NaN, 0, 0, 255],
            [0, 0, 0, 255],
            { width: 1, height: 1, allowUniform: true },
        ),
        /Non-finite RGBA sample/,
    )
    assert.throws(
        () => compareExactRgbaFrames(
            [0, 0, 0, 255],
            [0, Number.NaN, 0, 255],
            { width: 1, height: 1, allowUniform: true },
        ),
        /Non-finite RGBA sample/,
    )
})

function makeThrowingTagObject() {
    const obj = Object.create(null)
    Object.defineProperty(obj, Symbol.toStringTag, {
        get() {
            throw new Error('toStringTag boom')
        },
    })
    return obj
}

test('w25-p3 formats BigInt, cyclic array, and throwing Symbol.toStringTag entries safely', () => {
    const cyclicArr = []
    cyclicArr.push(cyclicArr)
    const badTag = makeThrowingTagObject()

    for (const bad of [1n, cyclicArr, Symbol('entry')]) {
        assert.throws(
            () => parseLegacyStateSizeRefEntries([bad]),
            (err) => err instanceof Error && !(err instanceof TypeError) && /legacyStateSizeRefIds entry must be an object with id and reason/.test(err.message),
        )
        assert.throws(
            () => parseUniformAllowedEntries([bad]),
            (err) => err instanceof Error && !(err instanceof TypeError) && /uniformAllowedIds entry must be an object with id and reason/.test(err.message),
        )
    }

    assert.throws(
        () => parseLegacyStateSizeRefEntries([{ id: badTag, reason: 'ok', extra: 1 }]),
        (err) => err instanceof Error && /Unknown key "extra"/.test(err.message),
    )
    assert.throws(
        () => parseUniformAllowedEntries([{ id: 'a/b', reason: 'ok', backend: badTag }]),
        (err) => err instanceof Error && /invalid backend/.test(err.message),
    )
    assert.throws(
        () => compareExactRgbaFrames(new Uint8Array(4), new Uint8Array(4), { width: badTag, height: 1 }),
        (err) => err instanceof Error && /Invalid frame dimensions/.test(err.message),
    )
})

test('resolveLineRelease ignores inherited fetchImpl and safely formats Symbol or throwing status', async () => {
    let inheritedCalled = false
    let globalCalled = false
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
        globalCalled = true
        return {
            ok: true,
            status: 200,
            json: async () => ({ version: '1.0.353', git_hash: 'abc123', url }),
        }
    }
    try {
        const opts = Object.create({
            fetchImpl: async () => {
                inheritedCalled = true
                throw new Error('inherited fetchImpl should not be called')
            },
        })
        const resolved = await resolveLineRelease('1', opts)
        assert.equal(inheritedCalled, false)
        assert.equal(globalCalled, true)
        assert.equal(resolved.resolvedVersion, '1.0.353')
    } finally {
        globalThis.fetch = origFetch
    }

    const badTag = makeThrowingTagObject()
    for (const status of [Symbol('err'), badTag]) {
        await assert.rejects(
            () => resolveLineRelease('1', {
                fetchImpl: async () => ({ ok: false, status }),
            }),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Failed to resolve 1\.x release metadata/.test(err.message),
        )
    }
})

test('compareExactRgbaFrames rejects BigInt typed arrays and overflowing dimension products', () => {
    assert.throws(
        () => compareExactRgbaFrames(new BigInt64Array(4), new Uint8Array(4), { width: 1, height: 1 }),
        TypeError,
    )
    assert.throws(
        () => compareExactRgbaFrames(new Uint8Array(4), new BigUint64Array(4), { width: 1, height: 1 }),
        TypeError,
    )
    assert.throws(
        () => compareExactRgbaFrames(new Uint8Array(4), new Uint8Array(4), { width: 1e9, height: 1e9 }),
        /Invalid frame dimensions/,
    )
})

test('loadP3Cases enforces repo containment, regular files, plain case objects, and non-falsy list validation', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-p3-paths-'))
    try {
        const repoDir = path.join(tmp, 'repo')
        fs.mkdirSync(repoDir, { recursive: true })
        fs.writeFileSync(path.join(tmp, 'outside.json'), JSON.stringify({ dsl: 'search synth\nsolid().write(o0)\nrender(o0)' }))
        const notADir = path.join(tmp, 'file-root')
        fs.writeFileSync(notADir, 'not a dir\n')

        assert.throws(() => loadP3Cases(notADir, 'p3.json'), /existing directory/)

        fs.mkdirSync(path.join(repoDir, 'dir-manifest.json'), { recursive: true })
        assert.throws(() => loadP3Cases(repoDir, 'dir-manifest.json'), /existing regular file/)
        assert.throws(() => loadP3Cases(repoDir, '../outside.json'), /escapes repository root/)
        assert.throws(() => loadP3Cases(repoDir, path.join(tmp, 'outside.json')), /stay within repository root/)

        fs.writeFileSync(path.join(repoDir, 'migrated.json'), JSON.stringify({ programs: [] }))
        fs.writeFileSync(path.join(repoDir, 'case.json'), JSON.stringify({
            dsl: 'search synth\nsolid().write(o0)\nrender(o0)',
            effects: ['synth/solid'],
        }))
        fs.writeFileSync(path.join(repoDir, 'corpus-escape.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: '../outside.json' }],
        }))
        fs.writeFileSync(path.join(repoDir, 'p3-escape-corpus.json'), JSON.stringify({
            corpusPath: '../outside.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-escape-corpus.json'), /escapes repository root/)

        fs.writeFileSync(path.join(repoDir, 'p3-escape-case.json'), JSON.stringify({
            corpusPath: 'corpus-escape.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-escape-case.json'), /escapes repository root/)

        fs.writeFileSync(path.join(repoDir, 'null-case.json'), 'null\n')
        fs.writeFileSync(path.join(repoDir, 'corpus-null-case.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: 'null-case.json' }],
        }))
        fs.writeFileSync(path.join(repoDir, 'p3-null-case.json'), JSON.stringify({
            corpusPath: 'corpus-null-case.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-null-case.json'), /must be a JSON object/)

        fs.writeFileSync(path.join(repoDir, 'corpus-ok.json'), JSON.stringify({
            cases: [
                { id: 123, case: 'case.json' },
                { id: 'parity/demo', case: 'case.json' },
            ],
        }))
        fs.writeFileSync(path.join(repoDir, 'p3-false-legacy.json'), JSON.stringify({
            corpusPath: 'corpus-ok.json',
            migratedOriginalsPath: 'migrated.json',
            legacyStateSizeRefIds: false,
            pushSubsetIds: ['parity/demo'],
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-false-legacy.json'), /legacyStateSizeRefIds must be an array/)

        fs.writeFileSync(path.join(repoDir, 'p3-false-uniform.json'), JSON.stringify({
            corpusPath: 'corpus-ok.json',
            migratedOriginalsPath: 'migrated.json',
            uniformAllowedIds: false,
            pushSubsetIds: ['parity/demo'],
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-false-uniform.json'), /uniformAllowedIds must be an array/)

        fs.writeFileSync(path.join(repoDir, 'p3-ok.json'), JSON.stringify({
            corpusPath: 'corpus-ok.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
        }))
        const loaded = loadP3Cases(repoDir, 'p3-ok.json')
        assert.equal(loaded.corpusCases.length, 1)
        assert.equal(loaded.corpusCases[0].id, 'parity/demo')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('resolveLineRelease rejects responses without json() and compareExactRgbaFrames rejects detached buffers', async () => {
    await assert.rejects(
        () => resolveLineRelease('1', {
            origin: 'https://example.test',
            fetchImpl: async () => ({ ok: true, status: 200 }),
        }),
        /missing json\(\)/,
    )

    const detachedBuf = new ArrayBuffer(4)
    const detachedView = new Uint8Array(detachedBuf)
    structuredClone(detachedBuf, { transfer: [detachedBuf] })
    assert.throws(
        () => compareExactRgbaFrames(detachedView, new Uint8Array(4), { width: 1, height: 1, allowUniform: true }),
        TypeError,
    )
    assert.throws(
        () => compareExactRgbaFrames(new Uint8Array(4), detachedView, { width: 1, height: 1, allowUniform: true }),
        TypeError,
    )
})
