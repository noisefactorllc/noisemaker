import assert from 'node:assert/strict'
import { compile, lex, parse } from '../src/lang/index.js'
import { readFileSync } from 'node:fs'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { withEffectsMap } from '../src/runtime/registry.js'
import { clamp, isStarterOp, registerStarterOps, validate, withStarterOps } from '../src/lang/validator.js'
import { ops, registerOp, withOpsMap } from '../src/lang/ops.js'

registerOp('synth.noise', {
    name: 'noise',
    args: [
        { name: 'scale', type: 'float', default: 10 },
        { name: 'seed', type: 'float', default: 1 }
    ]
})

registerOp('filter.kaleid', {
    name: 'kaleid',
    args: [
        { name: 'nSides', type: 'float', default: 4 }
    ]
})

registerOp('filter.bloom', {
    name: 'bloom',
    args: [
        { name: 'intensity', type: 'float', default: 0.5 }
    ]
})

registerStarterOps(['synth.noise'])

let failed = 0

function test(name, code, check) {
    try {
        console.log(`Running test: ${name}`)
        const result = compile(code)
        check(result)
        console.log(`PASS: ${name}`)
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e)
        failed++
    }
}

process.on('exit', () => { if (failed > 0) process.exitCode = 1 })

test('effect skip resolves bindings and diagnoses non-boolean values',
    'search synth\nlet s = true\nnoise(_skip: s).write(o0)', result => {
        assert.equal(result.plans[0].chain[0].args._skip, true)
        assert.deepEqual(result.diagnostics, [])
        const invalid = compile('search synth\nnoise(_skip: 3).write(o0)')
        assert.ok(invalid.diagnostics.some(d => d.code === 'S001' && d.message.includes('_skip')))
        const draw = compile('search synth\nnoise(_skip: chance(0.5)).write(o0)')
        assert.deepEqual(draw.diagnostics.map(d => d.code), ['S013'])
    })

test('runtime conditions reject random calls', 'search synth\nlet c = () => rand(0, 1)\nif (c) { noise().write(o0) }', result => {
    assert.ok(result.diagnostics.some(d => d.code === 'S013'))
    assert.equal(result.plans[0].cond, false)
})

test('arithmetic condition nodes use their numeric result', 'search synth\nnoise().write(o0)', () => {
    const number = value => ({ type: 'Number', value })
    for (const [condition, expected] of [
        [{ type: 'Unary', op: '-', arg: number(2) }, true],
        [{ type: 'Binary', op: '*', left: number(2), right: number(4) }, true],
        [{ type: 'Binary', op: '-', left: number(2), right: number(2) }, false]
    ]) {
        const ast = parse(lex('search synth\nif (true) { noise().write(o0) }'))
        ast.plans[0].condition = condition
        const result = validate(ast)
        assert.equal(result.plans[0].cond, expected)
        assert.deepEqual(result.diagnostics, [])
        assert.ok(!result.draws)
    }
})

test('direct MIDI nodes diagnose incompatible zone selectors', 'search synth\nnoise().write(o0)', () => {
    for (const key of ['zone', 'members']) {
        const ast = parse(lex('search synth\nnoise(scale: midi(channel: 1)).write(o0)'))
        ast.plans[0].chain[0].kwargs.scale[key] = { type: 'Number', value: 1 }
        const { diagnostics } = validate(ast)
        assert.ok(diagnostics.some(d => d.code === 'S002' && d.message.includes('zone')))
    }
})

test('program camera array bindings keep the values at their declaration',
    'search synth\nlet x = 1\nlet p = [x, 0, 5]\nlet x = 3\ncamera(pos: p, target: [x, 0, 0])\nnoise().write(o0)', result => {
        assert.deepEqual(result.diagnostics, [])
        const { pos, target } = result.cameraStatement.call.kwargs
        assert.deepEqual(pos.elements.map(el => el.value), [1, 0, 5])
        assert.deepEqual(target.elements.map(el => el.value), [3, 0, 0])
    })

test('vector calls reject stray keywords and named float choices report clamping', 'search synth', () => {
    registerOp('synth.vectorChoice', {
        name: 'vectorChoice',
        args: [
            { name: 'amount', type: 'float', choices: { high: 3 }, min: 0, max: 1, default: 0 },
            { name: 'position', type: 'vec3', default: [0, 0, 0] },
            { name: 'tint', type: 'vec4', default: [0, 0, 0, 1] }
        ]
    })
    registerStarterOps(['synth.vectorChoice'])
    const result = compile('search synth\nvectorChoice(amount: high, position: vec3(1, 2, 3, stray: 4), tint: vec4(1, 2, 3, 4, stray: 5)).write(o0)')
    assert.deepEqual(result.diagnostics.map(d => d.code), ['S002', 'S002', 'S002'])
    const args = result.plans[0].chain[0].args
    assert.equal(args.amount, 1)
    assert.deepEqual(args.position, [0, 0, 0])
    assert.deepEqual(args.tint, [0, 0, 0, 1])
})

test('Valid Chain', 'search synth, filter\nnoise(10).write(o0)', (result) => {
    if (result.diagnostics.length > 0) {
        throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
    }
    if (result.plans.length !== 1) throw new Error('Expected 1 plan')
})

test('Unknown Function', 'search synth, filter\nunknown(10).write(o0)', (result) => {
    const diag = result.diagnostics.find(d => d.code === 'S001')
    if (!diag) throw new Error('Expected S001 (Unknown identifier)')
    // Verify the identifier name is included in the message
    if (!diag.identifier) throw new Error('Expected identifier field in diagnostic')
    if (diag.identifier !== 'unknown') throw new Error(`Expected identifier 'unknown', got '${diag.identifier}'`)
    if (!diag.message.includes('unknown')) throw new Error('Expected identifier name in message')
})

test('Missing Write', 'search synth, filter\nnoise(10)', (result) => {
    // S001 is the generic error for missing write(), S006 is more specific for starter chains
    // Without the effect registry loaded, we get S001
    const diag = result.diagnostics.find(d => d.code === 'S006' || d.code === 'S001')
    if (!diag) throw new Error('Expected S006 or S001 (Chain missing write)')
})

test('Argument Type Mismatch', 'search synth, filter\nnoise("string").write(o0)', (result) => {
    // Passing a string literal to a numeric param raises S001
    // ("String literal not allowed for numeric parameter '…'").
    const diag = result.diagnostics.find(d => d.code === 'S001')
    if (!diag) throw new Error('Expected S001 type-mismatch diagnostic, got: ' + JSON.stringify(result.diagnostics))
})

test('Illegal Chain Structure', 'search synth, filter\nbloom(0.5).write(o0)', (result) => {
    const diag = result.diagnostics.find(d => d.code === 'S005')
    if (!diag) throw new Error('Expected S005 (Illegal chain structure)')
})

// === Array literal — additive coercion for vec3/vec4 params ===

registerOp('synth.vecop', {
    name: 'vecop',
    args: [
        { name: 'pos3', type: 'vec3', default: [0, 0, 0] },
        { name: 'pos4', type: 'vec4', default: [0, 0, 0, 1] }
    ]
})
registerStarterOps(['synth.vecop'])

test('Array literal coerces to vec3 numeric array', 'search synth\nvecop(pos3: [0.1, 0.2, 0.3]).write(o0)', (result) => {
    if (result.diagnostics.length > 0) throw new Error('Unexpected diagnostics: ' + JSON.stringify(result.diagnostics))
    const args = result.plans[0].chain[0].args
    if (!(args.pos3?.[0] === 0.1 && args.pos3?.[1] === 0.2 && args.pos3?.[2] === 0.3)) {
        throw new Error('Wrong values: ' + JSON.stringify(args.pos3))
    }
})

test('Array literal coerces to vec4 numeric array', 'search synth\nvecop(pos4: [0.05, 0.5, 0.95, 1]).write(o0)', (result) => {
    if (result.diagnostics.length > 0) throw new Error('Diagnostics: ' + JSON.stringify(result.diagnostics))
    const args = result.plans[0].chain[0].args
    if (args.pos4.length !== 4 || args.pos4[0] !== 0.05 || args.pos4[3] !== 1) {
        throw new Error('Wrong: ' + JSON.stringify(args.pos4))
    }
})

test('Array literal — any length passes through unchanged', 'search synth\nvecop(pos3: [1, 2]).write(o0)', (result) => {
    // Length is NOT enforced. Whatever elements the source declared
    // get handed off to the runtime as-is.
    const args = result.plans[0].chain[0].args
    if (!Array.isArray(args.pos3)) throw new Error('Expected array, got: ' + JSON.stringify(args.pos3))
    if (args.pos3.length !== 2 || args.pos3[0] !== 1 || args.pos3[1] !== 2) {
        throw new Error('Expected [1, 2], got: ' + JSON.stringify(args.pos3))
    }
})

test('Existing vec3() Call still produces same value', 'search synth\nvecop(pos3: vec3(0.1, 0.2, 0.3)).write(o0)', (result) => {
    if (result.diagnostics.length > 0) throw new Error('Diagnostics: ' + JSON.stringify(result.diagnostics))
    const args = result.plans[0].chain[0].args
    if (args.pos3[0] !== 0.1 || args.pos3[1] !== 0.2 || args.pos3[2] !== 0.3) {
        throw new Error('Wrong: ' + JSON.stringify(args.pos3))
    }
})

test('Existing hex Color still produces same value for vec4', 'search synth\nvecop(pos4: #ff8800).write(o0)', (result) => {
    if (result.diagnostics.length > 0) throw new Error('Diagnostics: ' + JSON.stringify(result.diagnostics))
    const args = result.plans[0].chain[0].args
    if (args.pos4.length !== 4) throw new Error('Wrong arity: ' + JSON.stringify(args.pos4))
    // Hex #ff8800 → [1, 0x88/255, 0, 1.0]
    const expectR = 1
    const expectG = 0x88 / 255
    if (Math.abs(args.pos4[0] - expectR) > 1e-6 || Math.abs(args.pos4[1] - expectG) > 1e-6) {
        throw new Error('Hex color path changed: ' + JSON.stringify(args.pos4))
    }
})

// ---------------------------------------------------------------------------
// Mixed positional/keyword argument binding.
//
// Relaxing the "positional and keyword arguments are mutually exclusive" rule
// (needed so scene() can carry settings as keywords beside child nodes as
// positionals) left the binding loop indexing the dense positional list by
// parameter slot. Once a keyword fills a slot, every later positional shifts
// and falls off the end.
// ---------------------------------------------------------------------------

registerOp('filter.blur', {
    name: 'blur',
    args: [
        { name: 'amount', type: 'float', default: 0.1 },
        { name: 'angle', type: 'float', default: 0 },
        { name: 'quality', type: 'float', default: 1 }
    ]
})

registerOp('filter.tint', {
    name: 'tint',
    args: [
        { name: 'r', type: 'float', default: 1 },
        { name: 'g', type: 'float', default: 1 },
        { name: 'b', type: 'float', default: 1 },
        { name: 'alpha', type: 'float', default: 1 }
    ]
})

function argsOf(result, op) {
    const step = result.plans[0].chain.find(s => s.op === op)
    if (!step) throw new Error(`no '${op}' step in chain: ${result.plans[0].chain.map(s => s.op).join(', ')}`)
    return step.args
}

test('positional after keyword binds to the next unfilled slot',
    'search synth, filter\nnoise().blur(0.9, angle: 0.5, 4).write(o0)', (result) => {
        const a = argsOf(result, 'filter.blur')
        if (a.amount !== 0.9) throw new Error(`amount: expected 0.9, got ${a.amount}`)
        if (a.angle !== 0.5) throw new Error(`angle: expected 0.5, got ${a.angle}`)
        if (a.quality !== 4) throw new Error(`quality: expected 4, got ${a.quality} (positional was dropped)`)
    })

test('keyword first, then positionals fill remaining slots in order',
    'search synth, filter\nnoise().blur(angle: 0.5, 0.9, 4).write(o0)', (result) => {
        const a = argsOf(result, 'filter.blur')
        if (a.amount !== 0.9) throw new Error(`amount: expected 0.9, got ${a.amount}`)
        if (a.angle !== 0.5) throw new Error(`angle: expected 0.5, got ${a.angle}`)
        if (a.quality !== 4) throw new Error(`quality: expected 4, got ${a.quality}`)
    })

test('excess positional arguments are an error, and the call keeps its filled slots',
    'search synth, filter\nnoise().kaleid(4, 9, 9).write(o0)', (result) => {
        const diag = result.diagnostics.find(d => /too many|excess|positional/i.test(d.message || ''))
        if (!diag) {
            throw new Error(`Expected a diagnostic for excess positionals, got ${JSON.stringify(result.diagnostics)}`)
        }
        if (diag.code !== 'S009') throw new Error(`Expected S009, got ${diag.code}`)
        if (diag.severity !== 'error') throw new Error(`Expected an error, got ${diag.severity}`)
        if (diag.message !== "Too many positional arguments for kaleid(): 'kaleid' takes 1") {
            throw new Error(`Unexpected message: ${diag.message}`)
        }
        // S009 is the only error: the filled slots are not reported.
        const errors = result.diagnostics.filter(d => d.severity === 'error')
        if (errors.length !== 1 || errors[0] !== diag) throw new Error(`Expected S009 as the only error, got ${JSON.stringify(errors)}`)
        const a = argsOf(result, 'filter.kaleid')
        if (a.nSides !== 4) throw new Error(`nSides: expected 4, got ${a.nSides}`)
    })

test('hex color still splats across r/g/b when another keyword is present',
    'search synth, filter\nnoise().tint(#ff8000, alpha: 0.5).write(o0)', (result) => {
        const a = argsOf(result, 'filter.tint')
        if (Math.abs(a.r - 1) > 1e-6) throw new Error(`r: expected 1, got ${a.r}`)
        if (Math.abs(a.g - 0.502) > 0.01) throw new Error(`g: expected ~0.502, got ${a.g}`)
        if (Math.abs(a.b - 0) > 1e-6) throw new Error(`b: expected 0, got ${a.b}`)
        if (a.alpha !== 0.5) throw new Error(`alpha: expected 0.5, got ${a.alpha}`)
    })

