import assert from 'node:assert/strict'

/** The keys of a string catalog, for the compared effects. */
export function catalogKeys(catalog, compared) {
    return Object.keys(catalog).filter(key => compared.has(key.split('.')[0])).sort()
}

/** Compare delivered keys after the explicitly recorded key migrations. */
export function assertCatalogKeys(candidate, reference, { compared, migrations, explainedDifferences, label }) {
    const expected = new Set(catalogKeys(reference, compared))
    const actual = catalogKeys(candidate, compared)
    const actualSet = new Set(actual)
    const effects = new Set()
    assert.ok(Array.isArray(migrations), 'key migrations must be an explicit list')
    for (const migration of migrations) {
        const { effectId, commit, reason, removed, added } = migration
        const context = `${label}: ${effectId}`
        assert.ok(compared.has(effectId), `${context}: migration must name a compared effect`)
        assert.ok(!effects.has(effectId), `${context}: duplicate effect migration`)
        effects.add(effectId)
        assert.match(commit, /^[a-f0-9]{40}$/, `${context}: migration must name a full commit`)
        assert.ok(typeof reason === 'string' && reason.trim(), `${context}: migration needs a reason`)
        assert.ok(explainedDifferences.some(entry => entry.effectId === effectId && entry.change === 'changed' && entry.commit === commit),
            `${context}: migration commit must explain this effect's change in the catalog baseline`)
        assert.ok(Array.isArray(removed) && Array.isArray(added) && removed.length + added.length > 0,
            `${context}: migration needs explicit removed and added key lists`)
        const keys = [...removed, ...added]
        assert.equal(new Set(keys).size, keys.length, `${context}: duplicate or overlapping migration key`)
        for (const key of keys) {
            assert.ok(typeof key === 'string' && key.startsWith(`${effectId}.`) && key.length > effectId.length + 1,
                `${context}: migration key must belong to this effect`)
        }
        for (const key of removed) {
            assert.ok(expected.has(key), `${context}: stale removal ${key} is absent from the reference`)
            assert.ok(!actualSet.has(key), `${context}: removed key ${key} is still delivered`)
            expected.delete(key)
        }
        for (const key of added) {
            assert.ok(!expected.has(key), `${context}: stale addition ${key} already exists in the reference`)
            assert.ok(actualSet.has(key), `${context}: migrated key ${key} is missing`)
            expected.add(key)
        }
    }
    assert.deepEqual(actual, [...expected].sort(), label)
}
