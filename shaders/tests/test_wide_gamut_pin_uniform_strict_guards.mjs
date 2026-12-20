import test from 'node:test'
import assert from 'node:assert/strict'

import {
    checkReference,
    compareP3Frame,
    frameBanding,
    frameRecord,
    listPrograms,
    p3RoundTrip,
    parseCliArgs,
    programCase,
    provesOf,
    referenceFailures,
    renderSurface,
    roundTripExcesses,
    sha256,
    sha256File,
    slug,
    testCommand,
} from '../scripts/wide-gamut-corpus.mjs'
import {
    parsePinCliArgs,
    resolveServedPath,
} from '../scripts/pin-effect-pixels.mjs'
import {
    formatLayouts,
    parseGenerateUniformLayoutsArgs,
} from '../scripts/generate_uniform_layouts.js'

test('wide-gamut-corpus.mjs validates P3 frame options, dimensions, buffers, and summary objects', () => {
    assert.throws(() => compareP3Frame(null), TypeError)
    assert.throws(() => compareP3Frame({ srgb: [], p3: [], backend: 'webgl2', width: 0, height: 0 }), RangeError)
    assert.throws(() => compareP3Frame({ srgb: [0, 0, 0, 255], p3: [0, 0, 0, 1], backend: 'metal', width: 1, height: 1 }), /backend/i)
    assert.throws(() => compareP3Frame({ srgb: [0, 0], p3: [0, 0, 0, 1], backend: 'webgl2', width: 1, height: 1 }), RangeError)
    assert.throws(() => checkReference(null, { floats: [0, 0, 0, 1], displaySpace: [0, 0, 0, 255], width: 1, height: 1 }), TypeError)
    assert.throws(() => checkReference({ id: 'ref', expected: [[1, 0, 0]], outsideSrgb: false }, { floats: [], displaySpace: [], width: 0, height: 0 }), RangeError)
    assert.throws(() => frameRecord('test', Number.MAX_SAFE_INTEGER + 1, 1, []), RangeError)
    assert.throws(() => frameBanding('bad'), TypeError)
    assert.throws(() => frameBanding([0, 0, 0]), RangeError)
    assert.throws(() => referenceFailures(null), TypeError)

    // roundTripExcesses must reject non-number coercibles (null/false/''/[]/-Infinity), non-integer frames, and Symbol values
    const coercedSummary = {
        backend: 'webgl2',
        frames: 1,
        failed: 0,
        opaque: { maxError: null },
        translucent: { maxError: false, maxPremultipliedError: '' },
        overAlpha: { maxError: [] },
        zeroAlpha: { maxError: -Infinity },
        alphaMaxError: null,
    }
    const coercedExcesses = roundTripExcesses(coercedSummary)
    assert.equal(coercedExcesses.length, 6)

    const badFramesExcesses = roundTripExcesses({
        backend: 'webgl2',
        frames: '1',
        failed: 0,
        opaque: { maxError: 0 },
        translucent: { maxError: 0, maxPremultipliedError: 0 },
        overAlpha: { maxError: 0 },
        zeroAlpha: { maxError: 0 },
        alphaMaxError: 0,
    })
    assert.ok(badFramesExcesses.some((msg) => msg.includes('no frame')))
    assert.throws(() => roundTripExcesses({ backend: Symbol('gpu') }), /Unknown backend: Symbol\(gpu\)/)
    const symMetricExcesses = roundTripExcesses({
        backend: 'webgl2',
        frames: 1,
        failed: 0,
        opaque: { maxError: Symbol('err') },
        translucent: { maxError: 0, maxPremultipliedError: 0 },
        overAlpha: { maxError: 0 },
        zeroAlpha: { maxError: 0 },
        alphaMaxError: 0,
    })
    assert.ok(symMetricExcesses.some((msg) => msg.includes('Symbol(err)')))

    // Sparse argv / pixel buffers / references must be rejected even under Array.prototype[0] pollution
    const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, 0)
    Object.defineProperty(Array.prototype, 0, { value: '--help', configurable: true, writable: true })
    try {
        assert.throws(() => parseCliArgs(new Array(1)), TypeError)
    } finally {
        if (prev0) Object.defineProperty(Array.prototype, 0, prev0)
        else delete Array.prototype[0]
    }

    const prevNum0 = Object.getOwnPropertyDescriptor(Array.prototype, 0)
    Object.defineProperty(Array.prototype, 0, { value: 1, configurable: true, writable: true })
    try {
        const sparse4 = new Array(4)
        sparse4[1] = 0
        sparse4[2] = 0
        sparse4[3] = 255
        assert.throws(() => compareP3Frame({ srgb: sparse4, p3: [0, 0, 0, 1], backend: 'webgl2', width: 1, height: 1 }), RangeError)
        const nanAlpha = compareP3Frame({ srgb: [0, 0, 0, 255], p3: [0, 0, 0, NaN], backend: 'webgl2', width: 1, height: 1 })
        assert.equal(nanAlpha.alphaMaxError, 255)
        assert.equal(nanAlpha.opaque.maxError, 255)
        assert.throws(() => compareP3Frame({ srgb: [0, 0, 0, 255], p3: [0, 0, 0, 1], backend: Symbol('b'), width: 1, height: 1 }), RangeError)
        assert.throws(() => checkReference({ id: 'r', expected: [[1, 0, 0]], outsideSrgb: false }, { floats: sparse4, displaySpace: [255, 0, 0, 255], width: 1, height: 1 }), RangeError)
        assert.throws(() => checkReference({ id: 'r', expected: [[1, 0, 0], [0, 1, 0]], outsideSrgb: false }, { floats: new Float32Array(12), displaySpace: new Uint8Array(12), width: 3, height: 1 }), RangeError)
        assert.throws(() => frameRecord('readPixels', 1, 1, sparse4), RangeError)
        assert.throws(() => frameBanding(sparse4), RangeError)
        assert.throws(() => p3RoundTrip(new Array(3), (v) => v), RangeError)
    } finally {
        if (prevNum0) Object.defineProperty(Array.prototype, 0, prevNum0)
        else delete Array.prototype[0]
    }

    // referenceFailures ignores polluted Array.prototype[0] and requires strict ok === true
    const prevRef0 = Object.getOwnPropertyDescriptor(Array.prototype, 0)
    Object.defineProperty(Array.prototype, 0, { value: { id: 'ref/a', ok: true }, configurable: true, writable: true })
    try {
        const missingRef = referenceFailures({ referenceIds: ['ref/a'], references: new Array(1) })
        assert.ok(missingRef.some((msg) => msg.includes('did not render')))
        const truthyNotBool = referenceFailures({ referenceIds: ['ref/a'], references: [{ id: 'ref/a', ok: 'yes' }] })
        assert.ok(truthyNotBool.some((msg) => msg.includes('failed')))
    } finally {
        if (prevRef0) Object.defineProperty(Array.prototype, 0, prevRef0)
        else delete Array.prototype[0]
    }
})

