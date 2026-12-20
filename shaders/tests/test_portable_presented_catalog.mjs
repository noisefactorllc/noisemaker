import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'presented-catalog-'))
    const ids = ['filter/example', 'synth/example']
    const write = (name, value) => {
        const file = path.join(root, name)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, JSON.stringify(value))
    }
    write('shaders/tests/fixtures/portable/catalog-baseline.json', { effectIds: ids })
    write('shaders/tests/fixtures/portable/waves.json', { through: 'E' })
    write('shaders/tests/fixtures/portable/render-cases.json', { cases: Object.fromEntries(ids.map(id => [id, {
        effects: [id], dsl: 'example().write(o0)', resolution: [2, 2],
    }])) })
    write('shaders/effects/manifest.json', Object.fromEntries(ids.map(id => [id, {}])))
    for (const id of ids) for (const name of ['definition.json', 'definition.js']) write(`shaders/effects/${id}/${name}`, {})
    return { root, ids, write }
}

test('full-catalog preflight preserves the exact baseline identity set', async () => {
    const { preparePresentedCatalog } = await import('./portable-presented-catalog.mjs')
    const { root, ids } = fixture()
    try { assert.deepEqual(preparePresentedCatalog(root).ids, ids) }
    finally { fs.rmSync(root, { recursive: true, force: true }) }
})

for (const [name, mutate, pattern] of [
    ['an unfinished migration', ({ write }) => write('shaders/tests/fixtures/portable/waves.json', { through: 'D' }), /Wave E/],
    ['missing native JSON', ({ root }) => fs.unlinkSync(path.join(root, 'shaders/effects/filter/example/definition.json')), /native.*ID set/],
    ['an extra native identity', ({ write }) => write('shaders/effects/filter/substitute/definition.json', {}), /native.*ID set/],
    ['a missing compatibility module', ({ root }) => fs.unlinkSync(path.join(root, 'shaders/effects/filter/example/definition.js')), /module.*ID set/],
    ['a substituted manifest identity', ({ write }) => write('shaders/effects/manifest.json', { 'filter/substitute': {}, 'synth/example': {} }), /manifest.*ID set/],
    ['a missing render case', ({ write }) => write('shaders/tests/fixtures/portable/render-cases.json', { cases: {} }), /case.*ID set/],
    ['a case without its target', ({ write, ids }) => write('shaders/tests/fixtures/portable/render-cases.json', { cases: Object.fromEntries(ids.map(id => [id, { effects: [], dsl: 'example()', resolution: [2, 2] }])) }), /target/],
]) {
    test(`full-catalog preflight refuses ${name}`, async () => {
        const { preparePresentedCatalog } = await import('./portable-presented-catalog.mjs')
        const f = fixture()
        try { mutate(f); assert.throws(() => preparePresentedCatalog(f.root), pattern) }
        finally { fs.rmSync(f.root, { recursive: true, force: true }) }
    })
}

test('portable-presented-catalog guards assertPresentedSource env, non-regular definition paths, and resolution overflow', async () => {
    const { assertPresentedSource, preparePresentedCatalog } = await import('./portable-presented-catalog.mjs')

    assert.throws(() => assertPresentedSource('abc', null), TypeError)
    assert.throws(() => assertPresentedSource('abc', []), TypeError)
    assert.doesNotThrow(() => assertPresentedSource('actual', Object.create({ NOISEMAKER_SOURCE_SHA: 'expected', GITHUB_SHA: 'expected' })))
    assert.throws(() => assertPresentedSource('actual', { NOISEMAKER_SOURCE_SHA: 'expected' }), /same CI source/)

    for (const [defName, pattern] of [
        ['definition.json', /native.*ID set/],
        ['definition.js', /module.*ID set/],
    ]) {
        const f = fixture()
        try {
            const target = path.join(f.root, 'shaders/effects/filter/example', defName)
            fs.unlinkSync(target)
            fs.mkdirSync(target)
            assert.throws(() => preparePresentedCatalog(f.root), pattern)
        } finally { fs.rmSync(f.root, { recursive: true, force: true }) }
    }

    for (const badRes of [[1e20, 2], [2 ** 30, 2 ** 30]]) {
        const f = fixture()
        try {
            f.write('shaders/tests/fixtures/portable/render-cases.json', {
                cases: Object.fromEntries(f.ids.map(id => [id, { effects: [id], dsl: 'example().write(o0)', resolution: badRes }])),
            })
            assert.throws(() => preparePresentedCatalog(f.root), /invalid resolution/)
        } finally { fs.rmSync(f.root, { recursive: true, force: true }) }
    }
})

test('portable-presented-catalog guards source/env SHA values, manifest entry objects, and NUL-byte DSL', async () => {
    const { assertPresentedSource, preparePresentedCatalog } = await import('./portable-presented-catalog.mjs')

    for (const badSource of [null, 123, '', '   ', 'abc\0def']) {
        assert.throws(
            () => assertPresentedSource(badSource, {}),
            { name: 'TypeError', message: /source string without NUL bytes/ },
        )
    }

    for (const key of ['NOISEMAKER_SOURCE_SHA', 'GITHUB_SHA']) {
        for (const badEnvVal of [123, '   ', 'abc\0def', Symbol('sha')]) {
            assert.throws(
                () => assertPresentedSource('actual', { [key]: badEnvVal }),
                { name: 'TypeError', message: new RegExp(`${key} must be a non-empty string without NUL bytes`) },
            )
        }
    }
    assert.doesNotThrow(() => assertPresentedSource('expected', { NOISEMAKER_SOURCE_SHA: '', GITHUB_SHA: 'expected' }))

    for (const badEntry of [null, [], 'invalid']) {
        const f = fixture()
        try {
            f.write('shaders/effects/manifest.json', { 'filter/example': badEntry, 'synth/example': {} })
            assert.throws(() => preparePresentedCatalog(f.root), /manifest entry must be an object/)
        } finally { fs.rmSync(f.root, { recursive: true, force: true }) }
    }

    const f = fixture()
    try {
        f.write('shaders/tests/fixtures/portable/render-cases.json', {
            cases: Object.fromEntries(f.ids.map(id => [id, { effects: [id], dsl: 'example()\0.write(o0)', resolution: [2, 2] }])),
        })
        assert.throws(() => preparePresentedCatalog(f.root), /DSL must not contain NUL bytes/)
    } finally { fs.rmSync(f.root, { recursive: true, force: true }) }
})
