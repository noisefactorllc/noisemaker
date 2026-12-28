import test from 'node:test'
import assert from 'node:assert/strict'

import {
    median,
    perfBudget,
    evaluatePerfBudgets,
} from '../../scripts/audit-portable-migration.mjs'

test('evaluatePerfBudgets reports each missing backend measurement', () => {
    const budgets = { gpu: 'test', webgl2: { budgetMs: 2 }, webgpu: { budgetMs: 2 } }
    for (const result of [{}, { webgl2: [1] }, { webgpu: [1] }]) {
        const problems = evaluatePerfBudgets('synth/noise', result, budgets, budgets.gpu)
        for (const backend of ['webgl2', 'webgpu']) {
            assert.equal(problems.some(problem => problem.includes(backend)), !Object.hasOwn(result, backend))
        }
    }
})

test('audit-portable-migration.mjs rejects NaN/empty medians, invalid perfBudget policies, and non-finite/non-positive budgets', () => {
    assert.equal(median([3, 1, 2]), 2)
    assert.equal(median([1, 2, 3, 4]), 2.5)
    assert.throws(() => median([]), RangeError)
    assert.throws(() => median([1, NaN, 2]), RangeError)
    assert.throws(() => median([1, Infinity]), RangeError)
    assert.throws(() => median('bad'), TypeError)

    assert.throws(() => perfBudget([1], null), TypeError)
    assert.throws(() => perfBudget([1], []), TypeError)
    assert.throws(() => perfBudget([1], { budgetFactor: NaN, budgetFloorMs: 2 }), RangeError)
    assert.throws(() => perfBudget([1], { budgetFactor: 3, budgetFloorMs: NaN }), RangeError)
    assert.throws(() => perfBudget([1], { budgetFactor: 0, budgetFloorMs: 2 }), RangeError)
    assert.throws(() => perfBudget([1], { budgetFactor: 3, budgetFloorMs: -1 }), RangeError)

    // Valid budget check passes
    assert.deepEqual(
        evaluatePerfBudgets(
            'synth/noise',
            { webgl2: [1.0, 1.2, 1.1], webgpu: [0.8, 0.9, 1.0] },
            { gpu: 'Apple M4', webgl2: { budgetMs: 3.5 }, webgpu: { budgetMs: 3.0 } },
            'Apple M4',
        ),
        [],
    )

    // Corrupted / null / NaN / non-positive budgets must NOT silently pass
    for (const badBudget of [null, undefined, NaN, Infinity, 0, -2, '3.5']) {
        const problems = evaluatePerfBudgets(
            'synth/noise',
            { webgl2: [1.0, 1.1, 1.2] },
            { gpu: 'Apple M4', webgl2: { budgetMs: badBudget } },
            'Apple M4',
        )
        assert.ok(problems.length > 0, `expected problem for budgetMs=${String(badBudget)}`)
    }

    // Corrupted / empty / NaN measured medians must NOT silently pass
    for (const badMedians of [[], [NaN], [1.0, NaN, 1.2], [-0.5], [Infinity]]) {
        const problems = evaluatePerfBudgets(
            'synth/noise',
            { webgl2: badMedians },
            { gpu: 'Apple M4', webgl2: { budgetMs: 5.0 } },
            'Apple M4',
        )
        assert.ok(problems.length > 0, `expected problem for medians=${JSON.stringify(badMedians)}`)
    }

    // GPU mismatch and over-budget still reported
    const gpuMismatch = evaluatePerfBudgets(
        'synth/noise',
        { webgl2: [1.0] },
        { gpu: 'Apple M2', webgl2: { budgetMs: 5.0 } },
        'Apple M4',
    )
    assert.ok(gpuMismatch.some(p => p.includes('Apple M2')))

    const overBudget = evaluatePerfBudgets(
        'synth/noise',
        { webgl2: [4.0, 5.0, 6.0] },
        { gpu: 'Apple M4', webgl2: { budgetMs: 3.0 } },
        'Apple M4',
    )
    assert.ok(overBudget.some(p => p.includes('exceeds its budget')))
})