// ---------------------------------------------------------------------------
// Scene names are only chain elements as `scene()` itself.
//
// camera/mesh/light/group/material/solid/surface/pbr/emit/environment are
// children *inside* a scene() call, preserved as AST and never reaching the
// chain loop. Letting them pass through at any chain position turned an
// "Unknown effect" typo into a silent no-op that renders nothing.
// ---------------------------------------------------------------------------

test('a scene child name used as a chain element is an unknown effect',
    'search synth, filter\nnoise().camera(fov: 60).write(o0)', (result) => {
        const diag = result.diagnostics.find(d => d.code === 'S001'
            && /camera/.test(d.message || '')
            && /only valid inside scene\(\)/.test(d.message || ''))
        if (!diag) throw new Error(`Expected S001 naming 'camera' and the scene() constraint, got ${JSON.stringify(result.diagnostics)}`)
    })

test('volume() used as a chain element is an unknown effect',
    'search synth, filter\nnoise().volume(vol0).write(o0)', (result) => {
        const diag = result.diagnostics.find(d => d.code === 'S001'
            && /volume/.test(d.message || '')
            && /only valid inside scene\(\)/.test(d.message || ''))
        if (!diag) throw new Error(`Expected S001 naming 'volume' and the scene() constraint, got ${JSON.stringify(result.diagnostics)}`)
    })

test('solid() with no synth in scope is still an unknown effect',
    'search filter\nsolid(r: 1).write(o0)', (result) => {
        const diag = result.diagnostics.find(d => d.code === 'S001'
            && /solid/.test(d.message || '')
            && /only valid inside scene\(\)/.test(d.message || ''))
        if (!diag) throw new Error(`Expected S001 naming 'solid' and the scene() constraint, got ${JSON.stringify(result.diagnostics)}`)
    })

// ---------------------------------------------------------------------------
// Diagnostics report a usable column.
//
// The parser writes `loc.col`; pushDiag read `loc.column`, so every location
// it built carried `column: undefined` and the demo UI printed "col undefined".
// ---------------------------------------------------------------------------

test('a diagnostic carries a numeric column',
    'search synth, filter\nnoise().bogusEffect(1).write(o0)', (result) => {
        const diag = result.diagnostics.find(d => d.code === 'S001')
        if (!diag) throw new Error(`Expected S001, got ${JSON.stringify(result.diagnostics)}`)
        if (!diag.location) throw new Error(`Expected a location on ${JSON.stringify(diag)}`)
        if (typeof diag.location.line !== 'number') throw new Error(`line: expected a number, got ${diag.location.line}`)
        if (typeof diag.location.column !== 'number') throw new Error(`column: expected a number, got ${diag.location.column}`)
    })

// ---------------------------------------------------------------------------
// A positional hex colour fills exactly the r/g/b slots no keyword claimed.
//
// The splat used to stand down entirely when g: or b: was present, dropping
// the Color into the float path: r clamped to 1, b left at its default, and a
// bogus S002 about 'r' on top. The colour the author typed simply vanished.
// ---------------------------------------------------------------------------

test('hex splat fills only the r/g/b slots no keyword claimed',
    'search synth, filter\nnoise().tint(#804020, g: 0.25).write(o0)', (result) => {
        const a = argsOf(result, 'filter.tint')
        if (Math.abs(a.r - 0.502) > 0.01) throw new Error(`r: expected ~0.502 from the hex, got ${a.r}`)
        if (a.g !== 0.25) throw new Error(`g: expected the keyword 0.25 to win, got ${a.g}`)
        if (Math.abs(a.b - 0.125) > 0.01) throw new Error(`b: expected ~0.125 from the hex, got ${a.b}`)
        if (result.diagnostics.length > 0) {
            throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
        }
    })

test('a bare hex splat still fills all three slots',
    'search synth, filter\nnoise().tint(#804020).write(o0)', (result) => {
        const a = argsOf(result, 'filter.tint')
        if (Math.abs(a.r - 0.502) > 0.01) throw new Error(`r: expected ~0.502, got ${a.r}`)
        if (Math.abs(a.g - 0.251) > 0.01) throw new Error(`g: expected ~0.251, got ${a.g}`)
        if (Math.abs(a.b - 0.125) > 0.01) throw new Error(`b: expected ~0.125, got ${a.b}`)
        if (result.diagnostics.length > 0) {
            throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
        }
    })

// ---------------------------------------------------------------------------
// scene() is a generator and must start its chain.
//
// Mid-chain it compiled clean and silently discarded the incoming surface, so
// `noise().scene(...).write(o0)` rendered the scene and threw the noise away
// with nothing said about it.
// ---------------------------------------------------------------------------

test('scene() mid-chain is diagnosed instead of eating its input',
    'search synth, filter\nnoise().scene(camera(fov: 60)).write(o0)', (result) => {
        const diag = result.diagnostics.find(d => d.code === 'S001' && /scene\(\)/.test(d.message || ''))
        if (!diag) throw new Error(`Expected S001 for a mid-chain scene(), got ${JSON.stringify(result.diagnostics)}`)
    })

test('a second scene() in the same chain is diagnosed',
    'search synth, filter\nscene(camera(fov: 60)).scene(camera(fov: 30)).write(o0)', (result) => {
        const diag = result.diagnostics.find(d => d.code === 'S001' && /scene\(\)/.test(d.message || ''))
        if (!diag) throw new Error(`Expected S001 for a second scene(), got ${JSON.stringify(result.diagnostics)}`)
    })

test('scene() itself still passes through to the scene compiler',
    'search synth, filter\nscene(camera(fov: 60)).write(o0)', (result) => {
        const step = result.plans[0].chain.find(s => s.op === '_scene.scene')
        if (!step) throw new Error(`Expected a _scene.scene step, got ${result.plans[0].chain.map(s => s.op).join(', ')}`)
        if (!step.args || !step.args._ast) throw new Error('Expected the original AST to be preserved on the step')
        if (result.diagnostics.length > 0) {
            throw new Error(`Expected a chain-initial scene() to be clean, got ${JSON.stringify(result.diagnostics)}`)
        }
    })

// ---------------------------------------------------------------------------
// `let` bindings inside an animation descriptor.
//
// substitute() rebuilds Oscillator nodes so a `let`-bound value reaches the
// descriptor's fields, but Midi and Audio nodes were returned untouched. The
// binding then never resolved: the 2D path's resolveMidiParam/resolveAudioParam
// see an Ident, return undefined, and fall back to the parameter's DEFAULT — so
// `let ch = 5; midi(channel: ch)` silently played channel 1. In a scene() the
// same node reaches the scene compiler and throws
// `midi() channel must be a number`.
// ---------------------------------------------------------------------------

registerOp('synth.descarg', {
    name: 'descarg',
    args: [{ name: 'scale', type: 'float', default: 1, min: 0, max: 100 }]
})
registerStarterOps(['synth.noise', 'synth.descarg'])

test('a let binding resolves inside midi()',
    'search synth\nlet ch = 5\ndescarg(scale: midi(channel: ch)).write(o0)', (result) => {
        const step = result.plans[0].chain.find(s => s.op === 'synth.descarg')
        const value = step.args.scale
        if (value?.type !== 'Midi') throw new Error(`Expected a Midi descriptor, got ${JSON.stringify(value)}`)
        if (value.channel !== 5) throw new Error(`Expected channel 5 from the let binding, got ${value.channel}`)
    })

test('a let binding resolves inside midi() mode',
    'search synth\nlet m = midiMode.gateNote\ndescarg(scale: midi(channel: 2, mode: m)).write(o0)', (result) => {
        const value = result.plans[0].chain.find(s => s.op === 'synth.descarg').args.scale
        if (value?.mode !== 1) throw new Error(`Expected midiMode.gateNote (1) from the let binding, got ${value?.mode}`)
    })

test('a let binding resolves inside audio()',
    'search synth\nlet lo = 0.25\ndescarg(scale: audio(band: audioBand.low, min: lo)).write(o0)', (result) => {
        const value = result.plans[0].chain.find(s => s.op === 'synth.descarg').args.scale
        if (value?.type !== 'Audio') throw new Error(`Expected an Audio descriptor, got ${JSON.stringify(value)}`)
        if (value.min !== 0.25) throw new Error(`Expected min 0.25 from the let binding, got ${value.min}`)
    })

// ---------------------------------------------------------------------------
// A positional hex colour splatting across an r/g/b triple.
//
// The splat was detected only when the 'r' slot was filled by that positional,
// so naming `r:` as a keyword stood the splat down: the Color fell through to
// the 'g' float slot, which defaulted g AND b and reported a bogus S002 about
// 'g'. The colour claims the whole triple; a keyword overrides its own member.
// ---------------------------------------------------------------------------

registerOp('synth.rgbprobe', {
    name: 'rgbprobe',
    args: [
        { name: 'r', type: 'float', default: 1, min: 0, max: 1 },
        { name: 'g', type: 'float', default: 1, min: 0, max: 1 },
        { name: 'b', type: 'float', default: 1, min: 0, max: 1 }
    ]
})

function rgbOf(result) {
    const step = result.plans[0].chain.find(s => s.op === 'synth.rgbprobe')
    return [step.args.r, step.args.g, step.args.b]
}
const HEX = [0x80 / 255, 0x40 / 255, 0x20 / 255]
const near = (a, b) => Math.abs(a - b) < 1e-9

for (const [call, expected] of [
    ['t()', HEX],
    ['t(_skip: false)', HEX],
    ['t(_id: "x")', HEX],
    ['t(g: 0.25)', [HEX[0], 0.25, HEX[2]]]
]) {
    test(`a let-bound hex colour keeps its components in ${call}`,
        `search synth\nlet t = rgbprobe(#804020)\nnoise().${call}.write(o0)`, (result) => {
            assert.deepEqual(result.diagnostics, [])
            const rgb = rgbOf(result)
            assert.ok(rgb.every((value, i) => near(value, expected[i])), `Expected ${expected}, got ${rgb}`)
        })
}

test('a positional hex colour splats across r/g/b',
    'search synth\nnoise().rgbprobe(#804020).write(o0)', (result) => {
        const [r, g, b] = rgbOf(result)
        if (!near(r, HEX[0]) || !near(g, HEX[1]) || !near(b, HEX[2])) {
            throw new Error(`Expected the hex components, got ${JSON.stringify([r, g, b])}`)
        }
        if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
    })

test('a g: keyword overrides only its own member of a splatted hex colour',
    'search synth\nnoise().rgbprobe(#804020, g: 0.25).write(o0)', (result) => {
        const [r, g, b] = rgbOf(result)
        if (!near(r, HEX[0]) || g !== 0.25 || !near(b, HEX[2])) {
            throw new Error(`Expected r/b from the hex and g from the keyword, got ${JSON.stringify([r, g, b])}`)
        }
        if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
    })

test('an r: keyword overrides only its own member of a splatted hex colour',
    'search synth\nnoise().rgbprobe(#804020, r: 0.25).write(o0)', (result) => {
        const [r, g, b] = rgbOf(result)
        if (r !== 0.25 || !near(g, HEX[1]) || !near(b, HEX[2])) {
            throw new Error(`Expected g/b from the hex and r from the keyword, got ${JSON.stringify([r, g, b])}`)
        }
        if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
    })

// ---------------------------------------------------------------------------
// Names inside an array literal.
//
// Outside scene() the elements of an array literal stay as written, as in
// 1.x: a name is not a number there, so the element is reported and binds 0.
// Inside scene() a name resolves to the value it had where the literal was
// written.
// ---------------------------------------------------------------------------

registerOp('synth.vecprobe', {
    name: 'vecprobe',
    args: [
        { name: 'v', type: 'vec3', default: [1, 1, 1] }
    ]
})

function expectNoMarks(result) {
    if (JSON.stringify(result.plans).includes('_resolvedElements')) {
        throw new Error('Expected no compiled plan to carry the resolved elements of an array literal')
    }
}

