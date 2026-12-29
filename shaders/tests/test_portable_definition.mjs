// Relocated from Portable (https://github.com/noisefactorllc/portable,
// test-definition.mjs at 6f211e44a0f2eb4baff1b9ae68893fa3b3554085), MIT License,
// Copyright (c) 2026 Noise Factor. Portable's file was both its validator and
// its test. The validator is now scripts/validate-portable.mjs, which applies
// the engine's own checks. This test runs it as Portable's suite ran
// test-definition.mjs: on the starter effect by default and by path, and on
// every package it shipped, each of which must pass and say so.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizePortableDefinition, toPortablePackage } from '../src/portable/definition.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const VALIDATOR = path.join(ROOT, 'scripts/validate-portable.mjs')
const EXAMPLES = path.join(ROOT, 'shaders/portable/examples')

function validate(args) {
    const run = spawnSync(process.execPath, [VALIDATOR, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 })
    return { status: run.status, output: `${run.stdout}${run.stderr}`, stderr: run.stderr }
}

test('the starter effect passes every check, by default and by path', () => {
    for (const args of [[], [path.join(EXAMPLES, 'gradient-sweep')]]) {
        const run = validate(args)
        assert.equal(run.status, 0, run.output)
        assert.match(run.output, /^All definition checks passed$/m, run.output)
    }
})

test('each package that Portable shipped passes every check', () => {
    for (const example of ['gradient-sweep', 'portable-block-3d', 'volume-color-3d']) {
        const run = validate([path.join(EXAMPLES, example)])
        assert.equal(run.status, 0, `${example}: ${run.output}`)
        assert.match(run.output, /^All definition checks passed$/m, `${example}: ${run.output}`)
    }
})

