import test from 'node:test'
import assert from 'node:assert/strict'
import { assertCatalogKeys } from './helpers/bundle-catalog-keys.mjs'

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