function expectNameIsNotANumber(result, expected) {
    expectNoMarks(result)
    const value = result.plans[0].chain.find(s => s.op === 'synth.vecprobe').args.v
    if (JSON.stringify(value) !== JSON.stringify(expected)) {
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`)
    }
    const diags = result.diagnostics
    if (diags.length !== 1 || diags[0].code !== 'S002' || diags[0].severity !== 'warning' ||
        diags[0].message !== "Array element must be a number for 'v' in vecprobe()") {
        throw new Error(`Expected one S002 warning about the element, got ${JSON.stringify(diags)}`)
    }
}

test('a let name inside an array literal is not a number outside scene()',
    'search synth\nlet a = 0.5\nnoise().vecprobe(v: [a, 1, 0.25]).write(o0)', (result) => {
        expectNameIsNotANumber(result, [0, 1, 0.25])
    })

test('a let name inside a positional array literal is not a number outside scene()',
    'search synth\nlet a = 0.5\nnoise().vecprobe([a, 1, 0.25]).write(o0)', (result) => {
        expectNameIsNotANumber(result, [0, 1, 0.25])
    })

test('a let name inside a let-bound array literal is not a number outside scene()',
    'search synth\nlet a = 0.5\nlet v = [a, 1, 0.25]\nnoise().vecprobe(v: v).write(o0)', (result) => {
        expectNameIsNotANumber(result, [0, 1, 0.25])
    })

test('an array literal that names its own let compiles outside scene()',
    'search synth\nlet p = [p, 0, 5]\nnoise().vecprobe(v: p).write(o0)', (result) => {
        expectNameIsNotANumber(result, [0, 0, 5])
    })

function scenePosition(result) {
    if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
    const step = result.plans[0].chain.find(s => s.scene)
    if (JSON.stringify(step.args).includes('_resolvedElements')) {
        throw new Error('Expected the scene AST to carry only the elements it uses')
    }
    const camera = step.args._ast.args.find(a => a.name === 'camera')
    return camera.kwargs.pos.elements.map(el => el.type === 'Number' ? el.value : el.type)
}

function expectScenePosition(result, expected) {
    const position = scenePosition(result)
    if (JSON.stringify(position) !== JSON.stringify(expected)) {
        throw new Error(`Expected camera position ${JSON.stringify(expected)}, got ${JSON.stringify(position)}`)
    }
}

test('a let name inside an array literal resolves inside scene()',
    'search synth\nlet x = 0.5\nscene(camera(pos: [x, 0, 5]), mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [0.5, 0, 5])
    })

test('a let-bound array literal resolves its names inside scene()',
    'search synth\nlet x = 0.5\nlet p = [x, 0, 5]\nscene(camera(pos: p), mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [0.5, 0, 5])
    })

test('a let-bound scene node resolves the names in its array literals',
    'search synth\nlet x = 0.5\nlet cam = camera(pos: [x, 0, 5])\nscene(cam, mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [0.5, 0, 5])
    })

test('a let-bound scene node called with more arguments resolves the names in its array literals',
    'search synth\nlet x = 0.5\nlet cam = camera(pos: [x, 0, 5])\nscene(cam(fov: 40), mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [0.5, 0, 5])
    })

test('a let-bound scene() resolves the names in its array literals',
    'search synth\nlet x = 0.5\nlet s = scene(camera(pos: [x, 0, 5]), mesh("sphere"))\ns().write(o0)', (result) => {
        expectScenePosition(result, [0.5, 0, 5])
    })

test('a let-bound array literal in scene() takes the value a later let gives its name',
    'search synth\nlet p = [x, 0, 5]\nlet x = 0.5\nscene(camera(pos: p), mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [0.5, 0, 5])
    })

test('a let-bound scene node takes the value a later let gives a name in its array literal',
    'search synth\nlet cam = camera(pos: [x, 0, 5], fov: f)\nlet x = 0.5\nlet f = 33\nscene(cam, mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [0.5, 0, 5])
    })

test('an array literal in scene() reads the earlier let of the name it is bound to',
    'search synth\nlet s = 2\nlet s = [s, s, s]\nscene(camera(pos: s), mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [2, 2, 2])
    })

test('an array literal that names its own let compiles inside scene() and keeps the name',
    'search synth\nlet p = [p, 0, 5]\nscene(camera(pos: p), mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, ['Ident', 0, 5])
    })

test('an object literal that names its own let compiles',
    'search synth\nlet m = { a: m }\nnoise().vecprobe(v: m).write(o0)', (result) => {
        if (result.plans.length !== 1) throw new Error('Expected the program to compile to one plan')
    })

registerOp('synth.vecsource', {
    name: 'vecsource',
    args: [
        { name: 'v', type: 'vec3', default: [1, 1, 1] }
    ]
})
registerStarterOps(['synth.vecsource'])

registerOp('filter.texprobe', {
    name: 'texprobe',
    args: [
        { name: 'tex', type: 'surface', default: 'none' }
    ]
})

test('the raw keywords of a let-bound call keep an array literal as written',
    'search synth, filter\nlet a = 0.5\nlet e = vecsource(v: [1, 8, a])\nnoise().texprobe(e).write(o0)', (result) => {
        expectNoMarks(result)
        const step = result.plans[0].chain.find(s => s.op === 'synth.vecsource')
        const written = step.rawKwargs.v.elements.map(el => el.type === 'Number' ? el.value : el.name)
        if (JSON.stringify(written) !== '[1,8,"a"]') {
            throw new Error(`Expected the elements as written, got ${JSON.stringify(step.rawKwargs.v)}`)
        }
        if (JSON.stringify(step.args.v) !== '[1,8,0]') throw new Error(`Expected [1,8,0], got ${JSON.stringify(step.args.v)}`)
    })

test('a returned array literal keeps only its elements as written',
    'search synth\nlet a = 0.5\nreturn [a, 2]', (result) => {
        expectNoMarks(result)
        const value = result.plans[0].value
        if (value.type !== 'ArrayLiteral' || value.elements[0].type !== 'Ident' || value.elements[1].value !== 2) {
            throw new Error(`Expected the literal as written, got ${JSON.stringify(value)}`)
        }
    })

// A program that does not name scene() leaves an array literal untouched, as
// 1.x does: its elements are not read until the literal is used.
registerOp('filter.vecfilter', {
    name: 'vecfilter',
    args: [
        { name: 'v', type: 'vec3', default: [1, 1, 1] }
    ]
})

test('an array literal that holds a chain is not read before it is used',
    'search synth, filter\nnoise().vecprobe(v: [read(o1).vecfilter(), 2, 3]).write(o0)', (result) => {
        expectNameIsNotANumber(result, [0, 2, 3])
    })

test('an unused let that holds an array literal with a chain reports nothing',
    'search synth, filter\nlet unused = [read(o1).vecfilter(), 2, 3]\nnoise().vecprobe(v: [1, 2, 3]).write(o0)', (result) => {
        if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
    })

{
    // The validator copies a node as text each time it reads one. Reading
    // every element of these literals doubles the text with each let.
    const lets = ['let a0 = [1, 2]']
    for (let i = 1; i <= 20; i++) lets.push(`let a${i} = [a${i - 1}, a${i - 1}]`)
    const stringify = JSON.stringify
    let copied = 0
    JSON.stringify = (...args) => {
        const text = stringify(...args)
        copied += text?.length ?? 0
        return text
    }
    try {
        test('array literals nested through lets are not read where no scene() takes them',
            `search synth\n${lets.join('\n')}\nnoise().vecprobe(v: [1, 2, 3]).write(o0)`, (result) => {
                JSON.stringify = stringify
                if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
                if (copied > 1000000) throw new Error(`Expected each let to be copied once, copied ${copied} characters`)
            })
    } finally {
        JSON.stringify = stringify
    }
}

// A 1.x program may use the name scene for a let of its own.
test('an array literal with a chain is not read in a program whose let is named scene',
    'search synth, filter\nlet scene = noise(3)\nscene().vecprobe(v: [read(o1).vecfilter(), 2, 3]).write(o0)', (result) => {
        expectNameIsNotANumber(result, [0, 2, 3])
    })

registerOp('filter.markprobe', {
    name: 'markprobe',
    args: [
        { name: 'positionalsByIndex', type: 'float', default: 0 },
        { name: '_resolvedElements', type: 'float', default: 0 }
    ]
})

test('an effect parameter may have the name of one of the validator\'s own marks',
    'search synth, filter\nnoise().markprobe(0.7, 0.8).write(o0)', (result) => {
        const args = result.plans[0].chain.find(s => s.op === 'filter.markprobe').args
        if (args.positionalsByIndex !== 0.7 || args._resolvedElements !== 0.8) {
            throw new Error(`Expected both arguments in the plan, got ${JSON.stringify(args)}`)
        }
    })

test('an array element the validator cannot read stays as written beside one it resolves',
    'search synth, filter\nlet x = 1\nscene(camera(pos: [x, read(o1).vecfilter(), 5]), mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [1, 'Chain', 5])
    })

test('an array literal in scene() keeps the value a name had where the literal was written',
    'search synth\nlet x = 0.25\nlet p = [x, 0, 5]\nlet x = 0.75\nscene(camera(pos: p), mesh("sphere")).write(o0)', (result) => {
        expectScenePosition(result, [0.25, 0, 5])
    })

// ---------------------------------------------------------------------------
// Positionals after a positional hex colour.
//
// A call with no keyword binds each positional to the slot at its own index,
// as in 1.x. A hex colour stands in the places of r, g and b, so the next
// slot takes the fourth positional and the two between bind to nothing. A
// call that also has keywords counts the colour as one positional.
// ---------------------------------------------------------------------------

registerOp('synth.rgbaprobe', {
    name: 'rgbaprobe',
    args: [
        { name: 'r', type: 'float', default: 1, min: 0, max: 1 },
        { name: 'g', type: 'float', default: 1, min: 0, max: 1 },
        { name: 'b', type: 'float', default: 1, min: 0, max: 1 },
        { name: 'a', type: 'float', default: 0.9, min: 0, max: 1 },
        { name: 'x', type: 'float', default: 0.8, min: 0, max: 1 }
    ]
})

function expectAfterColour(result, a, x) {
    const args = result.plans[0].chain.find(s => s.op === 'synth.rgbaprobe').args
    if (!near(args.r, HEX[0]) || !near(args.g, HEX[1]) || !near(args.b, HEX[2])) {
        throw new Error(`Expected r/g/b from the hex colour, got ${JSON.stringify(args)}`)
    }
    if (args.a !== a || args.x !== x) {
        throw new Error(`Expected a ${a} and x ${x}, got ${JSON.stringify(args)}`)
    }
    if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
}

test('the positional after a hex colour does not reach the slot after b',
    'search synth\nnoise().rgbaprobe(#804020, 0.5).write(o0)', (result) => {
        expectAfterColour(result, 0.9, 0.8)
    })

test('the fourth positional binds to the slot after the r/g/b of a hex colour',
    'search synth\nnoise().rgbaprobe(#804020, 0.5, 0.6, 0.7).write(o0)', (result) => {
        expectAfterColour(result, 0.7, 0.8)
    })

test('a let-bound hex colour stands in the places of r, g and b too',
    'search synth\nlet c = #804020\nnoise().rgbaprobe(c, 0.5, 0.6, 0.7, 0.3).write(o0)', (result) => {
        expectAfterColour(result, 0.7, 0.3)
    })

test('a meta keyword preserves the indexes of positionals after a let-bound colour',
    'search synth\nlet t = rgbaprobe(#804020, 0.5, 0.6, 0.7)\nnoise().t(_id: "x").write(o0)', (result) => {
        expectAfterColour(result, 0.7, 0.8)
    })

test('a hex colour is one positional in a call that also has keywords',
    'search synth\nnoise().rgbaprobe(#804020, 0.5, x: 0.3).write(o0)', (result) => {
        expectAfterColour(result, 0.5, 0.3)
    })

// ---------------------------------------------------------------------------
// A let-bound call with keywords, called with positionals.
//
// 1.x parses this, because the keywords and the positionals are written in
// two calls and meet only when the let is applied. There each positional
// belongs to the slot at its own index, and one whose slot a keyword holds
// binds to nothing. A call written in the mixed form binds its positionals in
// order to the slots no keyword holds.
// ---------------------------------------------------------------------------

registerOp('synth.slotprobe', {
    name: 'slotprobe',
    args: [
        { name: 'first', type: 'float', default: 10 },
        { name: 'second', type: 'float', default: 1 },
        { name: 'third', type: 'float', default: 4 }
    ]
})

function expectSlots(result, expected, diagnosticCodes = []) {
    const args = result.plans[0].chain.find(s => s.op === 'synth.slotprobe').args
    const slots = [args.first, args.second, args.third]
    if (JSON.stringify(slots) !== JSON.stringify(expected)) {
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(slots)}`)
    }
    const codes = result.diagnostics.map(d => d.code)
    if (JSON.stringify(codes) !== JSON.stringify(diagnosticCodes)) {
        throw new Error(`Expected diagnostics ${JSON.stringify(diagnosticCodes)}, got ${JSON.stringify(result.diagnostics)}`)
    }
}

test('a positional whose slot a let-bound keyword holds binds to nothing',
    'search synth\nlet n = slotprobe(first: 3)\nnoise().n(7).write(o0)', (result) => {
        expectSlots(result, [3, 1, 4])
    })

test('positionals applied to a let-bound call with a keyword bind by index',
    'search synth\nlet n = slotprobe(first: 3)\nnoise().n(7, 8).write(o0)', (result) => {
        expectSlots(result, [3, 8, 4])
    })

test('a let-bound keyword in a middle slot leaves the positionals at their own indexes',
    'search synth\nlet n = slotprobe(second: 3)\nnoise().n(7, 8, 9).write(o0)', (result) => {
        expectSlots(result, [7, 3, 9])
    })

test('a let-bound call applied through a second let still binds by index',
    'search synth\nlet n = slotprobe(first: 3)\nlet m = n(7)\nnoise().m(8, 9).write(o0)', (result) => {
        expectSlots(result, [3, 8, 9])
    })

// The merged call binds by index wherever its let is used afterwards: applied
// with no argument, held by another let, given as an argument, or merged into
// another let-bound call.
registerOp('synth.slotsource', {
    name: 'slotsource',
    args: [
        { name: 'first', type: 'float', default: 10 },
        { name: 'second', type: 'float', default: 1 },
        { name: 'third', type: 'float', default: 4 }
    ]
})
registerStarterOps(['synth.slotsource'])

registerOp('filter.surfprobe', {
    name: 'surfprobe',
    args: [
        { name: 'tex', type: 'surface', default: 'none' },
        { name: 'amount', type: 'float', default: 0.5 }
    ]
})

test('a read() chain as an argument reports the argument name at the value',
    'search synth, filter\nnoise().write(o1)\nnoise().surfprobe(tex: read(o1).bloom()).write(o0)', (result) => {
        assert.equal(result.diagnostics.length, 1)
        const [error] = result.diagnostics
        assert.match(error.code, /^S\d+$/)
        assert.equal(error.severity, 'error')
        assert.match(error.message, /\btex\b/)
        assert.deepEqual(error.location, { line: 3, column: 24 })
    })

test('an effect chain as a surface argument binds the result of its last effect',
    'search synth, filter\nnoise().surfprobe(tex: noise().bloom()).write(o0)', (result) => {
        assert.deepEqual(result.diagnostics, [])
        const chain = result.plans[0].chain
        const bloom = chain.find(step => step.op === 'filter.bloom')
        assert.deepEqual(argsOf(result, 'filter.surfprobe').tex, { kind: 'temp', index: bloom.temp })
    })

