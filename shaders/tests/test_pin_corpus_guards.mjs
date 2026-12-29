import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

import {
    checkPinBatch,
    classifyPinReplacement,
    parsePinCliArgs,
    prepareCase,
} from '../scripts/pin-effect-pixels.mjs'
import {
    compareFrame,
    rowsInOrder,
    withGpuBaseline,
} from '../scripts/pin-baselines.mjs'
import {
    checkReference,
    frameRecord,
    p3RoundTrip,
    parseCliArgs,
    pinPath,
    roundTripExcesses,
    renderSurface,
} from '../scripts/wide-gamut-corpus.mjs'

test('pin cases retain binary package bytes and reject directories outside the project', () => {
    const prepare = path => prepareCase({ cases: { 'synth/noise': {
        effects: ['synth/noise'], resolution: [64, 64], surface: 'o0',
        dsl: 'search synth\nnoise().write(o0)\nrender(o0)',
        portablePackages: [{ id: 'user/card', path }],
    } } }, 'synth/noise', 'cases.json')
    const { portablePackages } = prepare('shaders/portable/examples/mesh-normal-card')
    const entries = new Map(portablePackages[0].entries)
    const bytes = readFileSync(new URL('../portable/examples/mesh-normal-card/assets/palette.bin', import.meta.url))
    assert.deepEqual(entries.get('assets/palette.bin'), [...bytes])
    assert.equal(typeof entries.get('definition.json'), 'string')
    assert.throws(() => prepare('..'), /within repository/)
})

test('inline corpus data preserves shader text, URL punctuation and binary values', async () => {
    const { jsonForScript } = await import('../scripts/corpus-page.mjs')
    const value = { dsl: 'render(o0) // </script>', root: "https://example.test/a'b", bytes: [255, 128] }
    const encoded = jsonForScript(value)
    assert.ok(!encoded.includes('<'))
    assert.deepEqual(JSON.parse(encoded), value)
})

test('corpus surfaces ignore comments and invalid render targets', () => {
    assert.equal(renderSurface('render(o3) // render(o6)'), 'o3')
    assert.equal(renderSurface('/* render(o5) */ render(o2) /* render(o1) */'), 'o2')
    assert.equal(renderSurface('render(o99)'), 'o0')
    assert.equal(renderSurface('render( o7 )'), 'o7')
})

test('surface captures require provenance and a target even when both records omit them', async () => {
    const { validateSurfaceCaptureAndBinding } = await import('../scripts/framing-corpus.mjs')
    const sha256 = 'a'.repeat(64)
    const size = { width: 2, height: 1 }
    const captured = { ...size, format: 'rgba16f', byteLength: 16, sha256, nonZeroTexels: 2, minValue: 0, maxValue: 1 }
    const binding = { ...size, format: 'rgba16f', uploadedSha256: sha256, readbackSha256: sha256 }
    const problems = validateSurfaceCaptureAndBinding(captured, binding, size)
    assert.match(problems.join(' '), /provenance mismatch/)
    assert.match(problems.join(' '), /target mismatch/)
})

test('surface capture dimensions and texel counts must fit their payload', async () => {
    const { validateSurfaceCaptureAndBinding } = await import('../scripts/framing-corpus.mjs')
    const sha256 = 'a'.repeat(64)
    const source = 'b'.repeat(40)
    const target = { effect: 'filter/blur', param: 'tex', surface: 'o0' }
    const check = (width, height, nonZeroTexels) => {
        const size = { width, height }
        return validateSurfaceCaptureAndBinding({
            ...size, ...target, version: '2.0.0', source, format: 'rgba16f', byteLength: width * height * 8,
            sha256, nonZeroTexels, minValue: 0, maxValue: 1,
        }, {
            ...size, format: 'rgba16f', uploadedSha256: sha256, readbackSha256: sha256,
        }, {
            ...size, ...target, referenceVersion: '2.0.0', referenceGitHash: source,
        })
    }
    assert.deepEqual(check(2, 1, 2), [])
    for (const count of [0.5, 3]) assert.match(check(2, 1, count).join(' '), /nonZeroTexels/)
    for (const [w, h] of [[0.5, 4], [-2, -1], [Number.MAX_SAFE_INTEGER, 1]]) {
        assert.match(check(w, h, 1).join(' '), /dimensions/)
    }
})