test('pin-effect-pixels.mjs rejects NUL-byte roots, NUL-byte entry IDs, empty comma entries, and flag-prefixed entries', () => {
    assert.equal(resolveServedPath('/tmp/root\0bad', 'index.js'), null)
    assert.throws(() => parsePinCliArgs(['--case', 'c.json', '--entry', 'synth/noise\0', '--check', 'p.json']), /without NUL bytes|NUL/i)
    assert.throws(() => parsePinCliArgs(['--case', 'c.json', '--entries', 'synth/noise,,synth/solid', '--pins', 'pins']), /empty/i)
    assert.throws(() => parsePinCliArgs(['--case', 'c.json', '--entries', 'synth/noise,--bad', '--pins', 'pins']), /flag prefix|must not start with/i)
    assert.throws(() => parsePinCliArgs(['--case', 'c.json', '--entries', 'synth/noise\0bad', '--pins', 'pins']), /without NUL bytes|NUL/i)
})

test('generate_uniform_layouts.js rejects NUL-byte effectId args and malformed layout program maps', () => {
    assert.throws(() => parseGenerateUniformLayoutsArgs(['synth/noise\0bad']), /without NUL bytes|NUL/i)
    assert.throws(() => formatLayouts({ programs: { p: null }, isSingleProgram: true, areLayoutsIdentical: true }), TypeError)
    assert.throws(() => formatLayouts({ programs: { p: { a: null } }, isSingleProgram: true, areLayoutsIdentical: true }), TypeError)
})

