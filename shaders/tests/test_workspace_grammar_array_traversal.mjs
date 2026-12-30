import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { packWorkspace, unpackWorkspace, upgradeWorkspace, compositionDigest } from '../src/portable/workspace.js'
import { inferEffectTilingRestrictions } from '../src/portable/tiling-spec.js'
import { DECLARATIVE_TOP_LEVEL_KEYS, DIM_SPEC_KEYS, RESERVED_KEYS } from '../src/portable/grammar.js'

function without(key, run) {
    const length = Array.prototype.length
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    const fail = () => { throw new Error('unexpected array access ' + String(key)) }
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...(old ? { value: fail } : { get: fail, set: fail })
        })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
        Array.prototype.length = length
    }
}

const workspace = () => upgradeWorkspace(JSON.parse(readFileSync(
    new URL('../portable/fixtures/two-effect-workspace.json', import.meta.url), 'utf8'
)), { engine: { noisemaker: '2.0.0' } })

test('workspace digest, file order and archive bytes survive inherited sort hooks', () => {
    const input = workspace()
    const digest = compositionDigest(input)
    const expected = packWorkspace(input)
    assert.equal(without('sort', () => compositionDigest(input)), digest)
    assert.deepEqual(without('sort', () => packWorkspace(input)), expected)
})

test('unpacking ZIP directory entries does not invoke the array iterator', () => {
    const input = workspace()
    const bytes = packWorkspace(input)
    assert.deepEqual(without(Symbol.iterator, () => unpackWorkspace(bytes)), input)
})

test('tiling diagnostics keep deterministic order without inherited sort', () => {
    const def = {
        textures: { z: { persistent: true }, a: { persistent: true } },
        passes: [{ inputs: { a: 'global_o0' }, outputs: { color: 'outputTex' } }]
    }
    const expected = inferEffectTilingRestrictions(def)
    assert.ok(expected.requiresNone)
    assert.deepEqual(without('sort', () => inferEffectTilingRestrictions(def)), expected)
})

// Initialize each import-free module in a fresh realm so no hooks leak into the test runner.
function initialize(moduleName, expression) {
    const source = readFileSync(new URL('../src/portable/' + moduleName + '.js', import.meta.url), 'utf8')
    return runInNewContext(`
        const forbidden = () => { throw new Error('unexpected inherited array operation') }
        Array.prototype[Symbol.iterator] = forbidden
        Array.prototype.filter = forbidden
        Array.prototype.includes = forbidden
        Object.defineProperty(Array.prototype, '0', { get: forbidden, set: forbidden })
        ${source.replace(/^export /gm, '')}
        JSON.stringify(${expression})
    `)
}

test('grammar key sets preserve order and exclusions during module initialization', () => {
    assert.equal(initialize('grammar', '[DIM_SPEC_KEYS, DECLARATIVE_TOP_LEVEL_KEYS, RESERVED_KEYS]'),
        JSON.stringify([DIM_SPEC_KEYS, DECLARATIVE_TOP_LEVEL_KEYS, RESERVED_KEYS]))
})

test('tiling sets initialize from own slots', () => {
    assert.equal(initialize('tiling-spec', "validateTilingDeclaration({ tiling: 'exact' })"), '[]')
})
