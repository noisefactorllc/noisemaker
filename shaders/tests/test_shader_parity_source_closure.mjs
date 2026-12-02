#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import {
    affectedParityEffectIds, computeEffectSourceHash, computeParitySourceHash,
    PARITY_ATTESTATION_SCHEMA_VERSION,
} from '../../scripts/lib/shader-parity-attestation.mjs'

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-source-closure-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    function write(file, value) {
        const target = path.join(root, file)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    }
    const ids = ['filter/example', 'synth/other', 'render/render3d']
    for (const id of ids) {
        write(`shaders/effects/${id}/definition.json`, { format: 'noisemaker-portable-effect', version: 2, globals: { first: 1, second: 2 } })
        write(`shaders/effects/${id}/definition.js`, 'export default {}\n')
        write(`shaders/effects/${id}/glsl/main.glsl`, 'void main() {}\n')
        write(`shaders/effects/${id}/wgsl/main.wgsl`, '@fragment fn main() {}\n')
        write(`shaders/effects/${id}/parity-case.json`, { effects: [id] })
    }
    write('shaders/src/index.js', "export * from './portable/definition.js'\nimport './portable/providers/index.js'\n")
    write('shaders/src/portable/definition.js', "import { grammar } from './grammar.js'; export const definition = grammar\n")
    write('shaders/src/portable/grammar.js', 'export const grammar = 1\n')
    write('shaders/src/portable/providers/index.js', "export * from './example.js'\n")
    write('shaders/src/portable/providers/example.js', "export { adapter } from '../../../../adapters/example.js'\n")
    write('adapters/example.js', "export const adapter = new URL('./data.bin', import.meta.url)\n")
    write('adapters/data.bin', Buffer.from([0, 1, 255, 7]))
    write('shaders/scripts/generate-marcher-shaders.mjs', 'export const recipe = { steps: 8 }\n')
    write('shaders/tests/fixtures/portable/render-cases.json', {
        schemaVersion: 1, policy: { seed: 1 },
        cases: Object.fromEntries(ids.map(id => [id, { effects: [id], times: [0] }])),
    })
    return { root, write, ids, c: { effects: [ids[0]] } }
}

test('source hash migration rejects the previous attestation schema', () => {
    assert.equal(PARITY_ATTESTATION_SCHEMA_VERSION, 2)
})

test('canonical JSON ignores formatting but preserves ordered declarations', t => {
    const f = fixture(t)
    const file = 'shaders/effects/filter/example/definition.json'
    const before = computeEffectSourceHash(f.root, f.ids[0])
    const value = JSON.parse(fs.readFileSync(path.join(f.root, file), 'utf8'))
    f.write(file, JSON.stringify(value, null, 4) + '\n')
    assert.equal(computeEffectSourceHash(f.root, f.ids[0]), before)
    value.globals = { second: 2, first: 1 }
    f.write(file, value)
    assert.notEqual(computeEffectSourceHash(f.root, f.ids[0]), before, 'global and enum declaration order is observable metadata')
})

for (const [name, file, value] of [
    ['shared grammar', 'shaders/src/portable/grammar.js', 'export const grammar = 2\n'],
    ['provider', 'shaders/src/portable/providers/example.js', "export { adapter } from '../../../../adapters/example.js'; export const changed = true\n"],
    ['transitive adapter', 'adapters/example.js', "export const adapter = new URL('./data.bin', import.meta.url); export const changed = true\n"],
    ['transitive binary resource', 'adapters/data.bin', Buffer.from([0, 1, 254, 7])],
]) {
    test(`${name} changes invalidate hashes and select every importing case`, t => {
        const f = fixture(t)
        const before = computeParitySourceHash(f.root, f.c)
        f.write(file, value)
        assert.notEqual(computeParitySourceHash(f.root, f.c), before)
        assert.deepEqual(affectedParityEffectIds(f.root, [file]), [...f.ids].sort())
    })
}

test('effect binary resources participate without invalidating unrelated effect packages', t => {
    const f = fixture(t)
    const before = computeParitySourceHash(f.root, f.c)
    const other = computeParitySourceHash(f.root, { effects: [f.ids[1]] })
    const file = 'shaders/effects/filter/example/assets/input.bin'
    f.write(file, Buffer.from([255, 0, 1, 2]))
    assert.notEqual(computeParitySourceHash(f.root, f.c), before)
    assert.equal(computeParitySourceHash(f.root, { effects: [f.ids[1]] }), other)
    assert.deepEqual(affectedParityEffectIds(f.root, [file]), [f.ids[0]])
    const added = computeParitySourceHash(f.root, f.c)
    f.write(file, Buffer.from([255, 0, 1, 3]))
    assert.notEqual(computeParitySourceHash(f.root, f.c), added)
})

test('generator input changes stale its consumers before generated shaders are rewritten', t => {
    const f = fixture(t)
    const c = { effects: ['render/render3d'] }
    const before = computeParitySourceHash(f.root, c)
    const other = computeParitySourceHash(f.root, f.c)
    const file = 'shaders/scripts/generate-marcher-shaders.mjs'
    f.write(file, 'export const recipe = { steps: 9 }\n')
    assert.notEqual(computeParitySourceHash(f.root, c), before)
    assert.equal(computeParitySourceHash(f.root, f.c), other)
    assert.deepEqual(affectedParityEffectIds(f.root, [file]), ['render/render3d'])
})

