import assert from 'node:assert/strict'

function assertPlainObject(value, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`${name} must be a plain object`)
    }
}

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

function assertDenseArray(arr, name) {
    for (let i = 0; i < arr.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
            throw new TypeError(`${name} must not contain sparse holes`)
        }
    }
}

/** The keys of a string catalog, for the compared effects. */
export function catalogKeys(catalog, compared) {
    assertPlainObject(catalog, 'catalog')
    if (!(compared instanceof Set)) {
        throw new TypeError('compared must be a Set')
    }
    return Object.keys(catalog).filter(key => compared.has(key.split('.')[0])).sort()
}

/** Compare delivered keys after the explicitly recorded key migrations. */
export function assertCatalogKeys(candidate, reference, options) {
    assertPlainObject(candidate, 'candidate')
    assertPlainObject(reference, 'reference')
    assertPlainObject(options, 'options')
    const compared = ownProp(options, 'compared')
    const migrations = ownProp(options, 'migrations')
    const explainedDifferences = ownProp(options, 'explainedDifferences')
    const label = ownProp(options, 'label')
    if (!(compared instanceof Set)) {
        throw new TypeError('compared must be a Set')
    }
    if (!Array.isArray(explainedDifferences)) {
        throw new TypeError('explainedDifferences must be an array')
    }
    assertDenseArray(explainedDifferences, 'explainedDifferences')
    if (typeof label !== 'string' || !label.trim()) {
        throw new TypeError('label must be a non-empty string')
    }
    const expected = new Set(catalogKeys(reference, compared))
    const actual = catalogKeys(candidate, compared)
    const actualSet = new Set(actual)
    const effects = new Set()
    assert.ok(Array.isArray(migrations), 'key migrations must be an explicit list')
    for (let i = 0; i < migrations.length; i++) {
        const migration = Object.prototype.hasOwnProperty.call(migrations, i) ? migrations[i] : undefined
        assertPlainObject(migration, 'migration')
        const effectId = ownProp(migration, 'effectId')
        const commit = ownProp(migration, 'commit')
        const reason = ownProp(migration, 'reason')
        const removed = ownProp(migration, 'removed')
        const added = ownProp(migration, 'added')
        const context = `${label}: ${formatVal(effectId)}`
        assert.ok(compared.has(effectId), `${context}: migration must name a compared effect`)
        assert.ok(!effects.has(effectId), `${context}: duplicate effect migration`)
        effects.add(effectId)
        assert.match(typeof commit === 'string' ? commit : '', /^[a-f0-9]{40}$/, `${context}: migration must name a full commit`)
        assert.ok(typeof reason === 'string' && reason.trim(), `${context}: migration needs a reason`)
        assert.ok(explainedDifferences.some(entry => ownProp(entry, 'effectId') === effectId && ownProp(entry, 'change') === 'changed' && ownProp(entry, 'commit') === commit),
            `${context}: migration commit must explain this effect's change in the catalog baseline`)
        assert.ok(Array.isArray(removed) && Array.isArray(added) && removed.length + added.length > 0,
            `${context}: migration needs explicit removed and added key lists`)
        assertDenseArray(removed, `${context}: removed`)
        assertDenseArray(added, `${context}: added`)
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

const MANIFEST_SHADER_BACKENDS = new Set(['glsl', 'wgsl'])

function sortObjectKeys(object) {
    return Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)))
}

function validateBackendMap(map, context, kind) {
    assert.ok(map && typeof map === 'object' && !Array.isArray(map), `${context}: ${kind} must be an object`)
    for (const [backend, entries] of Object.entries(map)) {
        assert.ok(MANIFEST_SHADER_BACKENDS.has(backend), `${context}: unsupported manifest ${kind} backend ${backend}`)
        assert.ok(entries && typeof entries === 'object' && !Array.isArray(entries),
            `${context}: ${kind}.${backend} must be an object`)
    }
}

function validateFieldsMap(fields, context) {
    assert.ok(fields && typeof fields === 'object' && !Array.isArray(fields), `${context}: fields must be an object`)
    for (const [field, spec] of Object.entries(fields)) {
        assert.ok(!MANIFEST_SHADER_BACKENDS.has(field), `${context}: shader backend ${field} belongs in removed/added, not fields`)
        assert.ok(spec && typeof spec === 'object' && !Array.isArray(spec), `${context}: fields.${field} must be an object`)
        const keys = Object.keys(spec)
        assert.ok(
            keys.length === 2 &&
            Object.prototype.hasOwnProperty.call(spec, 'from') &&
            Object.prototype.hasOwnProperty.call(spec, 'to'),
            `${context}: fields.${field} must declare only from and to`
        )
        assert.notDeepEqual(spec.from, spec.to, `${context}: fields.${field} from and to must differ`)
    }
}

/**
 * Compare delivered manifest entries after explicitly recorded commit-linked
 * shader-pass and field manifest migrations. Any unrecorded difference in any
 * field or effect fails the check.
 */
