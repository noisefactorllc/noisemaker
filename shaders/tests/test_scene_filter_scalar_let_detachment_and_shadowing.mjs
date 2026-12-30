import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

const OP_KEY = 'filter._diagCompiledScalarLet'
const OP_NAME = '_diagCompiledScalarLet'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'amount', type: 'float', default: 0.5, min: 0, max: 1 },
        { name: 'count', type: 'int', default: 1, min: 0, max: 16 },
        { name: 'extra', type: 'float', default: 0.5, min: 0, max: 1 }
    ]
})

function findFilterStep(compiled) {
    let index = 0
    let found = null
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (Array.isArray(plan?.chain)) {
                for (const step of plan.chain) {
                    if (step.op === OP_KEY && found === null) {
                        found = { step, index }
                    }
                    index++
                }
            }
            if (Array.isArray(plan?.then)) visit(plan.then)
            if (Array.isArray(plan?.else)) visit(plan.else)
        }
    }
    visit(compiled.plans)
    assert.ok(found, `expected ${OP_KEY} step in compiled plans`)
    return found
}

function scalarValues(compiled) {
    const { step } = findFilterStep(compiled)
    const unwrap = (v) => (v && typeof v === 'object' && Object.hasOwn(v, 'value') ? v.value : v)
    return {
        amount: unwrap(step.args.amount),
        count: unwrap(step.args.count),
        extra: unwrap(step.args.extra)
    }
}

