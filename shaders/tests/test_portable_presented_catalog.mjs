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