export function assertManifestCompatibility(candidate, reference, options) {
    assertPlainObject(candidate, 'candidate')
    assertPlainObject(reference, 'reference')
    assertPlainObject(options, 'options')
    const compared = ownProp(options, 'compared')
    const migrations = ownProp(options, 'migrations')
    const explainedDifferences = ownProp(options, 'explainedDifferences')
    const label = ownOrDefault(options, 'label', 'effects/manifest.json')
    if (!(compared instanceof Set)) {
        throw new TypeError('compared must be a Set')
    }
    if (!Array.isArray(explainedDifferences)) {
        throw new TypeError('explainedDifferences must be an array')
    }
    assertDenseArray(explainedDifferences, 'explainedDifferences')
    if (typeof label !== 'string' || !label.trim()) {
        throw new TypeError('label must be a non-empty string')
    }
    const pickCompared = manifest => Object.fromEntries(Object.entries(manifest).filter(([id]) => compared.has(id)))
    const expected = structuredClone(pickCompared(reference))
    const actual = pickCompared(candidate)
    const effects = new Set()
    assert.ok(Array.isArray(migrations), 'manifest migrations must be an explicit list')
    for (let i = 0; i < migrations.length; i++) {
        const migration = Object.prototype.hasOwnProperty.call(migrations, i) ? migrations[i] : undefined
        assertPlainObject(migration, 'migration')
        const effectId = ownProp(migration, 'effectId')
        const commit = ownProp(migration, 'commit')
        const reason = ownProp(migration, 'reason')
        const removed = ownProp(migration, 'removed')
        const added = ownProp(migration, 'added')
        const fields = ownOrDefault(migration, 'fields', {})
        const context = `${label}: ${formatVal(effectId)}`
        assert.ok(compared.has(effectId), `${context}: migration must name a compared effect`)
        assert.ok(!effects.has(effectId), `${context}: duplicate effect migration`)
        effects.add(effectId)
        assert.match(typeof commit === 'string' ? commit : '', /^[a-f0-9]{40}$/, `${context}: migration must name a full commit`)
        assert.ok(typeof reason === 'string' && reason.trim(), `${context}: migration needs a reason`)
        assert.ok(explainedDifferences.some(entry => ownProp(entry, 'effectId') === effectId && ownProp(entry, 'change') === 'changed' && ownProp(entry, 'commit') === commit),
            `${context}: migration commit must explain this effect's change in the catalog baseline`)
        validateBackendMap(removed, context, 'removed')
        validateBackendMap(added, context, 'added')
        validateFieldsMap(fields, context)
        let changeCount = 0
        for (const backend of MANIFEST_SHADER_BACKENDS) {
            const removedEntries = ownProp(removed, backend) ?? {}
            const addedEntries = ownProp(added, backend) ?? {}
            const removedKeys = Object.keys(removedEntries)
            const addedKeys = Object.keys(addedEntries)
            changeCount += removedKeys.length + addedKeys.length
            const overlap = removedKeys.filter(key => Object.prototype.hasOwnProperty.call(addedEntries, key))
            assert.deepEqual(overlap, [], `${context}: overlapping ${backend} migration keys`)
            const expectedBackend = ownProp(ownProp(expected, effectId), backend)
            const actualBackend = ownProp(ownProp(actual, effectId), backend)
            assert.ok(isRecord(expectedBackend), `${context}: reference lacks ${backend} entries`)
            assert.ok(isRecord(actualBackend), `${context}: candidate lacks ${backend} entries`)
            for (const [program, value] of Object.entries(removedEntries)) {
                assert.ok(Object.prototype.hasOwnProperty.call(expectedBackend, program),
                    `${context}: stale removal ${backend}.${program} is absent from the reference`)
                assert.deepEqual(expectedBackend[program], value,
                    `${context}: stale removal ${backend}.${program} value differs from the reference`)
                assert.ok(!Object.prototype.hasOwnProperty.call(actualBackend, program),
                    `${context}: removed entry ${backend}.${program} is still delivered`)
                delete expectedBackend[program]
            }
            for (const [program, value] of Object.entries(addedEntries)) {
                assert.ok(!Object.prototype.hasOwnProperty.call(expectedBackend, program),
                    `${context}: stale addition ${backend}.${program} already exists in the reference`)
                assert.ok(Object.prototype.hasOwnProperty.call(actualBackend, program),
                    `${context}: migrated entry ${backend}.${program} is missing`)
                assert.deepEqual(actualBackend[program], value,
                    `${context}: migrated entry ${backend}.${program} value differs from migration record`)
                Object.defineProperty(expectedBackend, program, {
                    value: structuredClone(value),
                    enumerable: true,
                    writable: true,
                    configurable: true,
                })
            }
            expected[effectId][backend] = sortObjectKeys(expectedBackend)
        }
        const fieldEntries = Object.entries(fields)
        if (fieldEntries.length > 0) {
            const expectedEntry = ownProp(expected, effectId)
            const actualEntry = ownProp(actual, effectId)
            assert.ok(isRecord(expectedEntry), `${context}: reference lacks manifest entry`)
            assert.ok(isRecord(actualEntry), `${context}: candidate lacks manifest entry`)
            for (const [field, { from, to }] of fieldEntries) {
                changeCount += 1
                assert.ok(Object.prototype.hasOwnProperty.call(expectedEntry, field),
                    `${context}: migrated field ${field} is absent from the reference`)
                assert.deepEqual(expectedEntry[field], from,
                    `${context}: migrated field ${field} reference value differs from migration record`)
                assert.ok(Object.prototype.hasOwnProperty.call(actualEntry, field),
                    `${context}: migrated field ${field} is absent from the candidate`)
                assert.deepEqual(actualEntry[field], to,
                    `${context}: migrated field ${field} candidate value differs from migration record`)
                Object.defineProperty(expectedEntry, field, {
                    value: structuredClone(to),
                    enumerable: true,
                    writable: true,
                    configurable: true,
                })
            }
        }
        assert.ok(changeCount > 0, `${context}: migration needs at least one removed, added, or field change`)
    }
    assert.deepEqual(actual, expected, label)
}
