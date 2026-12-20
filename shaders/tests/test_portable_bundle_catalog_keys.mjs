import test from 'node:test'
import assert from 'node:assert/strict'
import { assertCatalogKeys, assertManifestCompatibility } from './helpers/bundle-catalog-keys.mjs'

function fixture() {
    return {
        reference: { 'render/example.old': 'old', 'render/example.keep': 'keep', 'filter/other.keep': 'keep' },
        candidate: { 'render/example.new': 'new', 'render/example.keep': 'keep', 'filter/other.keep': 'keep' },
        options: {
            compared: new Set(['render/example', 'filter/other']),
            explainedDifferences: [{ effectId: 'render/example', change: 'changed', commit: 'a'.repeat(40), reason: 'Accepted control migration' }],
            migrations: [{ effectId: 'render/example', commit: 'a'.repeat(40), reason: 'Accepted control migration', removed: ['render/example.old'], added: ['render/example.new'] }],
            label: 'effects/strings.en.json'
        }
    }
}

test('an exact recorded key migration passes and leaves every other key compared', () => {
    const { candidate, reference, options } = fixture()
    assert.doesNotThrow(() => assertCatalogKeys(candidate, reference, options))
})

test('a missing migrated key fails', () => {
    const { candidate, reference, options } = fixture()
    delete candidate['render/example.new']
    assert.throws(() => assertCatalogKeys(candidate, reference, options))
})

for (const effect of ['render/example', 'filter/other']) {
    test(`an unexpected removal still fails in ${effect}`, () => {
        const { candidate, reference, options } = fixture()
        delete candidate[`${effect}.keep`]
        assert.throws(() => assertCatalogKeys(candidate, reference, options))
    })
    test(`an unexpected addition still fails in ${effect}`, () => {
        const { candidate, reference, options } = fixture()
        candidate[`${effect}.surprise`] = 'surprise'
        assert.throws(() => assertCatalogKeys(candidate, reference, options))
    })
}

test('an unchanged catalog passes without key migrations', () => {
    const { reference, options } = fixture()
    options.migrations = []
    assert.doesNotThrow(() => assertCatalogKeys(reference, reference, options))
})

test('a stale migration whose removal is absent from the reference fails', () => {
    const { candidate, options } = fixture()
    assert.throws(() => assertCatalogKeys(candidate, candidate, options))
})

test('a stale migration whose addition already exists in the reference fails', () => {
    const { candidate, reference, options } = fixture()
    reference['render/example.new'] = 'new'
    assert.throws(() => assertCatalogKeys(candidate, reference, options))
})

test('a retained removed key fails', () => {
    const { candidate, reference, options } = fixture()
    candidate['render/example.old'] = 'old'
    assert.throws(() => assertCatalogKeys(candidate, reference, options))
})

for (const mutation of ['unknown effect', 'wrong effect key', 'duplicate key', 'duplicate effect', 'unexplained commit', 'empty reason', 'overlapping key']) {
    test(`an invalid migration fails: ${mutation}`, () => {
        const { candidate, reference, options } = fixture()
        const migration = options.migrations[0]
        if (mutation === 'unknown effect') migration.effectId = 'render/unknown'
        if (mutation === 'wrong effect key') migration.added.push('filter/other.surprise')
        if (mutation === 'duplicate key') migration.removed.push(migration.removed[0])
        if (mutation === 'duplicate effect') options.migrations.push(structuredClone(migration))
        if (mutation === 'unexplained commit') migration.commit = 'b'.repeat(40)
        if (mutation === 'empty reason') migration.reason = ''
        if (mutation === 'overlapping key') migration.added.push(migration.removed[0])
        assert.throws(() => assertCatalogKeys(candidate, reference, options))
    })
}

function manifestFixture() {
    return {
        reference: {
            'points/example': {
                description: 'Example',
                glsl: { agent: 'combined' },
                starter: false,
                tags: ['sim'],
                wgsl: { agent: 1 }
            },
            'filter/other': {
                description: 'Other',
                glsl: { other: 'combined' },
                starter: false,
                tags: ['color'],
                wgsl: { other: 1 }
            }
        },
        candidate: {
            'points/example': {
                description: 'Example',
                glsl: { agent: 'combined', baseColor: 'combined' },
                starter: false,
                tags: ['sim'],
                wgsl: { agent: 1, baseColor: 1 }
            },
            'filter/other': {
                description: 'Other',
                glsl: { other: 'combined' },
                starter: false,
                tags: ['color'],
                wgsl: { other: 1 }
            }
        },
        options: {
            compared: new Set(['points/example', 'filter/other']),
            explainedDifferences: [{ effectId: 'points/example', change: 'changed', commit: 'a'.repeat(40), reason: 'Accepted pass addition' }],
            migrations: [{
                effectId: 'points/example',
                commit: 'a'.repeat(40),
                reason: 'Accepted pass addition',
                removed: {},
                added: { glsl: { baseColor: 'combined' }, wgsl: { baseColor: 1 } }
            }],
            label: 'effects/manifest.json'
        }
    }
}