for (const [label, program] of [
    ['applied with no argument', 'let m = n(7, 8)\nm().write(o0)'],
    ['held by another let', 'let m = n(7, 8)\nlet k = m\nk().write(o0)'],
    ['given as a surface argument by name', 'let m = n(7, 8)\nnoise().surfprobe(tex: m).write(o0)'],
    ['given as a surface argument where it is written', 'noise().surfprobe(tex: n(7, 8)).write(o0)'],
    ['held inside another let-bound call', 'let b = surfprobe(tex: n(7, 8))\nnoise().b().write(o0)']
]) {
    test(`a let-bound call merged with positionals binds by index when it is ${label}`,
        `search synth, filter\nlet n = slotsource(first: 3)\n${program}`, (result) => {
            const args = result.plans[0].chain.find(s => s.op === 'synth.slotsource').args
            const slots = [args.first, args.second, args.third]
            if (JSON.stringify(slots) !== '[3,8,4]') throw new Error(`Expected [3,8,4], got ${JSON.stringify(slots)}`)
            if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
            if (JSON.stringify(result.plans).includes('positionalsByIndex')) {
                throw new Error('Expected no compiled plan to carry the mark of a merged call')
            }
        })
}

test('a scene node merged through a let carries no mark of the merge',
    'search synth\nlet m = mesh(pos: [1, 0, 0])\nscene(camera(), m("sphere")).write(o0)', (result) => {
        if (result.diagnostics.length > 0) throw new Error(`Expected no diagnostics, got ${JSON.stringify(result.diagnostics)}`)
        if (JSON.stringify(result.plans).includes('positionalsByIndex')) {
            throw new Error('Expected the scene AST to carry no mark of a merged call')
        }
    })

// A 1.x program may use the name scene for a let of its own.
test('a call of the name scene is applied to a let of that name that holds an effect',
    'search synth, filter\nlet b = surfprobe(amount: mesh)\nlet mesh = scene(first: 7)\nlet scene = slotsource(first: 2, second: b)\nnoise().b(scene, 3).write(o0)', (result) => {
        const step = result.plans[0].chain.find(s => s.op === 'synth.slotsource')
        const applied = step.rawKwargs.second.kwargs.amount.name
        if (applied !== 'slotsource') throw new Error(`Expected the call to become slotsource, as in 1.x, got ${applied}`)
        if (JSON.stringify(result.plans).includes('letApplied')) {
            throw new Error('Expected no compiled plan to carry the mark of an applied let')
        }
    })

test('a let that has the name of the effect it holds is applied to itself when given by name',
    'search synth, filter\nlet noise = noise(3)\nnoise(7).surfprobe(tex: noise).write(o0)', (result) => {
        const steps = result.plans[0].chain.filter(s => s.op === 'synth.noise').map(s => [s.args.scale, s.args.seed])
        if (JSON.stringify(steps) !== '[[3,7],[3,3]]') {
            throw new Error(`Expected the 1.x binding [[3,7],[3,3]], got ${JSON.stringify(steps)}`)
        }
    })

test('positionals past the last slot of a let-bound call are reported',
    'search synth\nlet n = slotprobe(first: 3)\nnoise().n(7, 8, 9, 10).write(o0)', (result) => {
        expectSlots(result, [3, 8, 9], ['S009'])
    })

test('a hex colour applied to a let-bound call with a keyword is not spread over r/g/b',
    'search synth\nlet t = rgbaprobe(x: 0.3)\nnoise().t(#804020).write(o0)', (result) => {
        const args = result.plans[0].chain.find(s => s.op === 'synth.rgbaprobe').args
        if (args.r !== 1 || args.g !== 1 || args.b !== 1 || args.a !== 0.9 || args.x !== 0.3) {
            throw new Error(`Expected the defaults for r/g/b/a and x from the keyword, got ${JSON.stringify(args)}`)
        }
        const diags = result.diagnostics
        if (diags.length !== 1 || diags[0].code !== 'S002' || diags[0].message !== "Argument out of range for 'r' in rgbaprobe()") {
            throw new Error(`Expected one S002 warning about r, got ${JSON.stringify(diags)}`)
        }
    })

test('a call written in the mixed form binds its positionals to the unfilled slots',
    'search synth\nnoise().slotprobe(first: 3, 7, 8).write(o0)', (result) => {
        expectSlots(result, [3, 7, 8])
    })

test('a let that holds a call written in the mixed form keeps that binding',
    'search synth\nlet n = slotprobe(first: 3, 7)\nnoise().n(8).write(o0)', (result) => {
        expectSlots(result, [3, 7, 8])
    })


// Observe ownership and traversal on the real validator without adding a
// testing interface to the browser module.
const validatorUrl = new URL('../src/lang/validator.js', import.meta.url)
const observedSource = readFileSync(validatorUrl, 'utf8')
    .replace(/from '(\.[^']+)'/g, (_, path) => `from '${new URL(path, validatorUrl).href}'`)
    .replace(/^ {4}Object\.defineProperty\(result, 'planOrder', .+$/m, `$&
    Object.defineProperty(result, 'observation', {
        value: { symbols, clone, useResolvedElements }
    })`)
const observedValidator = await import(`data:text/javascript,${encodeURIComponent(observedSource + '\n//# sourceURL=validator-observation.js')}`)
observedValidator.registerStarterOps(['synth.noise'])
const observe = source => observedValidator.validate(parse(lex(source)))

const observedLetSource = 'search synth\nlet amount = 3\nnoise(amount).write(o0)'
test('validator observation belongs to the completed plan when copying let scopes', observedLetSource, result => {
    const observed = observe(observedLetSource)
    assert.equal(Object.hasOwn(result, 'observation'), false)
    assert.equal(observed.observation.symbols.get('amount').value, 3)
    assert.deepEqual(observed.plans, result.plans)
})

function objectsIn(value, seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return seen
    seen.add(value)
    for (const child of Object.values(value)) objectsIn(child, seen)
    return seen
}

// The JSON round trip, except that a negative zero keeps its sign.
function jsonWithNegativeZeros(source) {
    const copy = JSON.parse(JSON.stringify(source))
    copy.first.value = -0
    copy.second.value = -0
    copy.array[3] = -0
    return copy
}

test('eager copies preserve internal references and JSON field normalization with fresh ownership', 'search synth', () => {
    const { clone } = observe('search synth\nscene().write(o0)').observation
    const child = { type: 'Number', value: -0, absent: undefined, nan: NaN, infinity: Infinity }
    Object.defineProperty(child, 'heldByLet', { value: true })
    const source = { first: child, second: child, array: [undefined, NaN, -Infinity, -0], omitted: undefined }
    Object.defineProperty(source, '__proto__', { value: { plain: true }, enumerable: true })
    const first = clone(source)
    const second = clone(source)
    assert.strictEqual(first.first, first.second)
    assert.deepEqual(first, jsonWithNegativeZeros(source))
    assert.equal(Object.getPrototypeOf(first), Object.prototype)
    assert.equal(Object.is(first.first.value, -0), true)
    assert.equal(Object.is(first.array[3], -0), true)
    assert.equal(Object.hasOwn(first.first, 'heldByLet'), false)
    assert.throws(() => clone({ big: 1n }), TypeError)
    for (const object of objectsIn(first)) {
        assert.equal(objectsIn(source).has(object), false)
        assert.equal(objectsIn(second).has(object), false)
    }
    first.first.value = 9
    assert.equal(Object.is(source.first.value, -0), true)
    assert.equal(Object.is(second.first.value, -0), true)
})

test('non-scene programs keep JSON round-trip eager copies with fresh ownership', 'search synth', () => {
    const { clone } = observe('search synth').observation
    const child = { type: 'Number', value: -0, absent: undefined, nan: NaN, infinity: Infinity }
    Object.defineProperty(child, 'heldByLet', { value: true })
    const source = { first: child, second: child, array: [undefined, NaN, -Infinity, -0], omitted: undefined }
    Object.defineProperty(source, '__proto__', { value: { plain: true }, enumerable: true })
    const first = clone(source)
    const second = clone(source)
    assert.notStrictEqual(first.first, first.second)
    assert.deepEqual(first, jsonWithNegativeZeros(source))
    assert.equal(Object.getPrototypeOf(first), Object.prototype)
    assert.equal(Object.is(first.first.value, -0), true)
    assert.equal(Object.is(first.array[3], -0), true)
    assert.equal(Object.hasOwn(first.first, 'heldByLet'), false)
    assert.throws(() => clone({ big: 1n }), TypeError)
    for (const object of objectsIn(first)) {
        assert.equal(objectsIn(source).has(object), false)
        assert.equal(objectsIn(second).has(object), false)
    }
    first.first.value = 9
    assert.equal(Object.is(source.first.value, -0), true)
    assert.equal(Object.is(second.first.value, -0), true)
})

test('resolved scene arrays do not traverse their discarded written elements', 'search synth', () => {
    const { useResolvedElements } = observe('search synth').observation
    const discarded = { type: 'Number' }
    Object.defineProperty(discarded, 'value', { enumerable: true, get() { throw new Error('visited discarded element') } })
    const actual = useResolvedElements({ type: 'ArrayLiteral', elements: [discarded], _resolvedElements: [{ type: 'Number', value: 7 }] })
    assert.deepEqual(actual, { type: 'ArrayLiteral', elements: [{ type: 'Number', value: 7 }] })
})

test('a read of a written nested array keeps linear physical ownership', 'search synth', () => {
    for (const depth of [8, 32, 64]) {
        const source = `search synth\nlet scene = noise(3)\nlet a = ${'['.repeat(depth)}0${']'.repeat(depth)}\nlet b = a\nscene().write(o0)`
        const { symbols } = observe(source).observation
        const a = objectsIn(symbols.get('a'))
        const b = objectsIn(symbols.get('b'))
        assert.equal([...b].filter(node => typeof node.type === 'string').length, depth * 2)
        for (const node of b) assert.equal(a.has(node), false)
    }
})

const literalLimitMessage = 'Array too large for scene(): the lets it names hold more than 4096 nodes'

function expectLiteralLimit(source, line, col) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    assert.throws(() => compileScene(result), {
        name: 'SyntaxError', message: `${literalLimitMessage} at line ${line} col ${col}`
    })
    return result
}

test('stored call incorporation counts both copies of resolved array nodes at the literal boundary', 'search synth', () => {
    for (const size of [1023, 1024]) {
        const source = `search synth\nlet k = noise(scale: [${Array(size).fill('0').join(',')}])\nlet p = [k(), k()]\nscene(camera(pos: p)).write(o0)`
        if (size === 1023) {
            const p = observe(source).observation.symbols.get('p')
            assert.equal(p._resolvedElements.length, 2)
        } else {
            expectLiteralLimit(source, 4, 19)
        }
    }
})

test('a saturated logical count rejects a physically shared nested value', 'search synth', () => {
    const source = `search synth\nlet a = ${'['.repeat(90)}0${']'.repeat(90)}\nlet p = [a]\nscene(camera(pos: p)).write(o0)`
    expectLiteralLimit(source, 4, 19)
})

test('a scene held by a let reports the argument that consumes its oversized value', 'search synth', () => {
    const source = `search synth\nlet k = noise(scale: [${Array(1024).fill('0').join(',')}])\nlet p = [k(), k()]\nlet held = scene(camera(pos: p))\nheld().write(o0)`
    expectLiteralLimit(source, 4, 30)
})

test('over-limit arrays remain written outside scene and retain their refusal after rebinding', 'search synth', () => {
    const declarations = `search synth\nlet scene = noise(3)\nlet k = noise(scale: [${Array(1024).fill('0').join(',')}])\nlet p = [k(), k()]\nlet k = 1\nlet q = p`
    const result = observe(`${declarations}\nreturn q`)
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.observation.symbols.get('p')._resolvedElements, undefined)
    assert.equal(result.observation.symbols.get('q')._resolvedElements, undefined)
    assert.deepEqual(result.plans[0].value.elements.map(node => node.name), ['k', 'k'])
    assert.equal(JSON.stringify(result.plans).includes('_sceneLiteral'), false)
    expectLiteralLimit(`${declarations.replace('let scene = noise(3)\n', '')}\nscene(camera(pos: q)).write(o0)`, 6, 19)
})

test('object literal reads preserve eager properties and report only on scene consumption', 'search synth', () => {
    const declarations = `search synth\nlet k = noise(scale: [${Array(1024).fill('0').join(',')}])\nlet p = { x: k(), y: k() }`
    expectLiteralLimit(`${declarations}\nscene(camera(pos: p)).write(o0)`, 4, 19)
    const result = compile(`${declarations}\nlet scene = noise(3)\nscene().write(o0)\nreturn p`)
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(Object.values(result.plans[1].value.properties).map(node => node.name), ['noise', 'noise'])
})

test('object literal reads preserve eager array bindings and report only on scene consumption', 'search synth', () => {
    const declarations = `search synth\nlet a = [${Array(1024).fill('0').join(',')}]\nlet p = { x: a, y: a }`
    expectLiteralLimit(`${declarations}\nscene(camera(pos: p)).write(o0)`, 4, 19)
    const result = compile(`${declarations}\nlet scene = noise(3)\nscene().write(o0)\nreturn p`)
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(Object.values(result.plans[1].value.properties).map(node => [node.type, node.elements?.length]), [
        ['ArrayLiteral', 1024], ['ArrayLiteral', 1024]
    ])
})

