import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { lex } from '../src/lang/lexer.js'
import { ops, registerOp } from '../src/lang/ops.js'
import { parse } from '../src/lang/parser.js'
import { analyzeSceneDependencies, registerStarterOps, validate } from '../src/lang/validator.js'

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url))

function registerTestOps() {
    if (!ops['synth.protoNoise']) {
        registerOp('synth.protoNoise', {
            name: 'protoNoise',
            args: [
                { name: 'freq', type: 'float', default: 1, min: 0, max: 10 },
                { name: 'amp', type: 'float', default: 0.5, min: 0, max: 1 },
                { name: 'octaves', type: 'float', default: 1, min: 0, max: 8 },
                { name: 'seed', type: 'int', default: 1, min: 0, max: 1000 },
            ],
        })
        registerStarterOps(['synth.protoNoise'])
    }
    if (!ops['filter.text']) {
        registerOp('filter.text', {
            name: 'text',
            args: [
                { name: 'text', type: 'string', default: 'hi' },
            ],
        })
    }
}

function withArrayPrototypePollution(keys, fn) {
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(Array.prototype, key)]
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const isIndex = typeof key === 'string' && /^\d+$/.test(key)
        Object.defineProperty(Array.prototype, key, isIndex
            ? {
                __proto__: null,
                configurable: true,
                get() { throw new Error(`poisoned Array.prototype[${key}] get`) },
                set() { throw new Error(`poisoned Array.prototype[${key}] set`) },
            }
            : {
                __proto__: null,
                configurable: true,
                writable: true,
                value() { throw new Error(`poisoned Array.prototype.${String(key)}`) },
            })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const key = saved[i][0]
            const desc = saved[i][1]
            if (desc) Object.defineProperty(Array.prototype, key, Object.assign(Object.create(null), desc))
            else delete Array.prototype[key]
        }
    }
}

