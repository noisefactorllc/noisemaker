import assert from 'node:assert/strict'
import { compile } from '../src/lang/index.js'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'

let failed = 0
process.on('exit', () => { if (failed > 0) process.exitCode = 1 })

function test(name, code, check, expectError = null) {
    try {
        console.log(`Running test: ${name}`)
        const tokens = lex(code)
        const ast = parse(tokens)
        if (expectError) {
            failed++
            console.error(`FAIL: ${name}`)
            console.error('Expected error but parsing succeeded')
            process.exitCode = 1
            return
        }
        check(ast)
        console.log(`PASS: ${name}`)
    } catch (e) {
        if (expectError) {
            // Test expects an error - validate it
            try {
                expectError(e)
                // expectError should have printed pass if successful
            } catch (validationError) {
                failed++
                console.error(`FAIL: ${name}`)
                console.error(validationError)
                process.exitCode = 1
            }
            return
        }
        failed++
        console.error(`FAIL: ${name}`)
        console.error(e)
        process.exitCode = 1
        try {
            const tokens = lex(code)
            const ast = parse(tokens)
            console.log("AST:", JSON.stringify(ast, null, 2))
        } catch {
            console.log("Could not print AST due to parse error")
        }
    }
}

test('Simple Chain', 'search synth\nnoise(10).write(o0)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const plan = ast.plans[0]
    // Chain now includes both the Call and the Write node (write is chainable)
    if (plan.chain.length !== 2) throw new Error('Expected 2 elements in chain (Call + Write)')
    if (plan.chain[0].name !== 'noise') throw new Error('Expected noise')
    if (plan.chain[1].type !== 'Write') throw new Error('Expected Write node')
    if (plan.write.name !== 'o0') throw new Error('Expected write o0')
})

test('Variable Assignment', 'search synth\nlet x = noise(10)', (ast) => {
    if (ast.vars.length !== 1) throw new Error('Expected 1 var')
    const v = ast.vars[0]
    if (v.name !== 'x') throw new Error('Expected var x')
    // Single call chain is unwrapped to Call node
    if (v.expr.type !== 'Call') throw new Error('Expected Call type')
    if (v.expr.name !== 'noise') throw new Error('Expected noise')
})

test('Arrow Function', 'search synth\nlet f = () => noise(10)', (ast) => {
    const v = ast.vars[0]
    if (v.expr.type !== 'Func') throw new Error('Expected Func type')
    if (v.expr.src !== 'noise(10)') throw new Error('Expected src noise(10)')
})

test('Search Directive - Single Namespace', 'search synth\nnoise(10).write(o0)', (ast) => {
    if (!ast.namespace) throw new Error('Expected namespace metadata')
    if (!ast.namespace.searchOrder) throw new Error('Expected searchOrder')
    if (ast.namespace.searchOrder.length !== 1) throw new Error('Expected 1 namespace in searchOrder')
    if (ast.namespace.searchOrder[0] !== 'synth') throw new Error('Expected synth in searchOrder')
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
})

test('Search Directive - Multiple Namespaces', 'search synth, filter, mixer\nnoise(10).write(o0)', (ast) => {
    if (!ast.namespace) throw new Error('Expected namespace metadata')
    if (!ast.namespace.searchOrder) throw new Error('Expected searchOrder')
    if (ast.namespace.searchOrder.length !== 3) throw new Error('Expected 3 namespaces in searchOrder')
    if (ast.namespace.searchOrder[0] !== 'synth') throw new Error('Expected synth first')
    if (ast.namespace.searchOrder[1] !== 'filter') throw new Error('Expected filter second')
    if (ast.namespace.searchOrder[2] !== 'mixer') throw new Error('Expected mixer third')
})

test('Missing Search Directive - Should Error', 'noise(10).write(o0)', () => {
    throw new Error('Should have thrown SyntaxError for missing search directive')
}, (e) => {
    // This test expects an error
    if (!(e instanceof SyntaxError)) throw new Error('Expected SyntaxError')
    if (!e.message.includes("Missing required 'search' directive")) throw new Error('Expected missing search directive error message')
    console.log('PASS: Missing Search Directive - Should Error (correctly caught)')
    return true
})

test('Inline Namespace - Should Error', 'search synth\nsynth.noise(10).write(o0)', () => {
    throw new Error('Should have thrown SyntaxError for inline namespace')
}, (e) => {
    // This test expects an error
    if (!(e instanceof SyntaxError)) throw new Error('Expected SyntaxError')
    if (!e.message.includes('Inline namespace syntax')) throw new Error('Expected inline namespace error message')
    console.log('PASS: Inline Namespace - Should Error (correctly caught)')
    return true
})

test('read() creates Read node', 'search synth\nread(o0).write(o1)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const plan = ast.plans[0]
    // Chain now includes both the Read and the Write node (write is chainable)
    if (plan.chain.length !== 2) throw new Error('Expected 2 elements in chain (Read + Write)')
    // read() creates a Read node (pipeline built-in)
    if (plan.chain[0].type !== 'Read') throw new Error('Expected Read node type')
    if (plan.chain[0].surface.name !== 'o0') throw new Error('Expected surface o0')
    if (plan.chain[1].type !== 'Write') throw new Error('Expected Write node')
    if (plan.write.name !== 'o1') throw new Error('Expected write o1')
})

