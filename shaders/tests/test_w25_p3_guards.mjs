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

test('w25-p3 rejects NUL bytes in ref/uniform entry ids and reasons', () => {
    assert.throws(
        () => parseLegacyStateSizeRefEntries([{ id: 'parity/points/life\0bad', reason: 'ok' }]),
        /non-empty string id without NUL bytes/,
    )
    assert.throws(
        () => parseLegacyStateSizeRefEntries([{ id: 'parity/points/life', reason: 'bad\0reason' }]),
        /non-empty reason without NUL bytes/,
    )
    assert.throws(
        () => parseUniformAllowedEntries([{ id: 'classic/eyewiggle\0bad', reason: 'ok' }]),
        /non-empty string id without NUL bytes/,
    )
    assert.throws(
        () => parseUniformAllowedEntries([{ id: 'classic/eyewiggle', reason: 'bad\0reason' }]),
        /non-empty reason without NUL bytes/,
    )
})

test('w25-p3 loadP3Cases rejects backslash relative paths, invalid backends, and malformed/inherited feedbackCaptureFrames, and sanitizes time/settleMs', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-p3-strict-'))
    try {
        const repoDir = path.join(tmp, 'repo')
        fs.mkdirSync(path.join(repoDir, 'sub'), { recursive: true })
        const simpleDsl = 'search synth\nsolid().write(o0)\nrender(o0)'
        fs.writeFileSync(path.join(repoDir, 'migrated.json'), JSON.stringify({ programs: [] }))
        fs.writeFileSync(path.join(repoDir, 'sub', 'case.json'), JSON.stringify({ dsl: simpleDsl, effects: ['synth/solid'] }))
        fs.writeFileSync(path.join(repoDir, 'case.json'), JSON.stringify({
            dsl: simpleDsl,
            effects: ['synth/solid'],
            time: 0.25,
        }))
        fs.writeFileSync(path.join(repoDir, 'corpus-ok.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: 'case.json' }],
        }))
        fs.writeFileSync(path.join(repoDir, 'sub', 'p3.json'), JSON.stringify({
            corpusPath: 'corpus-ok.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
        }))

        // Backslash relative paths rejected in manifestRel, corpusPath, and entryCase
        assert.throws(() => loadP3Cases(repoDir, 'sub\\p3.json'), /without backslashes/)
        fs.writeFileSync(path.join(repoDir, 'p3-bs-corpus.json'), JSON.stringify({
            corpusPath: 'sub\\corpus.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-bs-corpus.json'), /without backslashes/)
        fs.writeFileSync(path.join(repoDir, 'corpus-bs-case.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: 'sub\\case.json' }],
        }))
        fs.writeFileSync(path.join(repoDir, 'p3-bs-case.json'), JSON.stringify({
            corpusPath: 'corpus-bs-case.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-bs-case.json'), /without backslashes/)

        // Invalid backends rejected on corpus cases (non-array, empty, unknown) and pinnedCases
        for (const [label, backends, pattern] of [
            ['str', 'webgl2', /backends must be a non-empty array/],
            ['empty', [], /backends must be a non-empty array/],
            ['unknown', ['metal'], /invalid backend "metal"/],
        ]) {
            const corpusFile = `corpus-bad-b-${label}.json`
            const p3File = `p3-bad-b-${label}.json`
            fs.writeFileSync(path.join(repoDir, corpusFile), JSON.stringify({
                cases: [{ id: 'parity/demo', case: 'case.json', backends }],
            }))
            fs.writeFileSync(path.join(repoDir, p3File), JSON.stringify({
                corpusPath: corpusFile,
                migratedOriginalsPath: 'migrated.json',
                pushSubsetIds: ['parity/demo'],
            }))
            assert.throws(() => loadP3Cases(repoDir, p3File), pattern)
        }
        fs.writeFileSync(path.join(repoDir, 'p3-bad-pinned-b.json'), JSON.stringify({
            corpusPath: 'corpus-ok.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
            pinnedCases: [{ id: 'pinned/bad', dsl: simpleDsl, pragmaVersion: '1', backends: ['vulkan'] }],
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-bad-pinned-b.json'), /invalid backend "vulkan"/)

        // Duplicate backends deduplicated cleanly, and non-finite time / negative or non-finite settleMs sanitized
        fs.writeFileSync(
            path.join(repoDir, 'case-inf-time.json'),
            '{"dsl":"search synth\\nsolid().write(o0)\\nrender(o0)","effects":["synth/solid"],"time":1e309}',
        )
        fs.writeFileSync(
            path.join(repoDir, 'corpus-sanitize.json'),
            '{"cases":[' +
                '{"id":"parity/from-case","case":"case.json","backends":["webgl2","webgl2"],"record":{"renderSettings":{"time":1e309,"settleMs":-10}}},' +
                '{"id":"parity/from-zero","case":"case-inf-time.json","record":{"renderSettings":{"settleMs":1e309}}}' +
            ']}',
        )
        fs.writeFileSync(
            path.join(repoDir, 'p3-sanitize.json'),
            '{"corpusPath":"corpus-sanitize.json","migratedOriginalsPath":"migrated.json","pushSubsetIds":["parity/from-case","parity/from-zero"],' +
            '"pinnedCases":[' +
                '{"id":"pinned/s1","dsl":"search synth\\nsolid().write(o0)\\nrender(o0)","pragmaVersion":"1","time":1e309,"settleMs":-25,"backends":["webgl2","webgl2"]},' +
                '{"id":"pinned/s2","dsl":"search synth\\nsolid().write(o0)\\nrender(o0)","pragmaVersion":"1","settleMs":1e309}' +
            ']}',
        )
        const sanitized = loadP3Cases(repoDir, 'p3-sanitize.json')
        const fromCase = sanitized.corpusCases.find((c) => c.id === 'parity/from-case')
        const fromZero = sanitized.corpusCases.find((c) => c.id === 'parity/from-zero')
        assert.equal(fromCase.time, 0.25)
        assert.equal(fromCase.settleMs, 0)
        assert.deepEqual(fromCase.backends, ['webgl2'])
        assert.equal(fromCase.webgl2Only, true)
        assert.equal(fromZero.time, 0)
        assert.equal(fromZero.settleMs, 0)
        assert.equal(sanitized.pinnedCases[0].time, 0)
        assert.equal(sanitized.pinnedCases[0].settleMs, 0)
        assert.deepEqual(sanitized.pinnedCases[0].backends, ['webgl2'])
        assert.equal(sanitized.pinnedCases[0].webgl2Only, true)
        assert.equal(sanitized.pinnedCases[1].settleMs, 0)

        // feedbackCaptureFrames: non-object config, non-array frames, negative last frame, and inherited timeline fields
        for (const [label, badFb] of [['false', false], ['array', []]]) {
            const p3File = `p3-bad-fb-${label}.json`
            fs.writeFileSync(path.join(repoDir, p3File), JSON.stringify({
                corpusPath: 'corpus-ok.json',
                migratedOriginalsPath: 'migrated.json',
                pushSubsetIds: ['parity/demo'],
                feedbackCaptureFrames: badFb,
            }))
            assert.throws(() => loadP3Cases(repoDir, p3File), /feedbackCaptureFrames must be an object/)
        }

        fs.writeFileSync(path.join(repoDir, 'case-obj-frames.json'), JSON.stringify({
            dsl: simpleDsl,
            effects: ['synth/solid'],
            timeline: { frames: {}, loopSeconds: 10 },
        }))
        fs.writeFileSync(path.join(repoDir, 'corpus-obj-frames.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: 'case-obj-frames.json' }],
        }))
        fs.writeFileSync(path.join(repoDir, 'p3-obj-frames.json'), JSON.stringify({
            corpusPath: 'corpus-obj-frames.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
            feedbackCaptureFrames: { 'parity/demo': 5 },
        }))
        assert.throws(
            () => loadP3Cases(repoDir, 'p3-obj-frames.json'),
            (err) => err instanceof Error && !(err instanceof TypeError) && /Invalid feedback capture frame/.test(err.message),
        )

        fs.writeFileSync(path.join(repoDir, 'case-neg-last.json'), JSON.stringify({
            dsl: simpleDsl,
            effects: ['synth/solid'],
            timeline: { frames: [-2], loopSeconds: 10 },
        }))
        fs.writeFileSync(path.join(repoDir, 'corpus-neg-last.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: 'case-neg-last.json' }],
        }))
        fs.writeFileSync(path.join(repoDir, 'p3-neg-last.json'), JSON.stringify({
            corpusPath: 'corpus-neg-last.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
            feedbackCaptureFrames: { 'parity/demo': 0 },
        }))
        assert.throws(() => loadP3Cases(repoDir, 'p3-neg-last.json'), /Invalid feedback capture frame/)

        fs.writeFileSync(path.join(repoDir, 'case-empty-tl.json'), JSON.stringify({
            dsl: simpleDsl,
            effects: ['synth/solid'],
            timeline: {},
        }))
        fs.writeFileSync(path.join(repoDir, 'corpus-empty-tl.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: 'case-empty-tl.json' }],
        }))
        fs.writeFileSync(path.join(repoDir, 'p3-empty-tl.json'), JSON.stringify({
            corpusPath: 'corpus-empty-tl.json',
            migratedOriginalsPath: 'migrated.json',
            pushSubsetIds: ['parity/demo'],
            feedbackCaptureFrames: { 'parity/demo': 5 },
        }))
        Object.defineProperty(Object.prototype, 'frames', { value: [0, 1], configurable: true, writable: true })
        Object.defineProperty(Object.prototype, 'loopSeconds', { value: 10, configurable: true, writable: true })
        try {
            assert.throws(() => loadP3Cases(repoDir, 'p3-empty-tl.json'), /Invalid feedback capture frame/)
        } finally {
            delete Object.prototype.frames
            delete Object.prototype.loopSeconds
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-p3 resolveLineRelease validates http(s) origin URL and strict boolean ok; compareExactRgbaFrames validates option types', async () => {
    let fetchCalls = 0
    const trackingFetch = async () => {
        fetchCalls++
        return { ok: true, status: 200, json: async () => ({ version: '1.0.353' }) }
    }
    await assert.rejects(
        () => resolveLineRelease('1', { origin: ' https://example.test', fetchImpl: trackingFetch }),
        (err) => err instanceof TypeError && /whitespace/.test(err.message),
    )
    await assert.rejects(
        () => resolveLineRelease('1', { origin: 'not-a-url', fetchImpl: trackingFetch }),
        (err) => err instanceof TypeError && /valid http\(s\) URL/.test(err.message),
    )
    await assert.rejects(
        () => resolveLineRelease('1', { origin: 'ftp://example.test', fetchImpl: trackingFetch }),
        (err) => err instanceof TypeError && /http\(s\) base URL/.test(err.message),
    )
    await assert.rejects(
        () => resolveLineRelease('1', { origin: 'https://example.test?x=1', fetchImpl: trackingFetch }),
        (err) => err instanceof TypeError && /without query or fragment/.test(err.message),
    )
    await assert.rejects(
        () => resolveLineRelease('1', { origin: 'https://example.test#frag', fetchImpl: trackingFetch }),
        (err) => err instanceof TypeError && /without query or fragment/.test(err.message),
    )
    assert.equal(fetchCalls, 0)

    const httpOk = await resolveLineRelease('1', { origin: 'http://127.0.0.1:8080/', fetchImpl: trackingFetch })
    assert.equal(httpOk.pinnedBaseUrl, 'http://127.0.0.1:8080/1.0.353')
    assert.equal(fetchCalls, 1)

    await assert.rejects(
        () => resolveLineRelease('1', {
            origin: 'https://example.test',
            fetchImpl: async () => ({ ok: 'yes', status: 200, json: async () => ({ version: '1.0.353' }) }),
        }),
        /Failed to resolve 1\.x release metadata/,
    )

    const px = new Uint8Array([0, 0, 0, 255])
    assert.throws(
        () => compareExactRgbaFrames(px, px, { width: 1, height: 1, allowUniform: 'false' }),
        (err) => err instanceof TypeError && /allowUniform must be a boolean/.test(err.message),
    )
    assert.throws(
        () => compareExactRgbaFrames(px, px, { width: 1, height: 1, acceptedDifferences: {} }),
        (err) => err instanceof TypeError && /acceptedDifferences must be a Map or null/.test(err.message),
    )
    for (const badCaseId of ['', '   ', 'a/b\0c', 123]) {
        assert.throws(
            () => compareExactRgbaFrames(px, px, { width: 1, height: 1, caseId: badCaseId }),
            (err) => err instanceof TypeError && /caseId must be a non-empty string/.test(err.message),
        )
    }
})

test('w25-p3 loadP3Cases rejects non-array corpusGroups, webgl2OnlyIds, pinnedCases, acceptedDifferences, corpus.cases, and non-object originalDslOverrides', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-p3-collections-'))
    try {
        const simpleDsl = 'search synth\nsolid().write(o0)\nrender(o0)'
        fs.writeFileSync(path.join(tmp, 'migrated.json'), JSON.stringify({ programs: [] }))
        fs.writeFileSync(path.join(tmp, 'case.json'), JSON.stringify({ dsl: simpleDsl, effects: ['synth/solid'] }))
        fs.writeFileSync(path.join(tmp, 'corpus-ok.json'), JSON.stringify({
            cases: [{ id: 'parity/demo', case: 'case.json' }],
        }))
        fs.writeFileSync(path.join(tmp, 'corpus-bad.json'), JSON.stringify({ cases: 'not-an-array' }))

        const writeP3 = (name, patch) => {
            fs.writeFileSync(path.join(tmp, name), JSON.stringify({
                corpusPath: 'corpus-ok.json',
                migratedOriginalsPath: 'migrated.json',
                pushSubsetIds: ['parity/demo'],
                ...patch,
            }))
            return name
        }

        assert.throws(() => loadP3Cases(tmp, writeP3('bad-groups.json', { corpusGroups: 'parity' })), /corpusGroups must be an array/)
        assert.throws(() => loadP3Cases(tmp, writeP3('bad-webgl2.json', { webgl2OnlyIds: 'parity/demo' })), /webgl2OnlyIds must be an array/)
        assert.throws(() => loadP3Cases(tmp, writeP3('bad-overrides.json', { originalDslOverrides: [] })), /originalDslOverrides must be an object/)
        assert.throws(() => loadP3Cases(tmp, writeP3('bad-pinned.json', { pinnedCases: {} })), /pinnedCases must be an array/)
        assert.throws(() => loadP3Cases(tmp, writeP3('bad-accepted.json', { acceptedDifferences: {} })), /acceptedDifferences must be an array/)
        assert.throws(() => loadP3Cases(tmp, writeP3('bad-corpus.json', { corpusPath: 'corpus-bad.json' })), /must declare a cases array/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
