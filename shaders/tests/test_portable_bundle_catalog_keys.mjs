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