test('bounded nested array resolution still copies later object properties eagerly', 'search synth', () => {
    const reads = `[${Array(3).fill('b').join(',')}]`
    for (const x of [reads, `noise(scale: ${reads})`]) {
        const declarations = `search synth\nlet a = [${Array(512).fill('0').join(',')}]\nlet b = [a, a]\nlet k = noise(3)\nlet p = { x: ${x}, y: k() }`
        expectLiteralLimit(`${declarations}\nscene(camera(pos: p)).write(o0)`, 6, 19)
        const result = observe(`${declarations}\nlet scene = noise(3)\nscene().write(o0)\nreturn p`)
        assert.deepEqual(result.diagnostics, [])
        const p = result.observation.symbols.get('p')
        const array = p.properties.x.type === 'Call' ? p.properties.x.kwargs.scale : p.properties.x
        assert.equal(array._resolvedElements, undefined)
        assert.equal(result.plans[1].value.properties.y.name, 'noise')
    }
})

for (const read of ['direct', 'rebound', 'nested']) {
    test(`limited objects resolve late bindings on ${read} non-scene reads`, 'search synth', () => {
        for (const late of ['later', 'later()']) {
            const declarations = `search synth\nlet a = [${Array(1024).fill('0').join(',')}]\nlet q = { x: a, y: a, z: ${late} }\nlet later = noise(7)`
            const binding = read === 'direct' ? '' : read === 'rebound' ? '\nlet r = q' : '\nlet r = { p: q }'
            const name = read === 'direct' ? 'q' : 'r'
            const result = compile(`${declarations}${binding}\nlet scene = noise(3)\nscene().write(o0)\nreturn ${name}`)
            assert.deepEqual(result.diagnostics, [])
            const value = result.plans[1].value
            const object = read === 'nested' ? value.properties.p : value
            assert.equal(object.properties.z.type, 'Call')
            assert.equal(object.properties.z.name, 'noise')
            expectLiteralLimit(`${declarations}${binding}\nscene(camera(pos: ${name})).write(o0)`, read === 'direct' ? 5 : 6, 19)
        }
    })
}

test('nested literals share the outer read budget and mark the written argument', 'search synth', () => {
    const source = `search synth\nlet k = noise(scale: [${Array(1024).fill('0').join(',')}])\nscene(camera(pos: [[k()], [k()]])).write(o0)`
    expectLiteralLimit(source, 3, 19)
})

test('a scene passed to a surface argument retains the consuming array position through substitution', 'search synth', () => {
    const source = `search synth, filter
let a2 = 1.85
noise(scale: a2).write(o1)
let a3 = [a1, a0]
let a1 = [osc(type: oscKind.sine, min: audio(band: audioBand.low, min: 1), max: audio(band: audioBand.low, min: a0))]
let a0 = {p: [a2, [a0, 0.45], [a0, a0]], q: [a0, 0/0]}
let a0 = a0([osc(type: oscKind.sine, min: a3, max: 0.94), 0.14])
noise().texprobe(scene(camera(pos: a3), a0)).write(o0)`
    expectLiteralLimit(source, 8, 36)
})

test('a scene passed to a surface argument retains the consuming call position through substitution', 'search synth', () => {
    const source = `search synth, filter
let a0 = a1
let a0 = 0.93
let a1 = a1([audio(band: audioBand.low, min: 1.69), a1, [3, 1.99]])
let a0 = a1
noise(scale: a0).write(o1)
let a1 = a0
let a0 = [[3, [a0, a1], [a1, a0, 0.26]]]
noise(scale: a1).write(o1)
noise().texprobe(scene(camera(pos: a1), a0)).write(o0)`
    const result = compile(source)
    assert.deepEqual(result.diagnostics.map(diagnostic => diagnostic.code), ['S002', 'S002'])
    assert.throws(() => compileScene(result), {
        name: 'SyntaxError', message: `${literalLimitMessage} at line 10 col 36`
    })
})

test('a scene passed to a surface argument reports an oversized positional value at its use', 'search synth', () => {
    const source = `search synth, filter
let a1 = [[{p: a1}], a0]
let a0 = 6
let a0 = a0
let a0 = group([{p: a1}, [4, a0]], [4, [1, a0], [a1, 0.59]])
let a1 = a1(noise(scale: noise(scale: a0)))
let a1 = noise(scale: a0)
let a0 = 0
noise().texprobe(scene(camera(pos: a0), a1)).write(o0)`
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    assert.throws(() => compileScene(result), {
        name: 'SyntaxError', message: `${literalLimitMessage} at line 9 col 41`
    })
})

test('a whole scene alias retains the written positions inside the scene', 'search synth', () => {
    const declarations = `search synth, filter\nlet k = noise(scale: [${Array(1024).fill('0').join(',')}])\nlet p = [k(), k()]`
    expectLiteralLimit(`${declarations}\nlet held = scene(camera(pos: p))\nnoise().texprobe(held).write(o0)`, 4, 30)
    expectLiteralLimit(`${declarations}\nlet sc1 = scene(camera(pos: p))\nlet sc2 = sc1\nnoise().texprobe(sc2).write(o0)`, 4, 29)
    expectLiteralLimit(`${declarations}\nlet held = scene(camera(), mesh("box", pos: p).material(pbr()))\nnoise().texprobe(held).write(o0)`, 4, 45)
})

test('scene helper calls retain their consuming positions when lowered outside the scene', 'search synth', () => {
    const declarations = `search synth, filter\nlet k = noise(scale: [${Array(1024).fill('0').join(',')}])\nlet p = [k(), k()]\nlet g = group(mesh("box", pos: p))`
    expectLiteralLimit(`${declarations}\nnoise().texprobe(scene(camera(), g())).write(o0)`, 5, 34)
    expectLiteralLimit(`${declarations}\nlet held = scene(camera(), g())\nheld().write(o0)`, 5, 28)
    expectLiteralLimit(`${declarations}\nlet myOp = texprobe(scene(camera(), g()))\nnoise().myOp().write(o0)`, 5, 37)
})

test('scene helper chain steps retain their consuming positions through repeated substitution', 'search synth', () => {
    const declarations = `search synth, filter\nlet k = noise(scale: [${Array(1024).fill('0').join(',')}])\nlet p = [k(), k()]`
    expectLiteralLimit(`${declarations}\nlet m = mesh("box", pos: p)\nnoise().texprobe(scene(camera(), m().material(pbr()))).write(o0)`, 5, 34)
    expectLiteralLimit(`${declarations}\nlet mat = material(pbr(albedo: p))\nnoise().texprobe(scene(camera(), mesh("box").mat())).write(o0)`, 5, 46)
})

test('separate outer literals in one let each keep the complete allowed result', 'search synth', () => {
    const meshes = Array(1400).fill('mesh("box", pos: [x, x, x])').join(', ')
    const valid = compile(`search synth\nlet x = 1\nlet assembly = group(${meshes})\nscene(camera(), assembly).write(o0)`)
    assert.deepEqual(valid.diagnostics, [])
    const ir = compileScene(valid)
    assert.equal(ir.nodes.length, 1401)
    for (const mesh of ir.nodes.slice(1)) assert.deepEqual(mesh.transform.position, [1, 1, 1])
    const source = `search synth\nlet k = noise(scale: [${Array(1023).fill('0').join(',')}])\nlet c = group(pos: [k(), k()], scale: [k(), k()])\nlet tooLarge = [c]\nscene(camera(), mesh("sphere", pos: tooLarge)).write(o0)`
    const c = observe(source).observation.symbols.get('c')
    assert.equal(c.kwargs.pos._resolvedElements.length, 2)
    assert.equal(c.kwargs.scale._resolvedElements.length, 2)
    assert.equal(c.kwargs.pos._resolvedElements[0].kwargs.scale.elements.length, 1023)
    assert.equal(c.kwargs.scale._resolvedElements[1].kwargs.scale.elements.length, 1023)
    expectLiteralLimit(source, 5, 37)
})

test('non-finite division results emit diagnostics and restore finite defaults across float, vec3, vec4, and color', 'search synth', () => {
    registerOp('synth.nonFiniteProbe', {
        name: 'nonFiniteProbe',
        args: [
            { name: 'f', type: 'float', default: 1.5 },
            { name: 'dependent', type: 'float', default: 3, defaultFrom: 'f' },
            { name: 'fb', type: 'float', default: 2.5, min: 0, max: 10 },
            { name: 'v3', type: 'vec3', default: [0.1, 0.2, 0.3] },
            { name: 'v4', type: 'vec4', default: [0.1, 0.2, 0.3, 1] },
            { name: 'col', type: 'color', default: [0.25, 0.5, 0.75] }
        ]
    })
    registerStarterOps(['synth.nonFiniteProbe'])

    const ref = compile('search synth\nlet z = 1 / 0\nnonFiniteProbe(f: 4, dependent: z).write(o0)\nrender(o0)')
    assert.deepEqual(ref.diagnostics.map(d => d.code), ['S002'])
    assert.deepEqual(ref.plans[0].chain[0].args.dependent, { _varRef: 'z', value: 4 })

    const cases = [
        ['nonFiniteProbe(f: 0, dependent: 1 / 0)', 'dependent', 0],
        ['nonFiniteProbe(col: vec4(1 / 0, 0 / 0, 0, 1))', 'col', [0.25, 0.5, 0.75]],
        ['nonFiniteProbe(f: 1 / 0)', 'f', 1.5],
        ['nonFiniteProbe(f: -1 / 0)', 'f', 1.5],
        ['nonFiniteProbe(f: 0 / 0)', 'f', 1.5],
        ['nonFiniteProbe(fb: 1 / 0)', 'fb', 2.5],
        ['nonFiniteProbe(fb: 0 / 0)', 'fb', 2.5],
        ['nonFiniteProbe(v3: vec3(1 / 0, 0 / 0, 1))', 'v3', [0.1, 0.2, 0.3]],
        ['nonFiniteProbe(v4: vec4(1 / 0, 0 / 0, 1, 1))', 'v4', [0.1, 0.2, 0.3, 1]],
        ['nonFiniteProbe(col: [1 / 0, 0 / 0, 0])', 'col', [0.25, 0.5, 0.75]],
        ['nonFiniteProbe(col: vec3(1 / 0, 0 / 0, 0))', 'col', [0.25, 0.5, 0.75]],
        ['nonFiniteProbe(f: 1 / randInt(0, 0))', 'f', 1.5],
        ['nonFiniteProbe(fb: 0 / randInt(0, 0))', 'fb', 2.5],
        ['nonFiniteProbe(v3: vec3(1 / randInt(0, 0), 0, 1))', 'v3', [0.1, 0.2, 0.3]],
        ['nonFiniteProbe(v4: vec4(0 / randInt(0, 0), 0, 1, 1))', 'v4', [0.1, 0.2, 0.3, 1]],
        ['nonFiniteProbe(col: [1 / randInt(0, 0), 0, 0])', 'col', [0.25, 0.5, 0.75]]
    ]

    for (const [expr, key, expected] of cases) {
        const res = compile(`search synth\nseed 1\n${expr}.write(o0)\nrender(o0)`)
        assert.ok(res.diagnostics.length > 0, `${expr}: expected diagnostic`)
        for (const d of res.diagnostics) {
            assert.doesNotMatch(d.message || '', /clamped to NaN/, `${expr}: must not emit clamped to NaN`)
        }
        const got = res.plans?.[0]?.chain?.[0]?.args?.[key]
        assert.deepEqual(got, expected, `${expr}: expected finite default for ${key}, got ${JSON.stringify(got)}`)
        if (Array.isArray(expected)) {
            assert.ok(got.every(Number.isFinite), `${expr}: all components must be finite`)
        } else {
            assert.ok(Number.isFinite(got), `${expr}: value must be finite`)
        }
    }
})


registerOp('synth.gap170', {
    name: 'gap170',
    args: [
        { name: 'tint', type: 'color', default: [1, 0.5, 0.25] },
        { name: 'offset', type: 'vec3', default: [0.1, 0.2, 0.3] },
        { name: 'bounds', type: 'vec4', default: [0, 0, 1, 1] },
        { name: 'kind', type: 'member', enumPath: 'oscKind', default: 'oscKind.tri' },
        { name: 'seedVol', type: 'volume', default: 'vol0' },
        { name: 'seedGeo', type: 'geometry', default: 'geo0' },
    ]
})
registerStarterOps(['synth.gap170'])

test('color, vec3, and vec4 parameters emit S003 for undefined identifiers and S002 for state identifiers', 'search synth', () => {
    for (const [param, undefName, expectedDefault] of [
        ['tint', 'missingColor', [1, 0.5, 0.25]],
        ['offset', 'missingVec3', [0.1, 0.2, 0.3]],
        ['bounds', 'missingVec4', [0, 0, 1, 1]],
    ]) {
        const undefRes = compile(`search synth\ngap170(${param}: ${undefName}).write(o0)`)
        assert.deepEqual(undefRes.diagnostics.map(d => d.code), ['S003'])
        assert.deepEqual(undefRes.plans[0].chain[0].args[param], expectedDefault)

        const stateRes = compile(`search synth\ngap170(${param}: time).write(o0)`)
        assert.deepEqual(stateRes.diagnostics.map(d => d.code), ['S002'])
        assert.deepEqual(stateRes.plans[0].chain[0].args[param], expectedDefault)
    }

    const omitted = compile('search synth\ngap170().write(o0)')
    assert.deepEqual(omitted.diagnostics, [])
    assert.deepEqual(omitted.plans[0].chain[0].args.tint, [1, 0.5, 0.25])
    assert.deepEqual(omitted.plans[0].chain[0].args.offset, [0.1, 0.2, 0.3])
    assert.deepEqual(omitted.plans[0].chain[0].args.bounds, [0, 0, 1, 1])
})

