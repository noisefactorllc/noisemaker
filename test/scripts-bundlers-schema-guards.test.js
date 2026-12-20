import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadEffectShaders, buildEffectBundle, parseBundleEffectsArgs } from '../scripts/bundle-effects.js'
import { parseBundleShadersArgs } from '../scripts/bundle-shaders.js'
import { findReferencedPrograms, parseFindUnusedShadersArgs } from '../scripts/find-unused-shaders.js'
import { copyShaderManifest, parseBundleSiteArgs } from '../scripts/bundle-site.js'
import { parseGeneratePortableSchemaArgs } from '../shaders/scripts/generate-portable-schema.mjs'

function withPrototypePollution(proto, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

async function withPrototypePollutionAsync(proto, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return await fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

test('bundle-effects guards inherited options/manifest properties and sparse CLI/includes arrays', async () => {
    withPrototypePollution(Array.prototype, { 0: '--minify-shaders' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseBundleEffectsArgs(sparse), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        effectsRoot: '\0bad',
        sharedRoot: '\0bad',
        outRoot: '\0bad',
        glsl: 'not-object',
        wgsl: 'not-object',
        includes: ['shared/forged.glsl'],
        v: 1,
        f: 1,
    }, () => {
        const res = loadEffectShaders('synth', 'demo', { 'synth/demo': {} }, false, {})
        assert.deepEqual(res, {})
    })

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-out-'))
    try {
        await withPrototypePollutionAsync(Object.prototype, {
            effectsRoot: '\0bad',
            sharedRoot: '\0bad',
            outRoot: '\0bad',
        }, async () => {
            await assert.rejects(
                () => buildEffectBundle('synth', 'missingDemo', {}, false, {
                    effectsRoot: '/nonexistent-nm-effects',
                    outRoot: tmpOut,
                }),
                /Could not resolve|ENOENT|native|retired|missing/i
            )
        })
    } finally {
        fs.rmSync(tmpOut, { recursive: true, force: true })
    }

    withPrototypePollution(Array.prototype, { 0: 'shared/forged.glsl' }, () => {
        const sparseIncludes = new Array(1)
        assert.throws(
            () => loadEffectShaders('synth', 'demo', { 'synth/demo': { includes: sparseIncludes } }, false, {}),
            /invalid shared shader include path/i
        )
    })
})

test('bundle-shaders rejects sparse CLI argument arrays', () => {
    withPrototypePollution(Array.prototype, { 0: '--minify-shaders' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseBundleShadersArgs(sparse), TypeError)
    })
})

test('find-unused-shaders guards sparse CLI args and inherited program/passes properties', async () => {
    withPrototypePollution(Array.prototype, { 0: '--bogus' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseFindUnusedShadersArgs(sparse), TypeError)
    })

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-unused-guard-'))
    try {
        const effDir = path.join(tmpRoot, 'synth', 'demoFx')
        fs.mkdirSync(path.join(effDir, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(effDir, 'wgsl', 'main.wgsl'), '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }\n')
        const defPath = path.join(effDir, 'definition.json')
        fs.writeFileSync(defPath, JSON.stringify({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'demoFx',
            func: 'demoFx',
            namespace: 'synth',
            passes: { main: { program: 'main' } },
        }))
        await withPrototypePollutionAsync(Object.prototype, {
            passes: [{ program: 'forgedProg' }],
            program: 'forgedProg',
        }, async () => {
            const progs = await findReferencedPrograms(defPath)
            assert.equal(progs.has('forgedProg'), false)
            assert.equal(progs.has('main'), true)
        })
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('bundle-site guards inherited copyShaderManifest options and sparse CLI args', () => {
    withPrototypePollution(Array.prototype, { 0: '--bogus' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseBundleSiteArgs(sparse), TypeError)
    })

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-site-guard-'))
    try {
        const src = path.join(tmpRoot, 'missing-manifest.json')
        const dest = path.join(tmpRoot, 'out', 'manifest.json')
        withPrototypePollution(Object.prototype, {
            manifestSrc: '\0bad',
            manifestDest: '\0bad',
        }, () => {
            assert.doesNotThrow(() => copyShaderManifest({ manifestSrc: src, manifestDest: dest }))
            assert.doesNotThrow(() => copyShaderManifest({ manifestSrc: src }))
        })
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('generate-portable-schema rejects sparse CLI argument arrays', () => {
    withPrototypePollution(Array.prototype, { 0: '--check' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseGeneratePortableSchemaArgs(sparse), TypeError)
    })
})