test('a package without a readable definition.json fails', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'portable-definition-'))
    try {
        mkdirSync(path.join(dir, 'glsl'))
        writeFileSync(path.join(dir, 'glsl', 'main.glsl'), 'void main() {}')
        const missing = validate([dir])
        assert.equal(missing.status, 1, missing.output)
        assert.match(missing.stderr, /FAIL: .*definition\.json/, missing.output)
        writeFileSync(path.join(dir, 'definition.json'), '{')
        const unreadable = validate([dir])
        assert.equal(unreadable.status, 1, unreadable.output)
        assert.match(unreadable.stderr, /FAIL: definition\.json is not JSON/, unreadable.output)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('normalization reports revoked package and legacy passes proxies as invalid data', () => {
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    for (const [pkg, path] of [[proxy, ''], [{ passes: proxy }, 'passes']]) {
        const result = normalizePortableDefinition(pkg)
        assert.equal(result.definition, null)
        assert.deepEqual(result.diagnostics.map(d => [d.code, d.path]), [['invalid-value', path]])
    }
})

test('unsupported version diagnostics never run package getters or serialization hooks', () => {
    let reads = 0
    for (const version of [{ get value() { reads++; return 2 } }, { toJSON() { reads++; return 2 } }]) {
        const result = normalizePortableDefinition({ format: 'noisemaker-portable-effect', version })
        assert.equal(result.definition, null)
        assert.equal(result.diagnostics[0].code, 'unsupported-version')
        assert.equal(reads, 0)
    }
})

test('normalizePortableDefinition and toPortablePackage handle BigInt, cyclic, Symbol, and null-prototype Proxy errors safely (GAP-338)', () => {
    const cyclic = {}
    cyclic.self = cyclic

    const toxicError = Object.create(null)
    Object.defineProperty(toxicError, 'message', {
        get() { throw new Error('message getter boom') }
    })
    Object.defineProperty(toxicError, Symbol.toStringTag, {
        get() { throw new Error('tag getter boom') }
    })

    // 1. BigInt, cyclic, Symbol, and toxic version values return structured diagnostics without throwing
    for (const badVersion of [2n, cyclic, Symbol('v2'), toxicError]) {
        const res = normalizePortableDefinition({
            format: 'noisemaker-portable-effect',
            version: badVersion,
        })
        assert.equal(res.profile, null)
        assert.equal(res.definition, null)
        assert.ok(res.diagnostics.some(d => d.code === 'unsupported-version' && d.path === 'version'))
    }

    // 2. Proxy traps throwing null-prototype, Symbol, or toxic errors return structured diagnostics across all catch paths
    for (const thrown of [Object.create(null), Symbol('proxy-boom'), toxicError]) {
        const formatProxy = new Proxy({}, {
            getOwnPropertyDescriptor() { throw thrown },
        })
        const formatRes = normalizePortableDefinition(formatProxy)
        assert.equal(formatRes.definition, null)
        assert.ok(formatRes.diagnostics.some(d => d.code === 'invalid-value' && d.path === 'format'))

        const passesProxy = new Proxy({}, {
            getOwnPropertyDescriptor(target, prop) {
                if (prop === 'passes') throw thrown
                return undefined
            },
        })
        const passesRes = normalizePortableDefinition(passesProxy)
        assert.equal(passesRes.definition, null)
        assert.ok(passesRes.diagnostics.some(d => d.code === 'invalid-value' && d.path === 'passes'))

        const versionProxy = new Proxy({ format: 'noisemaker-portable-effect' }, {
            getOwnPropertyDescriptor(target, prop) {
                if (prop === 'version') throw thrown
                return Reflect.getOwnPropertyDescriptor(target, prop)
            },
        })
        const versionRes = normalizePortableDefinition(versionProxy)
        assert.equal(versionRes.definition, null)
        assert.ok(versionRes.diagnostics.some(d => d.code === 'invalid-value' && d.path === 'version'))

        const shadersProxy = new Proxy({ format: 'noisemaker-portable-effect', version: 2, name: 'x', passes: { main: { program: 'p' } } }, {
            getOwnPropertyDescriptor(target, prop) {
                if (prop === 'shaders') throw thrown
                return Reflect.getOwnPropertyDescriptor(target, prop)
            },
        })
        const shadersRes = normalizePortableDefinition(shadersProxy)
        assert.equal(shadersRes.definition, null)
        assert.ok(shadersRes.diagnostics.some(d => d.code === 'invalid-value' && d.path === 'shaders'))

        const keysProxy = new Proxy({ format: 'noisemaker-portable-effect', version: 2 }, {
            ownKeys() { throw thrown },
        })
        const keysRes = normalizePortableDefinition(keysProxy)
        assert.equal(keysRes.definition, null)
        assert.ok(keysRes.diagnostics.some(d => d.code === 'invalid-value'))
    }

    // 3. toPortablePackage throws RangeError (never raw JSON.stringify TypeError) on BigInt, cyclic, Symbol, or toxic pass names
    for (const badName of [1n, cyclic, Symbol('pass'), toxicError]) {
        assert.throws(
            () => toPortablePackage({ passes: [{ name: badName, program: 'p' }] }),
            (err) => err instanceof RangeError && /DSL identifier name/.test(err.message),
            `toPortablePackage must throw RangeError for ${typeof badName}`
        )
    }
})

test('normalizePortableDefinition rejects unsafe integer capability versions', () => {
    const res = normalizePortableDefinition({
        format: 'noisemaker-portable-effect',
        version: 2,
        func: 'unsafeCapVersion',
        namespace: 'user',
        passes: { main: { program: 'main', outputs: { fragColor: 'outputTex' } } },
        capabilities: [{ id: 'nf/test', version: Number.MAX_SAFE_INTEGER + 1 }],
    })
    assert.equal(res.profile, 'v2')
    assert.equal(res.definition, null)
    assert.ok(res.diagnostics.some(d => d.code === 'invalid-value' && d.path === 'capabilities.0.version'))
})

test('GAP-793: normalizePortableDefinition requires own loadedShaders option property', () => {
    const pkg = {
        format: 'noisemaker-portable-effect',
        version: 2,
        func: 'ownLoadedShaders',
        namespace: 'user',
        passes: { main: { program: 'main', outputs: { fragColor: 'outputTex' } } },
        shaders: { main: { glsl: 'void main() {}' } },
    }
    const inherited = normalizePortableDefinition(pkg, Object.create({ loadedShaders: true }))
    assert.ok(inherited.diagnostics.some(d => d.path === 'shaders'))
    const ownUndef = normalizePortableDefinition(pkg, { loadedShaders: undefined })
    assert.ok(ownUndef.diagnostics.some(d => d.path === 'shaders'))
    const ownTrue = normalizePortableDefinition(pkg, { loadedShaders: true })
    assert.equal(ownTrue.diagnostics.some(d => d.path === 'shaders'), false)
})