test('member parameters diagnose unresolved identifiers, mismatched prefixes, unknown members, and non-enum AST nodes', 'search synth', () => {
    const undefIdent = compile('search synth\ngap170(kind: missingEnumMember).write(o0)')
    assert.deepEqual(undefIdent.diagnostics.map(d => d.code), ['S003'])
    assert.equal(undefIdent.plans[0].chain[0].args.kind, 1)

    const wrongPrefix = compile('search synth\ngap170(kind: wrongPrefix.foo).write(o0)')
    assert.deepEqual(wrongPrefix.diagnostics.map(d => d.code), ['S001'])
    assert.match(wrongPrefix.diagnostics[0].message, /expected path starting with 'oscKind'/)
    assert.equal(wrongPrefix.plans[0].chain[0].args.kind, 1)

    const unknownMember = compile('search synth\ngap170(kind: oscKind.nonexistent).write(o0)')
    assert.deepEqual(unknownMember.diagnostics.map(d => d.code), ['S001'])
    assert.equal(unknownMember.plans[0].chain[0].args.kind, 1)

    const nonEnumNode = compile('search synth\ngap170(kind: o0).write(o0)')
    assert.deepEqual(nonEnumNode.diagnostics.map(d => d.code), ['S001'])
    assert.equal(nonEnumNode.plans[0].chain[0].args.kind, 1)

    const validFull = compile('search synth\ngap170(kind: oscKind.saw).write(o0)')
    assert.deepEqual(validFull.diagnostics, [])
    assert.equal(validFull.plans[0].chain[0].args.kind, 2)

    const validBare = compile('search synth\ngap170(kind: square).write(o0)')
    assert.deepEqual(validBare.diagnostics, [])
    assert.equal(validBare.plans[0].chain[0].args.kind, 4)

    const omitted = compile('search synth\ngap170().write(o0)')
    assert.deepEqual(omitted.diagnostics, [])
    assert.equal(omitted.plans[0].chain[0].args.kind, 1)
})

test('volume and geometry parameters diagnose invalid AST nodes and fall back to defaults', 'search synth', () => {
    for (const invalidArg of ['o0', 'geo0', '42', 'read3d(vol0, geo0)', 'read3d(geo0)', 'read(o0)']) {
        const res = compile(`search synth\ngap170(seedVol: ${invalidArg}).write(o0)`)
        assert.deepEqual(res.diagnostics.map(d => d.code), ['S001'], `expected S001 for seedVol: ${invalidArg}`)
        assert.deepEqual(res.plans[0].chain[0].args.seedVol, { kind: 'vol', name: 'vol0' })
    }

    for (const invalidArg of ['vol0', 'o0', '42', 'read3d(vol0, geo0)', 'read3d(vol0)', 'read(o0)']) {
        const res = compile(`search synth\ngap170(seedGeo: ${invalidArg}).write(o0)`)
        assert.deepEqual(res.diagnostics.map(d => d.code), ['S001'], `expected S001 for seedGeo: ${invalidArg}`)
        assert.deepEqual(res.plans[0].chain[0].args.seedGeo, { kind: 'geo', name: 'geo0' })
    }

    const validRefs = compile('search synth\ngap170(seedVol: vol2, seedGeo: geo3).write(o0)')
    assert.deepEqual(validRefs.diagnostics, [])
    assert.deepEqual(validRefs.plans[0].chain[0].args.seedVol, { kind: 'vol', name: 'vol2' })
    assert.deepEqual(validRefs.plans[0].chain[0].args.seedGeo, { kind: 'geo', name: 'geo3' })

    const validRead3d = compile('search synth\ngap170(seedVol: read3d(vol1), seedGeo: read3d(geo2)).write(o0)')
    assert.deepEqual(validRead3d.diagnostics, [])
    assert.deepEqual(validRead3d.plans[0].chain[0].args.seedVol, { kind: 'vol', name: 'vol1' })
    assert.deepEqual(validRead3d.plans[0].chain[0].args.seedGeo, { kind: 'geo', name: 'geo2' })

    const omitted = compile('search synth\ngap170().write(o0)')
    assert.deepEqual(omitted.diagnostics, [])
    assert.deepEqual(omitted.plans[0].chain[0].args.seedVol, { kind: 'vol', name: 'vol0' })
    assert.deepEqual(omitted.plans[0].chain[0].args.seedGeo, { kind: 'geo', name: 'geo0' })
})

test('ops registry isolates Object.prototype keys and compile emits S003 for unassigned prototype names', 'search synth', () => {
    const protoKeys = ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']
    assert.equal(Object.getPrototypeOf(ops), null, 'ops default target must have null prototype')
    for (const key of protoKeys) {
        assert.equal(ops[key], undefined, `ops.${key} must be undefined`)
        assert.equal(key in ops, false, `'${key}' in ops must be false`)
    }
    withOpsMap({}, () => {
        for (const key of protoKeys) {
            assert.equal(ops[key], undefined, `withOpsMap({}) ops.${key} must be undefined`)
            assert.equal(key in ops, false, `withOpsMap({}) '${key}' in ops must be false`)
        }
        registerOp('synth.tempProbe', { name: 'tempProbe', args: [] })
        assert.equal(ops['synth.tempProbe']?.name, 'tempProbe', 'own registered op remains visible inside withOpsMap({})')
        assert.equal('synth.tempProbe' in ops, true, 'in operator sees own registered op inside withOpsMap({})')
    })
    assert.equal(ops['synth.tempProbe'], undefined, 'withOpsMap restores previous activeOps map')

    for (const key of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
        const res = compile(`search synth\nlet x = ${key}\nnoise().write(o0)`)
        assert.deepEqual(res.diagnostics.map(d => d.code), ['S003'], `let x = ${key} must emit S003`)
    }
})

test('prototype-named ops never invoke Object.prototype methods as validator hooks (GAP-229)', 'search synth', () => {
    const protoNames = ['valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toString', 'constructor']
    withOpsMap(Object.create(null), () => {
        withStarterOps(new Set(), () => {
            for (const name of protoNames) {
                registerOp(`user.${name}`, { name, args: [] })
                registerStarterOps([`user.${name}`])
                const res = compile(`search user\n${name}().write(o0)`)
                assert.deepEqual(res.diagnostics, [], `expected no diagnostics for op '${name}'`)
                assert.equal(res.plans.length, 1, `expected 1 plan for op '${name}'`)
                assert.equal(res.plans[0].chain[0].op, `user.${name}`, `compiled op preserved for '${name}'`)
            }
        })
    })
})

test('AUTOMATION_FIELDS ignores Object.prototype AST node types without crashing (GAP-229)', 'search synth', () => {
    for (const protoType of ['toString', 'constructor', 'valueOf', '__proto__']) {
        const ast = parse(lex('search synth\nlet x = 1\nvecop(pos3: vec3(x, 0.2, 0.3)).write(o0)'))
        const vecCall = ast.plans[0].chain[0]
        vecCall.kwargs.pos3.args[1] = { type: protoType }
        const res = validate(ast)
        assert.ok(res.diagnostics.some(d => d.code === 'S002'), `expected S002 diagnostic for node.type='${protoType}'`)
    }
})

test('validate handles null/non-object AST and null options cleanly (GAP-291)', 'search synth', () => {
    for (const badAst of [null, undefined, 42, 'bad', []]) {
        const res = validate(badAst)
        assert.deepEqual(res.plans, [])
        assert.equal(res.diagnostics.length, 1)
        assert.equal(res.diagnostics[0].code, 'S001')
        assert.equal(res.render, null)
        assert.deepEqual(res.vars, [])
        assert.deepEqual(res.searchNamespaces, [])
    }
    for (const badOpts of [null, undefined, 42, 'bad']) {
        assert.throws(
            () => validate({ plans: [] }, badOpts),
            err => err instanceof Error && !(err instanceof TypeError) && err.message.includes("Missing required 'search' directive")
        )
        const res = validate({ namespace: { searchOrder: ['synth'] }, plans: [] }, badOpts)
        assert.deepEqual(res.plans, [])
        assert.deepEqual(res.diagnostics, [])
        assert.equal(res.render, null)
        assert.deepEqual(res.searchNamespaces, ['synth'])
    }
})

test('bindArguments, hex color splat, and defaultFrom ignore Object.prototype keys (GAP-291)', 'search synth', () => {
    withOpsMap(Object.create(null), () => {
        withStarterOps(new Set(), () => {
            registerOp('user.protoParam', {
                name: 'protoParam',
                args: [
                    { name: 'r', type: 'float', default: 0 },
                    { name: 'g', type: 'float', default: 0 },
                    { name: 'b', type: 'float', default: 0 },
                    { name: 'toString', type: 'float', default: 7 },
                    { name: 'dep', type: 'float', default: 9, defaultFrom: 'valueOf' }
                ]
            })
            registerOp('user.protoDefaultFrom', {
                name: 'protoDefaultFrom',
                args: [
                    { name: 'valueOf', type: 'float', default: 11 },
                    { name: 'dep', type: 'float', default: 9, defaultFrom: 'valueOf' }
                ]
            })
            registerStarterOps(['user.protoParam', 'user.protoDefaultFrom'])

            const splatRes = compile('search user\nprotoParam(#ff0000).write(o0)')
            assert.deepEqual(splatRes.diagnostics, [])
            assert.deepEqual(splatRes.plans[0].chain[0].args, {
                r: 1,
                g: 0,
                b: 0,
                toString: 7,
                dep: 9
            })

            const mixedRes = compile('search user\nprotoParam(1, 2, 42, r: 0.5).write(o0)')
            assert.deepEqual(mixedRes.diagnostics, [])
            assert.deepEqual(mixedRes.plans[0].chain[0].args, {
                r: 0.5,
                g: 1,
                b: 2,
                toString: 42,
                dep: 9
            })

            const kwRes = compile('search user\nprotoParam(toString: 3.5).write(o0)')
            assert.deepEqual(kwRes.diagnostics, [])
            assert.deepEqual(kwRes.plans[0].chain[0].args, {
                r: 0,
                g: 0,
                b: 0,
                toString: 3.5,
                dep: 9
            })

            const dfRes = compile('search user\nprotoDefaultFrom(valueOf: 5).write(o0)')
            assert.deepEqual(dfRes.diagnostics, [])
            assert.deepEqual(dfRes.plans[0].chain[0].args, {
                valueOf: 5,
                dep: 5
            })
        })
    })
})

test('withStarterOps rejects invalid inputs without changing the current set', 'search synth', () => {
    let called = false
    assert.throws(() => withStarterOps(null, () => {
        called = true
        return isStarterOp('synth.noise')
    }), /starter ops must be a Set/i)
    assert.equal(called, false)
    assert.throws(() => withStarterOps(new Set(), null), /callback must be a function/i)
    assert.equal(isStarterOp('synth.noise'), true)
})

test('starter lookup skips non-string entries', 'search synth', () => {
    withStarterOps(new Set(['foo', 123]), () => {
        assert.equal(isStarterOp('synth.foo'), true)
    })
})

test('validate handles malformed positional and keyword node types', 'search synth', () => {
    for (const type of [Object.create(null), Symbol('type')]) {
        const keyword = parse(lex('search synth\nnoise(scale: 1).write(o0)'))
        keyword.plans[0].chain[0].kwargs.scale = { type }
        assert.doesNotThrow(() => validate(keyword))
        const positional = parse(lex('search synth\nnoise(1).write(o0)'))
        positional.plans[0].chain[0].args[0] = { type }
        assert.doesNotThrow(() => validate(positional))
    }
})

test('numeric clamp leaves non-numeric values alone', 'search synth', () => {
    for (const value of [Symbol('value'), Object.create(null)]) {
        assert.strictEqual(clamp(value, 0, 1), value)
    }
    assert.strictEqual(clamp(2, 0, 1), 1)
})

test('arrow function with trailing line comment compiles cleanly (GAP-433)', 'search synth\nlet cond = () => time > 1 // after 1s\nif (cond) {\n  noise().write(o0)\n}', (result) => {
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.plans.length, 1)
})

test('let rebinding and block/part shadowing read prior binding without false S001 cycle (GAP-437)', 'search synth', () => {
    const rebindRand = compile('search synth\nseed 3\nlet x = 5\nlet x = rand(0, x)\nnoise(scale: x).write(o0)')
    assert.deepEqual(rebindRand.diagnostics, [])
    const scaleArg = rebindRand.plans[0].chain[0].args.scale
    const scaleVal = typeof scaleArg === 'object' ? scaleArg.value : scaleArg
    assert.ok(typeof scaleVal === 'number' && scaleVal >= 0 && scaleVal <= 5, `expected rand in [0, 5], got ${JSON.stringify(scaleArg)}`)

    const rebindOsc = compile('search synth\nlet x = 5\nlet x = osc(type: sine, speed: x)\nnoise(scale: x).write(o0)')
    assert.deepEqual(rebindOsc.diagnostics, [])
    assert.equal(rebindOsc.plans[0].chain[0].args.scale.speed, 5)

    const shadowIf = compile('search synth\nlet x = 5\nif (true) {\n  let x = osc(type: sine, speed: x)\n  noise(scale: x).write(o0)\n}')
    assert.deepEqual(shadowIf.diagnostics, [])
    const ifChain = shadowIf.plans[0].then.find(p => Array.isArray(p.chain))
    assert.equal(ifChain.chain[0].args.scale.speed, 5)

    const shadowPart = compile('search synth, filter\nlet x = 5\npart p {\n  let x = osc(type: sine, speed: x)\n  .kaleid(nSides: x)\n}\nnoise().use(p).write(o0)')
    assert.deepEqual(shadowPart.diagnostics, [])
    assert.equal(shadowPart.plans[0].chain[1].args.nSides.speed, 5)

    // Genuine self-cycle and mutual cycle still report S001
    const selfCycle = compile('search synth\nlet a = osc(type: sine, speed: a)\nnoise(scale: a).write(o0)')
    assert.ok(selfCycle.diagnostics.some(d => d.code === 'S001' && /cycle/i.test(d.message)), JSON.stringify(selfCycle.diagnostics))
    const mutualCycle = compile('search synth\nlet a = osc(type: sine, speed: b)\nlet b = osc(type: sine, speed: a)\nnoise(scale: b).write(o0)')
    assert.ok(mutualCycle.diagnostics.some(d => d.code === 'S001' && /cycle/i.test(d.message)), JSON.stringify(mutualCycle.diagnostics))
})