test('write3d parses correctly', 'search synth\nnoise(10).write3d(vol0, geo0)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const plan = ast.plans[0]
    // Chain includes Call + Write3D node
    if (plan.chain.length !== 2) throw new Error('Expected 2 elements in chain (Call + Write3D)')
    if (!plan.write3d) throw new Error('Expected write3d')
    if (plan.write3d.tex3d.name !== 'vol0') throw new Error('Expected tex3d vol0')
    if (plan.write3d.geo.name !== 'geo0') throw new Error('Expected geo geo0')
})

// ============ Comment Preservation Tests ============

test('Line comment before statement is captured', 'search synth\n// this is a comment\nnoise(10).write(o0)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const plan = ast.plans[0]
    if (!plan.leadingComments) throw new Error('Expected leadingComments on plan')
    if (plan.leadingComments.length !== 1) throw new Error('Expected 1 leading comment')
    if (!plan.leadingComments[0].includes('this is a comment')) throw new Error('Expected comment text')
})

test('Multiple line comments before statement', 'search synth\n// first comment\n// second comment\nnoise(10).write(o0)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const plan = ast.plans[0]
    if (!plan.leadingComments) throw new Error('Expected leadingComments on plan')
    if (plan.leadingComments.length !== 2) throw new Error('Expected 2 leading comments')
    if (!plan.leadingComments[0].includes('first')) throw new Error('Expected first comment')
    if (!plan.leadingComments[1].includes('second')) throw new Error('Expected second comment')
})

test('Comment before chained method', 'search synth\nnoise(10)\n  // comment on bloom\n  .bloom().write(o0)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const chain = ast.plans[0].chain
    if (chain.length !== 3) throw new Error('Expected 3 elements in chain (noise, bloom, Write)')
    // bloom should have the leading comment
    const bloom = chain[1]
    if (!bloom.leadingComments) throw new Error('Expected leadingComments on bloom')
    if (!bloom.leadingComments[0].includes('comment on bloom')) throw new Error('Expected comment text on bloom')
})

test('Block comment is captured', 'search synth\n/* block comment */\nnoise(10).write(o0)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const plan = ast.plans[0]
    if (!plan.leadingComments) throw new Error('Expected leadingComments on plan')
    if (!plan.leadingComments[0].includes('block comment')) throw new Error('Expected block comment text')
})

test('Trailing comments at end of program', 'search synth\nnoise(10).write(o0)\n// trailing comment', (ast) => {
    if (!ast.trailingComments) throw new Error('Expected trailingComments on program')
    if (ast.trailingComments.length !== 1) throw new Error('Expected 1 trailing comment')
    if (!ast.trailingComments[0].includes('trailing')) throw new Error('Expected trailing comment text')
})


test('Comment with subchain marker', 'search synth\n// @subchain:begin name="feedback"\nnoise(10)\n  .bloom()\n  // @subchain:end\n  .write(o0)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const plan = ast.plans[0]
    // Plan should have the @subchain:begin comment
    if (!plan.leadingComments) throw new Error('Expected leadingComments on plan')
    if (!plan.leadingComments[0].includes('@subchain:begin')) throw new Error('Expected @subchain:begin marker')
    // Write should have the @subchain:end comment
    const chain = plan.chain
    const writeNode = chain[chain.length - 1]
    if (!writeNode.leadingComments) throw new Error('Expected leadingComments on write')
    if (!writeNode.leadingComments[0].includes('@subchain:end')) throw new Error('Expected @subchain:end marker')
})

// ============ First-Class Subchain Tests ============

test('Basic subchain with name', 'search synth, render\nnoise(10)\n  .subchain(name: "feedback loop") {\n    .loopBegin()\n    .loopEnd()\n  }\n  .write(o0)', (ast) => {
    if (ast.plans.length !== 1) throw new Error('Expected 1 plan')
    const plan = ast.plans[0]
    // Chain should have: noise, Subchain, Write
    if (plan.chain.length !== 3) throw new Error(`Expected 3 elements in chain, got ${plan.chain.length}`)
    const subchain = plan.chain[1]
    if (subchain.type !== 'Subchain') throw new Error(`Expected Subchain node, got ${subchain.type}`)
    if (subchain.name !== 'feedback loop') throw new Error(`Expected name 'feedback loop', got '${subchain.name}'`)
    if (subchain.body.length !== 2) throw new Error(`Expected 2 body elements, got ${subchain.body.length}`)
    if (subchain.body[0].name !== 'loopBegin') throw new Error('Expected loopBegin in body')
    if (subchain.body[1].name !== 'loopEnd') throw new Error('Expected loopEnd in body')
})

test('Subchain with name and id', 'search synth, render\nnoise(10)\n  .subchain(name: "loop", id: "sc1") {\n    .blur()\n  }\n  .write(o0)', (ast) => {
    const subchain = ast.plans[0].chain[1]
    if (subchain.type !== 'Subchain') throw new Error('Expected Subchain node')
    if (subchain.name !== 'loop') throw new Error(`Expected name 'loop', got '${subchain.name}'`)
    if (subchain.id !== 'sc1') throw new Error(`Expected id 'sc1', got '${subchain.id}'`)
})

test('Subchain with positional name', 'search synth\nnoise(10)\n  .subchain("my subchain") {\n    .bloom()\n  }\n  .write(o0)', (ast) => {
    const subchain = ast.plans[0].chain[1]
    if (subchain.type !== 'Subchain') throw new Error('Expected Subchain node')
    if (subchain.name !== 'my subchain') throw new Error(`Expected name 'my subchain', got '${subchain.name}'`)
})