describe('compiled filter scalar let detachment and shadowing', () => {
    it('falls back to original float and int values when declarations are removed from direct and saved filters', () => {
        const directSrc = [
            'search filter',
            'let amt = 0.7',
            'let n = 4',
            'let defAmt = 0.5',
            `scene(mesh("box")).${OP_NAME}(amount: amt, count: n, extra: defAmt).write(o0)`,
            'render(o0)'
        ].join('\n')

        const direct = compile(directSrc)
        assert.deepEqual(direct.diagnostics, [])
        assert.ok(compileScene(direct))

        // Normal visible save preserves live let names
        const normalSaved = unparse(direct)
        assert.match(normalSaved, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*amount: amt[\\s\\S]*count: n[\\s\\S]*extra: defAmt`))

        // Full detachment removes all vars -> emits concrete values (omitting default extra=0.5)
        const detachedDirect = { ...direct, vars: [] }
        const detachedSaved = unparse(detachedDirect)
        assert.match(detachedSaved, new RegExp(`\\.${OP_NAME}\\(amount: 0\\.7, count: 4\\)`))
        assert.doesNotMatch(detachedSaved, /\b(?:amt|defAmt)\b/)
        const recompiledDirect = compile(detachedSaved)
        assert.deepEqual(recompiledDirect.diagnostics, [])
        assert.deepEqual(scalarValues(recompiledDirect), { amount: 0.7, count: 4, extra: 0.5 })
        assert.equal(unparse(recompiledDirect), detachedSaved)

        // Partial detachment keeps visible amt while falling back detached n
        const partialDetached = { ...direct, vars: direct.vars.filter(v => v.name === 'amt') }
        const partialSaved = unparse(partialDetached)
        assert.match(partialSaved, new RegExp(`\\.${OP_NAME}\\(amount: amt, count: 4\\)`))
        const recompiledPartial = compile(partialSaved)
        assert.deepEqual(recompiledPartial.diagnostics, [])
        assert.deepEqual(scalarValues(recompiledPartial), { amount: 0.7, count: 4, extra: 0.5 })
        assert.equal(unparse(recompiledPartial), partialSaved)

        // Saved filter expansion with declarations removed (both default and keepLetNames)
        const savedSrc = [
            'search filter',
            'let amt = 0.7',
            'let n = 4',
            `let fx = ${OP_NAME}(amount: amt, count: n)`,
            'scene(mesh("box")).fx().write(o0)',
            'render(o0)'
        ].join('\n')
        const savedCompiled = compile(savedSrc)
        assert.deepEqual(savedCompiled.diagnostics, [])
        const detachedSavedCall = unparse({ ...savedCompiled, vars: [] })
        assert.match(detachedSavedCall, new RegExp(`\\.${OP_NAME}\\(amount: 0\\.7, count: 4\\)`))
        const recompiledSaved = compile(detachedSavedCall)
        assert.deepEqual(recompiledSaved.diagnostics, [])
        assert.deepEqual(scalarValues(recompiledSaved), { amount: 0.7, count: 4, extra: 0.5 })
        assert.equal(unparse(recompiledSaved), detachedSavedCall)

        const detachedKeepLet = unparse({ ...savedCompiled, vars: [] }, {}, { keepLetNames: true })
        assert.equal(detachedKeepLet, detachedSavedCall)
    })

    it('preserves original scalar values when a saved filter let is shadowed before the call site', () => {
        const cases = [
            [
                'named shadowed float and int with unshadowed sibling',
                [
                    'search filter',
                    'let amt = 0.7',
                    'let n = 4',
                    'let keep = 0.8',
                    `let fx = ${OP_NAME}(amount: amt, count: n, extra: keep)`,
                    'let amt = 0.2',
                    'let n = 9',
                    'scene(mesh("box")).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*amount: 0\\.7[\\s\\S]*count: 4[\\s\\S]*extra: keep`),
                { amount: 0.7, count: 4, extra: 0.8 }
            ],
            [
                'positional shadowed float and int',
                [
                    'search filter',
                    'let amt = 0.7',
                    'let n = 4',
                    'let keep = 0.8',
                    `let fx = ${OP_NAME}(amt, n, keep)`,
                    'let amt = 0.2',
                    'let n = 9',
                    'scene(mesh("box")).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*amount: 0\\.7[\\s\\S]*count: 4[\\s\\S]*extra: keep`),
                { amount: 0.7, count: 4, extra: 0.8 }
            ],
            [
                'from() shadowed saved call',
                [
                    'search filter',
                    'let amt = 0.7',
                    'let n = 4',
                    `let fx = from(filter, ${OP_NAME}(amount: amt, count: n))`,
                    'let amt = 0.2',
                    'scene(mesh("box")).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.from\\(filter, ${OP_NAME}\\(amount: 0\\.7, count: n\\)\\)`),
                { amount: 0.7, count: 4, extra: 0.5 }
            ],
            [
                'partial application with shadowed first binding',
                [
                    'search filter',
                    'let amt = 0.7',
                    'let n = 4',
                    `let fx1 = ${OP_NAME}(amount: amt)`,
                    'let amt = 0.2',
                    'let fx2 = fx1(count: n)',
                    'scene(mesh("box")).fx2().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\(amount: 0\\.7, count: n\\)`),
                { amount: 0.7, count: 4, extra: 0.5 }
            ],
            [
                'rebound to non-numeric surface before call',
                [
                    'search filter',
                    'let amt = 0.7',
                    `let fx = ${OP_NAME}(amount: amt)`,
                    'let amt = o1',
                    'scene(mesh("box")).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\(amount: 0\\.7\\)`),
                { amount: 0.7, count: 1, extra: 0.5 }
            ],
            [
                'call-site override uses new shadowed binding while inherited shadowed arg stays literal',
                [
                    'search filter',
                    'let amt = 0.7',
                    'let n = 4',
                    `let fx = ${OP_NAME}(amount: amt, count: n)`,
                    'let amt = 0.2',
                    'let n = 9',
                    'scene(mesh("box")).fx(amount: amt).write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\(amount: amt, count: 4\\)`),
                { amount: 0.2, count: 4, extra: 0.5 }
            ],
            [
                'rebound AFTER call site keeps live bindings',
                [
                    'search filter',
                    'let amt = 0.7',
                    'let n = 4',
                    `let fx = ${OP_NAME}(amount: amt, count: n)`,
                    'scene(mesh("box")).fx().write(o0)',
                    'let amt = 0.2',
                    'let n = 9',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\(amount: amt, count: n\\)`),
                { amount: 0.7, count: 4, extra: 0.5 }
            ]
        ]

        for (const [label, src, pattern, expected] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], `${label}: expected zero diagnostics`)
            const saved = unparse(compiled)
            assert.match(saved, pattern, `${label}: unexpected saved output:\n${saved}`)
            const recompiled = compile(saved)
            assert.deepEqual(recompiled.diagnostics, [], `${label}: recompile diagnostics`)
            assert.deepEqual(scalarValues(recompiled), expected, `${label}: reopened scalar values must match`)
            assert.equal(unparse(recompiled), saved, `${label}: second save must be stable`)
        }
    })

    it('preserves explicit edits, keepLetNames, if-branch scoping, structured part controls, and clean step keys', () => {
        const src = [
            'search filter',
            'let amt = 0.7',
            'let n = 4',
            `let fx = ${OP_NAME}(amount: amt, count: n)`,
            'let amt = 0.2',
            'scene(mesh("box")).fx().write(o0)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const originalStepJson = JSON.stringify(step)

        assert.equal(Object.keys(step).includes('savedArgRefs'), false)
        assert.equal(Object.keys(step).includes('sourceArgValues'), false)

        // Explicit edit on shadowed saved call
        const editedShadowed = unparse(compiled, { [index]: { amount: 0.9 } })
        assert.match(editedShadowed, new RegExp(`\\.${OP_NAME}\\(amount: 0\\.9, count: n\\)`))
        assert.equal(unparse(compile(editedShadowed)), editedShadowed)

        // Explicit edit on detached direct/saved call
        const editedDetached = unparse({ ...compiled, vars: [] }, { [index]: { amount: 0.9 } })
        assert.match(editedDetached, new RegExp(`\\.${OP_NAME}\\(amount: 0\\.9, count: 4\\)`))
        assert.equal(unparse(compile(editedDetached)), editedDetached)

        // keepLetNames keeps .fx() on shadowed saved call and writes explicit override
        const kept = unparse(compiled, {}, { keepLetNames: true })
        assert.match(kept, /\.fx\(\)/)
        assert.deepEqual(scalarValues(compile(kept)), { amount: 0.7, count: 4, extra: 0.5 })
        const keptEdited = unparse(compiled, { [index]: { amount: 0.9 } }, { keepLetNames: true })
        assert.match(keptEdited, /\.fx\(amount: 0\.9\)/)

        // unparse must not mutate compiled step
        assert.equal(JSON.stringify(step), originalStepJson)

        // if-branch scoping preserves visible lets and falls back when detached
        const ifSrc = [
            'search filter',
            'let amt = 0.7',
            'let n = 4',
            'if (true) {',
            `  scene(mesh("box")).${OP_NAME}(amount: amt, count: n).write(o0)`,
            '}',
            'render(o0)'
        ].join('\n')
        const ifCompiled = compile(ifSrc)
        assert.deepEqual(ifCompiled.diagnostics, [])
        assert.match(unparse(ifCompiled), new RegExp(`\\.${OP_NAME}\\(amount: amt, count: n\\)`))
        const ifDetached = unparse({ ...ifCompiled, vars: [] })
        assert.match(ifDetached, new RegExp(`\\.${OP_NAME}\\(amount: 0\\.7, count: 4\\)`))
        assert.deepEqual(compile(ifDetached).diagnostics, [])

        // Structured part control remains untouched
        const partSrc = [
            'search filter',
            'let amt = 0.7',
            'let n = 4',
            `let fx = ${OP_NAME}(amount: amt, count: n)`,
            'part layer {',
            `    scene(mesh("box")).${OP_NAME}(amount: amt, count: n).fx().write(o0)`,
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const partCompiled = compile(partSrc)
        assert.deepEqual(partCompiled.diagnostics, [])
        const partSaved = unparse(partCompiled)
        assert.match(partSaved, new RegExp(`\\.${OP_NAME}\\(amount: amt, count: n\\)`))
        assert.match(partSaved, /\.fx\(\)/)
        assert.equal(unparse(compile(partSaved)), partSaved)
    })
})