test('nested statement-parts compile without S005 while recursive statement-parts still fail with cycle diagnostic (GAP-446)', 'search synth', () => {
    const nested = compile('search synth\npart inner {\n  noise().write(o0)\n}\npart outer {\n  use(inner)\n}\nuse(outer)')
    assert.deepEqual(nested.diagnostics, [])
    assert.equal(nested.plans.length, 1)

    const recursive = compile('search synth\npart a {\n  use(b)\n}\npart b {\n  use(a)\n}\nuse(a)')
    assert.ok(recursive.diagnostics.some(d => d.code === 'S012' && /circular/i.test(d.message)), JSON.stringify(recursive.diagnostics))
})

test('read() and read3d() reject random _skip with S013 and accept mixed read3d args (GAP-432)', 'search synth', () => {
    const readSkip = compile('search synth\nread(o0, _skip: chance(0.5)).write(o1)\nrender(o1)')
    assert.ok(readSkip.diagnostics.some(d => d.code === 'S013'), `expected S013 for read random _skip: ${JSON.stringify(readSkip.diagnostics)}`)

    const read3dSkip = compile('search synth\nread3d(vol0, geo0, _skip: chance(0.5)).write3d(vol1, geo1)\nrender(o0)')
    assert.ok(read3dSkip.diagnostics.some(d => d.code === 'S013'), `expected S013 for read3d random _skip: ${JSON.stringify(read3dSkip.diagnostics)}`)

    const mixed3d = compile('search synth\nread3d(tex3d: vol0, geo0).write3d(vol1, geo1)\nrender(o0)')
    assert.deepEqual(mixed3d.diagnostics, [])
    assert.deepEqual(mixed3d.plans[0].chain[0].args.tex3d, { kind: 'vol', name: 'vol0' })
    assert.deepEqual(mixed3d.plans[0].chain[0].args.geo, { kind: 'geo', name: 'geo0' })

    const paramReadSkip = compile('search synth, filter\nnoise().surfprobe(tex: read(o0, _skip: chance(0.5))).write(o0)\nrender(o0)')
    assert.ok(paramReadSkip.diagnostics.some(d => d.code === 'S013'), `expected S013 for param read random _skip: ${JSON.stringify(paramReadSkip.diagnostics)}`)
})

test('non-finite numbers emit diagnostics in maybe(), random arithmetic, and member params without throwing (GAP-435)', 'search synth', () => {
    for (const expr of ['1 / 0', '0 / 0', '-1 / 0']) {
        const res = compile(`search synth\nmaybe(${expr}) { noise().write(o0) }\nrender(o0)`)
        assert.ok(res.diagnostics.some(d => d.code === 'S012'), `expected S012 for maybe(${expr}): ${JSON.stringify(res.diagnostics)}`)
    }

    const letMaybe = compile('search synth\nlet p = 1 / 0\nmaybe(p) { noise().write(o0) }\nrender(o0)')
    assert.ok(letMaybe.diagnostics.some(d => d.code === 'S012'), `expected S012 for let p = 1 / 0 in maybe(p): ${JSON.stringify(letMaybe.diagnostics)}`)

    const randMath = compile('search synth\nlet x = 1 / 0\nnoise(scale: rand(0, 1) * x).write(o0)\nrender(o0)')
    assert.ok(randMath.diagnostics.some(d => d.code === 'S012'), `expected S012 for rand(0, 1) * (1 / 0): ${JSON.stringify(randMath.diagnostics)}`)

    const memberInf = compile('search synth\ngap170(kind: 1 / 0).write(o0)\nrender(o0)')
    assert.ok(memberInf.diagnostics.some(d => d.code === 'S002'), `expected S002 for member 1 / 0: ${JSON.stringify(memberInf.diagnostics)}`)
    assert.equal(memberInf.plans[0].chain[0].args.kind, 1)

    const memberNaN = compile('search synth\ngap170(kind: 0 / 0).write(o0)\nrender(o0)')
    assert.ok(memberNaN.diagnostics.some(d => d.code === 'S002'), `expected S002 for member 0 / 0: ${JSON.stringify(memberNaN.diagnostics)}`)
    assert.equal(memberNaN.plans[0].chain[0].args.kind, 1)

    const memberLetInf = compile('search synth\nlet x = 1 / 0\ngap170(kind: x).write(o0)\nrender(o0)')
    assert.ok(memberLetInf.diagnostics.some(d => d.code === 'S002'), `expected S002 for let x = 1 / 0 in member: ${JSON.stringify(memberLetInf.diagnostics)}`)
    assert.equal(memberLetInf.plans[0].chain[0].args.kind, 1)
})

test('explicit invalid arguments to defaulted surface parameters emit diagnostics (GAP-436)', 'search synth', () => {
    registerOp('filter.gap436', {
        name: 'gap436',
        args: [{ name: 'blendTex', type: 'surface', default: 'none' }]
    })

    const undefVar = compile('search synth, filter\nnoise().gap436(blendTex: nonexistent).write(o0)')
    assert.deepEqual(undefVar.diagnostics.map(d => d.code), ['S003'])
    assert.deepEqual(undefVar.plans[0].chain[1].args.blendTex, { kind: 'output', name: 'none' })

    const numArg = compile('search synth, filter\nnoise().gap436(blendTex: 42).write(o0)')
    assert.deepEqual(numArg.diagnostics.map(d => d.code), ['S001'])
    assert.deepEqual(numArg.plans[0].chain[1].args.blendTex, { kind: 'output', name: 'none' })

    const volArg = compile('search synth, filter\nnoise().gap436(blendTex: vol0).write(o0)')
    assert.deepEqual(volArg.diagnostics.map(d => d.code), ['S001'])
    assert.deepEqual(volArg.plans[0].chain[1].args.blendTex, { kind: 'output', name: 'none' })

    const omitted = compile('search synth, filter\nnoise().gap436().write(o0)')
    assert.deepEqual(omitted.diagnostics, [])
    assert.deepEqual(omitted.plans[0].chain[1].args.blendTex, { kind: 'output', name: 'none' })

    const explicitNone = compile('search synth, filter\nnoise().gap436(blendTex: none).write(o0)')
    assert.deepEqual(explicitNone.diagnostics, [])
    assert.deepEqual(explicitNone.plans[0].chain[1].args.blendTex, { kind: 'output', name: 'none' })
})

test('read() and read3d() resolve let bindings, diagnose single-arg read3d() starters, and reject random read3d refs with S013 (GAP-438)', 'search synth', () => {
    const letReadChain = compile('search synth\nlet s = o0\nread(s).write(o1)\nrender(o1)')
    assert.deepEqual(letReadChain.diagnostics, [])
    assert.deepEqual(letReadChain.plans[0].chain[0].args.tex, { kind: 'output', name: 'o0' })

    const letReadParam = compile('search synth, filter\nlet s = o1\nnoise().gap436(blendTex: read(s)).write(o0)\nrender(o0)')
    assert.deepEqual(letReadParam.diagnostics, [])
    assert.deepEqual(letReadParam.plans[0].chain[1].args.blendTex, { kind: 'output', name: 'o1' })

    const letRead3dChain = compile('search synth\nlet v = vol1\nlet g = geo1\nread3d(v, g).write3d(vol0, geo0)\nrender(o0)')
    assert.deepEqual(letRead3dChain.diagnostics, [])
    assert.deepEqual(letRead3dChain.plans[0].chain[0].args.tex3d, { kind: 'vol', name: 'vol1' })
    assert.deepEqual(letRead3dChain.plans[0].chain[0].args.geo, { kind: 'geo', name: 'geo1' })

    const letRead3dParams = compile('search synth\nlet v = vol1\nlet g = geo2\ngap170(seedVol: read3d(v), seedGeo: read3d(g)).write(o0)\nrender(o0)')
    assert.deepEqual(letRead3dParams.diagnostics, [])
    assert.deepEqual(letRead3dParams.plans[0].chain[0].args.seedVol, { kind: 'vol', name: 'vol1' })
    assert.deepEqual(letRead3dParams.plans[0].chain[0].args.seedGeo, { kind: 'geo', name: 'geo2' })

    const singleRead3d = compile('search synth\nread3d(vol0).write3d(vol1, geo1)\nrender(o0)')
    assert.ok(singleRead3d.diagnostics.some(d => d.code === 'S001' && d.message.includes('read3d()')), `expected read3d() diagnostic, got ${JSON.stringify(singleRead3d.diagnostics)}`)
    assert.ok(!singleRead3d.diagnostics.some(d => d.message.includes("Unknown effect: 'undefined'")), `must not emit Unknown effect 'undefined': ${JSON.stringify(singleRead3d.diagnostics)}`)

    const randRead3dVol = compile('search synth\nread3d(pick(vol0, vol1), geo0).write3d(vol1, geo1)\nrender(o0)')
    assert.ok(randRead3dVol.diagnostics.some(d => d.code === 'S013'), `expected S013 for random read3d tex3d: ${JSON.stringify(randRead3dVol.diagnostics)}`)

    const randRead3dGeo = compile('search synth\nread3d(vol0, pick(geo0, geo1)).write3d(vol1, geo1)\nrender(o0)')
    assert.ok(randRead3dGeo.diagnostics.some(d => d.code === 'S013'), `expected S013 for random read3d geo: ${JSON.stringify(randRead3dGeo.diagnostics)}`)

    const randParamRead = compile('search synth, filter\nnoise().gap436(blendTex: read(pick(o0, o1))).write(o0)\nrender(o0)')
    assert.ok(randParamRead.diagnostics.some(d => d.code === 'S013'), `expected S013 for random param read: ${JSON.stringify(randParamRead.diagnostics)}`)

    const randParamVol = compile('search synth\ngap170(seedVol: read3d(pick(vol0, vol1))).write(o0)\nrender(o0)')
    assert.ok(randParamVol.diagnostics.some(d => d.code === 'S013'), `expected S013 for random param read3d vol: ${JSON.stringify(randParamVol.diagnostics)}`)
})

test('validate guards malformed AST containers, null statements/entries, and Symbol/null-proto identifier fields (GAP-662)', 'search synth', () => {
    const ns = { searchOrder: ['synth'] }
    const np = Object.create(null)

    assert.deepEqual(validate({ namespace: ns, plans: [null] }).plans, [])
    assert.deepEqual(validate({ namespace: ns, plans: [], vars: [null] }).plans, [])
    assert.deepEqual(validate({ namespace: ns, plans: [], parts: 123 }).plans, [])
    assert.deepEqual(validate({ namespace: ns, plans: [], parts: [null] }).plans, [])
    assert.deepEqual(validate({ namespace: ns, plans: [], parts: [{ name: 'p', body: 123 }] }).plans, [])
    assert.deepEqual(validate({ namespace: ns, plans: [], parts: [{ name: 'p', body: [null] }] }).plans, [])
    assert.deepEqual(validate({ namespace: ns, plans: [], cameraStatements: [null] }).plans, [])

    const badChainNull = validate({ namespace: ns, plans: [{ chain: [null] }] })
    assert.ok(badChainNull.diagnostics.some(d => d.code === 'S001'))

    const badChainMissing = validate({ namespace: ns, plans: [{ type: 'UnknownNode' }] })
    assert.ok(badChainMissing.diagnostics.some(d => d.code === 'S001'))

    const symCall = validate({ namespace: ns, plans: [{ chain: [{ type: 'Call', name: Symbol('x'), args: [], kwargs: {} }] }] })
    assert.ok(symCall.diagnostics.some(d => d.code === 'S001' && d.identifier === 'Symbol(x)'))

    const npCall = validate({ namespace: ns, plans: [{ chain: [{ type: 'Call', name: np, args: [], kwargs: {} }] }] })
    assert.ok(npCall.diagnostics.some(d => d.code === 'S001' && typeof d.identifier === 'string'))

    const badFunc = validate({ namespace: ns, plans: [{ chain: [{ type: 'Func', src: 123 }] }] })
    assert.ok(badFunc.diagnostics.some(d => d.code === 'S001'))

    const badIf = validate({
        namespace: ns,
        plans: [{ type: 'IfStmt', condition: { type: 'Boolean', value: false }, then: 123, elif: [null], else: 123 }]
    })
    assert.equal(badIf.plans.length, 1)

    const badMaybe = validate({
        namespace: ns,
        plans: [{ type: 'MaybeStmt', prob: { type: 'Number', value: 1 }, body: 123 }]
    })
    assert.equal(badMaybe.plans.length, 1)

    const falseSeed = compile('search synth\nnoise(_seed: false).write(o0)\nrender(o0)')
    assert.ok(falseSeed.diagnostics.some(d => d.code === 'S012' && d.message.includes("'[Boolean]'") && d.identifier === '[Boolean]'))
})