test('Multiple subchains in one chain', 'search synth, filter, render\nnoise(10)\n  .subchain(name: "sc1") {\n    .loopBegin()\n    .loopEnd()\n  }\n  .subchain(name: "sc2") {\n    .loopBegin()\n    .loopEnd()\n  }\n  .adjust(mode: hsv)\n  .write(o0)', (ast) => {
    const plan = ast.plans[0]
    // Chain should have: noise, Subchain, Subchain, adjust, Write
    if (plan.chain.length !== 5) throw new Error(`Expected 5 elements in chain, got ${plan.chain.length}`)
    if (plan.chain[1].type !== 'Subchain') throw new Error('Expected first Subchain')
    if (plan.chain[2].type !== 'Subchain') throw new Error('Expected second Subchain')
    if (plan.chain[1].name !== 'sc1') throw new Error('Expected first subchain name sc1')
    if (plan.chain[2].name !== 'sc2') throw new Error('Expected second subchain name sc2')
})

test('Subchain with effect arguments', 'search synth, filter\nnoise(10)\n  .subchain("effects") {\n    .bloom(intensity: 0.5)\n    .blur(radius: 2)\n  }\n  .write(o0)', (ast) => {
    const subchain = ast.plans[0].chain[1]
    if (subchain.body.length !== 2) throw new Error('Expected 2 body elements')
    const bloom = subchain.body[0]
    if (!bloom.kwargs || bloom.kwargs.intensity?.value !== 0.5) throw new Error('Expected bloom intensity 0.5')
    const blur = subchain.body[1]
    if (!blur.kwargs || blur.kwargs.radius?.value !== 2) throw new Error('Expected blur radius 2')
})

test('Empty subchain should error', 'search synth\nnoise(10)\n  .subchain("empty") {\n  }\n  .write(o0)', () => {
    throw new Error('Should have thrown SyntaxError for empty subchain')
}, (e) => {
    if (!(e instanceof SyntaxError)) throw new Error('Expected SyntaxError')
    if (!e.message.includes('cannot be empty')) throw new Error('Expected empty subchain error message')
    console.log('PASS: Empty subchain should error (correctly caught)')
    return true
})

test('Subchain as first in chain should error (at validation)', 'search synth\nsubchain("bad") {\n  .blur()\n}.write(o0)', () => {
    throw new Error('Should have thrown SyntaxError')
}, (e) => {
    // Parser expects an identifier for a call, not subchain keyword at start of chain
    if (!(e instanceof SyntaxError)) throw new Error('Expected SyntaxError')
    console.log('PASS: Subchain as first in chain should error (correctly caught)')
    return true
})


// === Array literal — alternate input form for vec params ===
// Additive feature: parser produces an ArrayLiteral AST node when it
// encounters `[…]`. Existing vecN(...) constructor parsing is unchanged.

test('Array literal — vec4 arg', 'search synth\nnoise(pos: [0.05, 0.1, 0.45, 0.95]).write(o0)', (ast) => {
    const arg = ast.plans[0].chain[0].kwargs.pos
    if (arg.type !== 'ArrayLiteral') throw new Error('Expected ArrayLiteral, got ' + arg.type)
    if (arg.elements.length !== 4) throw new Error('Expected 4 elements')
    if (arg.elements[0].value !== 0.05) throw new Error('Expected 0.05 first')
    if (arg.elements[3].value !== 0.95) throw new Error('Expected 0.95 last')
})

test('Array literal — empty', 'search synth\nnoise(extra: []).write(o0)', (ast) => {
    const arg = ast.plans[0].chain[0].kwargs.extra
    if (arg.type !== 'ArrayLiteral') throw new Error('Expected ArrayLiteral')
    if (arg.elements.length !== 0) throw new Error('Expected empty')
})

test('Array literal — unary minus and arithmetic', 'search synth\nnoise(p: [-1, 2 + 0.5, 3]).write(o0)', (ast) => {
    const els = ast.plans[0].chain[0].kwargs.p.elements
    if (els[0].value !== -1) throw new Error('Expected -1')
    if (els[1].value !== 2.5) throw new Error('Expected 2.5 from 2 + 0.5')
})

test('Array literal — unterminated errors', 'search synth\nnoise(p: [1, 2, 3).write(o0)', () => {
    throw new Error('Should have thrown')
}, (e) => {
    if (!(e instanceof SyntaxError)) throw new Error('Expected SyntaxError')
    console.log('PASS: Unterminated array literal correctly errors')
    return true
})

test('Existing vecN(...) form is unchanged by array-literal addition', 'search synth\nnoise(p: vec3(1, 2, 3)).write(o0)', (ast) => {
    const arg = ast.plans[0].chain[0].kwargs.p
    if (arg.type !== 'Call') throw new Error('Expected Call, got ' + arg.type)
    if (arg.name !== 'vec3') throw new Error('Expected vec3 call, got ' + arg.name)
})

// ---------------------------------------------------------------------------
// Comments inside an argument list.
//
// The lexer emits COMMENT tokens and the parser consumed them only between
// statements and between chain links, so a comment written INSIDE a call's
// parentheses was `Unexpected token COMMENT`. scene() is the one construct that
// routinely runs to forty lines, and annotating its children is the first thing
// anyone tries.
//
// Comments in these positions are SKIPPED, not preserved: scene arguments are
// re-emitted on a single line, where a `//` comment would swallow the rest of
// the program.
// ---------------------------------------------------------------------------

