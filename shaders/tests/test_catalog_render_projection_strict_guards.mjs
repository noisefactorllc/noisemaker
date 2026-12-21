import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { preparePresentedCatalog } from './portable-presented-catalog.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'
import {
    nearOutput,
    provable,
    proveProgram,
    readProgram,
} from './camera-migration-projection.mjs'

test('portable-presented-catalog.mjs rejects non-string, blank, and NUL-byte root paths', () => {
    assert.throws(() => preparePresentedCatalog(null), TypeError)
    assert.throws(() => preparePresentedCatalog('   '), TypeError)
    assert.throws(() => preparePresentedCatalog('/tmp/repo\0bad'), /without NUL bytes/i)
})

test('portable-catalog-render.mjs rejects malformed options, NUL-byte repoRoot, and non-safe-integer resolutions', async () => {
    await assert.rejects(() => renderCatalogCase(null), TypeError)
    await assert.rejects(() => renderCatalogCase([]), TypeError)
    await assert.rejects(
        () => renderCatalogCase({
            mode: 'native',
            backend: 'webgl2',
            repoRoot: '/tmp/repo\0bad',
            effectId: 'synth/noise',
            renderCase: { effects: ['synth/noise'], resolution: [8, 8], dsl: 'search synth\nnoise().write(o0)\nrender(o0)' },
        }),
        /without NUL bytes/i,
    )
    await assert.rejects(
        () => renderCatalogCase({
            mode: 'modules',
            backend: 'webgl2',
            repoRoot: '/tmp/repo',
            effectId: 'synth/noise',
            renderCase: { effects: ['synth/noise'], resolution: [Number.MAX_SAFE_INTEGER + 1, 8], dsl: 'search synth\nnoise().write(o0)\nrender(o0)' },
        }),
        /resolution/i,
    )
})

test('camera-migration-projection.mjs validates source strings, reports, line numbers, and point/output bounds', () => {
    assert.throws(() => readProgram(null), TypeError)
    assert.throws(() => provable(null, 1), TypeError)
    assert.throws(() => provable([], 0), RangeError)
    assert.throws(() => provable([], Number.MAX_SAFE_INTEGER + 1), RangeError)
    assert.throws(() => nearOutput(null, { width: 100, height: 100 }), TypeError)
    assert.throws(() => nearOutput([0, 0], { width: 0, height: 100 }), RangeError)
    assert.throws(() => proveProgram(123, 'search synth\nnoise().write(o0)\nrender(o0)'), TypeError)
    assert.throws(() => proveProgram('case', null), TypeError)
})