test('render-case inputs and policy invalidate evidence without hashing unrelated case entries', t => {
    const f = fixture(t)
    const file = 'shaders/tests/fixtures/portable/render-cases.json'
    const cases = JSON.parse(fs.readFileSync(path.join(f.root, file), 'utf8'))
    const before = computeParitySourceHash(f.root, f.c)
    cases.cases[f.ids[1]].times = [0, 0.5]
    f.write(file, cases)
    assert.equal(computeParitySourceHash(f.root, f.c), before)
    cases.cases[f.ids[0]].times = [0, 0.5]
    f.write(file, cases)
    assert.notEqual(computeParitySourceHash(f.root, f.c), before)
    const changed = computeParitySourceHash(f.root, f.c)
    cases.policy.seed = 2
    f.write(file, cases)
    assert.notEqual(computeParitySourceHash(f.root, f.c), changed)
    assert.deepEqual(affectedParityEffectIds(f.root, [file]), [...f.ids].sort())
})

test('dependency traversal handles cycles, re-exports and literal dynamic imports', t => {
    const f = fixture(t)
    f.write('adapters/example.js', "export * from './cycle.js'; export const adapter = import('./dynamic.js')\n")
    f.write('adapters/cycle.js', "export * from './example.js'\n")
    f.write('adapters/dynamic.js', 'export const value = 1\n')
    const before = computeParitySourceHash(f.root, f.c)
    f.write('adapters/dynamic.js', 'export const value = 2\n')
    assert.notEqual(computeParitySourceHash(f.root, f.c), before)
    assert.deepEqual(affectedParityEffectIds(f.root, ['adapters/dynamic.js']), [...f.ids].sort())
})

test('a missing imported dependency cannot silently produce current evidence', t => {
    const f = fixture(t)
    fs.unlinkSync(path.join(f.root, 'adapters/example.js'))
    assert.throws(() => computeParitySourceHash(f.root, f.c), /dependency|ENOENT/)
})

test('lint comments cannot suppress dependency discovery or cause parser errors', t => {
    const f = fixture(t)
    f.write('adapters/example.js', "/* eslint-disable no-unused-vars, parity/dependencies */\nexport const adapter = new URL('./data.bin', import.meta.url)\n")
    const before = computeParitySourceHash(f.root, f.c)
    f.write('adapters/data.bin', Buffer.from([3, 2, 1]))
    assert.notEqual(computeParitySourceHash(f.root, f.c), before)
    assert.deepEqual(affectedParityEffectIds(f.root, ['adapters/data.bin']), [...f.ids].sort())
})

test('filesystem aliases do not change hashes or hide affected consumers', t => {
    const f = fixture(t)
    const alias = path.join(f.root, 'alias')
    fs.symlinkSync(f.root, alias, 'junction')
    assert.equal(computeEffectSourceHash(alias, f.ids[0]), computeEffectSourceHash(f.root, f.ids[0]))
    assert.equal(computeParitySourceHash(alias, f.c), computeParitySourceHash(f.root, f.c))
    assert.deepEqual(affectedParityEffectIds(alias, ['adapters/data.bin']), [...f.ids].sort())
})

test('the real runtime, provider and marcher module graphs resolve to stable source identities', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    for (const id of ['filter/fibers', 'synth/media', 'render/render3d']) {
        const c = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects', id, 'parity-case.json'), 'utf8'))
        const hash = computeParitySourceHash(root, c)
        assert.match(hash, /^[a-f0-9]{64}$/)
        assert.equal(computeParitySourceHash(root, c), hash)
    }
})

function trackFixture(root) {
    execFileSync('git', ['init', '-q', root])
    execFileSync('git', ['-C', root, 'add', '.'])
}

for (const filename of ['.DS_Store', 'glsl/.main.glsl.swp', 'assets/ignored.bin']) {
    test(`untracked ${filename} fails closed instead of contaminating a commit's evidence`, t => {
        const f = fixture(t)
        f.write('.gitignore', '*.bin\n')
        trackFixture(f.root)
        execFileSync('git', ['-C', f.root, 'add', '-f', 'adapters/data.bin'])
        const before = computeParitySourceHash(f.root, f.c)
        const file = `shaders/effects/filter/example/${filename}`
        f.write(file, Buffer.from([7, 8, 9]))
        assert.throws(() => computeParitySourceHash(f.root, f.c), /untracked source/)
        fs.unlinkSync(path.join(f.root, file))
        assert.equal(computeParitySourceHash(f.root, f.c), before)
    })
}

test('newly tracked resources invalidate evidence, including after the Git index cache was read', t => {
    const f = fixture(t)
    trackFixture(f.root)
    const before = computeParitySourceHash(f.root, f.c)
    const file = 'shaders/effects/filter/example/assets/input.bin'
    f.write(file, Buffer.from([7, 8, 9]))
    assert.throws(() => computeParitySourceHash(f.root, f.c), /untracked source/)
    execFileSync('git', ['-C', f.root, 'add', file])
    const added = computeParitySourceHash(f.root, f.c)
    assert.notEqual(added, before)
    f.write(file, Buffer.from([7, 8, 10]))
    assert.notEqual(computeParitySourceHash(f.root, f.c), added)
})

test('a transitive untracked adapter cannot contribute unrecorded source', t => {
    const f = fixture(t)
    trackFixture(f.root)
    f.write('adapters/untracked.js', 'export const adapter = 1\n')
    f.write('shaders/src/portable/providers/example.js', "export { adapter } from '../../../../adapters/untracked.js'\n")
    assert.throws(() => computeParitySourceHash(f.root, f.c), /untracked source/)
})
