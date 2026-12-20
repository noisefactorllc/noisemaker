import assert from 'node:assert/strict'
import test from 'node:test'

import {
    compareExactRgbaFrames,
    isUniformAllowed,
    parseLegacyStateSizeRefEntries,
    parseUniformAllowedEntries,
    resolveLineRelease,
} from '../../scripts/lib/w25-p3.mjs'
import {
    checkPinBatch,
    classifyPinReplacement,
    parsePinCliArgs,
    prepareCase,
    verifyPinReplacement,
} from '../scripts/pin-effect-pixels.mjs'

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

test('w25-p3 enforces own-property reads, sparse-array guards, and Symbol-safe formatting', async () => {
    // Inherited fields on entry objects must not pass parseLegacyStateSizeRefEntries or parseUniformAllowedEntries
    assert.throws(
        () => parseLegacyStateSizeRefEntries([Object.create({ id: 'a/b', reason: 'inherited' })]),
        /requires a non-empty string id/,
    )
    assert.throws(
        () => parseUniformAllowedEntries([Object.create({ id: 'a/b', reason: 'inherited' })]),
        /requires a non-empty string id/,
    )
    const entryWithInheritedBackend = Object.create({ backend: 'invalid-proto' })
    entryWithInheritedBackend.id = 'a/b'
    entryWithInheritedBackend.reason = 'valid'
    const parsedUniform = parseUniformAllowedEntries([entryWithInheritedBackend])
    assert.equal(parsedUniform.entries.length, 1)
    assert.equal(parsedUniform.entries[0].backend, undefined)

    // Sparse rawEntries under Array.prototype[0] pollution must throw
    withPrototypePollution([[Array.prototype, 0, { id: 'a/b', reason: 'polluted' }]], () => {
        assert.throws(() => parseLegacyStateSizeRefEntries(new Array(1)), /must be an object/)
        assert.throws(() => parseUniformAllowedEntries(new Array(1)), /must be an object/)
    })

    // isUniformAllowed ignores inherited uniformAllowedLookup
    const protoLookup = new Map([['case1::*', { id: 'case1', reason: 'spoofed' }]])
    assert.equal(isUniformAllowed(Object.create({ uniformAllowedLookup: protoLookup }), 'case1'), false)

    // resolveLineRelease ignores inherited origin and inherited meta.version
    await assert.rejects(
        () => resolveLineRelease('1', {
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                json: async () => Object.create({ version: '1.0.353', git_hash: 'abc' }),
            }),
        }),
        /missing version/,
    )
    const resolved = await resolveLineRelease('1', Object.assign(
        Object.create({ origin: 'https://evil.example/\0bad' }),
        {
            fetchImpl: async (url) => ({
                ok: true,
                status: 200,
                json: async () => ({ version: '1.0.353', git_hash: 'deadbeef', seenUrl: url }),
            }),
        },
    ))
    assert.equal(resolved.resolvedVersion, '1.0.353')
    assert.ok(!resolved.metaUrl.includes('evil.example'))

    // compareExactRgbaFrames ignores inherited allowUniform / acceptedDifferences and rejects sparse pixel arrays
    const uniformFrame = new Uint8Array([10, 20, 30, 255, 10, 20, 30, 255])
    const optsWithInheritedAllow = Object.create({ allowUniform: true })
    optsWithInheritedAllow.width = 2
    optsWithInheritedAllow.height = 1
    const uniformRes = compareExactRgbaFrames(uniformFrame, uniformFrame, optsWithInheritedAllow)
    assert.equal(uniformRes.uniformRejected, true)
    assert.equal(uniformRes.passed, false)

    const diffA = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255])
    const diffB = new Uint8Array([1, 0, 0, 255, 255, 255, 255, 255])
    const optsWithInheritedAccepted = Object.create({
        acceptedDifferences: new Map([['c1', { id: 'c1' }]]),
        caseId: 'c1',
    })
    optsWithInheritedAccepted.width = 2
    optsWithInheritedAccepted.height = 1
    const diffRes = compareExactRgbaFrames(diffA, diffB, optsWithInheritedAccepted)
    assert.equal(diffRes.accepted, null)
    assert.equal(diffRes.passed, false)

    // Symbol width formats safely
    assert.throws(
        () => compareExactRgbaFrames(diffA, diffB, { width: Symbol('w'), height: 1 }),
        /Invalid frame dimensions: Symbol\(w\)x1/,
    )

    // Sparse array pixel buffer rejected even under Array.prototype[0] pollution
    withPrototypePollution([[Array.prototype, 0, 0]], () => {
        const sparseRef = new Array(4)
        sparseRef[1] = 0
        sparseRef[2] = 0
        sparseRef[3] = 255
        assert.throws(
            () => compareExactRgbaFrames(sparseRef, [0, 0, 0, 255], { width: 1, height: 1, allowUniform: true }),
            /Non-finite RGBA sample at offset 0/,
        )
    })
})

