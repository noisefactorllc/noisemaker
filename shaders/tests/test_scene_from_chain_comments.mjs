import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { ops, registerOp } from '../src/lang/ops.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

const OP_KEY = 'synth.diagFilter'
const hadPrevious = Object.hasOwn(ops, OP_KEY)
const previousOp = hadPrevious ? ops[OP_KEY] : undefined

registerOp(OP_KEY, {
    name: 'diagFilter',
    args: [{ name: 'amount', type: 'float', default: 0.5 }],
})

after(() => {
    if (hadPrevious) ops[OP_KEY] = previousOp
    else delete ops[OP_KEY]
})

const ANNOTATED_WITH_DOT_MARKERS = `  /* pre-dot */
  . /* post-dot */ from /* o */ (/* n */ synth, /* c */ diagFilter(/* k */ amount: 0.7))`

const ANNOTATED_ONLY_FROM = '  .from /* o */ (/* n */ synth, /* c */ diagFilter(/* k */ amount: 0.7))'

const PLAIN_STEP = '  .from(synth, diagFilter(amount: 0.7))'

const PATHS = [
    [
        'compiled chain',
        (step) => `search filter
scene(mesh("box"))
${step}
  .write(o0)
render(o0)`,
    ],
    [
        'part chain',
        (step) => `search filter
part layer {
  scene(mesh("box"))
${step}
    .write(o0)
}
use(layer)
render(o0)`,
    ],
    [
        'maybe tail',
        (step) => `search filter
scene(mesh("box")) maybe(1) {
${step}
}.write(o0)
render(o0)`,
    ],
    [
        'subchain',
        (step) => `search filter
scene(mesh("box")).subchain(name: "s") {
${step}
}.write(o0)
render(o0)`,
    ],
]

function findDiagFilterStep(compiled) {
    const flat = []
    const walk = (plans) => {
        for (const plan of plans || []) {
            if (plan.chain) {
                for (const step of plan.chain) flat.push(step)
            }
            if (plan.then) walk(plan.then)
            if (plan.else) walk(plan.else)
        }
    }
    walk(compiled.plans)
    const index = flat.findIndex(step => step.op === OP_KEY)
    assert.ok(index >= 0, `expected ${OP_KEY} step in compiled plans`)
    return { index, step: flat[index] }
}

for (const [label, build] of PATHS) {
    test(`chained .from() in ${label} preserves pre-dot, post-dot, and leading from annotations across save and edit`, () => {
        const clean = compile(build(PLAIN_STEP))
        assert.deepEqual(clean.diagnostics, [])
        const cleanScene = compileScene(clean)
        const cleanSaved = unparse(clean)
        assert.ok(cleanSaved.includes('.from(synth, diagFilter(amount: 0.7))'), cleanSaved)
        assert.equal(unparse(compile(cleanSaved)), cleanSaved)

        for (const [variant, stepSource, prefixMarkers] of [
            ['with pre/post-dot markers', ANNOTATED_WITH_DOT_MARKERS, ['/* pre-dot */', '/* post-dot */']],
            ['without pre/post-dot markers', ANNOTATED_ONLY_FROM, []],
        ]) {
            const program = compile(build(stepSource))
            assert.deepEqual(program.diagnostics, [])
            assert.deepEqual(compileScene(program), cleanScene)
            const { index, step } = findDiagFilterStep(program)
            assert.equal(step.op, OP_KEY)

            for (const [overrides, expectedAmount] of [
                [{}, 0.7],
                [{ [index]: { amount: 0.8 } }, 0.8],
            ]) {
                const saved = unparse(program, overrides)
                const markers = [
                    ...prefixMarkers,
                    '/* o */',
                    '/* n */',
                    '/* c */',
                    '.from(synth, diagFilter(',
                    '/* k */',
                    `amount: ${expectedAmount}`,
                ]
                let lastPos = -1
                for (const marker of markers) {
                    assert.equal(saved.split(marker).length, 2, `expected ${marker} once in (${label}, ${variant}):\n${saved}`)
                    const pos = saved.indexOf(marker)
                    assert.ok(pos > lastPos, `expected ${marker} in source order in (${label}, ${variant}):\n${saved}`)
                    lastPos = pos
                }

                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                const reopenedStep = findDiagFilterStep(reopened).step
                assert.equal(reopenedStep.op, OP_KEY)
                assert.equal(reopenedStep.args.amount, expectedAmount)
                assert.deepEqual(compileScene(reopened), cleanScene)
                assert.equal(unparse(reopened), saved)
            }
        }
    })
}
