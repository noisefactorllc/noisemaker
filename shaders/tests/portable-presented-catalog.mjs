import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// A dispatch can test a commit behind the branch head recorded in GITHUB_SHA.
export function assertPresentedSource(source, env = process.env) {
    const expected = env.NOISEMAKER_SOURCE_SHA || env.GITHUB_SHA
    if (expected) assert.equal(source, expected, 'The artifact and checkout must belong to the same CI source')
}

/** Fail before starting a browser if any loading mode would omit an identity. */
export function preparePresentedCatalog(root) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
        throw new TypeError('preparePresentedCatalog requires a non-empty root directory path without NUL bytes')
    }
    const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
    const fixture = 'shaders/tests/fixtures/portable'
    assert.equal(read(`${fixture}/waves.json`).through, 'E', 'Full-catalog qualification requires the Wave E boundary')
    const ids = read(`${fixture}/catalog-baseline.json`).effectIds
    assert.ok(Array.isArray(ids) && ids.length > 0, 'The baseline ID set is empty')
    assert.equal(new Set(ids).size, ids.length, 'The baseline repeats an ID')
    for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/, 'Invalid baseline ID')
    const expected = [...ids].sort()
    const effectsRoot = path.join(root, 'shaders/effects')
    const physical = name => fs.readdirSync(effectsRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(namespace =>
        fs.readdirSync(path.join(effectsRoot, namespace.name), { withFileTypes: true })
            .filter(entry => entry.isDirectory() && fs.existsSync(path.join(effectsRoot, namespace.name, entry.name, name)))
            .map(entry => `${namespace.name}/${entry.name}`)).sort()
    assert.deepEqual(physical('definition.json'), expected, 'native catalog ID set differs from the baseline')
    assert.deepEqual(physical('definition.js'), expected, 'module catalog ID set differs from the baseline')
    assert.deepEqual(Object.keys(read('shaders/effects/manifest.json')).sort(), expected, 'manifest ID set differs from the baseline')
    const cases = read(`${fixture}/render-cases.json`).cases
    assert.deepEqual(Object.keys(cases).sort(), expected, 'render case ID set differs from the baseline')
    for (const id of ids) {
        const c = cases[id]
        assert.ok(c.effects?.includes(id), `${id}: render case omits its target`)
        assert.ok(c.effects.every(dependency => ids.includes(dependency)), `${id}: unknown case dependency`)
        assert.ok(typeof c.dsl === 'string' && c.dsl.trim(), `${id}: missing DSL`)
        assert.ok(Array.isArray(c.resolution) && c.resolution.length === 2 && c.resolution.every(n => Number.isInteger(n) && n > 0), `${id}: invalid resolution`)
    }
    return { ids: [...ids], cases }
}
