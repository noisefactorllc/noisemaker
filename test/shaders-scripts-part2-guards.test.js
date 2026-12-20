import test from 'node:test'
import assert from 'node:assert/strict'
import { formatLayouts, parseGenerateUniformLayoutsArgs } from '../shaders/scripts/generate_uniform_layouts.js'
import { buildW25WaveDocument, parseGenerateW25WavesArgs } from '../shaders/scripts/generate-w25-waves.mjs'
import { describeSchemaNode, parseGeneratePortableTablesArgs } from '../shaders/scripts/generate-portable-tables.mjs'
import { pinCaseErrors, baselineForGpu, withGpuBaseline, compareFrame } from '../shaders/scripts/pin-baselines.mjs'
import { parseRunPinChecksArgs, runPinChecks } from '../shaders/scripts/run-pin-checks.mjs'

function withPrototypePollution(proto, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

async function withPrototypePollutionAsync(proto, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return await fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

test('generate_uniform_layouts guards inherited layout/result properties and sparse CLI args', () => {
    withPrototypePollution(Array.prototype, { 0: '--all' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseGenerateUniformLayoutsArgs(sparse), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        programs: { main: { gain: { slot: 0, components: 'x' } } },
        components: 'x',
        slot: 0,
        isSingleProgram: true,
    }, () => {
        assert.throws(() => formatLayouts({}), TypeError)
        assert.throws(() => formatLayouts({ programs: { main: { gain: {} } } }), TypeError)
    })
})

test('generate-w25-waves guards inherited existing wave properties and sparse CLI args', async () => {
    withPrototypePollution(Array.prototype, { 0: '--check' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseGenerateW25WavesArgs(sparse), TypeError)
    })

    await withPrototypePollutionAsync(Object.prototype, {
        awaiting: ['forged/effect'],
        expectedFailures: { 'forged/effect': 'bad' },
        noiseRangeTolerances: { 'forged/effect': 1 },
    }, async () => {
        const doc = await buildW25WaveDocument(undefined, {})
        assert.deepEqual(doc.awaiting, [])
        assert.deepEqual(doc.expectedFailures, {})
        assert.equal(Object.hasOwn(doc, 'noiseRangeTolerances'), false)
    })
})

test('generate-portable-tables guards inherited schema fields, sparse enum/anyOf/CLI args, and unstringifiable $ref', () => {
    withPrototypePollution(Array.prototype, { 0: '--check' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseGeneratePortableTablesArgs(sparse), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        type: 'string',
        $ref: '#/$defs/forged',
        minimum: 1,
        additionalProperties: false,
    }, () => {
        assert.equal(describeSchemaNode({}), 'any value')
        assert.equal(describeSchemaNode({ type: 'integer' }), 'integer')
    })

    withPrototypePollution(Array.prototype, { 0: 'forged' }, () => {
        const sparseEnum = new Array(2)
        sparseEnum[1] = 'real'
        assert.throws(() => describeSchemaNode({ enum: sparseEnum }), TypeError)

        const sparseAnyOf = new Array(2)
        sparseAnyOf[1] = { type: 'number' }
        assert.throws(() => describeSchemaNode({ anyOf: sparseAnyOf }), TypeError)
    })

    assert.throws(() => describeSchemaNode({ $ref: Symbol('bad-ref') }), /Unknown schema \$ref/)
    assert.throws(() => describeSchemaNode({ $ref: Object.create(null) }), /Unknown schema \$ref/)
})

test('generate-portable-tables safely formats BigInt/circular/throwing enum and const literals, guards throwing toStringTag $ref, and validates array bounds', () => {
    const circular = {}
    circular.self = circular
    const throwingToJson = {
        toJSON() { throw new Error('boom') },
    }
    const throwingTag = Object.create(null)
    Object.defineProperty(throwingTag, Symbol.toStringTag, {
        get() { throw new Error('tag boom') },
    })

    const enumText = describeSchemaNode({ enum: [1n, circular, throwingToJson, undefined] })
    assert.match(enumText, /``1``/)
    assert.match(enumText, /``\[object Object\]``/)
    assert.match(enumText, /``undefined``/)

    assert.equal(describeSchemaNode({ const: 2n }), '``2``')
    assert.equal(describeSchemaNode({ const: circular }), '``[object Object]``')
    assert.equal(describeSchemaNode({ const: throwingToJson }), '``[object Object]``')

    assert.throws(() => describeSchemaNode({ $ref: throwingTag }), /Unknown schema \$ref: \[unprintable\]/)

    for (const badBound of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2', 2n, Symbol('n'), Object.create(null)]) {
        assert.throws(
            () => describeSchemaNode({ type: 'array', minItems: badBound }),
            { name: 'TypeError', message: /minItems/ },
        )
        assert.throws(
            () => describeSchemaNode({ type: 'array', maxItems: badBound }),
            { name: 'TypeError', message: /maxItems/ },
        )
    }
})

test('pin-baselines guards inherited baseline/pin/frame fields and sparse otherFields', () => {
    withPrototypePollution(Array.prototype, { 0: 'extra' }, () => {
        const sparseFields = new Array(1)
        assert.throws(() => pinCaseErrors({ effects: ['synth/noise'] }, 'synth/noise', sparseFields), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        baselines: { 'GPU-A': { webgl2: {}, webgpu: {} } },
        gpu: 'GPU-A',
        case: 'forged-case',
        readbackOrder: 'bogus',
        sha256: 'deadbeef',
    }, () => {
        assert.throws(() => baselineForGpu({}, 'GPU-A'), /No pin baseline/)
        assert.throws(() => withGpuBaseline({}, {}), /The GPU could not be identified/)
        const frame = compareFrame('webgl2', {}, {
            width: 1,
            height: 1,
            nonzeroRgbPixels: 1,
            uniqueColors: 1,
            data: new Uint8Array([255, 0, 0, 255]),
        })
        assert.equal(frame.pinnedOrder, 'top-down')
        assert.equal(frame.readOrder, 'top-down')
        assert.equal(frame.status, 'CHANGED')
    })
})

test('run-pin-checks guards sparse CLI args and inherited options properties', () => {
    withPrototypePollution(Array.prototype, { 0: '--bogus' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseRunPinChecksArgs(sparse), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        toolPath: '\0invalid',
        casesRoot: '\0invalid',
        baselinesRoot: '\0invalid',
    }, () => {
        assert.throws(() => runPinChecks({ casesRoot: '/nonexistent-nm-pin-cases-dir' }), /ENOENT/)
    })
    assert.throws(() => runPinChecks({ casesRoot: null }), TypeError)
    assert.throws(() => runPinChecks({ baselinesRoot: null }), TypeError)
    assert.throws(() => runPinChecks({ toolPath: null }), TypeError)
})
