import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../shaders/src/portable/grammar.js'
import { baselineExportShapes, readDefinitionJson, readShaderFiles } from '../scripts/lib/portable-catalog.mjs'
import { computeParitySourceHash } from '../scripts/lib/shader-parity.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('readShaderFiles rejects reserved prototype-chain program names', () => {
    for (const reserved of ['__proto__', 'constructor', 'toString', 'prototype']) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-shader-files-'))
        try {
            fs.mkdirSync(path.join(dir, 'wgsl'), { recursive: true })
            fs.writeFileSync(path.join(dir, 'wgsl', `${reserved}.wgsl`), '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n')
            assert.throws(
                () => readShaderFiles(dir),
                /reserved name and cannot name a program/
            )
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    }
})

test('readDefinitionJson refuses traversal shared/ includes in catalog mode without probing outside shaders/shared', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-catalog-inc-'))
    try {
        fs.mkdirSync(path.join(dir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(dir, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'definition.json'), JSON.stringify({
            format: PORTABLE_FORMAT,
            version: PORTABLE_VERSION,
            name: 'Traversal Fixture',
            namespace: 'filter',
            func: 'traversalFixture',
            includes: ['shared/../../package.json'],
            globals: {},
            passes: { main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } } },
        }, null, 2))
        fs.writeFileSync(path.join(dir, 'glsl/main.glsl'), '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n')
        fs.writeFileSync(path.join(dir, 'wgsl/main.wgsl'), '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n')

        const result = readDefinitionJson(dir, { catalog: true })
        assert.equal(result.definition, null)
        assert.ok(result.diagnostics.some((d) => d.code === 'invalid-include-path'))
        assert.ok(!result.diagnostics.some((d) => d.code === 'missing-include'))
        assert.ok(!result.diagnostics.some((d) => d.code === 'mismatched-include'))
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('readDefinitionJson rejects own __proto__ key in catalog paramAliases', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-catalog-alias-'))
    try {
        fs.mkdirSync(path.join(dir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(dir, 'wgsl'), { recursive: true })
        const raw = '{"format":"' + PORTABLE_FORMAT + '","version":' + PORTABLE_VERSION + ',"name":"Alias Fixture","namespace":"filter","func":"aliasFixture","paramAliases":{"__proto__":"x"},"globals":{},"passes":{"main":{"program":"main","inputs":{},"outputs":{"fragColor":"outputTex"}}}}'
        fs.writeFileSync(path.join(dir, 'definition.json'), raw)
        fs.writeFileSync(path.join(dir, 'glsl/main.glsl'), '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n')
        fs.writeFileSync(path.join(dir, 'wgsl/main.wgsl'), '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n')

        const result = readDefinitionJson(dir, { catalog: true })
        assert.equal(result.definition, null)
        assert.ok(result.diagnostics.some((d) => d.code === 'invalid-value' && d.path === 'paramAliases'))
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('baselineExportShapes ignores inherited metadata prototype properties', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-baseline-shapes-'))
    try {
        const baselinePath = path.join(dir, 'baseline.json')
        fs.writeFileSync(baselinePath, JSON.stringify({
            effectIds: ['toString'],
            exportKinds: [['toString', 'instance']],
            metadata: {},
        }))
        const { shapes } = baselineExportShapes(baselinePath)
        assert.deepEqual(shapes.get('toString'), { exportKind: 'instance', className: undefined })
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('computeParitySourceHash requires own render-case entry and ignores Object.prototype keys', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-parity-own-'))
    try {
        const effDir = path.join(tmp, 'shaders/effects/filter/toString')
        fs.mkdirSync(path.join(effDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(effDir, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(effDir, 'definition.js'), 'export default {}\n')
        fs.writeFileSync(path.join(effDir, 'glsl/main.glsl'), 'void main() {}\n')
        fs.writeFileSync(path.join(effDir, 'wgsl/main.wgsl'), '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }\n')
        const casesDir = path.join(tmp, 'shaders/tests/fixtures/portable')
        fs.mkdirSync(casesDir, { recursive: true })
        fs.writeFileSync(path.join(casesDir, 'render-cases.json'), JSON.stringify({ cases: {} }))

        assert.throws(
            () => computeParitySourceHash(tmp, { schemaVersion: 1, effects: ['filter/toString'], dsl: 'x', surface: 'o0', resolution: [4, 4], epsilon: 0, requireColorVariation: true }),
            /render case is missing/
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate-marcher-shaders rejects missing or flag-prefixed --out-dir value', () => {
    const script = path.join(REPO_ROOT, 'shaders/scripts/generate-marcher-shaders.mjs')
    for (const args of [['--out-dir'], ['--out-dir', '--check']]) {
        const res = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
        assert.equal(res.status, 2)
        assert.match(res.stderr, /--out-dir requires a directory path/)
    }
})