test('validator.js loads module-level sets without Array.prototype[Symbol.iterator]', () => {
    const script = `
        import '../src/lang/validator.js'
        const orig = Array.prototype[Symbol.iterator]
        try {
            Array.prototype[Symbol.iterator] = () => { throw new Error('poisoned iterator') }
            const mod = await import('../src/lang/validator.js?fresh')
            console.log(typeof mod.validate)
        } finally {
            Array.prototype[Symbol.iterator] = orig
        }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'function')
})

test('validate() handles parts, lets, if/maybe branches, duplicate _ids, and unknown parts without Array.prototype hooks', () => {
    const source = `
search synth, filter
seed 7
let flag = true
part glow {
    let inner = 1
    read(o0, _id: "r1").write(o1)
    read(o0, _id: "r1").write(o2)
}
maybe(1) {
    use(glow, inner: 2)
}
maybe(0) {
    read(o0).write(o3)
}
if (flag) {
    read(o1).write(o0)
}
use(missingPart)
render(o0)
`
    const ast = parse(lex(source))
    const expected = validate(ast)

    let polluted
    const origFrom = Array.from
    try {
        Array.from = () => { throw new Error('poisoned Array.from') }
        withArrayPrototypePollution(['pop', 'at', 'sort', 'includes', 'map', 'filter', 'push', Symbol.iterator, '0', '1'], () => {
            polluted = validate(ast)
        })
    } finally {
        Array.from = origFrom
    }

    assert.equal(polluted.plans.length, expected.plans.length)
    assert.equal(polluted.diagnostics.length, expected.diagnostics.length)
    assert.ok(polluted.diagnostics.some(d => d.code === 'S010'))
    assert.ok(polluted.diagnostics.some(d => d.code === 'S012' && d.message.includes('glow')))
})

function validateWithEmptyMapIterator(source, method) {
    const ast = parse(lex(source))
    const original = Map.prototype[method]
    try {
        Map.prototype[method] = () => [][Symbol.iterator]()
        return validate(ast)
    } finally {
        Map.prototype[method] = original
    }
}

for (const scope of ['part', 'if']) {
    test(`scene bindings restore the outer let after ${scope} when Map.entries changes`, () => {
        const draw = 'scene(mesh("box", pos: [amount, 0, 0])).write(o0)'
        const block = scope === 'part' ? 'part layer' : 'if (true)'
        const source = `search synth, filter
let amount = 4
${block} {
    let amount = 8
    ${draw}
}
${scope === 'part' ? 'use(layer)' : ''}
${draw}
render(o0)`
        const { plans, diagnostics } = validateWithEmptyMapIterator(source, 'entries')
        assert.deepEqual(diagnostics, [])
        const position = plan => plan.chain[0].args._ast.args[0].kwargs.pos.elements[0].value
        assert.equal(position(plans[0].then.at(-1)), 8)
        assert.equal(position(plans[1]), 4)
    })
}

test('missing scene part retains declared names when Map.keys changes', () => {
    const source = `search synth, filter
part layer { scene(mesh("box")).write(o0) }
use(missing)
render(o0)`
    const { diagnostics } = validateWithEmptyMapIterator(source, 'keys')
    assert.deepEqual(diagnostics.map(d => [d.code, d.message, d.location]), [
        ['S012', "No part named 'missing'. Parts: layer", { line: 3, column: 1 }]
    ])
})

test('analyzeSceneDependencies schedules scenes and reports cycles without Array.prototype at/includes/iterator', () => {
    const plans = [
        {
            chain: [{ op: '_scene.scene', args: { _ast: { type: 'Call', name: 'surface', args: [{ type: 'OutputRef', name: 'o1' }] } } }],
            write: { kind: 'output', name: 'o0' },
        },
        {
            chain: [{ op: '_scene.scene', args: { _ast: { type: 'Call', name: 'surface', args: [{ type: 'OutputRef', name: 'o0' }] } } }],
            write: { kind: 'output', name: 'o1' },
        },
    ]
    const expected = analyzeSceneDependencies(plans)
    let polluted
    withArrayPrototypePollution(['at', 'includes', 'pop', 'sort', Symbol.iterator, '0', '1'], () => {
        polluted = analyzeSceneDependencies(plans)
    })
    assert.equal(polluted.order.length, expected.order.length)
    assert.equal(polluted.diagnostics.length, 1)
    assert.equal(polluted.diagnostics[0].code, 'S005')
})

test('validate() compiles call lets, string params, and Oscillator/Midi/Audio descriptors without Array.prototype pop/sort/includes', () => {
    registerTestOps()
    const source = `
search synth, filter
seed 11
let sine = 99
let base = protoNoise(freq: 1)
base(
    freq: osc(type: sine, min: 0.1, max: 0.9),
    amp: midi(mode: velocity, zone: 0),
    octaves: audio(band: 1)
).text(text: "ok").write(o0)
render(o0)
`
    const ast = parse(lex(source))
    const expected = validate(ast)

    let polluted
    const origFrom = Array.from
    try {
        Array.from = () => { throw new Error('poisoned Array.from') }
        withArrayPrototypePollution(['pop', 'sort', 'includes', 'push', '0', '1'], () => {
            polluted = validate(ast)
        })
    } finally {
        Array.from = origFrom
    }

    assert.equal(polluted.diagnostics.length, expected.diagnostics.length)
    assert.equal(polluted.diagnostics.length, 0)
    const args = polluted.plans[0].chain[0].args
    assert.equal(args.freq.type, 'Oscillator')
    assert.equal(args.freq.oscType, 0)
    assert.equal(args.amp.type, 'Midi')
    assert.equal(args.octaves.type, 'Audio')
    assert.equal(polluted.plans[0].chain[1].args.text, 'ok')
})

test('validation retains hidden result and step metadata with an inherited get', () => {
    registerTestOps()
    const program = parse(lex('search synth\nlet base = protoNoise()\nbase(freq: 4).write(o0)\nrender(o0)'))
    const old = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    let invalid, result
    try {
        Object.defineProperty(Object.prototype, 'get', {
            __proto__: null, configurable: true, value() { throw new Error('inherited descriptor getter') }
        })
        invalid = validate(null)
        result = validate(program)
    } finally {
        if (old) Object.defineProperty(Object.prototype, 'get', { __proto__: null, ...old })
        else delete Object.prototype.get
    }
    assert.equal(invalid.diagnostics[0].code, 'S001')
    assert.deepEqual(invalid.planOrder, [])
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.planOrder[0], result.plans[0])
    for (const item of [invalid, result]) {
        for (const name of ['letSources', 'compileDecisions', 'planOrder']) {
            assert.equal(Object.getOwnPropertyDescriptor(item, name).enumerable, false)
        }
    }
    const step = result.plans[0].chain[0]
    assert.equal(step.letCall, 'base')
    assert.equal(Object.getOwnPropertyDescriptor(step, 'sourceCall').enumerable, false)
})