test('an exact recorded manifest migration passes and leaves every other field compared', () => {
    const { candidate, reference, options } = manifestFixture()
    assert.doesNotThrow(() => assertManifestCompatibility(candidate, reference, options))
})

test('an unchanged manifest passes without manifest migrations', () => {
    const { reference, options } = manifestFixture()
    options.migrations = []
    assert.doesNotThrow(() => assertManifestCompatibility(reference, reference, options))
})

test('a missing migrated manifest pass fails', () => {
    const { candidate, reference, options } = manifestFixture()
    delete candidate['points/example'].wgsl.baseColor
    assert.throws(() => assertManifestCompatibility(candidate, reference, options))
})

for (const effect of ['points/example', 'filter/other']) {
    test(`an unrecorded manifest pass addition fails in ${effect}`, () => {
        const { candidate, reference, options } = manifestFixture()
        candidate[effect].glsl.extra = 'combined'
        assert.throws(() => assertManifestCompatibility(candidate, reference, options))
    })
    test(`an unrecorded manifest metadata change fails in ${effect}`, () => {
        const { candidate, reference, options } = manifestFixture()
        candidate[effect].hasTex = true
        assert.throws(() => assertManifestCompatibility(candidate, reference, options))
    })
}

test('a stale manifest migration whose addition already exists in the reference fails', () => {
    const { candidate, reference, options } = manifestFixture()
    reference['points/example'].glsl.baseColor = 'combined'
    assert.throws(() => assertManifestCompatibility(candidate, reference, options))
})

test('a stale manifest migration whose removal is absent from the reference fails', () => {
    const { candidate, reference, options } = manifestFixture()
    options.migrations[0].removed = { glsl: { missingPass: 'combined' } }
    assert.throws(() => assertManifestCompatibility(candidate, reference, options))
})

for (const mutation of ['unknown effect', 'duplicate effect', 'unexplained commit', 'empty reason', 'empty changes', 'overlapping key', 'unknown backend']) {
    test(`an invalid manifest migration fails: ${mutation}`, () => {
        const { candidate, reference, options } = manifestFixture()
        const migration = options.migrations[0]
        if (mutation === 'unknown effect') migration.effectId = 'points/unknown'
        if (mutation === 'duplicate effect') options.migrations.push(structuredClone(migration))
        if (mutation === 'unexplained commit') migration.commit = 'b'.repeat(40)
        if (mutation === 'empty reason') migration.reason = ''
        if (mutation === 'empty changes') { migration.added = {}; migration.removed = {} }
        if (mutation === 'overlapping key') migration.removed = { glsl: { baseColor: 'combined' } }
        if (mutation === 'unknown backend') migration.added.metal = { baseColor: 1 }
        assert.throws(() => assertManifestCompatibility(candidate, reference, options))
    })
}

function manifestFieldFixture() {
    const { candidate, reference, options } = manifestFixture()
    candidate['points/example'] = structuredClone(reference['points/example'])
    candidate['points/example'].starter = true
    options.migrations = [{
        effectId: 'points/example',
        commit: 'a'.repeat(40),
        reason: 'Accepted field migration',
        removed: {},
        added: {},
        fields: { starter: { from: false, to: true } }
    }]
    return { candidate, reference, options }
}

test('an exact recorded manifest field migration passes and leaves every other field compared', () => {
    const { candidate, reference, options } = manifestFieldFixture()
    assert.doesNotThrow(() => assertManifestCompatibility(candidate, reference, options))
    candidate['points/example'].hasTex = true
    assert.throws(() => assertManifestCompatibility(candidate, reference, options))
})

test('a manifest field migration rejects a from value that does not match the reference', () => {
    const { candidate, reference, options } = manifestFieldFixture()
    options.migrations[0].fields.starter.from = true
    assert.throws(() => assertManifestCompatibility(candidate, reference, options), /from and to must differ/)
    candidate['points/example'].starter = false
    candidate['points/example'].description = 'Updated'
    options.migrations[0].fields = { description: { from: 'Stale', to: 'Updated' } }
    assert.throws(() => assertManifestCompatibility(candidate, reference, options), /reference value differs/)
})

test('a manifest field migration rejects a to value that does not match the candidate', () => {
    const { candidate, reference, options } = manifestFieldFixture()
    candidate['points/example'].starter = false
    assert.throws(() => assertManifestCompatibility(candidate, reference, options), /candidate value differs/)
})

for (const mutation of ['non-object fields', 'backend key in fields', 'missing to', 'extra field key', 'absent in reference', 'absent in candidate', 'unexplained commit', 'missing removed', 'missing added']) {
    test(`an invalid manifest field migration fails: ${mutation}`, () => {
        const { candidate, reference, options } = manifestFieldFixture()
        const migration = options.migrations[0]
        if (mutation === 'non-object fields') migration.fields = []
        if (mutation === 'backend key in fields') migration.fields = { glsl: { from: {}, to: { extra: 'combined' } } }
        if (mutation === 'missing to') migration.fields = { starter: { from: false } }
        if (mutation === 'extra field key') migration.fields = { starter: { from: false, to: true, extra: 1 } }
        if (mutation === 'absent in reference') {
            migration.fields = { hasTex: { from: false, to: true } }
            candidate['points/example'].hasTex = true
        }
        if (mutation === 'absent in candidate') {
            delete candidate['points/example'].starter
        }
        if (mutation === 'unexplained commit') migration.commit = 'b'.repeat(40)
        if (mutation === 'missing removed') delete migration.removed
        if (mutation === 'missing added') delete migration.added
        assert.throws(() => assertManifestCompatibility(candidate, reference, options))
    })
}