test('portable-catalog-render.mjs enforces NUL-free paths/effects, 32-bit timeout ceiling, own dense midiInputs, safe bundle routes, and non-Error response failures', async () => {
    let pageCalls = 0
    const uncalledBrowser = {
        async newPage() {
            pageCalls++
            throw new Error('newPage must not be called for invalid options')
        },
    }
    const validCase = {
        effects: ['synth/noise'],
        resolution: [8, 8],
        dsl: 'search synth\nnoise().write(o0)\nrender(o0)',
    }

    await assert.rejects(
        () => renderCatalogCase({
            browser: uncalledBrowser,
            baseUrl: 'https://render.invalid',
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/noise\0bad',
            renderCase: { ...validCase, effects: ['synth/noise\0bad'] },
        }),
        { name: 'TypeError', message: /renderCase\.effects entries must be non-empty strings without NUL bytes/ },
    )

    await assert.rejects(
        () => renderCatalogCase({
            browser: uncalledBrowser,
            baseUrl: 'https://render.invalid',
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/noise',
            timeoutMs: 2147483648,
            renderCase: validCase,
        }),
        (err) => err instanceof assert.AssertionError && /bounded render timeout/i.test(err.message),
    )

    await assert.rejects(
        () => renderCatalogCase({
            browser: uncalledBrowser,
            baseUrl: 'https://render.invalid\0bad',
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/noise',
            renderCase: validCase,
        }),
        { name: 'TypeError', message: /baseUrl string without NUL bytes/ },
    )

    for (const badArtifactDir of [123, '   ', '/tmp/artifacts\0bad']) {
        await assert.rejects(
            () => renderCatalogCase({
                browser: uncalledBrowser,
                baseUrl: 'https://render.invalid',
                mode: 'modules',
                backend: 'webgl2',
                effectId: 'synth/noise',
                artifactDir: badArtifactDir,
                renderCase: validCase,
            }),
            { name: 'TypeError', message: /artifactDir must be a non-empty path without NUL bytes/ },
        )
    }

    for (const badBundles of [undefined, 123, '   ', '/tmp/bundles\0bad']) {
        await assert.rejects(
            () => renderCatalogCase({
                browser: uncalledBrowser,
                baseUrl: 'https://render.invalid',
                mode: 'bundles',
                backend: 'webgl2',
                effectId: 'synth/noise',
                bundles: badBundles,
                renderCase: validCase,
            }),
            { name: 'TypeError', message: /bundles mode requires a non-empty bundles path without NUL bytes/ },
        )
    }

    await assert.rejects(
        () => renderCatalogCase({
            browser: uncalledBrowser,
            baseUrl: 'https://render.invalid',
            mode: 'bundles',
            backend: 'webgl2',
            effectId: 'synth/noise',
            bundles: '/tmp/bundles',
            coreBundles: '/tmp/core\0bad',
            renderCase: validCase,
        }),
        { name: 'TypeError', message: /bundles mode requires a non-empty coreBundles path without NUL bytes/ },
    )

    await assert.rejects(
        () => renderCatalogCase({
            browser: uncalledBrowser,
            baseUrl: 'https://render.invalid',
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/noise',
            renderCase: { ...validCase, midiInputs: 'bad' },
        }),
        { name: 'TypeError', message: /midiInputs must be an array/ },
    )

    const sparseMidi = new Array(1)
    Object.setPrototypeOf(sparseMidi, Object.assign(Object.create(Array.prototype), { 0: { note: 60 } }))
    await assert.rejects(
        () => renderCatalogCase({
            browser: uncalledBrowser,
            baseUrl: 'https://render.invalid',
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/noise',
            renderCase: { ...validCase, midiInputs: sparseMidi },
        }),
        { name: 'TypeError', message: /midiInputs must not be sparse/ },
    )
    assert.equal(pageCalls, 0)

    const inheritedCase = Object.assign(Object.create({ midiInputs: 'inherited-bad' }), validCase)
    await assert.rejects(
        () => renderCatalogCase({
            browser: {
                async newPage() {
                    return {
                        on() {},
                        async goto() { throw new Error('reached-goto') },
                        async close() {},
                    }
                },
            },
            baseUrl: 'https://render.invalid',
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/noise',
            renderCase: inheritedCase,
        }),
        /reached-goto/,
    )

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-render-guard-'))
    try {
        fs.mkdirSync(path.join(tmpRoot, 'shaders'), { recursive: true })
        fs.writeFileSync(path.join(tmpRoot, 'shaders', 'noisemaker-shaders-core.esm.js'), 'export {}\n')
        fs.mkdirSync(path.join(tmpRoot, 'effects'), { recursive: true })
        fs.writeFileSync(path.join(tmpRoot, 'effects', 'manifest.json'), '{}\n')
        const fulfilled = []
        let routeHandler = null
        let responseHandler = null
        const page = {
            on(event, cb) {
                if (event === 'response') responseHandler = cb
            },
            async route(_pattern, handler) {
                routeHandler = handler
            },
            async goto() {
                for (const badPath of ['core/%E0%A4%A', 'core/a%00b', 'core/a%5Cb']) {
                    await routeHandler({
                        request: () => ({ url: () => `https://render.invalid/__catalog_bundles__/${badPath}` }),
                        fulfill: async (resp) => { fulfilled.push(resp) },
                    })
                }
                responseHandler({
                    url: () => 'https://render.invalid/__catalog_bundles__/core/shaders/noisemaker-shaders-core.esm.js',
                    body: () => Promise.reject(Symbol('core-body-fail')),
                })
            },
            async addScriptTag() {},
            async evaluate() {
                return { captures: [], gpu: 'Test GPU', targetPasses: 1 }
            },
            async close() {},
        }
        await assert.rejects(
            () => renderCatalogCase({
                browser: { async newPage() { return page } },
                baseUrl: 'https://render.invalid',
                mode: 'bundles',
                backend: 'webgl2',
                effectId: 'synth/noise',
                bundles: tmpRoot,
                renderCase: validCase,
            }),
            (err) => err instanceof assert.AssertionError && /Symbol\(core-body-fail\)/.test(err.message),
        )
        assert.deepEqual(
            fulfilled,
            [
                { status: 404, body: 'Bundle resource is missing' },
                { status: 404, body: 'Bundle resource is missing' },
                { status: 404, body: 'Bundle resource is missing' },
            ],
        )

        let effectRespHandler = null
        const effectFailPage = {
            on(event, cb) {
                if (event === 'response') effectRespHandler = cb
            },
            async route() {},
            async goto() {
                effectRespHandler({
                    url: () => 'https://render.invalid/__catalog_bundles__/core/shaders/noisemaker-shaders-core.esm.js',
                    body: async () => Buffer.from('export {}\n'),
                })
                effectRespHandler({
                    url: () => 'https://render.invalid/__catalog_bundles__/effects/effects/synth/noise.js',
                    body: () => Promise.reject(null),
                })
            },
            async addScriptTag() {},
            async evaluate() {
                return { captures: [], gpu: 'Test GPU', targetPasses: 1 }
            },
            async close() {},
        }
        await assert.rejects(
            () => renderCatalogCase({
                browser: { async newPage() { return effectFailPage } },
                baseUrl: 'https://render.invalid',
                mode: 'bundles',
                backend: 'webgl2',
                effectId: 'synth/noise',
                bundles: tmpRoot,
                renderCase: validCase,
            }),
            (err) => err instanceof assert.AssertionError && /^null$/.test(err.message),
        )
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