test('pin-effect-pixels enforces own-property options/cases, sparse-array guards, and Symbol-safe errors', async () => {
    // classifyPinReplacement ignores inherited effects array on rawCase
    const inheritedCase = Object.create({ effects: ['filter/awaitingDep'] })
    assert.equal(classifyPinReplacement('synth/noise', inheritedCase, new Set(['filter/awaitingDep'])), null)

    // verifyPinReplacement ignores inherited awaitingSet on options prototype
    const inheritedPinOpts = Object.create({ awaitingSet: new Set(['synth/noise']) })
    inheritedPinOpts.waveFile = { awaiting: [] }
    const rep = await verifyPinReplacement(process.cwd(), 'synth/noise', { effects: ['synth/noise'] }, inheritedPinOpts)
    assert.equal(rep.replaced, false)

    // parsePinCliArgs rejects sparse argv under Array.prototype[0] pollution
    withPrototypePollution([[Array.prototype, 0, '--help']], () => {
        assert.throws(() => parsePinCliArgs(new Array(1)), TypeError)
    })

    // checkPinBatch handles Symbol errors cleanly without throwing raw Symbol coercion TypeError and rejects sparse entries
    const logs = []
    const ok = await checkPinBatch(
        ['synth/noise'],
        async () => { throw Symbol('pin-err') },
        async () => {},
        (line) => logs.push(line),
    )
    assert.equal(ok, false)
    assert.ok(logs.some((line) => line.includes('Symbol(pin-err)')))

    await withPrototypePollution([[Array.prototype, 0, 'synth/noise']], async () => {
        const sparseEntries = new Array(1)
        const sparseLogs = []
        const sparseOk = await checkPinBatch(
            sparseEntries,
            async () => ({ replaced: false }),
            async () => {},
            (line) => sparseLogs.push(line),
        )
        assert.equal(sparseOk, false)
        assert.ok(sparseLogs.some((line) => line.includes('FAILED')))
    })

    // checkPinBatch must not bypass compare() or ok checks via Object.prototype pollution,
    // must fail cleanly on malformed verify results, and must validate compare
    await assert.rejects(() => checkPinBatch([], async () => ({ replaced: false }), 'not-fn'), TypeError)

    await withPrototypePollution(
        [
            [Object.prototype, 'replaced', true],
            [Object.prototype, 'ok', true],
            [Object.prototype, 'kind', 'dependent'],
            [Object.prototype, 'awaitingDeps', ['filter/polluted']],
        ],
        async () => {
            const compared = []
            const batchLogs = []
            const okPolluted = await checkPinBatch(
                ['synth/noise'],
                async () => ({}),
                async (name) => { compared.push(name) },
                (line) => batchLogs.push(line),
            )
            assert.equal(okPolluted, true)
            assert.deepEqual(compared, ['synth/noise'])

            // Missing own ok on a replaced entry must NOT pass via Object.prototype.ok
            const missingOkLogs = []
            const okMissingOk = await checkPinBatch(
                ['synth/noise'],
                async () => ({ replaced: true }),
                async () => {},
                (line) => missingOkLogs.push(line),
            )
            assert.equal(okMissingOk, false)
            assert.ok(missingOkLogs.some((line) => line.includes('FAILED synth/noise')))

            // Missing own awaitingDeps on dependent replacement must NOT pass via Object.prototype.awaitingDeps
            const missingDepsLogs = []
            const okMissingDeps = await checkPinBatch(
                ['synth/noise'],
                async () => ({ replaced: true, kind: 'dependent', ok: true }),
                async () => {},
                (line) => missingDepsLogs.push(line),
            )
            assert.equal(okMissingDeps, false)
            assert.ok(missingDepsLogs.some((line) => line.includes('FAILED synth/noise')))
        },
    )

    // Malformed verify results (null, non-array errors) fail cleanly per entry
    const malformedLogs = []
    const malformedOk = await checkPinBatch(
        ['synth/noise', 'filter/blur'],
        async (name) => (name === 'synth/noise' ? null : { replaced: true, ok: false, errors: 'not-array' }),
        async () => {},
        (line) => malformedLogs.push(line),
    )
    assert.equal(malformedOk, false)
    assert.ok(malformedLogs.some((line) => line.includes('FAILED synth/noise')))
    assert.ok(malformedLogs.some((line) => line.includes('FAILED filter/blur') && line.includes('replacement check failed')))

    // verifyPinReplacement rejects non-plain options and ignores sparse waveFile.awaiting holes under Array.prototype[0]
    await assert.rejects(() => verifyPinReplacement(process.cwd(), 'synth/noise', null, 'bad-opts'), TypeError)
    await assert.rejects(() => verifyPinReplacement(process.cwd(), 'synth/noise', null, []), TypeError)
    await withPrototypePollution([[Array.prototype, 0, 'synth/noise']], async () => {
        const sparseAwaiting = new Array(1)
        const repSparse = await verifyPinReplacement(
            process.cwd(),
            'synth/noise',
            { effects: ['synth/noise'] },
            { waveFile: { awaiting: sparseAwaiting } },
        )
        assert.equal(repSparse.replaced, false)
    })

    // prepareCase ignores inherited timeline/portablePackages and rejects malformed/inherited portablePackages entries
    const minimalCase = {
        effects: ['synth/noise'],
        dsl: 'search synth\nnoise().write(o0)\nrender(o0)',
        surface: 'o0',
        resolution: [64, 64],
    }
    withPrototypePollution(
        [
            [Object.prototype, 'timeline', { frames: [0, 1] }],
            [Object.prototype, 'portablePackages', [{ id: 'x', path: 'bad' }]],
            [Object.prototype, 'id', 'polluted'],
            [Object.prototype, 'path', 'shaders/portable/examples/gradient-sweep'],
        ],
        () => {
            const prepared = prepareCase({ cases: { 'synth/noise': minimalCase } }, 'synth/noise', 'cases.json')
            assert.equal(prepared.timelinePlan, null)
            assert.deepEqual(prepared.portablePackages, [])

            assert.throws(
                () => prepareCase(
                    { cases: { 'synth/noise': { ...minimalCase, portablePackages: [{}] } } },
                    'synth/noise',
                    'cases.json',
                ),
                /portablePackages/,
            )
            assert.throws(
                () => prepareCase(
                    { cases: { 'synth/noise': { ...minimalCase, portablePackages: new Array(1) } } },
                    'synth/noise',
                    'cases.json',
                ),
                /portablePackages/,
            )
        },
    )
})