test('wide-gamut-corpus.mjs guards out-of-bounds CLI lookahead, own flags[--backend], throwing toStringTag, slug/renderSurface/programCase, and testCommand/provesOf', () => {
    // 1. Trailing value flag must not read Array.prototype[rest.length] out of bounds
    Object.defineProperty(Array.prototype, 1, { value: '/polluted/programs', configurable: true, writable: true })
    try {
        assert.throws(() => parseCliArgs(['cases', '--programs']), /--programs requires a value/)
    } finally {
        delete Array.prototype[1]
    }

    // 2. Omitted --backend must not read Object.prototype['--backend']
    Object.defineProperty(Object.prototype, '--backend', { value: 'vulkan', configurable: true, writable: true })
    try {
        const parsed = parseCliArgs(['cases', '--programs', '/tmp/p'])
        assert.equal(parsed.backend, null)
    } finally {
        delete Object.prototype['--backend']
    }

    // 3. Throwing Symbol.toStringTag and null-prototype inputs in formatValue / slug / renderSurface / programCase
    const nullProto = Object.create(null)
    const throwingTag = Object.create(null)
    Object.defineProperty(throwingTag, Symbol.toStringTag, {
        get() {
            throw new Error('tag boom')
        },
    })
    assert.throws(() => roundTripExcesses({ backend: throwingTag }), /Unknown backend: \[object\]/)
    assert.equal(slug(nullProto), 'object-object')
    assert.equal(slug(throwingTag), 'object')
    assert.equal(renderSurface(nullProto), 'o0')
    assert.throws(
        () => programCase(Symbol('src'), throwingTag, {}, {}),
        err => err instanceof TypeError && err.message.includes('Symbol(src)/[object]'),
    )

    // 4. testCommand requires plain objects and own script entries; provesOf tolerates non-array comparison and Symbol subject
    assert.throws(() => testCommand(null, { file: 'a.js', script: 's' }), TypeError)
    assert.throws(() => testCommand({}, null), TypeError)
    Object.defineProperty(Object.prototype, 'test:polluted', { value: 'node a.js', configurable: true, writable: true })
    try {
        assert.throws(() => testCommand({}, { file: 'shaders/tests/a.js', script: 'test:polluted' }), /does not run/)
    } finally {
        delete Object.prototype['test:polluted']
    }
    assert.equal(provesOf(Symbol('fx'), null), 'Symbol(fx) keeps ')
})

test('wide-gamut-corpus.mjs rejects detached pixel/hash buffers, unsafe sha256File paths, and NUL bytes in CLI/helper identifiers', () => {
    const detachU8 = () => {
        const buf = new Uint8Array([1, 2, 3, 255])
        structuredClone(buf, { transfer: [buf.buffer] })
        return buf
    }
    const detachF32 = () => {
        const buf = new Float32Array([1, 0, 0, 1])
        structuredClone(buf, { transfer: [buf.buffer] })
        return buf
    }
    const detachedAb = new ArrayBuffer(4)
    structuredClone(detachedAb, { transfer: [detachedAb] })

    assert.throws(() => sha256(detachedAb), /detached/i)
    assert.throws(() => sha256(detachU8()), /detached/i)
    assert.throws(() => frameRecord('readPixels', 1, 1, detachU8()), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => compareP3Frame({ srgb: detachU8(), p3: [0, 0, 0, 1], backend: 'webgl2', width: 1, height: 1 }), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => compareP3Frame({ srgb: [0, 0, 0, 255], p3: detachF32(), backend: 'webgl2', width: 1, height: 1 }), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => checkReference({ id: 'r', expected: [[1, 0, 0]], outsideSrgb: false }, { floats: detachF32(), displaySpace: [255, 0, 0, 255], width: 1, height: 1 }), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => checkReference({ id: 'r', expected: [[1, 0, 0]], outsideSrgb: false }, { floats: [1, 0, 0, 1], displaySpace: detachU8(), width: 1, height: 1 }), (err) => err instanceof TypeError && /detached/i.test(err.message))
    assert.throws(() => frameBanding(detachU8()), (err) => err instanceof TypeError && /detached/i.test(err.message))

    assert.throws(() => sha256File(''), TypeError)
    assert.throws(() => sha256File('package\0.json'), TypeError)
    assert.throws(() => sha256File('../outside-repo.txt'), /outside repoRoot/)
    assert.throws(() => sha256File('shaders/scripts'), /existing regular file/)
    assert.throws(() => sha256File('shaders/scripts/does-not-exist-wide-gamut.json'), /existing regular file/)
    assert.match(sha256File('package.json'), /^[0-9a-f]{64}$/)

    assert.throws(() => listPrograms('curated\0bad', { programs: {} }), TypeError)
    assert.throws(() => listPrograms('   ', { programs: {} }), TypeError)
    assert.throws(() => testCommand({ s: 'node a.js' }, { file: 'a\0.js', script: 's' }), TypeError)
    assert.throws(() => testCommand({ s: 'node a.js' }, { file: '   ', script: 's' }), TypeError)
    assert.throws(() => parseCliArgs(['pins', '--only', 'synth\0noise']), /NUL/i)
    assert.throws(() => parseCliArgs(['list', '--programs', 'programs-dir', '--w', 'abc\0def', '--gpu', 'Apple M4']), /NUL/i)
    assert.throws(() => parseCliArgs(['list', '--programs', 'programs-dir', '--w', 'abcdef', '--gpu', 'Apple\0M4']), /NUL/i)
})