test('bundle-catalog-keys formats Symbol/null-proto effectId safely and rejects sparse explainedDifferences and key lists', () => {
    const nullProto = Object.create(null)

    for (const badId of [Symbol('eff'), nullProto]) {
        const expectedPattern = typeof badId === 'symbol' ? /Symbol\(eff\): migration must name a compared effect/ : /\[unprintable\]: migration must name a compared effect/
        const cat = fixture()
        cat.options.migrations[0].effectId = badId
        assert.throws(() => assertCatalogKeys(cat.candidate, cat.reference, cat.options), {
            name: 'AssertionError',
            message: expectedPattern,
        })

        const man = manifestFieldFixture()
        man.options.migrations[0].effectId = badId
        assert.throws(() => assertManifestCompatibility(man.candidate, man.reference, man.options), {
            name: 'AssertionError',
            message: expectedPattern,
        })
    }

    const catSparseDiff = fixture()
    const sparseDiff = new Array(1)
    Object.setPrototypeOf(sparseDiff, Object.assign(Object.create(Array.prototype), { 0: catSparseDiff.options.explainedDifferences[0] }))
    catSparseDiff.options.explainedDifferences = sparseDiff
    assert.throws(() => assertCatalogKeys(catSparseDiff.candidate, catSparseDiff.reference, catSparseDiff.options), TypeError)

    const manSparseDiff = manifestFieldFixture()
    const sparseManDiff = new Array(1)
    Object.setPrototypeOf(sparseManDiff, Object.assign(Object.create(Array.prototype), { 0: manSparseDiff.options.explainedDifferences[0] }))
    manSparseDiff.options.explainedDifferences = sparseManDiff
    assert.throws(() => assertManifestCompatibility(manSparseDiff.candidate, manSparseDiff.reference, manSparseDiff.options), TypeError)

    const catSparseRemoved = fixture()
    const sparseRemoved = new Array(1)
    Object.setPrototypeOf(sparseRemoved, Object.assign(Object.create(Array.prototype), { 0: 'render/example.old' }))
    catSparseRemoved.options.migrations[0].removed = sparseRemoved
    assert.throws(() => assertCatalogKeys(catSparseRemoved.candidate, catSparseRemoved.reference, catSparseRemoved.options), TypeError)

    const catSparseAdded = fixture()
    const sparseAdded = new Array(1)
    Object.setPrototypeOf(sparseAdded, Object.assign(Object.create(Array.prototype), { 0: 'render/example.new' }))
    catSparseAdded.options.migrations[0].added = sparseAdded
    assert.throws(() => assertCatalogKeys(catSparseAdded.candidate, catSparseAdded.reference, catSparseAdded.options), TypeError)
})

test('assertManifestCompatibility rejects array manifest/backend entries and avoids prototype mutation on __proto__ keys', () => {
    const arrBackend = manifestFieldFixture()
    arrBackend.reference['points/example'].glsl = []
    assert.throws(
        () => assertManifestCompatibility(arrBackend.candidate, arrBackend.reference, arrBackend.options),
        /reference lacks glsl entries/,
    )

    const arrCandBackend = manifestFieldFixture()
    arrCandBackend.candidate['points/example'].glsl = []
    assert.throws(
        () => assertManifestCompatibility(arrCandBackend.candidate, arrCandBackend.reference, arrCandBackend.options),
        /candidate lacks glsl entries/,
    )

    const arrEntry = manifestFieldFixture()
    arrEntry.reference['points/example'] = []
    assert.throws(
        () => assertManifestCompatibility(arrEntry.candidate, arrEntry.reference, arrEntry.options),
        /reference lacks glsl entries/,
    )

    const protoKey = '__proto__'
    const protoAdded = manifestFieldFixture()
    protoAdded.options.migrations[0].added = { glsl: {} }
    Object.defineProperty(protoAdded.candidate['points/example'].glsl, protoKey, {
        value: { stage: 'frag' },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    Object.defineProperty(protoAdded.options.migrations[0].added.glsl, protoKey, {
        value: { stage: 'frag' },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    assert.doesNotThrow(() => assertManifestCompatibility(protoAdded.candidate, protoAdded.reference, protoAdded.options))

    const protoField = manifestFieldFixture()
    Object.defineProperty(protoField.reference['points/example'], protoKey, {
        value: { a: 1 },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    Object.defineProperty(protoField.candidate['points/example'], protoKey, {
        value: { a: 2 },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    Object.defineProperty(protoField.options.migrations[0].fields, protoKey, {
        value: { from: { a: 1 }, to: { a: 2 } },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    assert.doesNotThrow(() => assertManifestCompatibility(protoField.candidate, protoField.reference, protoField.options))
})
