import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreementFingerprint } from '../../scripts/lib/agreement-source.mjs'
import { createStaticServer, safeJoin } from '../../shaders/scripts/serve.js'
import * as framingCorpusMod from '../../shaders/scripts/framing-corpus.mjs'

const {
    applySubstitutedParamAliases,
    checkFixture,
    effectInterfacesMatch,
    isCameraOrRendererEffect,
    parseCliArgs,
    proofProblems,
    resolveAwaitingSubstitutions,
    stripDerivedCaseFields,
    w25SubstitutionCandidates,
} = framingCorpusMod

test('agreement-source.mjs explicitly rejects NUL bytes in root path', async () => {
    await assert.rejects(() => agreementFingerprint('/tmp/repo\0bad'), /without NUL bytes/i)

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agreement-src-dir-guards-'))
    const fileRoot = path.join(tmpRoot, 'not-a-dir')
    const missingRoot = path.join(tmpRoot, 'missing-root')
    try {
        fs.writeFileSync(fileRoot, 'not a dir\n')
        await assert.rejects(() => agreementFingerprint(fileRoot), /requires an existing root directory/)
        await assert.rejects(() => agreementFingerprint(missingRoot), /requires an existing root directory/)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('serve.js rejects NUL bytes in base and createStaticServer rootDir', () => {
    assert.equal(safeJoin('/tmp/root\0bad', 'index.html'), null)
    assert.throws(() => createStaticServer('/tmp/root\0bad'), /without NUL bytes/i)
})

test('framing-corpus.mjs rejects NUL-byte CLI paths and non-plain-object entry/options', () => {
    assert.throws(
        () => parseCliArgs(['cases', '--ports', '/tmp/ports\0bad', '--noisedeck', '/tmp/nd']),
        /without NUL bytes|NUL/i,
    )
    assert.throws(
        () => parseCliArgs(['verify', '--ports', '/tmp/ports', '--noisedeck', '/tmp/nd\0bad']),
        /without NUL bytes|NUL/i,
    )
    assert.throws(() => stripDerivedCaseFields(null), /plain object|entry object/i)
    assert.throws(() => stripDerivedCaseFields([]), /plain object|entry object/i)
    assert.throws(() => resolveAwaitingSubstitutions(null), /plain object|options object/i)
    assert.throws(() => resolveAwaitingSubstitutions([]), /plain object|options object/i)
})

test('framing-corpus.mjs guards formatValue, cyclic/sparse interface normalization, own callContext/func, and non-iterable/sparse collections', () => {
    const nullProto = Object.create(null)
    const throwingTag = Object.create(null)
    Object.defineProperty(throwingTag, Symbol.toStringTag, {
        get() {
            throw new Error('tag boom')
        },
    })

    // 1. formatValue handles null-proto and throwing Symbol.toStringTag without throwing
    const probs = proofProblems([], new Map([[nullProto, 1], [throwingTag, 2]]))
    assert.equal(probs.length, 2)
    assert.ok(probs.some((p) => p.includes('[object Object]')), probs.join('\n'))
    assert.ok(probs.some((p) => p.includes('[object]')), probs.join('\n'))

    // 2. isCameraOrRendererEffect handles non-iterable and sparse cameraEffects safely
    assert.equal(isCameraOrRendererEffect('filter/blur', 42), false)
    assert.equal(isCameraOrRendererEffect('filter/blur', {}), false)
    Object.defineProperty(Array.prototype, 0, { value: 'filter/blur', configurable: true, writable: true })
    try {
        const sparseCam = new Array(1)
        assert.equal(isCameraOrRendererEffect('filter/blur', sparseCam), false)

        // 3. w25SubstitutionCandidates and resolveAwaitingSubstitutions ignore sparse array holes and non-iterables
        const sparseArr = new Array(1)
        const cands = w25SubstitutionCandidates({ awaiting: sparseArr, waves: { w1: sparseArr } })
        assert.equal(cands.has('filter/blur'), false)
        assert.deepEqual(
            resolveAwaitingSubstitutions({
                caseEffects: sparseArr,
                awaiting: ['filter/blur'],
                interfacesMatch: () => true,
            }),
            [],
        )
        assert.deepEqual(
            resolveAwaitingSubstitutions({
                caseEffects: 42,
                awaiting: 42,
                interfacesMatch: () => true,
            }),
            [],
        )
    } finally {
        delete Array.prototype[0]
    }

    // 4. applySubstitutedParamAliases handles non-iterable and sparse substitutedSpecs safely
    const dsl = 'search filter\nblur(radius: 4).write(o0)\nrender(o0)\n'
    assert.equal(applySubstitutedParamAliases(dsl, 42), dsl)
    assert.equal(applySubstitutedParamAliases(dsl, {}), dsl)
    Object.defineProperty(Array.prototype, 0, {
        value: { effectId: 'filter/blur', aliases: { radius: 'r' } },
        configurable: true,
        writable: true,
    })
    try {
        assert.equal(applySubstitutedParamAliases(dsl, new Array(1)), dsl)
    } finally {
        delete Array.prototype[0]
    }

    // 5. effectInterfacesMatch handles cyclic textures, cyclic ASTs, and inherited func/effectId/dsl/ast
    const cyc1 = {}
    cyc1.self = cyc1
    const cyc2 = {}
    cyc2.self = cyc2
    assert.equal(
        effectInterfacesMatch(
            { func: 'demo', globals: {}, textures: { t: cyc1 }, passes: [] },
            { func: 'demo', globals: {}, textures: { t: cyc2 }, passes: [] },
        ),
        true,
    )

    const cycAst = { type: 'Program', plans: [] }
    cycAst.plans.push(cycAst)
    assert.equal(
        effectInterfacesMatch(
            { func: 'demo', globals: { a: { type: 'float', default: 1 } }, passes: [] },
            { func: 'demo', globals: { a: { type: 'float', default: 1 }, b: { type: 'float', default: 2 } }, passes: [] },
            'demo',
            { ast: cycAst },
        ),
        true,
    )

    const protoProps = { func: 'pollutedFunc', dsl: 'search filter\nblur().write(o0)\nrender(o0)\n', effectId: 'filter/bloom' }
    for (const [k, v] of Object.entries(protoProps)) {
        Object.defineProperty(Object.prototype, k, { value: v, configurable: true, writable: true })
    }
    try {
        // Inherited callContext.dsl must not satisfy superset callContext requirement
        assert.equal(
            effectInterfacesMatch(
                { func: 'blur', globals: { a: { type: 'float', default: 1 } }, passes: [] },
                { func: 'blur', globals: { a: { type: 'float', default: 1 }, extra: { type: 'float', default: 2 } }, passes: [] },
                'blur',
                {},
            ),
            false,
        )
    } finally {
        for (const k of Object.keys(protoProps)) delete Object.prototype[k]
    }
})

test('framing-corpus.mjs guards non-Set interfacesMatch, non-string readCase results, and non-string isDirectEntry argv1', () => {
    for (const badMatcher of [{}, [], { has: 123 }, 42]) {
        assert.deepEqual(
            resolveAwaitingSubstitutions({
                caseEffects: ['filter/blur'],
                awaiting: ['filter/blur'],
                interfacesMatch: badMatcher,
            }),
            [],
        )
    }

    const probs = checkFixture(
        {
            inventory: { ids: { 'src/a': '0'.repeat(64) } },
            cases: [{
                file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                sha256: '0'.repeat(64),
                renderers: ['pointsRender'],
                ids: [{ id: 'src/a' }],
            }],
        },
        () => undefined,
        () => ['a.dsl'],
    )
    assert.ok(probs.some((p) => p.includes('a.dsl is missing')), probs.join('\n'))

    assert.equal(typeof framingCorpusMod.isDirectEntry, 'function')
    const scriptPath = fileURLToPath(new URL('../../shaders/scripts/framing-corpus.mjs', import.meta.url))
    assert.equal(framingCorpusMod.isDirectEntry(scriptPath), true)
    assert.equal(framingCorpusMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(framingCorpusMod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(framingCorpusMod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(framingCorpusMod.isDirectEntry(''), false)
    assert.equal(framingCorpusMod.isDirectEntry(null), false)
    assert.equal(framingCorpusMod.isDirectEntry(123), false)
    assert.equal(framingCorpusMod.isDirectEntry({}), false)
})