test('comment inside a call argument list',
    'search synth\nnoise(\n  // the scale\n  10\n).write(o0)', (ast) => {
        const call = ast.plans[0].chain[0]
        if (call.args.length !== 1 || call.args[0].value !== 10) {
            throw new Error(`Expected one positional 10, got ${JSON.stringify(call.args)}`)
        }
    })

test('comment before a keyword argument, and trailing before the paren',
    'search synth\nnoise(\n  // leading\n  scale: 10, // trailing on the arg\n  seed: 2\n  // before the paren\n).write(o0)', (ast) => {
        const call = ast.plans[0].chain[0]
        if (call.kwargs.scale.value !== 10 || call.kwargs.seed.value !== 2) {
            throw new Error(`Expected scale 10 and seed 2, got ${JSON.stringify(call.kwargs)}`)
        }
    })

test('block comment between arguments',
    'search synth\nnoise(10 /* between */, 2).write(o0)', (ast) => {
        const call = ast.plans[0].chain[0]
        if (call.args.length !== 2) throw new Error(`Expected two positionals, got ${call.args.length}`)
    })

test('comment inside an array literal',
    'search synth\nnoise(p: [\n  1, // x\n  2,\n  // z\n  3\n]).write(o0)', (ast) => {
        const arg = ast.plans[0].chain[0].kwargs.p
        if (arg.type !== 'ArrayLiteral' || arg.elements.length !== 3) {
            throw new Error(`Expected a 3-element ArrayLiteral, got ${JSON.stringify(arg)}`)
        }
    })

test('comment inside an object literal',
    'search synth\nlet cfg = {\n  // a\n  a: 1,\n  b: 2 // b\n}\nnoise(10).write(o0)', (ast) => {
        const binding = ast.vars.find(v => v.name === 'cfg')
        if (Object.keys(binding.expr.properties).length !== 2) {
            throw new Error(`Expected two properties, got ${JSON.stringify(binding.expr)}`)
        }
    })

test('comment inside a nested scene() argument list',
    'search synth\nscene(\n  // the camera\n  camera(fov: 60),\n\n  // the meshes\n  mesh("sphere") // just one\n).write(o0)', (ast) => {
        const call = ast.plans[0].chain[0]
        if (call.name !== 'scene') throw new Error(`Expected scene(), got ${call.name}`)
        if (call.args.length !== 2) throw new Error(`Expected two scene children, got ${call.args.length}`)
    })

test('from(render, ...) as a chain starter',
    'search synth\nfrom(render, meshLoader()).write(o0)\nrender(o0)', (ast) => {
        const call = ast.plans[0].chain[0]
        if (call.name !== 'meshLoader') throw new Error(`Expected meshLoader, got ${call.name}`)
        if (call.namespace?.name !== 'render' || call.namespace?.resolved !== 'render' || call.namespace?.fromOverride !== true) {
            throw new Error(`Expected render fromOverride, got ${JSON.stringify(call.namespace)}`)
        }
        if (ast.render?.name !== 'o0') throw new Error(`Expected render(o0) preserved, got ${JSON.stringify(ast.render)}`)
    })

test('from(render, ...) as a chained step and with surrounding comments',
    'search synth\nnoise().from(/* ns */ render /* sep */, pointsEmit()).write(o0)\nrender(o0)', (ast) => {
        const step = ast.plans[0].chain[1]
        if (step.name !== 'pointsEmit') throw new Error(`Expected pointsEmit, got ${step.name}`)
        if (step.namespace?.name !== 'render' || step.namespace?.resolved !== 'render' || step.namespace?.fromOverride !== true) {
            throw new Error(`Expected render fromOverride, got ${JSON.stringify(step.namespace)}`)
        }
    })

test('from(render, ...) inside let binding preserves ordinary render() directive',
    'search synth\nlet p = from(render, pointsEmit())\nnoise().p().write(o0)\nrender(o0)', (ast) => {
        const binding = ast.vars.find(v => v.name === 'p')
        if (binding?.expr?.name !== 'pointsEmit' || binding?.expr?.namespace?.resolved !== 'render' || binding?.expr?.namespace?.fromOverride !== true) {
            throw new Error(`Expected bound render fromOverride, got ${JSON.stringify(binding)}`)
        }
        if (ast.render?.name !== 'o0') throw new Error(`Expected render(o0) preserved, got ${JSON.stringify(ast.render)}`)
    })

