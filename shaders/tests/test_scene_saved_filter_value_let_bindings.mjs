import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

const OP_KEY = 'filter._diagSavedFilterValueLet'
const OP_NAME = '_diagSavedFilterValueLet'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'enabled', type: 'boolean', default: false },
        { name: 'tint', type: 'color', default: [1, 1, 1] },
        { name: 'v2', type: 'vec2', default: [0, 0] },
        { name: 'v3', type: 'vec3', default: [0, 0, 0] },
        { name: 'v4', type: 'vec4', default: [0, 0, 0, 1] },
        { name: 'arr', type: 'color', default: [1, 1, 1] },
        { name: 'amount', type: 'float', default: 0.5, min: 0, max: 1 }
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

function compiledValues(compiled) {
    const { step } = findFilterStep(compiled)
    return {
        enabled: step.args.enabled,
        tint: step.args.tint,
        v2: step.args.v2,
        v3: step.args.v3,
        v4: step.args.v4,
        arr: step.args.arr,
        amount: step.args.amount?.value ?? step.args.amount
    }
}

describe('saved scene filter call value let bindings', () => {
    it('preserves named boolean, color, vector, and array lets across saved-call expansion, retargeting, scalar controls, and part stability', () => {
        const src = [
            'search filter',
            'let flag = true',
            'let c = #ff8800',
            'let p2 = vec2(0.2, 0.8)',
            'let p3 = vec3(0.2, 0.4, 0.8)',
            'let p4 = vec4(0.1, 0.2, 0.3, 0.4)',
            'let a = [0.2, 0.4, 0.6]',
            'let amt = 0.7',
            `let fx = ${OP_NAME}(enabled: flag, tint: c, v2: p2, v3: p3, v4: p4, arr: a, amount: amt)`,
            'scene(mesh("box")).fx().write(o0)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        assert.ok(compileScene(compiled), 'compileScene should accept compiled scene with saved filter')

        const saved = unparse(compiled)
        assert.match(
            saved,
            new RegExp(
                `\\.${OP_NAME}\\([\\s\\S]*enabled: flag[\\s\\S]*tint: c[\\s\\S]*v2: p2[\\s\\S]*v3: p3[\\s\\S]*v4: p4[\\s\\S]*arr: a[\\s\\S]*amount: amt`
            )
        )

        const recompiled = compile(saved)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.equal(unparse(recompiled), saved)
        assert.deepEqual(compiledValues(recompiled), compiledValues(compiled))

        const retargeted = saved
            .replace('let flag = true', 'let flag = false')
            .replace('let c = #ff8800', 'let c = #00ff88')
            .replace('let p2 = vec2(0.2, 0.8)', 'let p2 = vec2(0.5, 0.25)')
            .replace('let p3 = vec3(0.2, 0.4, 0.8)', 'let p3 = vec3(0.9, 0.1, 0.2)')
            .replace('let p4 = vec4(0.1, 0.2, 0.3, 0.4)', 'let p4 = vec4(0.5, 0.6, 0.7, 0.8)')
            .replace('let a = [0.2, 0.4, 0.6]', 'let a = [0.8, 0.6, 0.4]')
            .replace('let amt = 0.7', 'let amt = 0.25')
        const recompiledRetargeted = compile(retargeted)
        assert.deepEqual(recompiledRetargeted.diagnostics, [])
        const values = compiledValues(recompiledRetargeted)
        assert.equal(values.enabled, false)
        assert.deepEqual(values.v2, [0.5, 0.25])
        assert.deepEqual(values.v3, [0.9, 0.1, 0.2])
        assert.deepEqual(values.v4, [0.5, 0.6, 0.7, 0.8])
        assert.deepEqual(values.arr, [0.8, 0.6, 0.4])
        assert.equal(values.amount, 0.25)
        assert.deepEqual(values.tint.slice(0, 3), [0, 1, 0x88 / 255])

        // Initial false boolean let must stay live instead of being omitted as default
        const falseBoolSrc = [
            'search filter',
            'let flag = false',
            `let fx = ${OP_NAME}(enabled: flag)`,
            'scene(mesh("box")).fx().write(o0)',
            'render(o0)'
        ].join('\n')
        const falseBoolCompiled = compile(falseBoolSrc)
        assert.deepEqual(falseBoolCompiled.diagnostics, [])
        const falseBoolSaved = unparse(falseBoolCompiled)
        assert.match(falseBoolSaved, new RegExp(`\\.${OP_NAME}\\(enabled: flag\\)`))
        assert.equal(unparse(compile(falseBoolSaved)), falseBoolSaved)

        // keepLetNames retains .fx()
        const kept = unparse(compiled, {}, { keepLetNames: true })
        assert.match(kept, /\.fx\(\)/)
        assert.equal(unparse(compile(kept), {}, { keepLetNames: true }), kept)

        // part stability control stays structured and keeps .fx()
        const partSrc = [
            'search filter',
            'let flag = true',
            'let c = #ff8800',
            `let fx = ${OP_NAME}(enabled: flag, tint: c)`,
            'part layer {',
            '    scene(mesh("box")).fx().write(o0)',
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const partCompiled = compile(partSrc)
        assert.deepEqual(partCompiled.diagnostics, [])
        const partSaved = unparse(partCompiled)
        assert.match(partSaved, /\.fx\(\)/)
        assert.equal(unparse(compile(partSaved)), partSaved)
    })

    it('preserves value lets for positional, from(), partial, aliased, mixed color/vector, and 2D saved calls', () => {
        const cases = [
            [
                'positional saved call',
                [
                    'search filter',
                    'let flag = true',
                    'let c = #ff8800',
                    'let p2 = vec2(0.2, 0.8)',
                    'let p3 = vec3(0.2, 0.4, 0.8)',
                    'let p4 = vec4(0.1, 0.2, 0.3, 0.4)',
                    'let a = [0.2, 0.4, 0.6]',
                    'let amt = 0.7',
                    `let fx = ${OP_NAME}(flag, c, p2, p3, p4, a, amt)`,
                    'scene(mesh("box")).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*enabled: flag[\\s\\S]*tint: c[\\s\\S]*v2: p2[\\s\\S]*v3: p3[\\s\\S]*v4: p4[\\s\\S]*arr: a[\\s\\S]*amount: amt`)
            ],
            [
                'from() saved call',
                [
                    'search filter',
                    'let flag = true',
                    'let p4 = vec4(0.1, 0.2, 0.3, 0.4)',
                    'let a = [0.2, 0.4, 0.6]',
                    `let fx = from(filter, ${OP_NAME}(enabled: flag, v4: p4, arr: a))`,
                    'scene(mesh("box")).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.from\\(filter, ${OP_NAME}\\([\\s\\S]*enabled: flag[\\s\\S]*v4: p4[\\s\\S]*arr: a`)
            ],
            [
                'named partial application chain',
                [
                    'search filter',
                    'let flag = true',
                    'let c = #ff8800',
                    'let p2 = vec2(0.2, 0.8)',
                    `let fx1 = ${OP_NAME}(enabled: flag)`,
                    'let fx2 = fx1(tint: c)',
                    'scene(mesh("box")).fx2(v2: p2).write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*enabled: flag[\\s\\S]*tint: c[\\s\\S]*v2: p2`)
            ],
            [
                'positional partial application chain',
                [
                    'search filter',
                    'let flag = true',
                    'let c = #ff8800',
                    'let p2 = vec2(0.2, 0.8)',
                    `let fx1 = ${OP_NAME}(flag)`,
                    'let fx2 = fx1(c)',
                    'scene(mesh("box")).fx2(p2).write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*enabled: flag[\\s\\S]*tint: c[\\s\\S]*v2: p2`)
            ],
            [
                'aliased saved call with vec3/vec4 color and hex vector bindings',
                [
                    'search filter',
                    'let c3 = vec3(0.2, 0.4, 0.6)',
                    'let h3 = #ff8800',
                    'let h4 = #ff880080',
                    `let fx = ${OP_NAME}(tint: c3, v3: h3, v4: h4)`,
                    'let alias = fx',
                    'scene(mesh("box")).alias().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tint: c3[\\s\\S]*v3: h3[\\s\\S]*v4: h4`)
            ],
            [
                '2D chain saved call',
                [
                    'search filter',
                    'let flag = true',
                    'let p3 = vec3(0.2, 0.4, 0.8)',
                    'let a = [0.2, 0.4, 0.6]',
                    `let fx = ${OP_NAME}(enabled: flag, v3: p3, arr: a)`,
                    'read(o1).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*enabled: flag[\\s\\S]*v3: p3[\\s\\S]*arr: a`)
            ]
        ]

        for (const [label, src, pattern] of cases) {
            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [], `${label}: expected zero diagnostics`)
            const saved = unparse(compiled)
            assert.match(saved, pattern, `${label}: expected live let names in saved output:\n${saved}`)
            const recompiled = compile(saved)
            assert.deepEqual(recompiled.diagnostics, [], `${label}: recompile diagnostics`)
            assert.equal(unparse(recompiled), saved, `${label}: second save must be stable`)
            assert.deepEqual(compiledValues(recompiled), compiledValues(compiled), `${label}: values must match`)
        }
    })

    it('respects shadowed rebindings before the call site and explicit call-site overrides', () => {
        // Rebinding lets BEFORE .fx() must keep compiled literals so recompiling preserves original values
        const reboundBeforeSrc = [
            'search filter',
            'let flag = true',
            'let c = #ff8800',
            'let p2 = vec2(0.2, 0.8)',
            'let p3 = vec3(0.2, 0.4, 0.8)',
            'let a = [0.2, 0.4, 0.6]',
            `let fx = ${OP_NAME}(enabled: flag, tint: c, v2: p2, v3: p3, arr: a)`,
            'let flag = false',
            'let c = #00ff00',
            'let p2 = vec2(0.9, 0.1)',
            'let a = [0.9, 0.1, 0.2]',
            'scene(mesh("box")).fx().write(o0)',
            'render(o0)'
        ].join('\n')
        const reboundBefore = compile(reboundBeforeSrc)
        assert.deepEqual(reboundBefore.diagnostics, [])
        const reboundBeforeSaved = unparse(reboundBefore)
        assert.match(reboundBeforeSaved, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*enabled: true[\\s\\S]*tint: #ff8800ff[\\s\\S]*v2: vec2\\(0\\.2, 0\\.8\\)[\\s\\S]*v3: p3[\\s\\S]*arr: \\[0\\.2, 0\\.4, 0\\.6\\]`))
        const reboundBeforeRecompiled = compile(reboundBeforeSaved)
        assert.deepEqual(reboundBeforeRecompiled.diagnostics, [])
        assert.deepEqual(compiledValues(reboundBeforeRecompiled), compiledValues(reboundBefore))
        assert.equal(unparse(reboundBeforeRecompiled), reboundBeforeSaved)

        // Rebinding AFTER .fx() keeps live names at the call site
        const reboundAfterSrc = [
            'search filter',
            'let flag = true',
            'let p2 = vec2(0.2, 0.8)',
            `let fx = ${OP_NAME}(enabled: flag, v2: p2)`,
            'scene(mesh("box")).fx().write(o0)',
            'let flag = false',
            'let p2 = vec2(0.9, 0.1)',
            'render(o0)'
        ].join('\n')
        const reboundAfter = compile(reboundAfterSrc)
        assert.deepEqual(reboundAfter.diagnostics, [])
        const reboundAfterSaved = unparse(reboundAfter)
        assert.match(reboundAfterSaved, new RegExp(`\\.${OP_NAME}\\(enabled: flag, v2: p2\\)`))
        assert.equal(unparse(compile(reboundAfterSaved)), reboundAfterSaved)

        // Call-site overrides (let override vs explicit literal matching saved value)
        const overrideLetSrc = [
            'search filter',
            'let flag = true',
            'let altFlag = false',
            'let p2 = vec2(0.2, 0.8)',
            `let fx = ${OP_NAME}(enabled: flag, v2: p2)`,
            'scene(mesh("box")).fx(enabled: altFlag).write(o0)',
            'render(o0)'
        ].join('\n')
        const overrideLet = compile(overrideLetSrc)
        assert.deepEqual(overrideLet.diagnostics, [])
        const overrideLetSaved = unparse(overrideLet)
        assert.match(overrideLetSaved, new RegExp(`\\.${OP_NAME}\\(enabled: altFlag, v2: p2\\)`))
        assert.equal(unparse(compile(overrideLetSaved)), overrideLetSaved)

        const overrideLitSrc = [
            'search filter',
            'let flag = true',
            'let p2 = vec2(0.2, 0.8)',
            `let fx = ${OP_NAME}(enabled: flag, v2: p2)`,
            'scene(mesh("box")).fx(enabled: true).write(o0)',
            'render(o0)'
        ].join('\n')
        const overrideLit = compile(overrideLitSrc)
        assert.deepEqual(overrideLit.diagnostics, [])
        const overrideLitSaved = unparse(overrideLit)
        assert.match(overrideLitSaved, new RegExp(`\\.${OP_NAME}\\(enabled: true, v2: p2\\)`))
        assert.equal(unparse(compile(overrideLitSaved)), overrideLitSaved)
    })

    it('honors unchanged override echoes, explicit overrides, keepLetNames, in-place edits, and clean public step keys', () => {
        const src = [
            'search filter',
            'let flag = true',
            'let c = #ff8800',
            'let p2 = vec2(0.2, 0.8)',
            'let p3 = vec3(0.2, 0.4, 0.8)',
            'let p4 = vec4(0.1, 0.2, 0.3, 0.4)',
            'let a = [0.2, 0.4, 0.6]',
            'let amt = 0.7',
            `let fx = ${OP_NAME}(enabled: flag, tint: c, v2: p2, v3: p3, v4: p4, arr: a, amount: amt)`,
            'scene(mesh("box")).fx().write(o0)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const originalStepJson = JSON.stringify(step)

        assert.equal(Object.keys(step).includes('savedArgRefs'), false)
        assert.equal(Object.keys(step).includes('sourceArgValues'), false)

        // Unchanged echoes preserve every live let name
        const echo = unparse(compiled, {
            [index]: {
                enabled: true,
                tint: '#ff8800ff',
                v2: [0.2, 0.8],
                v3: [0.2, 0.4, 0.8],
                v4: [0.1, 0.2, 0.3, 0.4],
                arr: [0.2, 0.4, 0.6]
            }
        })
        assert.match(
            echo,
            new RegExp(`\\.${OP_NAME}\\([\\s\\S]*enabled: flag[\\s\\S]*tint: c[\\s\\S]*v2: p2[\\s\\S]*v3: p3[\\s\\S]*v4: p4[\\s\\S]*arr: a[\\s\\S]*amount: amt`)
        )

        // Explicit host overrides replace only the edited parameters
        const overridden = unparse(compiled, {
            [index]: {
                enabled: false,
                v2: [0.9, 0.1],
                arr: [0.9, 0.1, 0.2]
            }
        })
        assert.match(
            overridden,
            new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tint: c[\\s\\S]*v2: vec2\\(0\\.9, 0\\.1\\)[\\s\\S]*v3: p3[\\s\\S]*v4: p4[\\s\\S]*arr: \\[0\\.9, 0\\.1, 0\\.2\\][\\s\\S]*amount: amt`)
        )
        assert.doesNotMatch(overridden, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*enabled:`))
        assert.equal(unparse(compile(overridden)), overridden)

        // keepLetNames honors unchanged echo vs explicit override
        const keptEcho = unparse(compiled, { [index]: { enabled: true, v2: [0.2, 0.8] } }, { keepLetNames: true })
        assert.match(keptEcho, /\.fx\(\)/)
        const keptOverride = unparse(compiled, { [index]: { enabled: false, v2: [0.9, 0.1] } }, { keepLetNames: true })
        assert.match(keptOverride, /\.fx\(enabled: false, v2: vec2\(0\.9, 0\.1\)\)/)

        // unparse must not mutate step
        assert.equal(JSON.stringify(step), originalStepJson)

        // In-place step mutation drops only mutated bindings
        step.args.v2 = [0.9, 0.1]
        step.args.enabled = false
        const mutated = unparse(compiled)
        assert.match(
            mutated,
            new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tint: c[\\s\\S]*v2: vec2\\(0\\.9, 0\\.1\\)[\\s\\S]*v3: p3[\\s\\S]*v4: p4[\\s\\S]*arr: a[\\s\\S]*amount: amt`)
        )
        assert.doesNotMatch(mutated, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*enabled:`))
    })
})
