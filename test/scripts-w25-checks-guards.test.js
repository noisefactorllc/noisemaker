import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveDropdownChoices, checkDropdownSpec, parseDropdownArgs } from '../scripts/check-w25-dropdowns.mjs'
import { checkDefinitionInputTextures, parseInputTextureArgs } from '../scripts/check-w25-input-textures.mjs'
import { auditEffectDiscreteInts, parseDiscreteIntArgs } from '../scripts/check-w25-discrete-ints.mjs'
import {
    buildTilingCheckDsl,
    checkCatalogTilingRender,
    comparePixels,
    parseTilingArgs,
} from '../scripts/check-w25-tiling.mjs'
import { isStatefulStarter, parseStarterArgs } from '../scripts/check-w25-starters.mjs'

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

test('check-w25-dropdowns guards inherited spec/options properties and sparse CLI/displayOrder arrays', () => {
    withPrototypePollution(Array.prototype, { 0: '--skip-git-check' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseDropdownArgs(sparse), TypeError)
    })

    const nineChoices = { a: 0, b: 1, c: 2, d: 3, e: 4, f: 5, g: 6, h: 7, i: 8 }
    withPrototypePollution(Object.prototype, {
        choices: nineChoices,
        displayOrder: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
        baselineSpec: { choices: { forged: 99 } },
    }, () => {
        assert.equal(resolveDropdownChoices({}), null)
        const res = checkDropdownSpec('synth/demo', 'mode', { choices: nineChoices }, {})
        assert.equal(res.checked, true)
        assert.equal(res.problems.some((p) => p.includes('missing displayOrder')), true)
    })

    withPrototypePollution(Array.prototype, { 0: 'a' }, () => {
        const sparseOrder = new Array(9)
        const rest = ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
        for (let i = 0; i < rest.length; i++) sparseOrder[i + 1] = rest[i]
        const res = checkDropdownSpec('synth/demo', 'mode', { choices: nineChoices, displayOrder: sparseOrder }, {})
        assert.equal(res.problems.some((p) => p.includes('non-empty strings')), true)
    })
})

test('check-w25-input-textures guards inherited definition/spec/options fields and sparse CLI/migrationEntries', () => {
    withPrototypePollution(Array.prototype, { 0: '--skip-git-check' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseInputTextureArgs(sparse), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        globals: { tex: { type: 'surface' } },
        paramAliases: { oldTex: 'missing' },
        migrationEntries: 'not-array',
        ui: { category: 'input', control: 'surface', enabledBy: { param: 'missingGlobal' } },
        type: 'surface',
        unset: 'black',
    }, () => {
        const res = checkDefinitionInputTextures('synth/demo', {}, {})
        assert.equal(res.checkedParams, 0)
        assert.deepEqual(res.problems, [])

        const res2 = checkDefinitionInputTextures('synth/demo', { globals: { gain: { type: 'float' } } }, {})
        assert.equal(res2.checkedParams, 0)
        assert.deepEqual(res2.problems, [])
    })
})

test('check-w25-discrete-ints guards inherited options/spec fields and sparse CLI/requiredIntParams', () => {
    withPrototypePollution(Array.prototype, { 0: '--fixture', 1: 'a.json' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseDiscreteIntArgs(sparse), TypeError)
    })

    withPrototypePollution(Array.prototype, { 0: 'forgedParam' }, () => {
        const sparseReq = new Array(1)
        assert.throws(() => auditEffectDiscreteInts('synth/demo', {}, { requiredIntParams: sparseReq }), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        requiredIntParams: 'not-array',
        globals: { forged: { type: 'int', default: 1.5 } },
        type: 'int',
        default: 1.5,
        step: -1,
    }, () => {
        const res = auditEffectDiscreteInts('synth/demo', {}, {})
        assert.deepEqual(res.intParams, [])
        assert.deepEqual(res.violations, [])

        const res2 = auditEffectDiscreteInts('synth/demo', { globals: { gain: { type: 'float' } } }, {})
        assert.deepEqual(res2.intParams, [])
        assert.deepEqual(res2.violations, [])
    })
})

test('check-w25-tiling guards sparse CLI args and inherited instance/pass properties', () => {
    withPrototypePollution(Array.prototype, { 0: '--static-only' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseTilingArgs(sparse), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        func: 'forgedFunc',
        outputTex3d: true,
        passes: [{ inputs: { vol: 'inputTex3d' } }],
        globals: { srcTex: { type: 'surface' } },
    }, () => {
        assert.throws(() => buildTilingCheckDsl('filter/demo', {}), TypeError)
        const dsl = buildTilingCheckDsl('filter/demo', { func: 'demo', passes: [{ inputs: { tex: 'inputTex' } }] })
        assert.equal(dsl.includes('noise3d'), false)
        assert.equal(dsl.includes('srcTex:'), false)
    })
})

test('check-w25-tiling comparePixels rejects sparse array holes and checkCatalogTilingRender guards inherited/sparse options.effects', async () => {
    withPrototypePollution(Array.prototype, { 0: 0 }, () => {
        const sparseA = new Array(4)
        sparseA[1] = 0
        sparseA[2] = 0
        sparseA[3] = 255
        assert.throws(() => comparePixels(sparseA, [0, 0, 0, 255]), RangeError)
        assert.throws(() => comparePixels([0, 0, 0, 255], sparseA), RangeError)
        assert.deepEqual(
            comparePixels(new Uint8Array([10, 20, 30, 255]), new Uint8Array([10, 25, 30, 255])),
            { count: 1, max: 5 }
        )
    })

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-tiling-guard-'))
    try {
        await withPrototypePollutionAsync(Array.prototype, { 0: 'synth/noise' }, async () => {
            const sparseEffects = new Array(1)
            await assert.rejects(
                () => checkCatalogTilingRender(tmpDir, { effects: sparseEffects }),
                TypeError
            )
        })

        await assert.rejects(
            () => checkCatalogTilingRender(tmpDir, { effects: ['synth/noise\0bad'] }),
            TypeError
        )

        const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
        const fixtureSolidDir = path.join(tmpDir, 'shaders', 'effects', 'synth', 'solid')
        fs.cpSync(path.join(repoRoot, 'shaders', 'effects', 'synth', 'solid'), fixtureSolidDir, { recursive: true })
        fs.rmSync(path.join(fixtureSolidDir, 'definition.js'), { force: true })

        await withPrototypePollutionAsync(Object.prototype, { effects: 'not-an-array' }, async () => {
            const report = await checkCatalogTilingRender(tmpDir, {})
            assert.ok(report.failingDeclarations.length > 0)
            assert.equal(report.wgslMutationPassed, false)
        })
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('check-w25-starters guards sparse CLI args and inherited textures/passes/outputs properties', () => {
    withPrototypePollution(Array.prototype, { 0: '--skip-git-check' }, () => {
        const sparse = new Array(1)
        assert.throws(() => parseStarterArgs(sparse), TypeError)
    })

    withPrototypePollution(Object.prototype, {
        textures: { state: {} },
        textures3d: { vol: {} },
        passes: [{ outputs: { out: 'global_state' } }],
        outputs: { out: 'global_state' },
    }, () => {
        assert.equal(isStatefulStarter({}), false)
        assert.equal(isStatefulStarter({ passes: [{}] }), false)
    })

    withPrototypePollution(Array.prototype, { 0: { outputs: { out: 'global_state' } } }, () => {
        const sparsePasses = new Array(1)
        assert.equal(isStatefulStarter({ passes: sparsePasses }), false)
    })
})
