import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

const OP_KEY = 'filter._diagSavedFilterResourceLet'
const OP_NAME = '_diagSavedFilterResourceLet'

registerOp(OP_KEY, {
    name: OP_NAME,
    namespace: 'filter',
    args: [
        { name: 'tex', type: 'surface', default: 'none' },
        { name: 'vol', type: 'volume', default: 'none' },
        { name: 'geo', type: 'geometry', default: 'none' },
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

function compiledResourceTargets(compiled) {
    const { step } = findFilterStep(compiled)
    return {
        tex: step.args.tex?.name,
        vol: step.args.vol?.name,
        geo: step.args.geo?.name,
        amount: step.args.amount?.value ?? step.args.amount
    }
}

describe('saved scene filter call resource let bindings', () => {
    it('preserves named surface, volume, and geometry lets across saved-call expansion, retargeting, scalar controls, and part stability', () => {
        const src = [
            'search filter',
            'let src = o1',
            'let v = vol0',
            'let g = geo0',
            'let amt = 0.7',
            `let fx = ${OP_NAME}(tex: src, vol: v, geo: g, amount: amt)`,
            'scene(mesh("box")).write(o1).write3d(vol0, geo0).fx().write(o0)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        assert.ok(compileScene(compiled), 'compileScene should accept compiled scene with saved filter')

        const saved = unparse(compiled)
        assert.match(saved, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tex: src[\\s\\S]*vol: v[\\s\\S]*geo: g[\\s\\S]*amount: amt`))
        assert.doesNotMatch(saved, new RegExp(`\\.${OP_NAME}\\([^)]*\\b(?:o1|vol0|geo0)\\b`))

        const recompiled = compile(saved)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.equal(unparse(recompiled), saved)
        assert.deepEqual(compiledResourceTargets(recompiled), compiledResourceTargets(compiled))

        const retargeted = saved
            .replace('let src = o1', 'let src = o2')
            .replace('let v = vol0', 'let v = vol1')
            .replace('let g = geo0', 'let g = geo1')
            .replace('let amt = 0.7', 'let amt = 0.25')
        const recompiledRetargeted = compile(retargeted)
        assert.deepEqual(recompiledRetargeted.diagnostics, [])
        assert.deepEqual(compiledResourceTargets(recompiledRetargeted), {
            tex: 'o2',
            vol: 'vol1',
            geo: 'geo1',
            amount: 0.25
        })

        // keepLetNames keeps the saved-call name untouched
        const kept = unparse(compiled, {}, { keepLetNames: true })
        assert.match(kept, /\.fx\(\)/)
        assert.equal(unparse(compile(kept), {}, { keepLetNames: true }), kept)

        // part stability control stays structured and keeps .fx()
        const partSrc = [
            'search filter',
            'let src = o1',
            'let v = vol0',
            'let g = geo0',
            `let fx = ${OP_NAME}(tex: src, vol: v, geo: g)`,
            'part layer {',
            '    scene(mesh("box")).write(o1).write3d(vol0, geo0).fx().write(o0)',
            '}',
            'use(layer)',
            'render(o0)'
        ].join('\n')
        const partCompiled = compile(partSrc)
        assert.deepEqual(partCompiled.diagnostics, [])
        const partSaved = unparse(partCompiled)
        assert.match(partSaved, /\.fx\(\)/)
        assert.equal(unparse(compile(partSaved)), partSaved)

        // read() resource binding saved in a let stays live too
        const readLetSrc = [
            'search filter',
            'let r = read(o1)',
            `let fx = ${OP_NAME}(tex: r)`,
            'scene(mesh("box")).write(o1).fx().write(o0)',
            'render(o0)'
        ].join('\n')
        const readLetCompiled = compile(readLetSrc)
        assert.deepEqual(readLetCompiled.diagnostics, [])
        const readLetSaved = unparse(readLetCompiled)
        assert.match(readLetSaved, new RegExp(`\\.${OP_NAME}\\(tex: r\\)`))
        assert.equal(unparse(compile(readLetSaved)), readLetSaved)
    })

    it('preserves resource lets for positional, from(), partial, aliased, and 2D saved calls', () => {
        const cases = [
            [
                'positional saved call',
                [
                    'search filter',
                    'let src = o1',
                    'let v = vol0',
                    'let g = geo0',
                    'let amt = 0.7',
                    `let fx = ${OP_NAME}(src, v, g, amt)`,
                    'scene(mesh("box")).write(o1).write3d(vol0, geo0).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tex: src[\\s\\S]*vol: v[\\s\\S]*geo: g[\\s\\S]*amount: amt`)
            ],
            [
                'from() saved call',
                [
                    'search filter',
                    'let src = o1',
                    'let v = vol0',
                    'let g = geo0',
                    `let fx = from(filter, ${OP_NAME}(tex: src, vol: v, geo: g))`,
                    'scene(mesh("box")).write(o1).write3d(vol0, geo0).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.from\\(filter, ${OP_NAME}\\([\\s\\S]*tex: src[\\s\\S]*vol: v[\\s\\S]*geo: g`)
            ],
            [
                'named partial application chain',
                [
                    'search filter',
                    'let src = o1',
                    'let v = vol0',
                    'let g = geo0',
                    `let fx1 = ${OP_NAME}(tex: src)`,
                    'let fx2 = fx1(vol: v)',
                    'scene(mesh("box")).write(o1).write3d(vol0, geo0).fx2(geo: g).write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tex: src[\\s\\S]*vol: v[\\s\\S]*geo: g`)
            ],
            [
                'positional partial application chain',
                [
                    'search filter',
                    'let src = o1',
                    'let v = vol0',
                    'let g = geo0',
                    `let fx1 = ${OP_NAME}(src)`,
                    'let fx2 = fx1(v)',
                    'scene(mesh("box")).write(o1).write3d(vol0, geo0).fx2(g).write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tex: src[\\s\\S]*vol: v[\\s\\S]*geo: g`)
            ],
            [
                'aliased saved call',
                [
                    'search filter',
                    'let src = o1',
                    `let fx = ${OP_NAME}(tex: src)`,
                    'let alias = fx',
                    'scene(mesh("box")).write(o1).alias().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\(tex: src\\)`)
            ],
            [
                '2D chain saved call',
                [
                    'search filter',
                    'let src = o1',
                    `let fx = ${OP_NAME}(tex: src)`,
                    'read(o1).fx().write(o0)',
                    'render(o0)'
                ].join('\n'),
                new RegExp(`\\.${OP_NAME}\\(tex: src\\)`)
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
            assert.deepEqual(compiledResourceTargets(recompiled), compiledResourceTargets(compiled), `${label}: targets must match`)
        }
    })

    it('respects shadowed rebindings before the call site and explicit call-site overrides', () => {
        // Rebinding src BEFORE .fx() must keep literal o1 so recompiling does not silently retarget to o2
        const reboundBeforeSrc = [
            'search filter',
            'let src = o1',
            'let v = vol0',
            `let fx = ${OP_NAME}(tex: src, vol: v)`,
            'let src = o2',
            'scene(mesh("box")).write(o1).write(o2).write3d(vol0, geo0).fx().write(o0)',
            'render(o0)'
        ].join('\n')
        const reboundBefore = compile(reboundBeforeSrc)
        assert.deepEqual(reboundBefore.diagnostics, [])
        const reboundBeforeSaved = unparse(reboundBefore)
        assert.match(reboundBeforeSaved, new RegExp(`\\.${OP_NAME}\\(tex: o1, vol: v\\)`))
        const reboundBeforeRecompiled = compile(reboundBeforeSaved)
        assert.deepEqual(reboundBeforeRecompiled.diagnostics, [])
        assert.deepEqual(compiledResourceTargets(reboundBeforeRecompiled), compiledResourceTargets(reboundBefore))
        assert.equal(unparse(reboundBeforeRecompiled), reboundBeforeSaved)

        // Rebinding src AFTER .fx() still preserves src at the call site
        const reboundAfterSrc = [
            'search filter',
            'let src = o1',
            `let fx = ${OP_NAME}(tex: src)`,
            'scene(mesh("box")).write(o1).fx().write(o0)',
            'let src = o2',
            'render(o0)'
        ].join('\n')
        const reboundAfter = compile(reboundAfterSrc)
        assert.deepEqual(reboundAfter.diagnostics, [])
        const reboundAfterSaved = unparse(reboundAfter)
        assert.match(reboundAfterSaved, new RegExp(`\\.${OP_NAME}\\(tex: src\\)`))
        assert.equal(unparse(compile(reboundAfterSaved)), reboundAfterSaved)

        // Call-site overrides (let override vs explicit literal matching saved value)
        const overrideLetSrc = [
            'search filter',
            'let src = o1',
            'let alt = o2',
            'let v = vol0',
            `let fx = ${OP_NAME}(tex: src, vol: v)`,
            'scene(mesh("box")).write(o1).write(o2).write3d(vol0, geo0).fx(tex: alt).write(o0)',
            'render(o0)'
        ].join('\n')
        const overrideLet = compile(overrideLetSrc)
        assert.deepEqual(overrideLet.diagnostics, [])
        const overrideLetSaved = unparse(overrideLet)
        assert.match(overrideLetSaved, new RegExp(`\\.${OP_NAME}\\(tex: alt, vol: v\\)`))
        assert.equal(unparse(compile(overrideLetSaved)), overrideLetSaved)

        const overrideLitSrc = [
            'search filter',
            'let src = o1',
            'let v = vol0',
            `let fx = ${OP_NAME}(tex: src, vol: v)`,
            'scene(mesh("box")).write(o1).write3d(vol0, geo0).fx(tex: o1).write(o0)',
            'render(o0)'
        ].join('\n')
        const overrideLit = compile(overrideLitSrc)
        assert.deepEqual(overrideLit.diagnostics, [])
        const overrideLitSaved = unparse(overrideLit)
        assert.match(overrideLitSaved, new RegExp(`\\.${OP_NAME}\\(tex: o1, vol: v\\)`))
        assert.equal(unparse(compile(overrideLitSaved)), overrideLitSaved)
    })

    it('honors unchanged override echoes, explicit overrides, in-place edits, and keeps compiled step public keys clean', () => {
        const src = [
            'search filter',
            'let src = o1',
            'let v = vol0',
            'let g = geo0',
            'let amt = 0.7',
            `let fx = ${OP_NAME}(tex: src, vol: v, geo: g, amount: amt)`,
            'scene(mesh("box")).write(o1).write3d(vol0, geo0).fx().write(o0)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const { step, index } = findFilterStep(compiled)
        const originalStepJson = JSON.stringify(step)

        assert.equal(Object.keys(step).includes('savedArgRefs'), false)
        assert.equal(Object.keys(step).includes('sourceArgValues'), false)

        // Unchanged string echo preserves all live lets
        const echoStr = unparse(compiled, { [index]: { tex: 'o1', vol: 'vol0', geo: 'geo0' } })
        assert.match(echoStr, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tex: src[\\s\\S]*vol: v[\\s\\S]*geo: g[\\s\\S]*amount: amt`))

        // Unchanged ref-object echo preserves all live lets
        const echoRef = unparse(compiled, {
            [index]: {
                tex: { kind: 'output', name: 'o1' },
                vol: { kind: 'vol', name: 'vol0' },
                geo: { kind: 'geo', name: 'geo0' }
            }
        })
        assert.equal(echoRef, echoStr)

        // Explicit string override replaces only edited targets
        const overrideStr = unparse(compiled, { [index]: { tex: 'o2', vol: 'vol1' } })
        assert.match(overrideStr, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tex: o2[\\s\\S]*vol: vol1[\\s\\S]*geo: g[\\s\\S]*amount: amt`))
        assert.equal(unparse(compile(overrideStr)), overrideStr)

        // Explicit ref-object override replaces only edited targets
        const overrideRef = unparse(compiled, {
            [index]: {
                tex: { kind: 'output', name: 'o2' },
                geo: { kind: 'geo', name: 'geo1' }
            }
        })
        assert.match(overrideRef, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tex: o2[\\s\\S]*vol: v[\\s\\S]*geo: geo1[\\s\\S]*amount: amt`))
        assert.equal(unparse(compile(overrideRef)), overrideRef)

        // keepLetNames honors unchanged echo vs explicit override
        const keptEcho = unparse(compiled, { [index]: { tex: 'o1' } }, { keepLetNames: true })
        assert.match(keptEcho, /\.fx\(\)/)
        const keptOverride = unparse(compiled, { [index]: { tex: 'o2' } }, { keepLetNames: true })
        assert.match(keptOverride, /\.fx\(tex: o2\)/)

        // Compiled step must not be mutated by unparse()
        assert.equal(JSON.stringify(step), originalStepJson)

        // In-place step mutation drops only the mutated binding
        step.args.tex = { kind: 'output', name: 'o2' }
        const mutated = unparse(compiled)
        assert.match(mutated, new RegExp(`\\.${OP_NAME}\\([\\s\\S]*tex: o2[\\s\\S]*vol: v[\\s\\S]*geo: g[\\s\\S]*amount: amt`))
    })
})
