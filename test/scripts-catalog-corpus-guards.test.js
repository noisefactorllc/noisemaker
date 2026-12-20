import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    applyLegacy1xReferenceStateSize,
    auditInheritedParticleStateSize,
    validateLegacy1xReferenceStateSize,
} from '../scripts/lib/legacy-statesize-ref.mjs'
import {
    caseVariants,
    compareCatalog,
    evaluatePerfBudgets,
    firstDifference,
    loadCatalog,
    median,
    parityGateProblems,
    perfBudget,
    pinTargets,
    readPackageDir,
    record,
    recordEffects,
    rewriteEffects,
} from '../scripts/audit-portable-migration.mjs'
import { runRegression } from '../scripts/regress.js'
import {
    caseBackends,
    checkReference,
    compareP3Frame,
    listPrograms,
    programCase,
    referenceFailures,
    roundTripExcesses,
} from '../shaders/scripts/wide-gamut-corpus.mjs'
import {
    checkFixture,
    resolveAwaitingSubstitutions,
    substitutedParamAliases,
    w25SubstitutionCandidates,
} from '../shaders/scripts/framing-corpus.mjs'

function withProtoProps(props, fn) {
    const keys = Object.keys(props)
    try {
        for (const key of keys) {
            Object.defineProperty(Object.prototype, key, {
                value: props[key],
                configurable: true,
                writable: true,
                enumerable: false,
            })
        }
        return fn()
    } finally {
        for (const key of keys) {
            delete Object.prototype[key]
        }
    }
}

test('legacy-statesize-ref ignores inherited Object.prototype options and record fields', () => {
    const sampleDsl = 'search synth, render, points\nnoise(seed: 1).pointsEmit(stateSize: x64).flow().pointsRender().write(o0)\nrender(o0)'
    const unchangedDsl = 'search synth, render\nnoise(seed: 1).write(o0)\nrender(o0)'

    withProtoProps(
        {
            emitterLines: [999],
            requireChange: false,
            passes: [{ id: 'p0', effectFunc: 'pointsEmit', nodeId: 'n0', uniforms: { stateSize: 64, stateSize_n0: 64 } }],
            expectedEmitters: [{ stateSize: 64 }],
            requireInheritsFlag: false,
            inheritsStateSize: true,
            stateSize: 64,
            uniforms: { stateSize: 64, stateSize_n0: 64 },
            textures: { state: { width: { param: 'stateSize' }, height: { param: 'stateSize' } } },
        },
        () => {
            const applied = applyLegacy1xReferenceStateSize(sampleDsl, {})
            assert.equal(applied.edits.length, 1)

            const problems = validateLegacy1xReferenceStateSize(unchangedDsl, unchangedDsl, {})
            assert.ok(
                problems.some((p) => p.includes('expected at least one matching downstream stateSize injection')),
                `expected requireChange=true default, got: ${JSON.stringify(problems)}`,
            )

            const emptyAudit = auditInheritedParticleStateSize({})
            assert.equal(emptyAudit.ok, false)
            assert.ok(
                emptyAudit.problems.some((p) => p.includes('graph has no passes')),
                `expected empty options to fail with no passes, got: ${JSON.stringify(emptyAudit.problems)}`,
            )

            const missingFlagAudit = auditInheritedParticleStateSize({
                passes: [
                    { id: 'p0', effectFunc: 'pointsEmit', nodeId: 'n0', uniforms: { stateSize: 64, stateSize_n0: 64 } },
                    { id: 'p1', effectFunc: 'flow', nodeId: 'n1', uniforms: {} },
                ],
                textures: {},
                expectedEmitters: [{ stateSize: 64 }],
                activeDefs: { pointsEmit: {}, flow: {} },
            })
            assert.equal(missingFlagAudit.ok, false)
            assert.ok(
                missingFlagAudit.problems.some((p) => p.includes('inheritsStateSize=undefined')),
                `expected inherited inheritsStateSize to be ignored, got: ${JSON.stringify(missingFlagAudit.problems)}`,
            )
            assert.ok(
                missingFlagAudit.problems.some((p) => p.includes('uniforms.stateSize=undefined')),
                `expected inherited uniforms.stateSize to be ignored, got: ${JSON.stringify(missingFlagAudit.problems)}`,
            )
        },
    )
})