test('framing offsets count inserted directives after a commented header', async () => {
    const { migratedLineOffset } = await import('../scripts/framing-corpus.mjs')
    const head = '// example\nsearch synth\n'
    const body = 'noise().write(o0)\nrender(o0)'
    assert.equal(migratedLineOffset(head + body, head + 'migration 5\ncamera()\n' + body), 2)
    assert.equal(migratedLineOffset(head + body, head + body), 0)
})

test('pin-effect-pixels validates single-dash/blank CLI values, non-string argv, awaitingSet, and checkPinBatch args', async () => {
    assert.throws(() => parsePinCliArgs(['--case', '-x', '--check', 'b.json']), /--case: no value given/)
    assert.throws(() => parsePinCliArgs(['--case', '   ', '--check', 'b.json']), /--case: no value given/)
    assert.throws(() => parsePinCliArgs(['--case', 'a.json', '--pins', '-x', '--entries', 'synth/noise']), /--pins: no value given/)
    assert.throws(() => parsePinCliArgs([123]), TypeError)

    // Non-Set object with numeric size must not throw awaitingSet.has is not a function
    assert.equal(classifyPinReplacement('synth/noise', null, { size: 1 }), null)

    await assert.rejects(() => checkPinBatch('not-array', async () => ({ replaced: false }), async () => {}), TypeError)
    await assert.rejects(() => checkPinBatch([], null, async () => {}), TypeError)
    await assert.rejects(() => checkPinBatch([], async () => ({ replaced: false }), async () => {}, 'not-fn'), TypeError)
})

test('pin-baselines rejects string/DataView byte buffers, array capture/before/pin, and whitespace GPU keys', () => {
    assert.throws(() => rowsInOrder('1234', 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => rowsInOrder(new DataView(new ArrayBuffer(4)), 1, 1, 'top-down', 'top-down'), TypeError)

    assert.throws(() => compareFrame('webgl2', null, []), TypeError)
    assert.throws(
        () => compareFrame('webgl2', [], { width: 1, height: 1, data: new Uint8Array(4) }),
        TypeError,
    )

    assert.throws(() => withGpuBaseline(null, []), /GPU could not be identified/)
    assert.throws(
        () => withGpuBaseline(null, { case: 'c', resolution: [1, 1], gpu: '   ', webgl2: {}, webgpu: {} }),
        /GPU could not be identified/,
    )
})

test('P3 round trips reject nonfinite quantizer results before computing error', () => {
    assert.equal(p3RoundTrip([0, 0, 0], v => v).error, 0)
    for (const value of [NaN, Infinity, null]) {
        assert.throws(() => p3RoundTrip([0, 0, 0], () => value), RangeError)
    }
})

test('wide gamut reference checks never coerce nonnumeric samples to black', () => {
    const ref = { id: 'black', expected: [[0, 0, 0]], outsideSrgb: false }
    const capture = { width: 1, height: 1, floats: [0, 0, 0, 1], displaySpace: [0, 0, 0, 255] }
    assert.equal(checkReference(ref, capture).ok, true)
    for (const sample of [null, false, '0']) {
        assert.equal(checkReference(ref, { ...capture, floats: [sample, 0, 0, 1] }).ok, false)
        assert.equal(checkReference(ref, { ...capture, displaySpace: [sample, 0, 0, 255] }).ok, false)
    }
    assert.equal(checkReference(ref, { ...capture, floats: [0, 0, 0, true] }).ok, false)
})

test('wide-gamut-corpus validates single-dash/blank CLI values, frameRecord buffers, roundTripExcesses summary, and pinPath', () => {
    assert.throws(() => parseCliArgs(['cases', '--programs', '-x']), /--programs requires a value/)
    assert.throws(() => parseCliArgs(['cases', '--programs', '   ']), /--programs requires a value/)
    assert.throws(() => parseCliArgs(['cases', 123]), TypeError)

    assert.throws(() => frameRecord('readPixels', 1, 1, '1234'), TypeError)
    assert.throws(() => frameRecord('readPixels', 1, 1, new DataView(new ArrayBuffer(4))), TypeError)

    assert.throws(() => roundTripExcesses(null), TypeError)
    assert.throws(() => roundTripExcesses([]), TypeError)
    assert.throws(() => roundTripExcesses({ backend: 'toString' }), /Unknown backend/)
    assert.throws(() => roundTripExcesses({ backend: 'vulkan' }), /Unknown backend/)

    assert.throws(() => pinPath(''), TypeError)
    assert.throws(() => pinPath(null), TypeError)
})
