// Check the delivered 2.x bundle against its own Portable source contract.
// NOISEMAKER_BUNDLES names the CI artifact after extraction.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { wrapperDrift } from '../../scripts/migrate-portable-effects.mjs'
import { catalogKeys } from './helpers/bundle-catalog-keys.mjs'
export { catalogKeys } from './helpers/bundle-catalog-keys.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const FIXTURES = path.join(ROOT, 'shaders/tests/fixtures/portable')
const BASELINE = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'catalog-baseline.json'), 'utf8'))
const EFFECTS = path.join(ROOT, 'shaders/effects')
const DIST = path.resolve(process.env.NOISEMAKER_BUNDLES ?? path.join(ROOT, 'dist'))

// The loads a bundle can make at run time.
const RUNTIME_LOADS = /\bfetch\s*\(|\bimport\s*\(|\bimportScripts\s*\(|\bnew\s+Worker\s*\(|\bXMLHttpRequest\b|\bfrom\s*["'][^"']+["']/g

/** Where a file of the release layout is in dist/. */
export function distPath(releasePath) {
    if (releasePath.startsWith('effects/')) return path.join('effects', releasePath.slice('effects/'.length))
    return path.join('shaders', releasePath)
}

/** The runtime loads a module's text makes, counted by kind. */
export function runtimeLoads(text) {
    const counts = {}
    for (const match of text.matchAll(RUNTIME_LOADS)) {
        const kind = match[0].replace(/\s+/g, '').replace(/["'].*$/, '')
        counts[kind] = (counts[kind] ?? 0) + 1
    }
    return counts
}

/**
 * The differences between a candidate effect bundle and the reference one,
 * as messages: export names, the default export's type, and runtime loads.
 */
export function moduleProblems(id, candidate, reference) {
    const problems = []
    const keys = module => Object.keys(module).sort()
    if (JSON.stringify(keys(candidate.module)) !== JSON.stringify(keys(reference.module))) {
        problems.push(`${id}: exports ${keys(candidate.module).join(', ')}, and the reference exports ${keys(reference.module).join(', ')}`)
    }
    if (typeof candidate.module.default !== typeof reference.module.default) {
        problems.push(`${id}: its default export is a ${typeof candidate.module.default}, and the reference's is a ${typeof reference.module.default}`)
    }
    const loads = runtimeLoads(candidate.text)
    const referenceLoads = runtimeLoads(reference.text)
    for (const [kind, count] of Object.entries(loads)) {
        if (count > (referenceLoads[kind] ?? 0)) problems.push(`${id}: ${count} runtime loads of the form ${kind}, and the reference makes ${referenceLoads[kind] ?? 0}`)
    }
    return problems
}

test('the comparison reports a changed export, default type, runtime load and string key', () => {
    const reference = { module: { default: {}, effectId: 'a/b', help: '' }, text: 'export{}' }
    assert.deepEqual(moduleProblems('a/b', { module: { ...reference.module }, text: reference.text }, reference), [])
    assert.match(moduleProblems('a/b', { module: { default: {}, effectId: 'a/b' }, text: '' }, reference)[0], /exports default, effectId/)
    assert.match(moduleProblems('a/b', { module: { default() {}, effectId: 'a/b', help: '' }, text: '' }, reference)[0], /default export is a function/)
    assert.match(moduleProblems('a/b', { module: reference.module, text: 'fetch("x.json")' }, reference)[0], /runtime loads of the form fetch\(/)
    assert.match(moduleProblems('a/b', { module: reference.module, text: 'import x from "./helper.js"' }, reference)[0], /form from/)
    assert.deepEqual(catalogKeys({ 'a/b.x': 1, 'c/d.y': 1 }, new Set(['a/b'])), ['a/b.x'])
    assert.deepEqual(distPath('effects/synth/noise.js'), path.join('effects', 'synth/noise.js'))
    assert.deepEqual(distPath('effects/manifest.json'), path.join('effects', 'manifest.json'))
    assert.deepEqual(distPath('noisemaker-shaders-core.esm.js'), path.join('shaders', 'noisemaker-shaders-core.esm.js'))
})

test('the delivered effects match the complete native catalog and include no extra modules', () => {
    const strings = fs.readdirSync(EFFECTS).filter(name => /^strings\.[\w-]+\.json$/.test(name))
    assert.ok(strings.length)
    const actual = fs.readdirSync(path.join(DIST, 'effects'), { recursive: true, withFileTypes: true })
        .filter(entry => !entry.isDirectory())
        .map(entry => {
            assert.ok(entry.isFile(), entry.name)
            return path.relative(DIST, path.join(entry.parentPath, entry.name))
        })
    const expected = ['manifest.json', ...strings, ...BASELINE.effectIds.map(id => id + '.js')]
    assert.deepEqual(actual.sort(), expected.map(file => distPath('effects/' + file)).sort())
    assert.equal(fs.existsSync(path.join(DIST, 'shaders/effects')), false, 'duplicate effect delivery')
    for (const file of ['noisemaker-shaders-core.esm.js', 'noisemaker-shaders-core.esm.min.js', 'noisemaker-shaders-core.min.js']) {
        assert.ok(fs.statSync(path.join(DIST, distPath(file))).size > 0, file)
    }
    for (const file of fs.readdirSync(path.join(ROOT, 'share/meshes')).filter(name => name.endsWith('.obj'))) {
        const relative = path.join('share/meshes', file)
        assert.deepEqual(fs.readFileSync(path.join(DIST, distPath(relative))), fs.readFileSync(path.join(ROOT, relative)), relative)
    }
    for (const file of strings) {
        assert.deepEqual(fs.readFileSync(path.join(DIST, 'effects', file)), fs.readFileSync(path.join(EFFECTS, file)), file)
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(EFFECTS, 'manifest.json'), 'utf8'))
    assert.deepEqual(Object.keys(manifest).sort(), BASELINE.effectIds)
    for (const entry of Object.values(manifest)) delete entry.includes
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DIST, 'effects/manifest.json'), 'utf8')), manifest)
})

test('each delivered module exposes the current effect and has no external runtime loads', async () => {
    const problems = []
    const kinds = new Map(BASELINE.exportKinds)
    for (const id of BASELINE.effectIds) {
        const [namespace, effectName] = id.split('/')
        const file = path.join(DIST, 'effects', id + '.js')
        const text = fs.readFileSync(file, 'utf8')
        assert.deepEqual(runtimeLoads(text), {}, id)
        const candidate = await import(pathToFileURL(file).href)
        const { default: definition } = await import(pathToFileURL(path.join(EFFECTS, id, 'definition.js')).href)
        assert.equal(typeof definition, kinds.get(id) === 'class' ? 'function' : 'object', id)
        problems.push(...moduleProblems(id, { module: candidate, text },
            { module: { default: definition, namespace, effectName, effectId: id, help: null }, text: '' }))
        assert.equal(candidate.effectId, id)
        assert.equal(candidate.namespace, namespace, id)
        assert.equal(candidate.effectName, effectName, id)
        const instantiate = value => typeof value === 'function' ? new value() : value
        const source = instantiate(definition)
        const delivered = instantiate(candidate.default)
        assert.equal(delivered.func, source.func, id)
        assert.deepEqual(delivered.passes, source.passes, id)
        assert.deepEqual(delivered.globals, source.globals, id)
    }
    assert.deepEqual(problems, [])
})

test('no generated definition.js drifts from its definition.json', () => {
    assert.deepEqual(wrapperDrift().map(entry => entry.effectId), [])
})