test('validator preserves own __proto__ properties across keyword merges and AST rewrites (GAP-723)', 'search synth', () => {
    const direct = compile('search synth\nnoise(__proto__: { x: 1 }).write(o0)')
    assert.ok(direct.diagnostics.some(d => d.code === 'S001' && d.message.includes("Unknown argument '__proto__'")), JSON.stringify(direct.diagnostics))

    const letCall = compile('search synth\nlet a = noise()\na(__proto__: { x: 1 }).write(o0)')
    assert.ok(letCall.diagnostics.some(d => d.code === 'S001' && d.message.includes("Unknown argument '__proto__'")), JSON.stringify(letCall.diagnostics))

    const letDef = compile('search synth\nlet a = noise(__proto__: { x: 1 })\na().write(o0)')
    assert.ok(letDef.diagnostics.some(d => d.code === 'S001' && d.message.includes("Unknown argument '__proto__'")), JSON.stringify(letDef.diagnostics))

    const letCallPrim = compile('search synth\nlet a = noise()\na(__proto__: 1).write(o0)')
    assert.ok(letCallPrim.diagnostics.some(d => d.code === 'S001' && d.message.includes("Unknown argument '__proto__'")), JSON.stringify(letCallPrim.diagnostics))

    const sceneCall = compile('search synth\nscene(foo(__proto__: { y: 1 })).write(o0)')
    const callKwargs = sceneCall.plans[0].chain[0].args._ast.args[0].kwargs
    assert.equal(Object.hasOwn(callKwargs, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(callKwargs), Object.prototype)

    const sceneLetCall = compile('search synth\nlet a = noise()\nscene(a(__proto__: { y: 1 })).write(o0)')
    const letCallKwargs = sceneLetCall.plans[0].chain[0].args._ast.args[0].kwargs
    assert.equal(Object.hasOwn(letCallKwargs, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(letCallKwargs), Object.prototype)

    const sceneObj = compile('search synth\nlet a = { __proto__: { polluted: 1 } }\nscene(a).write(o0)')
    const objProps = sceneObj.plans[0].chain[0].args._ast.args[0].properties
    assert.equal(Object.hasOwn(objProps, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(objProps), Object.prototype)
    assert.equal(objProps.polluted, undefined)

    const sceneRand = compile('search synth\nscene(pick(1, __proto__: { y: 1 })).write(o0)')
    const randKwargs = sceneRand.plans[0].chain[0].args._ast.args[0].kwargs
    assert.equal(Object.hasOwn(randKwargs, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(randKwargs), Object.prototype)
})

test('validator preserves own __proto__ keys in randomSources and argSources (GAP-738)', 'search synth', () => {
    registerOp('synth.gap738Rand', {
        name: 'gap738Rand',
        args: [{ name: '__proto__', type: 'vec2', default: [0, 0] }]
    })
    registerStarterOps(['synth.gap738Rand'])

    const inlineRand = compile('search synth\nseed 1\ngap738Rand(__proto__: [rand(0, 1), rand(0, 1)]).write(o0)')
    assert.equal(inlineRand.diagnostics.length, 0, JSON.stringify(inlineRand.diagnostics))
    const rs1 = inlineRand.plans[0].chain[0].randomSources
    assert.ok(rs1, 'expected randomSources for inline rand')
    assert.equal(Object.hasOwn(rs1, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(rs1), Object.prototype)

    const letRand = compile('search synth\nseed 1\nlet v = [rand(0, 1), rand(0, 1)]\ngap738Rand(__proto__: v).write(o0)')
    assert.equal(letRand.diagnostics.length, 0, JSON.stringify(letRand.diagnostics))
    const rs2 = letRand.plans[0].chain[0].randomSources
    assert.ok(rs2, 'expected randomSources for random let')
    assert.equal(Object.hasOwn(rs2, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(rs2), Object.prototype)

    const arrLit = compile('search synth\ngap738Rand(__proto__: [1, 2]).write(o0)')
    assert.equal(arrLit.diagnostics.length, 0, JSON.stringify(arrLit.diagnostics))
    const as = arrLit.plans[0].chain[0].argSources
    assert.ok(as, 'expected argSources for array literal')
    assert.equal(Object.hasOwn(as, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(as), Object.prototype)
    assert.equal(Object.getOwnPropertyDescriptor(as, '__proto__').value, 'array')
})

// GAP-838: a saved call whose surface argument reaches the let it is saved in
// is a saved call that uses itself. The report names the call that repeats.
const gap838SelfUse = [
    ['through the name of the let it is saved in',
        'let c = surfprobe(tex: noise().c())\nnoise().c().write(o0)', 2, 32],
    ['through two lets that reach each other',
        'let a = surfprobe(tex: noise().b())\nlet b = surfprobe(tex: noise().a())\nnoise().a().write(o0)', 3, 32],
    ['through a nested argument that reaches it',
        'let a = surfprobe(tex: noise().a(tex: noise().a()))\nnoise().a().write(o0)', 2, 47],
    ['through the start of the chain it is saved in',
        'let c = surfprobe(tex: c())\nnoise().c().write(o0)', 2, 24]
]
for (const [label, program, line, column] of gap838SelfUse) {
    test(`a saved call that uses itself is reported ${label}`,
        `search synth, filter\n${program}\nrender(o0)`, (result) => {
            const errors = result.diagnostics.filter(d => d.code === 'S005')
            assert.equal(errors.length, 1, JSON.stringify(result.diagnostics))
            assert.equal(errors[0].severity, 'error')
            assert.deepEqual(errors[0].location, { line, column })
        })
}

test('compileGraph reports recursive blend textures and expands valid saved calls', 'search synth', () => {
    const blendTex = { type: 'surface', default: 'none' }
    const effect = (program, inputs, globals = {}) => ({
        globals,
        passes: [{ name: 'main', type: 'render', program, inputs, outputs: { color: 'outputTex' } }]
    })
    const effects = new Map([
        ['synth.noise', effect('noise', {})],
        ['filter.blur', effect('blur', { inputTex: 'inputTex' })],
        ['mixer.blendMode', effect('blendMode', { inputTex: 'inputTex', blendTex: 'blendTex' }, { blendTex })]
    ])
    withOpsMap({ ...ops }, () => withEffectsMap(effects, () => {
        registerOp('mixer.blendMode', { name: 'blendMode', args: [{ name: 'blendTex', ...blendTex }] })
        const graph = body => compileGraph(`search synth, mixer, filter\nseed 7\n${body}\nrender(o0)`)
        for (const [body, line, column] of [
            ['let c = blendMode(blendTex: noise().c())\nnoise().c().write(o0)', 3, 37],
            ['let a = blendMode(blendTex: noise().b())\nlet b = blendMode(blendTex: noise().a())\nnoise().a().write(o0)', 4, 37],
            ['let c = blendMode(blendTex: c())\nnoise().c().write(o0)', 3, 29]
        ]) {
            assert.throws(() => graph(body), error => {
                assert.equal(error.code, 'ERR_COMPILATION_FAILED')
                assert.deepEqual(error.diagnostics.map(d => d.code), ['S005'])
                assert.equal(error.diagnostics[0].severity, 'error')
                assert.deepEqual(error.diagnostics[0].location, { line, column })
                return true
            }, body)
        }
        for (const [body, expected] of [
            ['let c = blendMode(blendTex: noise().c())\nnoise().write(o0)', ['synth.noise']],
            ['let c = blendMode(blendTex: noise())\nnoise().c().write(o0)',
                ['synth.noise', 'synth.noise', 'mixer.blendMode']],
            ['let c = blur()\nlet d = blendMode(blendTex: noise().c())\nnoise().d().write(o0)',
                ['synth.noise', 'synth.noise', 'filter.blur', 'mixer.blendMode']],
            ['let c = blendMode(blendTex: noise())\nlet d = blendMode(blendTex: noise().c())\nnoise().d().c().d().write(o0)',
                ['synth.noise', 'synth.noise', 'synth.noise', 'mixer.blendMode', 'mixer.blendMode',
                    'synth.noise', 'mixer.blendMode',
                    'synth.noise', 'synth.noise', 'mixer.blendMode', 'mixer.blendMode']]
        ]) {
            const result = graph(body)
            assert.equal(result.renderSurface, 'o0')
            assert.deepEqual(result.passes.map(pass => pass.effectKey).filter(Boolean), expected, body)
        }
    }))
})

test('a recursive texture call stays recursive through copies of the same binding',
    'search synth, filter\nlet b = surfprobe(tex: noise().b())\n' +
    'let b = b\n'.repeat(5) + 'noise().b().write(o0)\nrender(o0)', (result) => {
        const errors = result.diagnostics.filter(d => d.severity === 'error')
        assert.deepEqual(errors.map(d => d.code), ['S005'])
    })

test('a copied recursive texture is diagnosed when the let shares the effect name',
    'search synth, filter\nlet surfprobe = surfprobe(tex: noise().surfprobe())\n' +
    'let surfprobe = surfprobe\n'.repeat(5) + 'noise().surfprobe().write(o0)\nrender(o0)', (result) => {
        const errors = result.diagnostics.filter(d => d.severity === 'error')
        assert.deepEqual(errors.map(d => d.code), ['S005'])
    })

test('overriding another parameter leaves the copied texture recursive',
    'search synth, filter\nlet b = surfprobe(tex: noise().b(amount: 3), amount: 2)\n' +
    'let b = b\n'.repeat(5) + 'noise().b().write(o0)\nrender(o0)', (result) => {
        const errors = result.diagnostics.filter(d => d.severity === 'error')
        assert.deepEqual(errors.map(d => d.code), ['S005'])
        assert.deepEqual(errors[0].location, { line: 2, column: 32 })
    })

test('a recursive texture stays a single reference when copied through a second name',
    'search synth, filter\nlet b = surfprobe(tex: noise().b())\n' +
    'let c = b\nlet b = c\n'.repeat(5) + 'noise().b().write(o0)\nrender(o0)', (result) => {
        const errors = result.diagnostics.filter(d => d.severity === 'error')
        assert.deepEqual(errors.map(d => d.code), ['S005'])
    })

test('a copied keyword override replaces the recursive texture',
    'search synth, filter\nlet b = surfprobe(tex: noise().b(tex: noise()))\nlet b = b\nnoise().b().write(o0)\nrender(o0)', (result) => {
        assert.deepEqual(result.diagnostics, [])
        assert.equal(result.plans.flatMap(plan => plan.chain).filter(step => step.op === 'filter.surfprobe').length, 2)
    })

test('a repeated copy of a nonrecursive filter retains its arguments',
    'search synth, filter\nlet b = blur(amount: 0.6)\n' +
    'let b = b\n'.repeat(5) + 'noise().b().write(o0)\nrender(o0)', (result) => {
        assert.deepEqual(result.diagnostics, [])
        assert.equal(argsOf(result, 'filter.blur').amount, 0.6)
    })

test('copies preserve the seed of a same-named starter and of a keyword override', 'search synth', () => {
    withOpsMap(Object.create(null), () => {
        registerOp('synth.noise', {
            name: 'noise',
            args: [{ name: 'seed', type: 'int', min: 1, max: 100, default: 1, inheritsSeed: true }]
        })
        const result = compile('search synth\nseed 7\nlet noise = noise()\nlet b = noise\nb().write(o0)\nrender(o0)')
        assert.deepEqual(result.diagnostics, [])
        assert.equal(result.plans[0].chain[0].args.seed, 22)
        registerOp('synth.solid', { name: 'solid', args: [] })
        registerOp('mixer.blendMode', {
            name: 'blendMode',
            args: [{ name: 'blendTex', type: 'surface', default: 'none' }]
        })
        withStarterOps(new Set(['synth.noise', 'synth.solid']), () => {
            for (const name of ['c', 'b']) {
                const copy = compile('search synth, mixer, filter\nseed 7\n' +
                    'let b = blendMode(blendTex: solid().b(blendTex: noise()))\n' +
                    `let ${name} = b\nnoise().b().write(o0)\nrender(o0)`)
                assert.deepEqual(copy.diagnostics, [])
                assert.equal(copy.plans[0].chain[0].args.seed, 22)
            }
            const positional = compile('search synth, mixer, filter\nseed 7\n' +
                'let d = blendMode(noise().d(blendTex: noise()))\nlet d = d\nnoise().write(o0)\nrender(o0)')
            assert.deepEqual(positional.diagnostics, [])
            assert.equal(positional.plans[0].chain[0].args.seed, 61)
        })
    })
})

for (const [label, program] of [
    ['is never used', 'let c = surfprobe(tex: noise().c())\nnoise().write(o0)'],
    ['never gives the let as its own surface', 'let c = surfprobe(tex: noise())\nnoise().c().write(o0)'],
    ['names a let that is written again before it is used',
        'let c = blur()\nlet d = surfprobe(tex: noise().c())\nnoise().d().write(o0)'],
    ['holds an argument that reads itself',
        'let a = surfprobe(tex: noise().a(tex: noise()))\nnoise().a().write(o0)'],
    ['names a let that is saved again before it is used',
        'let b = surfprobe(tex: noise().b())\nlet a = b\nlet b = blur()\nnoise().a().write(o0)']
]) {
    test(`a saved call that names itself is not a saved call that uses itself when it ${label}`,
        `search synth, filter\n${program}\nrender(o0)`, (result) => {
            assert.deepEqual(result.diagnostics, [])
        })
}

test('validator preserves own __proto__ keys in step.args and inheritedSeeds (GAP-739)', 'search synth', () => {
    registerOp('synth.gap739Val', {
        name: 'gap739Val',
        args: [{ name: '__proto__', type: 'float', default: 1 }, { name: 'x', type: 'float', default: 0 }]
    })
    registerOp('synth.gap739Seed', {
        name: 'gap739Seed',
        args: [{ name: '__proto__', type: 'int', min: 1, max: 10, default: 1, inheritsSeed: true }]
    })
    registerStarterOps(['synth.gap739Val', 'synth.gap739Seed'])

    const compiled = compile('search synth\ngap739Val(__proto__: 2, x: 3).write(o0)')
    assert.equal(compiled.diagnostics.length, 0, JSON.stringify(compiled.diagnostics))
    const stepArgs = compiled.plans[0].chain[0].args
    assert.equal(Object.hasOwn(stepArgs, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(stepArgs), Object.prototype)
    assert.equal(Object.getOwnPropertyDescriptor(stepArgs, '__proto__').value, 2)
    assert.equal(stepArgs.x, 3)

    const seeded = compile('search synth\nseed 7\ngap739Seed().write(o0)')
    assert.equal(seeded.diagnostics.length, 0, JSON.stringify(seeded.diagnostics))
    const seededStep = seeded.plans[0].chain[0]
    assert.equal(Object.hasOwn(seededStep.args, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(seededStep.args), Object.prototype)
    assert.ok(seededStep.inheritedSeeds, 'expected inheritedSeeds on seeded step')
    assert.equal(Object.hasOwn(seededStep.inheritedSeeds, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(seededStep.inheritedSeeds), Object.prototype)
    assert.equal(Object.getOwnPropertyDescriptor(seededStep.inheritedSeeds, '__proto__').value, true)
})