test('from(render) without second argument keeps P007 diagnostic',
    'search synth\nlet x = from(render)', null, (err) => {
        if (err.diagnostic?.code !== 'P007' || !err.message.includes("'from' requires exactly two arguments")) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

test('from(render, 1) with non-call second argument keeps P007 diagnostic',
    'search synth\nlet x = from(render, 1)', null, (err) => {
        if (err.diagnostic?.code !== 'P007' || !err.message.includes("'from' second argument must be a call expression")) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

test('from(true, probe()) keeps P007 identifier error',
    'search synth\nlet x = from(true, probe())', null, (err) => {
        if (err.diagnostic?.code !== 'P007' || !err.message.includes("'from' namespace argument must be an identifier")) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

test('from(if, probe()) keeps P001 unexpected keyword error',
    'search synth\nlet x = from(if, probe())', null, (err) => {
        if (err.diagnostic?.code !== 'P001' || !err.message.includes('Unexpected token IF')) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

test('from(render(o0), pointsEmit()) rejects call in namespace position',
    'search synth\nlet x = from(render(o0), pointsEmit())', null, (err) => {
        if (err.diagnostic?.code !== 'P001' || !err.message.includes('Unexpected token RENDER')) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

test('from(synth, render(o0)) rejects render keyword in second argument position',
    'search synth\nlet x = from(synth, render(o0))', null, (err) => {
        if (err.diagnostic?.code !== 'P001' || !err.message.includes('Unexpected token RENDER')) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

test('__proto__ kwarg defines an own enumerable property without hijacking AST prototype',
    'search synth\nnoise(__proto__: { a: 1 }).write(o0)', (ast) => {
        const kw = ast.plans[0].chain[0].kwargs
        if (Object.getPrototypeOf(kw) !== Object.prototype) {
            throw new Error('call.kwargs prototype was mutated')
        }
        if (!Object.hasOwn(kw, '__proto__') || !Object.keys(kw).includes('__proto__')) {
            throw new Error(`Expected own enumerable __proto__ key, got keys=${JSON.stringify(Object.keys(kw))}`)
        }
        if (kw.type !== undefined) {
            throw new Error(`Expected no inherited .type property, got ${kw.type}`)
        }
        if (kw['__proto__']?.type !== 'Object') {
            throw new Error(`Expected __proto__ value to be Object AST node, got ${JSON.stringify(kw['__proto__'])}`)
        }
    })

test('__proto__ object literal key defines an own enumerable property without hijacking prototype',
    'search synth\nscene(mesh("sphere", pos: { __proto__: { b: 2 }, x: 1 })).write(o0)', (ast) => {
        const props = ast.plans[0].chain[0].args[0].kwargs.pos.properties
        if (Object.getPrototypeOf(props) !== Object.prototype) {
            throw new Error('object literal properties prototype was mutated')
        }
        if (!Object.hasOwn(props, '__proto__') || !Object.keys(props).includes('__proto__')) {
            throw new Error(`Expected own enumerable __proto__ property, got keys=${JSON.stringify(Object.keys(props))}`)
        }
        if (props.type !== undefined) {
            throw new Error(`Expected no inherited .type property, got ${props.type}`)
        }
    })

test('__proto__ subchain kwarg reports P008 without corrupting subchain name or id',
    'search synth\nsolid().subchain(__proto__: "bad") { .noise() }.write(o0)', (ast) => {
        const sub = ast.plans[0].chain[1]
        if (sub.name !== null || sub.id !== null) {
            throw new Error(`Expected null name/id on subchain, got name=${sub.name} id=${sub.id}`)
        }
        if (sub.subchainArgumentDiagnostics?.[0]?.code !== 'P008') {
            throw new Error(`Expected P008 diagnostic for __proto__ subchain arg, got ${JSON.stringify(sub.subchainArgumentDiagnostics)}`)
        }
    })

test('osc(__proto__: { a: 1 }) does not hijack prototype or parse as Oscillator',
    'search synth\nnoise(scale: osc(__proto__: { a: 1 })).write(o0)', (ast) => {
        const arg = ast.plans[0].chain[0].kwargs.scale
        if (arg.type === 'Oscillator' || arg.oscType === 'Object') {
            throw new Error(`Expected __proto__ not to produce Oscillator, got ${JSON.stringify(arg)}`)
        }
        if (Object.getPrototypeOf(arg.kwargs) !== Object.prototype || !Object.hasOwn(arg.kwargs, '__proto__')) {
            throw new Error('Expected own __proto__ kwarg on fallback Call node without prototype mutation')
        }
    })

test('osc(type: oscKind.sine, __proto__: { a: 1 }) rejects __proto__ with P003',
    'search synth\nnoise(scale: osc(type: oscKind.sine, __proto__: { a: 1 })).write(o0)', null, (err) => {
        if (err.diagnostic?.code !== 'P003' || !err.message.includes("unknown parameter '__proto__'")) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

test('osc() rejects excess positional arguments with P003 (GAP-431)',
    'search synth\nnoise(scale: osc(sine, 0, 1, 1, 0, 1, extra)).write(o0)', null, (err) => {
        if (!(err instanceof SyntaxError) || err.diagnostic?.code !== 'P003') {
            throw new Error(`Expected P003 SyntaxError, got ${err?.constructor?.name} ${err?.diagnostic?.code} ${err?.message}`)
        }
    })

test('osc() rejects excess positional argument after keyword with P003 (GAP-431)',
    'search synth\nnoise(scale: osc(type: sine, 0, 1, 1, 0, 1, extra)).write(o0)', null, (err) => {
        if (!(err instanceof SyntaxError) || err.diagnostic?.code !== 'P003') {
            throw new Error(`Expected P003 SyntaxError, got ${err?.constructor?.name} ${err?.diagnostic?.code} ${err?.message}`)
        }
    })

test('osc(oscType.*) parses as Oscillator while osc(2), osc(w), and osc(pick(...)) stay Call (GAP-431)',
    'search synth\nnoise(scale: osc(oscType.sine), a: osc(2), b: osc(w), c: osc(pick(sine, tri))).write(o0)', (ast) => {
        const kw = ast.plans[0].chain[0].kwargs
        if (kw.scale.type !== 'Oscillator' || kw.scale.oscType?.type !== 'Member' || kw.scale.oscType.path.join('.') !== 'oscType.sine') {
            throw new Error(`Expected Oscillator for osc(oscType.sine), got ${JSON.stringify(kw.scale)}`)
        }
        for (const k of ['a', 'b', 'c']) {
            if (kw[k].type !== 'Call') {
                throw new Error(`Expected Call fallback for ${k}, got ${JSON.stringify(kw[k])}`)
            }
        }
    })

test('midi(__proto__: { a: 1 }) rejects __proto__ with P003',
    'search synth\nnoise(scale: midi(__proto__: { a: 1 })).write(o0)', null, (err) => {
        if (err.diagnostic?.code !== 'P003' || !err.message.includes("unknown parameter '__proto__'")) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

test('audio(__proto__: { a: 1 }) rejects __proto__ with P003',
    'search synth\nnoise(scale: audio(__proto__: { a: 1 })).write(o0)', null, (err) => {
        if (err.diagnostic?.code !== 'P003' || !err.message.includes("unknown parameter '__proto__'")) {
            throw new Error(`Unexpected error: ${err.diagnostic?.code} ${err.message}`)
        }
    })

{
    console.log('Running test: parse(tokens, null) treats null options as defaults')
    try {
        const ast = parse(lex('search synth\nnoise().write(o0)'), null)
        if (!ast || ast.plans?.length !== 1) {
            throw new Error('Expected valid AST from parse(tokens, null)')
        }
        console.log('PASS: parse(tokens, null) treats null options as defaults')
    } catch (e) {
        failed++
        console.error('FAIL: parse(tokens, null) treats null options as defaults')
        console.error(e)
        process.exitCode = 1
    }
}

{
    console.log('Running test: parse() rejects null/non-array/malformed tokens with structured SyntaxError and normalizes missing EOF')
    try {
        for (const bad of [null, undefined, 'search synth', 123, [null], [undefined], [42], [{}]]) {
            let caught = null
            try {
                parse(bad)
            } catch (err) {
                caught = err
            }
            if (!(caught instanceof SyntaxError) || caught.diagnostic?.code !== 'P001') {
                throw new Error(`Expected P001 SyntaxError for ${JSON.stringify(bad)}, got ${caught?.constructor?.name}: ${caught?.message} (${JSON.stringify(caught?.diagnostic)})`)
            }
        }

        // Empty token array synthesizes EOF and produces the same P004 missing-search SyntaxError as parse(lex(''))
        let emptyErr = null
        try {
            parse([])
        } catch (err) {
            emptyErr = err
        }
        if (!(emptyErr instanceof SyntaxError) || emptyErr.diagnostic?.code !== 'P004') {
            throw new Error(`Expected P004 SyntaxError for parse([]), got ${emptyErr?.constructor?.name}: ${emptyErr?.message}`)
        }

        // Truncated token stream without trailing EOF produces structured P004 SyntaxError rather than TypeError
        let truncErr = null
        try {
            parse([{ type: 'SEARCH', lexeme: 'search', line: 1, col: 1 }])
        } catch (err) {
            truncErr = err
        }
        if (!(truncErr instanceof SyntaxError) || truncErr.diagnostic?.code !== 'P004') {
            throw new Error(`Expected P004 SyntaxError for truncated search tokens, got ${truncErr?.constructor?.name}: ${truncErr?.message}`)
        }

        // Valid token stream omitting trailing EOF still parses cleanly
        const noEofAst = parse([
            { type: 'SEARCH', lexeme: 'search', line: 1, col: 1 },
            { type: 'IDENT', lexeme: 'synth', line: 1, col: 8 }
        ])
        if (!noEofAst || !Array.isArray(noEofAst.plans)) {
            throw new Error(`Expected valid AST for valid tokens without trailing EOF, got ${JSON.stringify(noEofAst)}`)
        }

        console.log('PASS: parse() rejects null/non-array/malformed tokens with structured SyntaxError and normalizes missing EOF')
    } catch (e) {
        failed++
        console.error('FAIL: parse() rejects null/non-array/malformed tokens with structured SyntaxError and normalizes missing EOF')
        console.error(e)
        process.exitCode = 1
    }
}

{
    try {
        const nullProto = Object.create(null)
        const malformedStreams = [
            [{ type: 'SEARCH', lexeme: 'search', line: 1, col: 1 }, { type: 'IDENT', lexeme: Symbol('ns'), line: 1, col: 8 }],
            [{ type: 'SEARCH', lexeme: 'search', line: 1, col: 1 }, { type: 'IDENT', lexeme: nullProto, line: 1, col: 8 }],
            [{ type: 'IDENT', lexeme: 'foo', line: Symbol('l'), col: 1 }],
            [{ type: 'IDENT', lexeme: 'foo', line: 1, col: nullProto }],
            [{ type: 'IDENT', line: 1, col: 1 }],
            [{ type: 'EOF', lexeme: Symbol('eof'), line: 1, col: 1 }]
        ]
        for (const stream of malformedStreams) {
            let caught = null
            try {
                parse(stream)
            } catch (err) {
                caught = err
            }
            if (!(caught instanceof SyntaxError) || caught.diagnostic?.code !== 'P001') {
                throw new Error(`Expected P001 SyntaxError for malformed token fields, got ${caught?.constructor?.name}: ${caught?.message}`)
            }
        }
        console.log('PASS: parse() rejects non-string lexemes and non-number line/col with P001 SyntaxError (GAP-351)')
    } catch (e) {
        failed++
        console.error('FAIL: parse() rejects non-string lexemes and non-number line/col with P001 SyntaxError (GAP-351)')
        console.error(e)
        process.exitCode = 1
    }
}

{
    const runLexTest = (name, fn) => {
        console.log(`Running test: ${name}`)
        try {
            fn()
            console.log(`PASS: ${name}`)
        } catch (e) {
            failed++
            console.error(`FAIL: ${name}`)
            console.error(e)
            process.exitCode = 1
        }
    }

    runLexTest('surface prefixes inside longer identifiers remain identifiers (GAP-165)', () => {
        const names = [
            'o0_mix', 's1_scale', 's2d', 'vol1_thresh', 'geo0_scale',
            'xyz0_pos', 'vel0_damp', 'rgba0_tint', 'mesh0_rot', 'o8_val'
        ]
        for (const name of names) {
            const source = `search synth\nlet ${name} = 0.5\nrender(o0)`
            const tokens = lex(source)
            const declared = tokens[tokens.findIndex(t => t.type === 'LET') + 1]
            assert.deepEqual([declared.type, declared.lexeme], ['IDENT', name], name)
            assert.deepEqual(compile(source).diagnostics, [], name)
        }
    })

    runLexTest('standalone surface references retain their token types and bounds (GAP-165)', () => {
        const cases = [
            ['o0', 'OUTPUT_REF'], ['o7', 'OUTPUT_REF'], ['s0', 'SOURCE_REF'],
            ['vol0', 'VOL_REF'], ['geo0', 'GEO_REF'], ['xyz0', 'XYZ_REF'],
            ['vel0', 'VEL_REF'], ['rgba0', 'RGBA_REF'], ['mesh0', 'MESH_REF']
        ]
        for (const [name, type] of cases) {
            assert.deepEqual(lex(name).map(t => [t.type, t.lexeme]), [[type, name], ['EOF', '']])
        }
        for (const name of ['o8', 'o10']) {
            assert.throws(() => lex(name), error => error.diagnostic?.code === 'L004')
        }
    })

    runLexTest('lex rejects non-string inputs cleanly (GAP-284)', () => {
        for (const bad of [null, undefined, 123, {}, []]) {
            let caught = null
            try {
                lex(bad)
            } catch (e) {
                caught = e
            }
            if (!(caught instanceof TypeError) || caught.message.includes('Cannot read properties')) {
                throw new Error(`Expected descriptive TypeError for lex(${JSON.stringify(bad)}), got ${caught}`)
            }
        }
    })

    runLexTest('lex scans arrow functions with strings, brackets, braces, comments, and multiline expressions (GAP-284)', () => {
        const cases = [
            ['foo(() => "a,b")', '"a,b"'],
            ['foo(() => ")")', '")"'],
            ['foo(() => "a\\"b,c")', '"a\\"b,c"'],
            ['foo(() => [1, 2])', '[1, 2]'],
            ['foo(() => {a: 1, b: 2})', '{a: 1, b: 2}'],
            ['foo(() => 1 /* ) */ + 2)', '1 /* ) */ + 2'],
            ['foo(() => (\n1 // )\n + 2\n))', '(\n1 // )\n + 2\n)']
        ]
        for (const [src, expectedExpr] of cases) {
            const toks = lex(src).map(t => [t.type, t.lexeme])
            const expected = [['IDENT', 'foo'], ['LPAREN', '('], ['FUNC', expectedExpr], ['RPAREN', ')'], ['EOF', '']]
            if (JSON.stringify(toks) !== JSON.stringify(expected)) {
                throw new Error(`Unexpected tokens for ${JSON.stringify(src)}: got ${JSON.stringify(toks)}, expected ${JSON.stringify(expected)}`)
            }
        }

        const multi = lex('foo(() => (\n1\n))\nbar')
        const bar = multi.find(t => t.lexeme === 'bar')
        if (!bar || bar.position?.line !== 4 || bar.position?.column !== 1 || bar.line !== 4 || bar.col !== 1) {
            throw new Error(`Expected bar at line 4 col 1, got line=${bar?.line} col=${bar?.col} pos=${JSON.stringify(bar?.position)}`)
        }
    })

    runLexTest('lex preserves escaped-LF string continuation and source coordinates while rejecting unterminated strings (GAP-284)', () => {
        const cont = lex('"a\\\nb"\nc')
        const strTok = cont.find(t => t.type === 'STRING')
        const cTok = cont.find(t => t.lexeme === 'c')
        if (!strTok || strTok.lexeme !== 'a\\\nb' || !cTok || cTok.position?.line !== 3 || cTok.position?.column !== 1 || cTok.line !== 3 || cTok.col !== 1) {
            throw new Error(`Unexpected escaped-LF continuation tokens: str=${JSON.stringify(strTok)} c=${JSON.stringify(cTok)} pos=${JSON.stringify(cTok?.position)}`)
        }
        for (const bad of ['"a\nb"', '\'a\nb\'', '"unterminated\\', 'foo(() => "unterminated\n)', 'foo(() => /* unterminated']) {
            let caught = null
            try {
                lex(bad)
            } catch (e) {
                caught = e
            }
            const expectedCode = bad.includes('/*') ? 'L003' : 'L002'
            if (!caught || caught.diagnostic?.code !== expectedCode) {
                throw new Error(`Expected ${expectedCode} for ${JSON.stringify(bad)}, got ${caught}`)
            }
        }
        // Normal escaped quotes and escaped backslashes still work
        const ok = lex('"a\\"b" "c\\\\" "d\\ne"')
        const strs = ok.filter(t => t.type === 'STRING').map(t => t.lexeme)
        if (JSON.stringify(strs) !== JSON.stringify(['a\\"b', 'c\\\\', 'd\\ne'])) {
            throw new Error(`Unexpected valid escaped strings: ${JSON.stringify(strs)}`)
        }
    })

    runLexTest('lex stops arrow functions before depth-0 // comments and rejects unbalanced or empty bodies (GAP-433)', () => {
        const trailing = lex('let cond = () => time > 1 // after 1s\nnoise()')
        const trailingPairs = trailing.map(t => [t.type, t.lexeme])
        const expectedTrailing = [
            ['LET', 'let'],
            ['IDENT', 'cond'],
            ['EQUAL', '='],
            ['FUNC', 'time > 1'],
            ['COMMENT', '// after 1s'],
            ['IDENT', 'noise'],
            ['LPAREN', '('],
            ['RPAREN', ')'],
            ['EOF', '']
        ]
        if (JSON.stringify(trailingPairs) !== JSON.stringify(expectedTrailing)) {
            throw new Error(`Unexpected trailing-comment tokens: got ${JSON.stringify(trailingPairs)}, expected ${JSON.stringify(expectedTrailing)}`)
        }
        const commentTok = trailing.find(t => t.type === 'COMMENT')
        if (!commentTok || commentTok.line !== 1 || commentTok.col !== 27) {
            throw new Error(`Unexpected trailing comment coordinates: ${JSON.stringify(commentTok)}`)
        }

        // Line comments inside grouped delimiters stay inside FUNC
        const grouped = lex('foo(() => (\n1 // )\n + 2\n))')
        const groupedFunc = grouped.find(t => t.type === 'FUNC')
        if (!groupedFunc || groupedFunc.lexeme !== '(\n1 // )\n + 2\n)') {
            throw new Error(`Unexpected grouped multiline arrow lexeme: ${JSON.stringify(groupedFunc)}`)
        }

        // Mismatched closers, unclosed delimiters, and empty bodies all throw L001
        const badCases = [
            'let f = () => [1)\nnoise().write(o0)',
            'let f = () => (1]\nnoise().write(o0)',
            'let f = () => {1)\nnoise().write(o0)',
            'let f = () => (1 + 2',
            'let f = () => [1, 2',
            'let f = () => { a: 1',
            'if (() => ) { noise().write(o0) }',
            'let f = () => ',
            'let f = () => // only comment\nnoise().write(o0)',
            'foo(() => , 1)',
            'let f = () => /* comment only */'
        ]
        for (const bad of badCases) {
            let caught = null
            try {
                lex(bad)
            } catch (e) {
                caught = e
            }
            if (!caught || !(caught instanceof SyntaxError) || caught.diagnostic?.code !== 'L001') {
                throw new Error(`Expected SyntaxError(L001) for ${JSON.stringify(bad)}, got ${caught}`)
            }
        }
    })

    runLexTest('read() and read3d() bind keywords before positionals, reject unknown/excess args, and preserve non-literal _skip (GAP-432)', () => {
        const mixed1 = parse(lex('search synth3d\nread3d(tex3d: vol0, geo0).write3d(vol1, geo1)'))
        const r1 = mixed1.plans[0].chain[0]
        assert.equal(r1.type, 'Read3D')
        assert.equal(r1.tex3d?.type, 'VolRef')
        assert.equal(r1.tex3d?.name, 'vol0')
        assert.equal(r1.geo?.type, 'GeoRef')
        assert.equal(r1.geo?.name, 'geo0')

        const mixed2 = parse(lex('search synth3d\nread3d(geo: geo1, vol1).write3d(vol0, geo0)'))
        const r2 = mixed2.plans[0].chain[0]
        assert.equal(r2.tex3d?.name, 'vol1')
        assert.equal(r2.geo?.name, 'geo1')

        const skipTrue = parse(lex('search synth\nread(o0, _skip: true).write(o1)'))
        assert.strictEqual(skipTrue.plans[0].chain[0]._skip, true)
        const skipFalse = parse(lex('search synth\nread(o0, _skip: false).write(o1)'))
        assert.strictEqual(skipFalse.plans[0].chain[0]._skip, undefined)

        const randSkip = parse(lex('search synth\nread(o0, _skip: chance(0.5)).write(o1)'))
        assert.equal(randSkip.plans[0].chain[0]._skip?.type, 'Random')
        const randSkip3d = parse(lex('search synth3d\nread3d(vol0, geo0, _skip: chance(0.5)).write3d(vol1, geo1)'))
        assert.equal(randSkip3d.plans[0].chain[0]._skip?.type, 'Random')

        for (const bad of [
            'search synth\nread(surface: o0, o1).write(o2)',
            'search synth\nread(tex: o0, surface: o1).write(o2)',
            'search synth\nread(o0, o1).write(o2)',
            'search synth\nread(o0, bogus: 123).write(o1)',
            'search synth3d\nread3d(tex3d: vol0, geo: geo0, vol1).write3d(vol2, geo2)',
            'search synth3d\nread3d(vol0, geo0, vol1).write3d(vol2, geo2)',
            'search synth3d\nread3d(vol0, geo0, bogus: 1).write3d(vol1, geo1)'
        ]) {
            assert.throws(
                () => parse(lex(bad)),
                err => err instanceof SyntaxError && err.diagnostic?.code === 'P003',
                `expected P003 for ${JSON.stringify(bad)}`
            )
        }
    })
}
