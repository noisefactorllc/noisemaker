import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
    checkCatalogParticles,
    checkDownstreamParticleStateSize,
    checkPointsEmitDefinition,
    parseParticleArgs,
} from '../../scripts/check-w25-particles.mjs'
import {
    checkCatalogTilingDeclarations,
    checkCatalogTilingRender,
    parseTilingArgs,
} from '../../scripts/check-w25-tiling.mjs'
import { parseLoopCheckArgs } from '../../scripts/check-w25-loops.mjs'

test('check-w25-particles requires array CLI args and non-empty string repoRoot', async () => {
    assert.throws(() => parseParticleArgs('--fixture'), TypeError)
    assert.throws(() => parseParticleArgs(null), TypeError)
    assert.throws(() => parseParticleArgs(123), TypeError)
    assert.throws(() => parseParticleArgs([123]), TypeError)

    await assert.rejects(() => checkCatalogParticles(''), TypeError)
    await assert.rejects(() => checkCatalogParticles('   '), TypeError)
    await assert.rejects(() => checkCatalogParticles(null), TypeError)
})

test('check-w25-tiling requires array CLI args, valid repoRoot, and validated render options', async () => {
    assert.throws(() => parseTilingArgs('--static-only'), TypeError)
    assert.throws(() => parseTilingArgs(null), TypeError)
    assert.throws(() => parseTilingArgs(123), TypeError)
    assert.throws(() => parseTilingArgs([123]), TypeError)

    await assert.rejects(() => checkCatalogTilingDeclarations(''), TypeError)
    await assert.rejects(() => checkCatalogTilingDeclarations(null), TypeError)

    await assert.rejects(() => checkCatalogTilingRender(''), TypeError)
    await assert.rejects(() => checkCatalogTilingRender('/example/repo', []), TypeError)
    await assert.rejects(() => checkCatalogTilingRender('/example/repo', { effects: 'synth/noise' }), TypeError)
})

test('check-w25-loops rejects single-dash/blank --effect/--dsl values and unsafe integer --frames/--warmup-steps', () => {
    assert.throws(() => parseLoopCheckArgs(['--effect', '-x']), /--effect requires a value/)
    assert.throws(() => parseLoopCheckArgs(['--effect', '   ']), /--effect requires a value/)
    assert.throws(() => parseLoopCheckArgs(['--dsl', '   ']), /--dsl requires a value/)
    assert.throws(() => parseLoopCheckArgs(['--frames', '99999999999999999999']), /Invalid --frames/)
    assert.throws(() => parseLoopCheckArgs(['--warmup-steps', '99999999999999999999']), /Invalid --warmup-steps/)
    assert.throws(() => parseLoopCheckArgs(['--warmup-steps', '-1']), /Invalid --warmup-steps/)
})

test('check-w25-particles rejects sparse CLI arrays and ignores Array.prototype entries in passes', () => {
    const restore = []
    const pollute = (key, value) => {
        restore.push([key, Object.getOwnPropertyDescriptor(Array.prototype, key)])
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }

    try {
        pollute(0, '--fixture=/tmp/polluted.json')
        pollute(1, '/tmp/polluted.json')
        const sparseCli = new Array(1)
        assert.throws(() => parseParticleArgs(sparseCli), TypeError)

        const sparseFixtureVal = new Array(2)
        sparseFixtureVal[0] = '--fixture'
        assert.throws(() => parseParticleArgs(sparseFixtureVal), /--fixture requires a path/)

        pollute(0, { program: 'init', inputs: { diffuseTex: 'diffuseTex' } })
        const sparsePasses = new Array(1)
        const problems = checkPointsEmitDefinition({
            globals: {
                heightTex: { type: 'surface', unset: 'chain', colorModeUniform: 'fieldActive', ui: { category: 'input', control: 'surface' } },
                diffuseTex: { type: 'surface', unset: 'chain', colorModeUniform: 'diffuseActive', ui: { category: 'input', control: 'surface' } },
            },
            passes: sparsePasses,
        })
        assert.equal(problems.some((p) => p.includes('missing init pass')), true)
    } finally {
        for (const [key, desc] of restore.reverse()) {
            if (desc) Object.defineProperty(Array.prototype, key, desc)
            else delete Array.prototype[key]
        }
    }
})

test('check-w25-particles formats BigInt, cyclic, Symbol, null-prototype, and throwing values in diagnostics without throwing', () => {
    const cyclic = {}
    cyclic.self = cyclic
    const nullProto = Object.create(null)
    const throwingObj = {
        toString() {
            throw new Error('toString boom')
        },
        get [Symbol.toStringTag]() {
            throw new Error('tag boom')
        },
    }

    const emitProblems = checkPointsEmitDefinition({
        globals: {
            heightTex: {
                type: 'surface',
                unset: 42n,
                colorModeUniform: cyclic,
                ui: { category: 'input', control: 'surface' },
            },
            diffuseTex: {
                type: 'surface',
                unset: Symbol('unset'),
                colorModeUniform: nullProto,
                ui: { category: 'input', control: 'surface' },
            },
        },
        passes: [{ program: 'init', inputs: { diffuseTex: throwingObj } }],
    })
    assert.ok(emitProblems.some((p) => p.includes('42n')), emitProblems.join('\n'))
    assert.ok(emitProblems.some((p) => p.includes('Symbol(unset)')), emitProblems.join('\n'))
    assert.ok(emitProblems.some((p) => p.includes('init pass must bind diffuseTex')), emitProblems.join('\n'))

    const badDefProblems = checkDownstreamParticleStateSize(Symbol('fxSym'), null)
    assert.ok(badDefProblems.some((p) => p.includes('Symbol(fxSym)')), badDefProblems.join('\n'))

    const downstreamProblems = checkDownstreamParticleStateSize(throwingObj, {
        globals: {
            stateSize: {
                type: 1n,
                default: cyclic,
                uniform: Symbol('u'),
                ui: { control: throwingObj },
            },
        },
        textures: {
            state: {
                width: { param: 'stateSize', default: 256n },
                height: { param: 'stateSize', default: nullProto },
            },
        },
    })
    assert.ok(downstreamProblems.some((p) => p.includes('1n')), downstreamProblems.join('\n'))
    assert.ok(downstreamProblems.some((p) => p.includes('Symbol(u)')), downstreamProblems.join('\n'))
    assert.ok(downstreamProblems.some((p) => p.includes('256n')), downstreamProblems.join('\n'))
})

test('check-w25-particles requires existing repoRoot directories and regular definition/fixture files', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-particles-guards-'))
    const fileRoot = path.join(tmpRoot, 'not-a-dir')
    const missingRoot = path.join(tmpRoot, 'missing-root')
    const emptyRepo = path.join(tmpRoot, 'empty-repo')
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/check-w25-particles.mjs')

    try {
        fs.writeFileSync(fileRoot, 'not a directory\n')
        fs.mkdirSync(emptyRepo, { recursive: true })

        await assert.rejects(
            () => checkCatalogParticles(fileRoot),
            /requires an existing repoRoot directory/,
        )
        await assert.rejects(
            () => checkCatalogParticles(missingRoot),
            /requires an existing repoRoot directory/,
        )
        await assert.rejects(
            () => checkCatalogParticles(emptyRepo),
            /requires a regular pointsEmit definition file/,
        )

        const dirFixtureRes = spawnSync(process.execPath, [scriptPath, '--fixture', emptyRepo], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(dirFixtureRes.status, 1)
        assert.match(dirFixtureRes.stderr, /--fixture path is not a regular file/)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