test('audit-portable-migration ignores inherited Object.prototype fields across helpers', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-unitg-audit-'))
    try {
        fs.mkdirSync(path.join(tmp, 'glsl'), { recursive: true })
        fs.writeFileSync(path.join(tmp, 'definition.json'), JSON.stringify({ name: 'demo', func: 'demo' }))
        fs.writeFileSync(path.join(tmp, 'glsl', 'main.glsl'), 'void main() {}')

        withProtoProps(
            {
                shaders: { polluted: { glsl: 'polluted' } },
                'synth/missing': { dsl: 'polluted' },
                withoutTarget: null,
                midiMessages: [{ data: [144, 60, 127] }],
                audio: 'ramps',
                budgetFactor: 99,
                budgetFloorMs: 99,
                gpu: 'Polluted GPU',
                webgl2: { budgetMs: 999 },
                budgetMs: 999,
                closed: true,
                awaiting: ['synth/noise'],
                awaitingChecks: { 'synth/noise': { ok: true } },
            },
            () => {
                const pkg = readPackageDir(tmp)
                assert.equal(pkg.shaders.main?.glsl, 'void main() {}')
                assert.equal(Object.hasOwn(pkg.shaders, 'polluted'), false)

                const { targets, problems: targetProblems } = pinTargets({
                    baselineIds: ['synth/missing'],
                    cases: {},
                    listed: null,
                })
                assert.deepEqual(targets, [])
                assert.ok(targetProblems.some((p) => p.includes('synth/missing has no render case')))

                const variantsRes = caseVariants('synth/noise', {})
                assert.ok(variantsRes.problem && variantsRes.problem.includes('withoutTarget'))

                assert.throws(() => perfBudget([1], {}), RangeError)

                const budgetProblems = evaluatePerfBudgets('synth/noise', { webgl2: [1, 2] }, {}, 'Polluted GPU')
                assert.ok(budgetProblems.some((p) => p.includes('measured on undefined')))

                const missingBackendBudget = evaluatePerfBudgets(
                    'synth/noise',
                    { webgl2: [1, 2] },
                    { gpu: 'TestGPU' },
                    'TestGPU',
                )
                assert.ok(missingBackendBudget.some((p) => p.includes('no webgl2 budget is recorded')))

                const cmpProblems = compareCatalog(
                    {
                        sourceSha: 'a'.repeat(40),
                        effectIds: ['synth/noise'],
                        referenceEffectIds: ['synth/noise'],
                        exportKinds: [['synth/noise', 'instance']],
                        metadata: { 'synth/noise': { id: 'synth/noise', v: 1 } },
                    },
                    {
                        treeIds: ['synth/noise'],
                        manifestIds: ['synth/noise'],
                        exportKinds: [['synth/noise', 'instance']],
                        metadata: { 'synth/noise': { id: 'synth/noise', v: 2 } },
                    },
                    {
                        mergeBaseIds: ['synth/noise'],
                        commitOn: () => ({ main: true, published: true, line: true }),
                    },
                )
                assert.ok(
                    cmpProblems.some((p) => p.includes('metadata of synth/noise differs')),
                    `expected metadata diff not bypassed by inherited awaiting, got: ${JSON.stringify(cmpProblems)}`,
                )
            },
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('regress.js runRegression ignores inherited Object.prototype options', () => {
    withProtoProps(
        {
            python: 'bogus\0python',
            shape: [0, 0],
            time: Number.NaN,
            seed: Number.NaN,
            speed: Number.NaN,
            tolerance: -1,
            spawn: 'not-a-function',
        },
        () => {
            const res = runRegression({
                shape: [2, 2],
                spawn: () => ({
                    status: 0,
                    stdout: JSON.stringify([[0, 0], [0, 0]]),
                    stderr: '',
                }),
                tolerance: 10,
            })
            assert.equal(res.count, 4)
        },
    )
})

test('wide-gamut-corpus ignores inherited Object.prototype properties across helpers', () => {
    const manifest = { 'synth/solid': { starter: true } }
    const validPixels = new Uint8Array(4)

    withProtoProps(
        {
            programs: { a: { dsl: 'search synth\nsolid().write(o0)\nrender(o0)' } },
            dsl: 'search synth\nsolid().write(o0)\nrender(o0)',
            effects: [{ shaders: { main: { glsl: 'void main(){}' } } }],
            backends: ['webgl2'],
            backend: 'webgl2',
            width: 1,
            height: 1,
            srgb: validPixels,
            p3: new Float32Array(4),
            floats: new Float32Array(4),
            expected: [[1, 0, 0]],
            outsideSrgb: false,
            opaque: { maxError: 0 },
            translucent: { maxError: 0, maxPremultipliedError: 0 },
            overAlpha: { maxError: 0 },
            zeroAlpha: { maxError: 0 },
            alphaMaxError: 0,
            frames: 1,
            references: [{ id: 'ref/a', ok: true, canvasCopyMaxError: 0, displaySpaceMaxError: 0, outsideSrgb: false }],
            referenceIds: ['ref/polluted'],
        },
        () => {
            assert.throws(() => listPrograms('curated', {}), TypeError)
            assert.deepEqual(listPrograms('classic', { entry: {} }), [])
            assert.throws(() => programCase('classic', 'k', {}, manifest), TypeError)
            assert.deepEqual(caseBackends({}), ['webgl2', 'webgpu'])
            assert.throws(() => compareP3Frame({}), RangeError)
            assert.throws(() => roundTripExcesses({}), /Unknown backend/)
            assert.throws(() => checkReference({}, { floats: new Float32Array(4), width: 1, height: 1 }), TypeError)
            assert.throws(() => checkReference({ id: 'r', expected: [[1, 0, 0]], outsideSrgb: false }, {}), RangeError)
            assert.deepEqual(referenceFailures({}), [])
        },
    )
})

test('framing-corpus ignores inherited Object.prototype properties across compatibility, substitution, and fixture checks', () => {
    withProtoProps(
        {
            awaiting: ['synth/polluted'],
            waves: { A: ['synth/pollutedWave'] },
            caseEffects: ['synth/noise'],
            cameraEffects: ['synth/noise'],
            globals: { amount: { type: 'float', default: 1, min: 0, max: 1 } },
            paramAliases: { oldAmount: 'amount' },
            inventory: { ids: { 'case-1': 'abc' } },
            cases: [{ file: 'case.dsl', sha256: 'abc', renderers: [], ids: [{ id: 'case-1' }] }],
        },
        () => {
            assert.equal(w25SubstitutionCandidates({}).size, 0)

            const subs = resolveAwaitingSubstitutions({
                caseEffects: ['synth/noise'],
                awaiting: ['synth/noise'],
                interfacesMatch: new Set(['synth/noise']),
            })
            assert.deepEqual(subs, ['synth/noise'])

            const emptySubs = resolveAwaitingSubstitutions({
                interfacesMatch: () => true,
            })
            assert.deepEqual(emptySubs, [])

            const aliases = substitutedParamAliases(
                { globals: { oldAmount: { type: 'float', default: 1, min: 0, max: 1 } } },
                { globals: { amount: { type: 'float', default: 1, min: 0, max: 1 } } },
            )
            assert.equal(aliases, null)

            const problems = checkFixture({}, () => null, () => [])
            assert.deepEqual(problems, [])
        },
    )
})

test('audit-portable-migration guards sparse lists, cyclic diffs, own-property compareCatalog/rewriteEffects, option objects, and sparse/undefined perf budgets', async () => {
    // 1. parityGateProblems & listProblems: sparse array must NOT match populated baselineIds,
    //    null/non-object observed and inherited properties must fail cleanly instead of throwing or passing
    const sparse = new Array(1)
    const sparseProblems = parityGateProblems(['synth/noise'], {
        cases: sparse,
        attestations: ['synth/noise'],
        registered: ['synth/noise'],
    })
    assert.ok(sparseProblems.some((p) => p.includes('The list of parity cases')))

    assert.throws(() => parityGateProblems(['synth/noise'], null), TypeError)
    assert.throws(() => parityGateProblems('not-an-array', { cases: [], attestations: [], registered: [] }), TypeError)

    withProtoProps(
        {
            cases: ['synth/noise'],
            attestations: ['synth/noise'],
            registered: ['synth/noise'],
        },
        () => {
            const inheritedProblems = parityGateProblems(['synth/noise'], {})
            assert.equal(inheritedProblems.length, 3)
        },
    )

    // 2. firstDifference: sparse array hole differs from [undefined] and ignores Array.prototype[0];
    //    cyclic structures do not stack-overflow
    const hole = new Array(1)
    assert.equal(firstDifference(hole, [undefined]), '[0]')
    assert.equal(firstDifference([undefined], hole), '[0]')
    withProtoProps({}, () => {
        const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, 0)
        Object.defineProperty(Array.prototype, 0, { value: 'polluted', configurable: true, writable: true })
        try {
            assert.equal(firstDifference(new Array(1), ['polluted']), '[0]')
        } finally {
            if (prev0) Object.defineProperty(Array.prototype, 0, prev0)
            else delete Array.prototype[0]
        }
    })
    const cycA = { a: 1 }
    cycA.self = cycA
    const cycB = { a: 1 }
    cycB.self = cycB
    assert.equal(typeof firstDifference(cycA, cycB), 'string')

    // 3. compareCatalog: rejects non-plain objects and ignores inherited baseline/observed/context/commitOn fields
    assert.throws(() => compareCatalog(null, {}, {}), TypeError)
    assert.throws(() => compareCatalog({}, null, {}), TypeError)
    assert.throws(() => compareCatalog({}, {}, null), TypeError)

    withProtoProps(
        {
            published: true,
            main: true,
            line: true,
            treeIds: ['synth/noise'],
            manifestIds: ['synth/noise'],
            exportKinds: [['synth/noise', 'instance']],
            mergeBaseIds: ['synth/noise'],
        },
        () => {
            const cmp = compareCatalog(
                {
                    sourceSha: 'a'.repeat(40),
                    effectIds: ['synth/noise'],
                    referenceEffectIds: ['synth/noise'],
                    exportKinds: [['synth/noise', 'instance']],
                    metadata: { 'synth/noise': { id: 'synth/noise' } },
                },
                {
                    treeIds: ['synth/noise'],
                    manifestIds: ['synth/noise'],
                    exportKinds: [['synth/noise', 'instance']],
                    metadata: { 'synth/noise': { id: 'synth/noise' } },
                },
                {
                    mergeBaseIds: ['synth/noise'],
                    commitOn: () => ({}),
                },
            )
            assert.ok(cmp.some((p) => p.includes('is not a commit on')))
        },
    )

    // Non-array exportKinds or sparse entries in compareCatalog fail cleanly without TypeError
    const badKinds = compareCatalog(
        {
            sourceSha: 'a'.repeat(40),
            effectIds: ['synth/noise'],
            referenceEffectIds: ['synth/noise'],
            exportKinds: [['synth/noise', 'instance']],
            metadata: { 'synth/noise': { id: 'synth/noise' } },
        },
        {
            treeIds: ['synth/noise'],
            manifestIds: ['synth/noise'],
            exportKinds: [null],
            metadata: { 'synth/noise': { id: 'synth/noise' } },
        },
        {
            mergeBaseIds: ['synth/noise'],
            commitOn: () => ({ main: true, published: true, line: true }),
        },
    )
    assert.ok(badKinds.some((p) => p.includes('export kinds')))

    // 4. rewriteEffects: guards non-plain baseline/options and does NOT leak Object.prototype via sources[id] or metadata[id]
    assert.throws(() => rewriteEffects(null, {}), TypeError)
    assert.throws(() => rewriteEffects({ effectIds: [] }, null), TypeError)

    const validBaseline = {
        sourceSha: 'a'.repeat(40),
        effectIds: ['synth/noise'],
        referenceEffectIds: ['synth/noise'],
        explainedDifferences: [],
        exportKinds: [['synth/noise', 'instance']],
        metadata: { 'synth/noise': { id: 'synth/noise', v: 1 } },
    }
    withProtoProps(
        {
            'synth/noise': 'runtime',
            onMain: true,
        },
        () => {
            const rewritten = rewriteEffects(validBaseline, {
                ids: ['synth/noise'],
                commit: 'b'.repeat(40),
                reason: 'update',
                onMain: false,
                present: new Set(['synth/noise']),
                exportKinds: new Map([['synth/noise', 'instance']]),
                metadata: { 'synth/noise': { id: 'synth/noise', v: 2 } },
                sources: {},
                keep: new Set(),
            })
            assert.equal(rewritten.explainedDifferences.length, 1)
            assert.equal(Object.hasOwn(rewritten.explainedDifferences[0], 'source'), false)
        },
    )

    // Non-plain options rejected cleanly by loadCatalog, record, recordEffects
    await assert.rejects(() => loadCatalog('/tmp', [], null), TypeError)
    await assert.rejects(() => record('/tmp', '1.0.0', null), TypeError)
    await assert.rejects(() => recordEffects('/tmp', null), TypeError)

    // 5. median & evaluatePerfBudgets: sparse arrays rejected even under Array.prototype[1] pollution;
    //    undefined budgets.gpu + undefined gpu must NOT bypass GPU check
    const sparseNums = [1, , 3] // eslint-disable-line no-sparse-arrays
    assert.throws(() => median(sparseNums), RangeError)
    {
        const prev1 = Object.getOwnPropertyDescriptor(Array.prototype, 1)
        Object.defineProperty(Array.prototype, 1, { value: 2, configurable: true, writable: true })
        try {
            assert.throws(() => median(sparseNums), RangeError)
            const sparseBudgetProblems = evaluatePerfBudgets(
                'synth/noise',
                { webgl2: sparseNums },
                { gpu: 'Apple M4', webgl2: { budgetMs: 10 } },
                'Apple M4',
            )
            assert.ok(sparseBudgetProblems.some((p) => p.includes('invalid webgl2 measured medians')))
        } finally {
            if (prev1) Object.defineProperty(Array.prototype, 1, prev1)
            else delete Array.prototype[1]
        }
    }

    const undefGpuProblems = evaluatePerfBudgets(
        'synth/noise',
        { webgl2: [1.0] },
        { webgl2: { budgetMs: 10 } },
        undefined,
    )
    assert.ok(undefGpuProblems.length > 0)
})
