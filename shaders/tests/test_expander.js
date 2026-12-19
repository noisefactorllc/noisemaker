import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { validate, registerStarterOps } from '../src/lang/validator.js'
import { registerOp } from '../src/lang/ops.js'
import { registerEffect } from '../src/runtime/registry.js'
import { expand } from '../src/runtime/expander.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { compileGraph, compileGraphFor, recompile, swapGraph } from '../src/runtime/compiler.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import Noise3d from '../effects/synth3d/noise3d/definition.js'

registerOp('synth.osc', {
    name: 'osc',
    args: [{ name: 'freq', type: 'float', default: 60 }]
})
registerOp('filter.blend', {
    name: 'blend',
    args: [{ name: 'tex', type: 'surface' }]
})
registerStarterOps(['synth.osc'])

registerEffect('synth.osc', {
    name: 'osc',
    passes: [
        {
            type: 'render',
            program: 'osc',
            outputs: { color: 'outputTex' }
        }
    ]
})
registerEffect('filter.blend', {
    name: 'blend',
    passes: [{
        type: 'render',
        program: 'blend',
        inputs: {
            src: 'inputTex',
            tex: 'tex'
        },
        outputs: { color: 'outputTex' }
    }]
})

function compile(code) {
    const tokens = lex(code)
    const ast = parse(tokens)
    return validate(ast)
}

let failed = 0

function test(name, code, check) {
    try {
        console.log(`Running test: ${name}`)
        const result = compile(code)
        if (result.diagnostics.length > 0) {
            throw new Error(`Compilation failed: ${JSON.stringify(result.diagnostics)}`)
        }
        const expanded = expand(result)
        check(expanded)
        console.log(`PASS: ${name}`)
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e)
        failed++
    }
}

process.on('exit', () => { if (failed > 0) process.exitCode = 1 })

// Effects render into their own internal texture; the terminal write() becomes
// a trailing blit into the user surface (o0..o7 are user-only).
test('Expand Simple Chain', 'search synth, filter\nosc(10).write(o0)', (result) => {
    if (result.errors.length > 0) throw new Error(result.errors[0].message)
    // osc renders to its node texture; write(o0) adds a blit pass into global_o0.
    if (result.passes.length !== 2) throw new Error(`Expected 2 passes, got ${result.passes.length}`)
    const pass = result.passes[0]
    if (pass.program !== 'node_0_osc') throw new Error(`Expected node_0_osc program, got ${pass.program}`)
    if (pass.outputs.color !== 'node_0_out') throw new Error(`Expected output node_0_out, got ${pass.outputs.color}`)
    const blit = result.passes[1]
    if (blit.program !== 'blit') throw new Error(`Expected blit program, got ${blit.program}`)
    if (blit.inputs.src !== 'node_0_out') throw new Error(`Expected blit src=node_0_out, got ${blit.inputs.src}`)
    if (blit.outputs.color !== 'global_o0') throw new Error(`Expected blit output global_o0, got ${blit.outputs.color}`)
})

test('Expand Blend Chain', 'search synth, filter\nosc(10).blend(read(o0)).write(o1)', (result) => {
    if (result.errors.length > 0) throw new Error(result.errors[0].message)
    // osc -> blend -> blit
    // osc is node_0, blend is node_1; the write(o1) terminal becomes a blit.
    if (result.passes.length !== 3) throw new Error(`Expected 3 passes, got ${result.passes.length}`)

    const oscPass = result.passes[0]
    if (oscPass.program !== 'node_0_osc') throw new Error(`Expected node_0_osc first, got ${oscPass.program}`)

    const blendPass = result.passes[1]
    if (blendPass.program !== 'node_1_blend') throw new Error(`Expected node_1_blend second, got ${blendPass.program}`)
    if (blendPass.inputs.src !== 'node_0_out') throw new Error(`Expected src=node_0_out, got ${blendPass.inputs.src}`)
    if (blendPass.inputs.tex !== 'global_o0') throw new Error(`Expected tex=global_o0, got ${blendPass.inputs.tex}`)

    const blit = result.passes[2]
    if (blit.program !== 'blit') throw new Error(`Expected blit third, got ${blit.program}`)
    if (blit.inputs.src !== 'node_1_out') throw new Error(`Expected blit src=node_1_out, got ${blit.inputs.src}`)
    if (blit.outputs.color !== 'global_o1') throw new Error(`Expected blit output global_o1, got ${blit.outputs.color}`)
})

async function testAsync(name, fn) {
    try {
        console.log(`Running test: ${name}`)
        await fn()
        console.log(`PASS: ${name}`)
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e)
        failed++
    }
}

function makeMockBackend() {
    const backend = {
        programs: new Map(),
        textures: new Map(),
        async compileProgram(id, spec) {
            backend.programs.set(id, { id, spec })
        },
        releaseProgram() {}
    }
    return backend
}

await testAsync('Geo-only write3d(none, geo0) registers blit program and compiles cleanly', async () => {
    const renderer = new CanvasRenderer({ canvas: null, width: 64, height: 64 })
    const inst = typeof Noise3d === 'function' ? new Noise3d() : Noise3d
    inst.shaders = { precompute: { fragment: '#version 300 es\nvoid main(){}' } }
    renderer.registerEffectWithRuntime({ namespace: inst.namespace, name: inst.func, instance: inst })
    registerStarterOps([inst.func, `${inst.namespace}.${inst.func}`])

    const graph = compileGraph('search synth3d\nnoise3d().write3d(none, geo0)\nrender(o0)')
    const geoBlit = graph.passes.find(p => p.id.endsWith('_write3d_geo_blit'))
    if (!geoBlit || geoBlit.program !== 'blit') {
        throw new Error(`Expected _write3d_geo_blit pass with program "blit", got ${JSON.stringify(graph.passes.map(p => `${p.id}:${p.program}`))}`)
    }
    if (!graph.programs.blit) {
        throw new Error('Expected graph.programs.blit to be registered for geo-only write3d pass')
    }
    const backend = makeMockBackend()
    await new Pipeline(graph, backend).compilePrograms(graph)
    if (!backend.programs.has('blit')) {
        throw new Error('Expected Pipeline.compilePrograms() to compile builtin blit program')
    }
})

await testAsync('Plan final_blit without inline _write registers blit program and compiles cleanly', async () => {
    const graph = expand({
        plans: [{
            chain: [{ op: '_read', builtin: true, temp: 0, args: { tex: { kind: 'output', name: 'o1' } }, from: null }],
            write: { kind: 'output', name: 'o0' }
        }],
        render: { kind: 'output', name: 'o0' }
    })
    const finalBlit = graph.passes.find(p => p.id === 'final_blit_o0')
    if (!finalBlit || finalBlit.program !== 'blit') {
        throw new Error(`Expected final_blit_o0 pass with program "blit", got ${JSON.stringify(graph.passes.map(p => `${p.id}:${p.program}`))}`)
    }
    if (!graph.programs.blit) {
        throw new Error('Expected graph.programs.blit to be registered for final_blit pass')
    }
    const backend = makeMockBackend()
    await new Pipeline(graph, backend).compilePrograms(graph)
    if (!backend.programs.has('blit')) {
        throw new Error('Expected Pipeline.compilePrograms() to compile builtin blit program')
    }
})

await testAsync('swapGraph and formatError handle thrown null, undefined, primitives, and cyclic objects safely', async () => {
    const cyc = { label: 'loop' }
    cyc.self = cyc
    const nullProtoCyc = Object.create(null)
    nullProtoCyc.self = nullProtoCyc

    for (const [label, thrown] of [
        ['null', null],
        ['undefined', undefined],
        ['string', 'plain failure'],
        ['cyclic object', cyc],
        ['cyclic null-prototype object', nullProtoCyc],
    ]) {
        const p = {
            width: 64,
            height: 64,
            runPendingLifecycleInits() { throw thrown }
        }
        const ok = swapGraph(p, {})
        if (ok !== false) {
            throw new Error(`${label}: expected swapGraph to return false, got ${ok}`)
        }
        if (p.swapRefusal !== thrown) {
            throw new Error(`${label}: expected pipeline.swapRefusal to record thrown value`)
        }
    }

    // Later rebuild failure throwing a cyclic object completes rollback cleanly and returns false
    let restoredSurfaces = false
    const rollbackPipeline = {
        width: 64,
        height: 64,
        graph: { id: 'prev' },
        previousStepStateKeys: { kept: true },
        createSurfaces() {
            if (!this._failedOnce) {
                this._failedOnce = true
                throw cyc
            }
            restoredSurfaces = true
        },
        collectDefaultUniforms() { return {} },
        recreateTextures() {},
        initAsyncEffects() {},
    }
    const swapped = swapGraph(rollbackPipeline, { id: 'next' })
    if (swapped !== false || !restoredSurfaces || rollbackPipeline.graph.id !== 'prev') {
        throw new Error('Expected rollback swapGraph on cyclic throw to restore previous graph and return false')
    }
})

await testAsync('expand, compileGraph, compileGraphFor, and recompile accept null options and guard prototype plan types', async () => {
    const expandedEmpty = expand({ plans: [], render: { kind: 'output', name: 'o0' } }, null)
    if (!Array.isArray(expandedEmpty.passes) || expandedEmpty.errors.length !== 0) {
        throw new Error(`Expected expand({ plans: [], render: o0 }, null) to succeed cleanly, got ${JSON.stringify(expandedEmpty)}`)
    }

    for (const badType of ['toString', 'constructor', 'valueOf']) {
        const res = expand({ plans: [{ type: badType }] })
        const msg = res.errors?.[0]?.message || ''
        if (!msg.includes(`('${badType}')`) || msg.includes('[native code]')) {
            throw new Error(`Expected clean control-flow error for ${badType}, got ${JSON.stringify(msg)}`)
        }
    }

    const compiledNullOpts = compileGraph('search synth\nosc(10).write(o0)', null)
    if (!compiledNullOpts || compiledNullOpts.passes.length !== 2) {
        throw new Error('Expected compileGraph(src, null) to compile cleanly')
    }

    const stubPipeline = { width: 64, height: 64 }
    const graphForNull = compileGraphFor(stubPipeline, 'search synth\nosc(10).write(o0)', null)
    if (!graphForNull || graphForNull.passes.length !== 2) {
        throw new Error('Expected compileGraphFor(pipeline, src, null) to compile cleanly')
    }

    const recompileBad = recompile(stubPipeline, 'search synth\nnot_a_real_op().write(o0)', null)
    if (recompileBad !== null) {
        throw new Error('Expected recompile with invalid source and null options to return null')
    }
})

await testAsync('expand matches exact o[0-7] surfaces, isolates Object.prototype uniforms/globals, and guards null results or plans', async () => {
    const { registerEffect, unregisterEffect } = await import('../src/runtime/registry.js')

    // 1. expand(null) and expand({ plans: [null] }) return structured graph results without throwing
    const nullRes = expand(null)
    if (!nullRes || !Array.isArray(nullRes.passes) || nullRes.passes.length !== 0 || !Array.isArray(nullRes.errors) || nullRes.errors.length === 0) {
        throw new Error(`Expected structured error graph for expand(null), got ${JSON.stringify(nullRes)}`)
    }
    const nullPlanRes = expand({ plans: [null] })
    if (!nullPlanRes || !Array.isArray(nullPlanRes.passes) || !Array.isArray(nullPlanRes.errors) || nullPlanRes.errors.length === 0) {
        throw new Error(`Expected structured error graph for expand({ plans: [null] }), got ${JSON.stringify(nullPlanRes)}`)
    }

    // 2. Internal texture o1_blur is NOT hijacked as pipeline input, toString global keeps default 5,
    //    and pass uniform alias 'valueOf' does NOT copy Object.prototype.valueOf
    registerEffect('user.expGap290', {
        name: 'expGap290',
        namespace: 'user',
        globals: {
            toString: { type: 'float', default: 5, uniform: 'toString' }
        },
        textures: {
            o1_blur: { width: 64, height: 64 }
        },
        passes: [{
            program: 'main',
            inputs: { u_blur: 'o1_blur', u_in: 'o0' },
            outputs: { color: 'outputTex' },
            uniforms: { aliased: 'valueOf' }
        }],
        shaders: { main: { glsl: 'void main(){}' } }
    })
    registerEffect('user.srcGap290', {
        name: 'srcGap290',
        namespace: 'user',
        passes: [{ program: 'main', outputs: { color: 'outputTex' } }],
        shaders: { main: { glsl: 'void main(){}' } }
    })
    try {
        const g = expand({
            plans: [{
                chain: [
                    null,
                    { op: 'user.srcGap290', temp: 0, from: null, args: {} },
                    { op: 'user.expGap290', temp: 1, from: 0, args: {} }
                ],
                write: { kind: 'output', name: 'o0' }
            }]
        })
        const p1 = g.passes[1]
        if (p1.inputs.u_blur !== 'node_1_o1_blur') {
            throw new Error(`Expected internal texture o1_blur to resolve to node_1_o1_blur, got ${p1.inputs.u_blur}`)
        }
        if (p1.inputs.u_in !== 'node_0_out') {
            throw new Error(`Expected canonical surface o0 to resolve to pipeline input node_0_out, got ${p1.inputs.u_in}`)
        }
        if (!Object.hasOwn(p1.uniforms, 'toString') || p1.uniforms.toString !== 5) {
            throw new Error(`Expected own toString uniform default 5, got hasOwn=${Object.hasOwn(p1.uniforms, 'toString')} val=${typeof p1.uniforms.toString}`)
        }
        if (Object.hasOwn(p1.uniforms, 'aliased')) {
            throw new Error(`Expected pass uniform alias 'valueOf' not to leak Object.prototype.valueOf, got ${typeof p1.uniforms.aliased}`)
        }
    } finally {
        unregisterEffect('user.expGap290')
        unregisterEffect('user.srcGap290')
    }
})

await testAsync('compileGraph rejects non-string source with explicit TypeError and compileGraphFor returns null (GAP-324)', async () => {
    for (const badSource of [null, undefined, 42, {}, []]) {
        let threw = null
        try {
            compileGraph(badSource)
        } catch (err) {
            threw = err
        }
        if (!(threw instanceof TypeError) || !/source must be a string/.test(threw.message)) {
            throw new Error(`Expected TypeError(/source must be a string/) for compileGraph(${typeof badSource}), got ${threw}`)
        }
        const res = compileGraphFor({ width: 64, height: 64 }, badSource)
        if (res !== null) {
            throw new Error(`Expected compileGraphFor to return null for non-string source, got ${res}`)
        }
    }
})

await testAsync('expand handles null-prototype and Symbol plan types and step keys without throwing coercion TypeError (GAP-348)', async () => {
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    const toxic = Object.create(null)
    Object.defineProperty(toxic, Symbol.toStringTag, {
        get() { throw new Error('tag boom') }
    })
    for (const badType of [Object.create(null), Symbol('plan'), toxic]) {
        const graph = expand({ plans: [{ type: badType }] })
        if (!graph || !Array.isArray(graph.passes) || !Array.isArray(graph.errors) ||
            !graph.errors.some(e => typeof e.message === 'string' && e.message.includes('control flow'))) {
            throw new Error(`Expected control-flow error for non-string plan.type, got ${JSON.stringify(graph)}`)
        }
    }

    registerEffect('user.srcGap348', {
        name: 'srcGap348',
        namespace: 'user',
        passes: [{ program: 'main', outputs: { color: 'outputTex' }, uniforms: { badRef: Object.create(null) } }],
        shaders: { main: { glsl: 'void main(){}' } }
    })
    try {
        const graph = expand({
            plans: [{
                chain: [
                    { op: Object.create(null), temp: 0, from: null, args: {} },
                    { op: Symbol('missing'), temp: 1, from: null, args: {} },
                    { op: 'user.srcGap348', temp: Object.create(null), from: null, args: {} }
                ],
                write: { kind: 'output', name: 'o0' }
            }]
        }, { shaderOverrides: {} })
        if (!graph || !Array.isArray(graph.passes) || graph.errors.length < 2) {
            throw new Error(`Expected expand to record missing-effect errors without throwing TypeError, got ${JSON.stringify(graph)}`)
        }
    } finally {
        unregisterEffect('user.srcGap348')
    }
})

// GAP-440: Statically resolved statement-level use(part) and maybe() blocks must expand cleanly
await testAsync('GAP-440: expander unwraps validator-resolved statement-level use(part) and maybe() blocks', async () => {
    const partProgram = compile('search synth\npart bg {\n  osc(10).write(o0)\n}\nuse(bg)\nrender(o0)')
    if (partProgram.diagnostics.length !== 0) {
        throw new Error(`Expected zero diagnostics for statement use(bg), got ${JSON.stringify(partProgram.diagnostics)}`)
    }
    const partGraph = expand(partProgram)
    if (partGraph.errors.length !== 0) {
        throw new Error(`Expected zero expand errors for statement use(bg), got ${JSON.stringify(partGraph.errors)}`)
    }
    if (!partGraph.passes.some(p => p.program === 'node_0_osc')) {
        throw new Error(`Expected node_0_osc pass from statement use(bg), got ${JSON.stringify(partGraph.passes.map(p => p.program))}`)
    }

    const maybeTaken = compile('search synth\nseed 1\nosc(10).write(o0)\nmaybe(1) {\n  let f = 120\n  osc(freq: f).write(o1)\n}\nrender(o1)')
    if (maybeTaken.diagnostics.length !== 0) {
        throw new Error(`Expected zero diagnostics for maybe(1), got ${JSON.stringify(maybeTaken.diagnostics)}`)
    }
    const takenGraph = expand(maybeTaken)
    if (takenGraph.errors.length !== 0) {
        throw new Error(`Expected zero expand errors for maybe(1), got ${JSON.stringify(takenGraph.errors)}`)
    }
    const o1Pass = takenGraph.passes.find(p => p.uniforms?.freq === 120)
    if (!o1Pass) {
        throw new Error(`Expected maybe(1) body chain with freq=120 to expand, got ${JSON.stringify(takenGraph.passes.map(p => p.uniforms))}`)
    }

    const maybeSkipped = compile('search synth\nseed 1\nosc(10).write(o0)\nmaybe(0) {\n  osc(freq: 120).write(o1)\n}\nrender(o0)')
    const skippedGraph = expand(maybeSkipped)
    if (skippedGraph.errors.length !== 0) {
        throw new Error(`Expected zero expand errors for maybe(0), got ${JSON.stringify(skippedGraph.errors)}`)
    }
    if (skippedGraph.passes.some(p => p.uniforms?.freq === 120)) {
        throw new Error('Untaken maybe(0) body must not emit passes')
    }

    const nested = compile('search synth\nseed 1\npart inner {\n  maybe(1) {\n    osc(freq: 90).write(o0)\n  }\n}\nuse(inner)\nrender(o0)')
    const nestedGraph = expand(nested)
    if (nestedGraph.errors.length !== 0 || !nestedGraph.passes.some(p => p.uniforms?.freq === 90)) {
        throw new Error(`Expected nested use/maybe to expand cleanly, got errors=${JSON.stringify(nestedGraph.errors)}`)
    }

    // Real if-statements (even with static true) must still report unsupported control flow ('if')
    const dynamicIf = compile('search synth\nif (true) {\n  osc(10).write(o0)\n}\nrender(o0)')
    const ifGraph = expand(dynamicIf)
    if (!ifGraph.errors.some(e => e.message === "The runtime does not yet execute control flow ('if')")) {
        throw new Error(`Expected if-statement control-flow error, got ${JSON.stringify(ifGraph.errors)}`)
    }
})

// GAP-443: Partial shaderOverrides on a multi-pass effect must keep unmodified sibling programs
await testAsync('GAP-443: partial shaderOverrides merges over effectDef.shaders instead of dropping sibling programs', async () => {
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerOp('synth.multiPassOverride443', { name: 'multiPassOverride443', args: [] })
    registerStarterOps(['synth.multiPassOverride443'])
    registerEffect('synth.multiPassOverride443', {
        name: 'multiPassOverride443',
        namespace: 'synth',
        passes: [
            { name: 'sim', program: 'sim', outputs: { fragColor: 'stateA' } },
            { name: 'render', program: 'render', inputs: { src: 'stateA' }, outputs: { fragColor: 'outputTex' } }
        ],
        shaders: {
            sim: { glsl: '// original sim\nvoid main(){}' },
            render: { glsl: '// original render\nvoid main(){}' }
        }
    })
    try {
        const compiled = compile('search synth\nmultiPassOverride443().write(o0)\nrender(o0)')
        if (compiled.diagnostics.length !== 0) {
            throw new Error(`Expected zero diagnostics, got ${JSON.stringify(compiled.diagnostics)}`)
        }
        const graph = expand(compiled, {
            shaderOverrides: {
                0: {
                    render: { glsl: '// overridden render\nvoid main(){}' }
                }
            }
        })
        if (graph.errors.length !== 0) {
            throw new Error(`Expected zero expand errors, got ${JSON.stringify(graph.errors)}`)
        }
        if (!graph.programs.node_0_sim) {
            throw new Error(`Expected unmodified sibling program node_0_sim to remain in graph.programs, got ${JSON.stringify(Object.keys(graph.programs))}`)
        }
        if (graph.programs.node_0_sim.glsl !== '// original sim\nvoid main(){}') {
            throw new Error(`Expected original sim shader, got ${graph.programs.node_0_sim.glsl}`)
        }
        if (graph.programs.node_0_render?.glsl !== '// overridden render\nvoid main(){}') {
            throw new Error(`Expected overridden render shader, got ${graph.programs.node_0_render?.glsl}`)
        }
    } finally {
        unregisterEffect('synth.multiPassOverride443')
    }
})

// GAP-444: passDef.uniforms alias resolution must prefer the current step's global over upstream pipelineUniforms
await testAsync('GAP-444: passDef.uniforms prefers step global over upstream pipelineUniforms and propagates float uniformSpecs', async () => {
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerOp('filter.upShape444', {
        name: 'upShape444',
        args: [{ name: 'shape', type: 'int', default: 0 }, { name: 'layoutMode', type: 'int', default: 0 }]
    })
    registerOp('filter.downEdge444', {
        name: 'downEdge444',
        args: [
            { name: 'shape', type: 'int', default: 0 },
            { name: 'layout', type: 'int', default: 0 },
            { name: 'mix', type: 'float', default: 0.5, min: 0, max: 1 }
        ]
    })
    registerEffect('filter.upShape444', {
        name: 'upShape444',
        namespace: 'filter',
        globals: {
            shape: { type: 'int', default: 0, uniform: 'shape' },
            layoutMode: { type: 'int', default: 0, uniform: 'layoutMode' }
        },
        passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }],
        shaders: { main: { glsl: 'void main(){}' } }
    })
    registerEffect('filter.downEdge444', {
        name: 'downEdge444',
        namespace: 'filter',
        globals: {
            shape: { type: 'int', default: 0, uniform: 'sobelMetric' },
            layout: { type: 'int', default: 0, uniform: 'layout' },
            mix: { type: 'float', default: 0.5, uniform: 'mixAmt', min: 0, max: 1 },
            gain: { type: 'float', default: 0.25, min: 0, max: 1 }
        },
        passes: [{
            name: 'main',
            program: 'main',
            inputs: { inputTex: 'inputTex' },
            uniforms: { shape: 'sobelMetric', layoutMode: 'layout', blendFactor: 'mix', gainAlias: 'gain' },
            outputs: { fragColor: 'outputTex' }
        }],
        shaders: { main: { glsl: 'void main(){}' } }
    })
    try {
        const compiled = compile('search synth, filter\nosc(10).upShape444(shape: 2, layoutMode: 9).downEdge444(shape: 0, layout: 3, mix: 0.9).write(o0)\nrender(o0)')
        if (compiled.diagnostics.length !== 0) {
            throw new Error(`Expected zero diagnostics, got ${JSON.stringify(compiled.diagnostics)}`)
        }
        const graph = expand(compiled)
        if (graph.errors.length !== 0) {
            throw new Error(`Expected zero expand errors, got ${JSON.stringify(graph.errors)}`)
        }
        const downPass = graph.passes.find(p => p.nodeId === 'node_2')
        if (!downPass) throw new Error('Expected node_2 pass')
        if (downPass.uniforms.shape !== 0) {
            throw new Error(`Expected downEdge444 shape=0 (not upstream 2), got ${downPass.uniforms.shape}`)
        }
        if (downPass.uniforms.layoutMode !== 3) {
            throw new Error(`Expected downEdge444 layoutMode=3 (not upstream 9), got ${downPass.uniforms.layoutMode}`)
        }
        if (downPass.uniforms.blendFactor !== 0.9) {
            throw new Error(`Expected downEdge444 blendFactor=0.9 (not default 0.5), got ${downPass.uniforms.blendFactor}`)
        }
        if (downPass.uniforms.gainAlias !== 0.25) {
            throw new Error(`Expected downEdge444 gainAlias=0.25 default, got ${downPass.uniforms.gainAlias}`)
        }
        if (downPass.uniformSpecs?.blendFactor?.type !== 'float' ||
            downPass.uniformSpecs.blendFactor.min !== 0 ||
            downPass.uniformSpecs.blendFactor.max !== 1) {
            throw new Error(`Expected float uniformSpecs for aliased blendFactor, got ${JSON.stringify(downPass.uniformSpecs?.blendFactor)}`)
        }
        if (downPass.uniformSpecs?.shape?.type !== 'int') {
            throw new Error(`Expected int uniformSpecs for aliased shape, got ${JSON.stringify(downPass.uniformSpecs?.shape)}`)
        }
        // Omitted downstream args must still take downEdge444's own defaults rather than upstream shape/layoutMode
        const defaultGraph = expand(compile('search synth, filter\nosc(10).upShape444(shape: 2, layoutMode: 9).downEdge444().write(o0)\nrender(o0)'))
        const defaultPass = defaultGraph.passes.find(p => p.nodeId === 'node_2')
        if (!defaultPass || defaultPass.uniforms.shape !== 0 || defaultPass.uniforms.layoutMode !== 0 || defaultPass.uniforms.blendFactor !== 0.5) {
            throw new Error(`Expected default downEdge444 uniforms {shape:0, layoutMode:0, blendFactor:0.5}, got ${JSON.stringify(defaultPass?.uniforms)}`)
        }
    } finally {
        unregisterEffect('filter.upShape444')
        unregisterEffect('filter.downEdge444')
    }
})

// GAP-441: _skip must restore upstream from step.from, not leak outer input into skipped starter args, and skip read/read3d
await testAsync('GAP-441: _skip honors step.from, skips starter surface args without leaking, and skips read/read3d', async () => {
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerOp('synth.solid441', { name: 'solid441', args: [] })
    registerStarterOps(['synth.solid441'])
    registerOp('filter.inv441', { name: 'inv441', args: [] })
    registerOp('filter.mix441', { name: 'mix441', args: [{ name: 'tex', type: 'surface', default: 'none' }] })
    registerOp('render.r3d441', { name: 'r3d441', args: [] })
    registerEffect('synth.solid441', {
        name: 'solid441',
        passes: [{ type: 'render', program: 'solid441', outputs: { color: 'outputTex' } }]
    })
    registerEffect('filter.inv441', {
        name: 'inv441',
        passes: [{ type: 'render', program: 'inv441', inputs: { inputTex: 'inputTex' }, outputs: { color: 'outputTex' } }]
    })
    registerEffect('filter.mix441', {
        name: 'mix441',
        globals: { tex: { type: 'surface', default: 'none', colorModeUniform: 'texActive' } },
        passes: [{ type: 'render', program: 'mix441', inputs: { inputTex: 'inputTex', tex: 'tex' }, outputs: { color: 'outputTex' } }]
    })
    registerEffect('render.r3d441', {
        name: 'r3d441',
        passes: [{ type: 'render', program: 'r3d441', inputs: { volumeCache: 'inputTex3d', geoBuffer: 'inputGeo' }, outputs: { color: 'outputTex' } }]
    })
    try {
        // 1. Skipped chained step with inline surface arg passes through upstream osc (node_0_out), not solid441 (node_1_out)
        const g1 = expand(compile('search synth, filter\nosc(10).mix441(tex: solid441(), _skip: true).write(o0)\nrender(o0)'))
        const blit1 = g1.passes.find(p => p.outputs?.color === 'global_o0')
        if (!blit1 || blit1.inputs?.src !== 'node_0_out') {
            throw new Error(`Expected blit to global_o0 from node_0_out, got ${JSON.stringify(blit1?.inputs)}`)
        }

        // 2. Skipped starter surface argument does not leak outer osc (node_0_out) into tex
        const g2 = expand(compile('search synth, filter\nosc(10).mix441(tex: solid441(_skip: true)).write(o0)\nrender(o0)'))
        const mix2 = g2.passes.find(p => p.effectKey === 'filter.mix441')
        if (!mix2 || mix2.inputs?.inputTex !== 'node_0_out' || mix2.inputs?.tex !== 'none' || mix2.uniforms?.texActive !== 0) {
            throw new Error(`Expected mix441 inputTex=node_0_out tex=none texActive=0, got inputs=${JSON.stringify(mix2?.inputs)} uniforms=${JSON.stringify(mix2?.uniforms)}`)
        }

        // 3. _skip: true on read() skips reading o0
        const g3 = expand(compile('search synth, filter\nosc(10).write(o0)\nread(o0, _skip: true).inv441().write(o1)\nrender(o1)'))
        const inv3 = g3.passes.find(p => p.effectKey === 'filter.inv441')
        if (!inv3 || inv3.inputs?.inputTex === 'global_o0') {
            throw new Error(`Expected skipped read(o0) not to bind global_o0, got ${JSON.stringify(inv3?.inputs)}`)
        }

        // 4. _skip: true on read3d() skips reading vol0/geo0 and volumeSize
        const g4 = expand(compile('search synth3d, render\nnoise3d(volumeSize: x32).write3d(vol0, geo0)\nread3d(vol0, geo0, _skip: true).r3d441().write(o1)\nrender(o1)'))
        const r3d4 = g4.passes.find(p => p.effectKey === 'render.r3d441')
        if (!r3d4 || r3d4.inputs?.volumeCache === 'global_vol0' || r3d4.inputs?.geoBuffer === 'global_geo0' || r3d4.uniforms?.volumeSize === 32) {
            throw new Error(`Expected skipped read3d not to bind global_vol0/global_geo0/volumeSize=32, got inputs=${JSON.stringify(r3d4?.inputs)} uniforms=${JSON.stringify(r3d4?.uniforms)}`)
        }

        // 5. Chained inline starter with _skip: true passes upstream through
        const g5 = expand(compile('search synth\nosc(10).solid441(_skip: true).write(o0)\nrender(o0)'))
        const blit5 = g5.passes.find(p => p.outputs?.color === 'global_o0')
        if (!blit5 || blit5.inputs?.src !== 'node_0_out') {
            throw new Error(`Expected skipped inline starter to pass through node_0_out, got ${JSON.stringify(blit5?.inputs)}`)
        }
    } finally {
        unregisterEffect('synth.solid441')
        unregisterEffect('filter.inv441')
        unregisterEffect('filter.mix441')
        unregisterEffect('render.r3d441')
    }
})

// GAP-442: isolate 3D/particle channels, volumeSize, and stateSize across inline args, read3d inline starters, and sequential pipelines
await testAsync('GAP-442: inline args, read3d inline starters, and sequential 3D/particle pipelines keep isolated channels and size scopes', async () => {
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    const { mergeIntoEnums, stdEnums } = await import('../src/index.js')
    mergeIntoEnums(stdEnums)

    async function loadReal(ns, name, starter = false) {
        const def = (await import(`../effects/${ns}/${name}/definition.js`)).default
        registerEffect(`${ns}.${def.func}`, def)
        const choices = {}
        const args = Object.entries(def.globals || {}).map(([key, spec]) => {
            let enumPath = spec.enum || spec.enumPath
            if (spec.choices && !enumPath) {
                enumPath = `${ns}.${def.func}.${key}`
                choices[key] = Object.fromEntries(Object.entries(spec.choices)
                    .filter(([n]) => !n.endsWith(':'))
                    .map(([n, v]) => [n, { type: 'Number', value: v }]))
            }
            return {
                name: key,
                type: spec.type === 'vec4' ? 'color' : spec.type,
                default: spec.default,
                enum: enumPath,
                enumPath,
                min: spec.min,
                max: spec.max,
                uniform: spec.uniform,
                choices: spec.choices
            }
        })
        registerOp(`${ns}.${def.func}`, { name: def.func, args })
        if (starter) registerStarterOps([`${ns}.${def.func}`])
        mergeIntoEnums({ [ns]: { [def.func]: choices } })
        return `${ns}.${def.func}`
    }

    const loaded = []
    for (const [ns, name, starter] of [
        ['synth', 'noise', true],
        ['synth', 'solid', true],
        ['mixer', 'blendMode', false],
        ['render', 'render3d', false],
        ['render', 'pointsEmit', false],
        ['points', 'flow', false],
        ['render', 'pointsRender', false]
    ]) {
        loaded.push(await loadReal(ns, name, starter))
    }

    try {
        // 1. Inline 3D starter inside blendTex: must own its own volumeSize (64) and not inherit outer 32
        const g1 = expand(compile('search synth3d, render, mixer\nnoise3d(volumeSize: x32).render3d().blendMode(blendTex: noise3d(volumeSize: x64).render3d()).write(o0)\nrender(o0)'))
        const innerNoise3d = g1.passes.find(p => p.nodeId === 'node_2')
        if (!innerNoise3d || innerNoise3d.uniforms?.volumeSize !== 64 || innerNoise3d.inheritsVolumeSize) {
            throw new Error(`Expected inner noise3d volumeSize=64 inheritsVolumeSize=falsy, got volumeSize=${innerNoise3d?.uniforms?.volumeSize} inherits=${innerNoise3d?.inheritsVolumeSize}`)
        }

        // 2. Inline particle pipeline inside flow(diffuseTex: ...) must not hijack outer flow/pointsRender xyz or stateSize
        const g2 = expand(compile('search synth, points, render\nnoise().pointsEmit(stateSize: x256).flow(diffuseTex: solid().pointsEmit(stateSize: x64).pointsRender()).pointsRender().write(o0)\nrender(o0)'))
        const outerFlowPasses = g2.passes.filter(p => p.nodeId === 'node_5')
        const outerRenderPasses = g2.passes.filter(p => p.nodeId === 'node_6')
        const outerFlowAgent = outerFlowPasses.find(p => p.inputs?.xyzTex)
        const outerRenderDraw = outerRenderPasses.find(p => p.inputs?.xyzTex)
        if (!outerFlowAgent || outerFlowAgent.inputs.xyzTex !== 'global_xyz_node_1' || outerFlowAgent.uniforms?.stateSize !== 256) {
            throw new Error(`Expected outer flow to bind global_xyz_node_1 and stateSize=256, got xyzTex=${outerFlowAgent?.inputs?.xyzTex} stateSize=${outerFlowAgent?.uniforms?.stateSize}`)
        }
        if (!outerRenderDraw || outerRenderDraw.inputs.xyzTex !== 'global_xyz_node_1' || outerRenderDraw.uniforms?.stateSize !== 256) {
            throw new Error(`Expected outer pointsRender to bind global_xyz_node_1 and stateSize=256, got xyzTex=${outerRenderDraw?.inputs?.xyzTex} stateSize=${outerRenderDraw?.uniforms?.stateSize}`)
        }

        // 3. read3d().render3d().noise3d(x64).render3d() must keep volumeSize=64 for both keyed and unkeyed inline starters
        for (const starterExpr of ['noise3d(_id: "v2", volumeSize: x64)', 'noise3d(volumeSize: x64)']) {
            const g3 = expand(compile(`search synth3d, render\nnoise3d(volumeSize: x32).write3d(vol0, geo0)\nread3d(vol0, geo0).render3d().${starterExpr}.render3d().write(o0)\nrender(o0)`))
            const inlineN3d = g3.passes.find(p => p.nodeId === 'node_4')
            const inlineR3d = g3.passes.find(p => p.nodeId === 'node_5')
            if (!inlineN3d || inlineN3d.uniforms?.volumeSize !== 64 || !inlineR3d || inlineR3d.uniforms?.volumeSize !== 64) {
                throw new Error(`Expected ${starterExpr} + render3d volumeSize=64, got n3d=${inlineN3d?.uniforms?.volumeSize} r3d=${inlineR3d?.uniforms?.volumeSize}`)
            }
        }

        // 4. Sequential particle pipelines in one chain must clear prior stateSize_* keys from pipeline 2 passes
        const g4 = expand(compile('search synth, points, render\nnoise().pointsEmit(stateSize: x256).flow().pointsRender().pointsEmit(stateSize: x64).flow().pointsRender().write(o0)\nrender(o0)'))
        const p2Passes = g4.passes.filter(p => p.nodeId === 'node_4' || p.nodeId === 'node_5' || p.nodeId === 'node_6')
        for (const p of p2Passes) {
            if (Object.hasOwn(p.uniforms || {}, 'stateSize_node_1')) {
                throw new Error(`Expected pipeline 2 pass ${p.id} not to inherit stale stateSize_node_1, got ${JSON.stringify(Object.keys(p.uniforms).filter(k => k.startsWith('stateSize')))}`)
            }
            if (p.uniforms?.stateSize !== 64) {
                throw new Error(`Expected pipeline 2 pass ${p.id} stateSize=64, got ${p.uniforms?.stateSize}`)
            }
        }
    } finally {
        for (const key of loaded) unregisterEffect(key)
    }
})

// GAP-445: guard write(none) / read(none) / read3d(..., none), avoid duplicate write(xyz0) blits, and support mesh0 surface args
await testAsync('GAP-445: write(none), write(xyz0), read(xyz0|none), read3d(..., none), and mesh0 surface args expand cleanly', async () => {
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerOp('filter.inv445', { name: 'inv445', args: [] })
    registerOp('filter.meshMix445', { name: 'meshMix445', args: [{ name: 'tex', type: 'surface', default: 'none' }] })
    registerOp('render.r3d445', { name: 'r3d445', args: [] })
    registerEffect('filter.inv445', {
        name: 'inv445',
        passes: [{ type: 'render', program: 'inv445', inputs: { inputTex: 'inputTex' }, outputs: { color: 'outputTex' } }]
    })
    registerEffect('filter.meshMix445', {
        name: 'meshMix445',
        globals: { tex: { type: 'surface', default: 'none' } },
        passes: [{ type: 'render', program: 'meshMix445', inputs: { inputTex: 'inputTex', tex: 'tex' }, outputs: { color: 'outputTex' } }]
    })
    registerEffect('render.r3d445', {
        name: 'r3d445',
        passes: [{ type: 'render', program: 'r3d445', inputs: { volumeCache: 'inputTex3d', geoBuffer: 'inputGeo' }, outputs: { color: 'outputTex' } }]
    })
    try {
        // 1. write(o0) followed by write(none) emits no global_none blit and keeps renderSurface: 'o0'
        const g1 = expand(compile('search synth\nosc(10).write(o0)\nosc(20).write(none)'))
        const noneBlits = g1.passes.filter(p => p.outputs?.color === 'global_none' || p.id === 'final_blit_none')
        if (noneBlits.length !== 0 || g1.renderSurface !== 'o0') {
            throw new Error(`Expected no global_none blit and renderSurface=o0, got noneBlits=${noneBlits.length} renderSurface=${g1.renderSurface}`)
        }

        // 2. write(xyz0) emits only ONE blit to global_xyz0 (no duplicate final_blit_xyz0)
        const g2 = expand(compile('search synth\nosc(10).write(xyz0)\nrender(o0)'))
        const xyzBlits = g2.passes.filter(p => p.outputs?.color === 'global_xyz0')
        if (xyzBlits.length !== 1) {
            throw new Error(`Expected exactly 1 blit to global_xyz0, got ${xyzBlits.length}: ${JSON.stringify(xyzBlits.map(p => p.id))}`)
        }

        // 3. read(xyz0) binds global_xyz0; read(none) does not bind global_none
        const g3 = expand(compile('search synth, filter\nosc(10).write(xyz0)\nread(xyz0).inv445().write(o0)\nrender(o0)'))
        const invXyz = g3.passes.find(p => p.effectKey === 'filter.inv445')
        if (!invXyz || invXyz.inputs?.inputTex !== 'global_xyz0') {
            throw new Error(`Expected read(xyz0) to bind global_xyz0, got ${JSON.stringify(invXyz?.inputs)}`)
        }
        const g4 = expand(compile('search filter\nread(none).inv445().write(o0)\nrender(o0)'))
        const invNone = g4.passes.find(p => p.effectKey === 'filter.inv445')
        if (!invNone || invNone.inputs?.inputTex === 'global_none') {
            throw new Error(`Expected read(none) not to bind global_none, got ${JSON.stringify(invNone?.inputs)}`)
        }

        // 4. read3d(vol0, none) and read3d(none, geo0) do not bind global_none
        const g5 = expand(compile('search synth3d, render\nnoise3d().write3d(vol0, geo0)\nread3d(vol0, none).r3d445().write(o0)\nrender(o0)'))
        const r3dVol = g5.passes.find(p => p.effectKey === 'render.r3d445')
        if (!r3dVol || r3dVol.inputs?.volumeCache !== 'global_vol0' || r3dVol.inputs?.geoBuffer === 'global_none') {
            throw new Error(`Expected read3d(vol0, none) volumeCache=global_vol0 and no global_none, got ${JSON.stringify(r3dVol?.inputs)}`)
        }
        const g6 = expand(compile('search synth3d, render\nnoise3d().write3d(vol0, geo0)\nread3d(none, geo0).r3d445().write(o0)\nrender(o0)'))
        const r3dGeo = g6.passes.find(p => p.effectKey === 'render.r3d445')
        if (!r3dGeo || r3dGeo.inputs?.geoBuffer !== 'global_geo0' || r3dGeo.inputs?.volumeCache === 'global_none') {
            throw new Error(`Expected read3d(none, geo0) geoBuffer=global_geo0 and no global_none, got ${JSON.stringify(r3dGeo?.inputs)}`)
        }

        // 5. mesh0 surface argument binds global_mesh0 without leaking into uniforms
        const g7 = expand(compile('search synth, filter\nosc(10).meshMix445(tex: mesh0).write(o0)\nrender(o0)'))
        const meshPass = g7.passes.find(p => p.effectKey === 'filter.meshMix445')
        if (!meshPass || meshPass.inputs?.tex !== 'global_mesh0' || Object.hasOwn(meshPass.uniforms || {}, 'tex')) {
            throw new Error(`Expected mesh0 to bind inputs.tex=global_mesh0 with no uniforms.tex, got inputs=${JSON.stringify(meshPass?.inputs)} uniforms=${JSON.stringify(meshPass?.uniforms)}`)
        }
    } finally {
        unregisterEffect('filter.inv445')
        unregisterEffect('filter.meshMix445')
        unregisterEffect('render.r3d445')
    }
})

// GAP-447: bind Portable inputColor to upstream 2D chain texture and scope declared feedback_* textures consistently
await testAsync('GAP-447: inputColor binds upstream 2D texture and declared feedback_* matches across specs, inputs, outputs, and storageTextures', async () => {
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerOp('filter.portableFeedback447', { name: 'portableFeedback447', args: [] })
    registerEffect('filter.portableFeedback447', {
        name: 'portableFeedback447',
        textures: {
            feedback_trail: { width: 'screen', height: 'screen' }
        },
        passes: [
            {
                type: 'render',
                program: 'advance',
                inputs: { colorTex: 'inputColor', prev: 'feedback_trail' },
                outputs: { trail: 'feedback_trail', fragColor: 'outputTex' }
            },
            {
                type: 'compute',
                program: 'computeTrail',
                inputs: { prev: 'feedback_trail' },
                storageTextures: { dst: 'feedback_trail' }
            }
        ]
    })
    try {
        const graph = expand(compile('search synth, filter\nosc(10).portableFeedback447().write(o0)\nrender(o0)'))
        if (graph.errors.length !== 0) {
            throw new Error(`Expected zero expand errors, got ${JSON.stringify(graph.errors)}`)
        }
        const adv = graph.passes.find(p => p.program === 'node_1_advance')
        const comp = graph.passes.find(p => p.program === 'node_1_computeTrail')
        if (!adv || adv.inputs?.colorTex !== 'node_0_out') {
            throw new Error(`Expected inputColor to bind node_0_out, got ${JSON.stringify(adv?.inputs)}`)
        }
        if (!Object.hasOwn(graph.textureSpecs, 'node_1_feedback_trail')) {
            throw new Error(`Expected textureSpecs.node_1_feedback_trail, got ${JSON.stringify(Object.keys(graph.textureSpecs))}`)
        }
        if (adv.inputs?.prev !== 'node_1_feedback_trail' ||
            adv.outputs?.trail !== 'node_1_feedback_trail' ||
            comp?.inputs?.prev !== 'node_1_feedback_trail' ||
            comp?.storageTextures?.dst !== 'node_1_feedback_trail') {
            throw new Error(`Expected node_1_feedback_trail across inputs/outputs/storageTextures, got adv=${JSON.stringify({ inputs: adv.inputs, outputs: adv.outputs })} comp=${JSON.stringify({ inputs: comp?.inputs, storageTextures: comp?.storageTextures })}`)
        }
    } finally {
        unregisterEffect('filter.portableFeedback447')
    }
})

await testAsync('expander scopes parameterized textures3d dimensions, scopes global_* outputGeo, ignores plan.write none, and tracks self-write surfaces', async () => {
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerOp('synth3d.paramVolTest', {
        name: 'paramVolTest',
        args: [{ name: 'volumeSize', type: 'int', default: 32 }]
    })
    registerStarterOps(['synth3d.paramVolTest'])
    registerEffect('synth3d.paramVolTest', {
        name: 'paramVolTest',
        globals: {
            volumeSize: { type: 'int', default: 32, uniform: 'volumeSize' }
        },
        textures: {
            global_geo_custom: { width: 'screen', height: 'screen', format: 'rgba16f' }
        },
        textures3d: {
            volTex: {
                width: { param: 'volumeSize' },
                height: { param: 'volumeSize' },
                depth: { param: 'volumeSize' },
                format: 'rgba16f'
            }
        },
        outputTex3d: 'volTex',
        outputGeo: 'global_geo_custom',
        passes: [
            {
                program: 'gen',
                inputs: {},
                outputs: { color: 'global_geo_custom' }
            }
        ]
    })
    registerOp('render.consumeGeoTest', { name: 'consumeGeoTest', args: [] })
    registerEffect('render.consumeGeoTest', {
        name: 'consumeGeoTest',
        passes: [
            {
                program: 'draw',
                inputs: { vol: 'inputTex3d', geo: 'inputGeo' },
                outputs: { color: 'outputTex' }
            }
        ]
    })
    registerOp('synth.directOutTest', { name: 'directOutTest', args: [] })
    registerStarterOps(['synth.directOutTest'])
    registerEffect('synth.directOutTest', {
        name: 'directOutTest',
        passes: [{ program: 'main', inputs: {}, outputs: { color: 'outputTex' } }]
    })

    try {
        // 1. Parameterized textures3d dimensions scope width/height/depth per chain and
        //    outputGeo: 'global_*' matches pass.outputs scope instead of node-prefixing it.
        const g1 = expand(compile(
            'search synth3d, render\n' +
            'paramVolTest(volumeSize: 16).consumeGeoTest().write(o0)\n' +
            'paramVolTest(volumeSize: 32).consumeGeoTest().write(o1)\n' +
            'render(o0)'
        ))
        if (g1.errors.length !== 0) {
            throw new Error(`Expected zero expand errors for paramVolTest, got ${JSON.stringify(g1.errors)}`)
        }
        const vol0 = g1.textureSpecs['node_0_volTex']
        const vol1 = g1.textureSpecs['node_3_volTex']
        if (!vol0 || vol0.is3D !== true ||
            vol0.width?.param !== 'volumeSize_chain_0' ||
            vol0.height?.param !== 'volumeSize_chain_0' ||
            vol0.depth?.param !== 'volumeSize_chain_0') {
            throw new Error(`Expected chain 0 textures3d width/height/depth scoped to volumeSize_chain_0, got ${JSON.stringify(vol0)}`)
        }
        if (!vol1 || vol1.is3D !== true ||
            vol1.width?.param !== 'volumeSize_chain_1' ||
            vol1.height?.param !== 'volumeSize_chain_1' ||
            vol1.depth?.param !== 'volumeSize_chain_1') {
            throw new Error(`Expected chain 1 textures3d width/height/depth scoped to volumeSize_chain_1, got ${JSON.stringify(vol1)}`)
        }
        const gen0 = g1.passes.find(p => p.nodeId === 'node_0')
        const draw0 = g1.passes.find(p => p.nodeId === 'node_1')
        if (gen0?.scopedParams?.volumeSize !== 'volumeSize_chain_0' || gen0?.uniforms?.volumeSize_chain_0 !== 16) {
            throw new Error(`Expected scopedParams.volumeSize and uniform value 16 on node_0, got scoped=${JSON.stringify(gen0?.scopedParams)} uniforms=${JSON.stringify(gen0?.uniforms)}`)
        }
        if (gen0?.outputs?.color !== 'global_geo_custom_chain_0' || draw0?.inputs?.geo !== 'global_geo_custom_chain_0') {
            throw new Error(`Expected outputGeo global_geo_custom to resolve to global_geo_custom_chain_0, got gen=${gen0?.outputs?.color} draw=${draw0?.inputs?.geo}`)
        }

        // 2. Direct plan with plan.write = { kind: 'output', name: 'none' } must not emit global_none
        const gNone = expand({
            plans: [{
                chain: [{ op: 'synth.directOutTest', temp: 0, from: null, args: {} }],
                write: { kind: 'output', name: 'none' }
            }],
            render: 'o0'
        })
        const nonePass = gNone.passes[0]
        if (!nonePass || nonePass.outputs?.color !== 'node_0_out') {
            throw new Error(`Expected plan.write none to keep node_0_out, got ${JSON.stringify(nonePass?.outputs)}`)
        }
        const gNoneNoRender = expand({
            plans: [{
                chain: [{ op: 'synth.directOutTest', temp: 0, from: null, args: {} }],
                write: { kind: 'output', name: 'none' }
            }],
            render: null
        })
        if (gNoneNoRender.renderSurface === 'none') {
            throw new Error('plan.write none must not set renderSurface to "none"')
        }

        // 3. Inline self-write read(o0).write(o0) still records lastWrittenSurface without adding a blit
        const gSelf = expand({
            plans: [{
                chain: [
                    { op: '_read', builtin: true, temp: 0, from: null, args: { tex: { kind: 'output', name: 'o0' } } },
                    { op: '_write', builtin: true, temp: 1, from: 0, args: { tex: { kind: 'output', name: 'o0' } } }
                ],
                write: null
            }],
            render: null
        })
        if (gSelf.errors.length !== 0 || gSelf.renderSurface !== 'o0' || gSelf.passes.length !== 0) {
            throw new Error(`Expected read(o0).write(o0) to record renderSurface='o0' with 0 blits, got errors=${JSON.stringify(gSelf.errors)} surface=${gSelf.renderSurface} passes=${gSelf.passes.length}`)
        }
    } finally {
        unregisterEffect('synth3d.paramVolTest')
        unregisterEffect('render.consumeGeoTest')
        unregisterEffect('synth.directOutTest')
    }
})

await testAsync('GAP-635: swapGraph and compileGraphFor tolerate throwing error getters and null pipeline', async () => {
    const origError = console.error
    const logged = []
    console.error = (...args) => logged.push(args.join(' '))
    try {
        const throwCode = {}
        Object.defineProperty(throwCode, 'code', { get() { throw new Error('code getter boom') } })
        const p1 = { runPendingLifecycleInits() { throw throwCode } }
        if (swapGraph(p1, { passes: [] }) !== false || p1.swapRefusal !== throwCode) {
            throw new Error('swapGraph must catch throwing error.code getter and return false')
        }

        const throwMsg = { code: 'OTHER' }
        Object.defineProperty(throwMsg, 'message', { get() { throw new Error('msg getter boom') } })
        const p2 = { runPendingLifecycleInits() { throw throwMsg } }
        if (swapGraph(p2, { passes: [] }) !== false || p2.swapRefusal !== throwMsg) {
            throw new Error('swapGraph must catch throwing error.message getter and return false')
        }

        const compiledNullPipeline = compileGraphFor(null, 'search synth\nosc(10).write(o0)')
        if (!compiledNullPipeline || !Array.isArray(compiledNullPipeline.passes)) {
            throw new Error('compileGraphFor(null, validDsl) must compile cleanly without dereferencing pipeline')
        }
        if (logged.length < 2) {
            throw new Error(`Expected logged error lines, got ${logged.length}`)
        }
    } finally {
        console.error = origError
    }
})

await testAsync('GAP-718: expand guards compileTimeDefines key lookup and stringification', async () => {
    const { expand } = await import('../src/runtime/expander.js')
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerEffect('test.defProbe718', {
        func: 'defProbe718',
        namespace: 'test',
        globals: { mode: { type: 'int', default: 0, define: 'MODE' } },
        passes: [{ program: 'p', outputs: { fragColor: 'outputTex' } }],
        shaders: { p: { glsl: 'void main(){}' } }
    })
    try {
        const inherited = Object.create({ value: 99 })
        const rSym = expand({ plans: [{ chain: [{ temp: 0, op: 'test.defProbe718', args: { mode: Symbol('m') } }] }] })
        const rNull = expand({ plans: [{ chain: [{ temp: 0, op: 'test.defProbe718', args: { mode: Object.create(null) } }] }] })
        const rInh = expand({ plans: [{ chain: [{ temp: 0, op: 'test.defProbe718', args: { mode: inherited } }] }] })
        if (!Object.keys(rSym.programs).some(k => k.includes('__MODE_Symbol(m)'))) {
            throw new Error(`Expected Symbol define suffix, got ${Object.keys(rSym.programs).join(', ')}`)
        }
        if (!Object.keys(rNull.programs).some(k => k.includes('__MODE_[object Object]'))) {
            throw new Error(`Expected null-proto define suffix, got ${Object.keys(rNull.programs).join(', ')}`)
        }
        if (Object.keys(rInh.programs).some(k => k.includes('__MODE_99'))) {
            throw new Error(`Inherited .value must not leak into define suffix: ${Object.keys(rInh.programs).join(', ')}`)
        }
    } finally {
        unregisterEffect('test.defProbe718')
    }
})

await testAsync('GAP-761: expand requires own kind, name, and index on surface arguments', async () => {
    const { expand } = await import('../src/runtime/expander.js')
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerEffect('test.texArgProbe761', {
        func: 'texArgProbe761',
        namespace: 'test',
        globals: {
            tex: { type: 'surface', default: 'none', colorModeUniform: 'hasTex' },
            hasTex: { type: 'int', default: 0, uniform: 'hasTex' },
        },
        passes: [{ program: 'p', inputs: { tex: 'tex' }, outputs: { fragColor: 'outputTex' } }],
        shaders: { p: { glsl: 'void main(){}' } },
    })
    const runWithTex = (tex) => expand({
        plans: [{
            chain: [{ temp: 0, op: 'test.texArgProbe761', args: { tex } }],
            write: { kind: 'output', name: 'o0' },
        }],
    }).passes[0]
    try {
        const inhSource = runWithTex(Object.create({ kind: 'source', name: 'o0' }))
        if (inhSource.inputs?.tex !== undefined || inhSource.uniforms?.hasTex !== 0) {
            throw new Error(`Inherited source descriptor leaked: inputs=${JSON.stringify(inhSource.inputs)} uniforms=${JSON.stringify(inhSource.uniforms)}`)
        }
        const inhPipeline = runWithTex(Object.create({ kind: 'pipeline', name: 'inputTex' }))
        if (inhPipeline.inputs?.tex !== undefined || inhPipeline.uniforms?.hasTex !== 0) {
            throw new Error(`Inherited pipeline descriptor leaked: inputs=${JSON.stringify(inhPipeline.inputs)} uniforms=${JSON.stringify(inhPipeline.uniforms)}`)
        }
        const inhTemp = runWithTex(Object.create({ kind: 'temp', index: 0 }))
        if (inhTemp.inputs?.tex !== undefined || inhTemp.uniforms?.hasTex !== 0) {
            throw new Error(`Inherited temp descriptor leaked: inputs=${JSON.stringify(inhTemp.inputs)} uniforms=${JSON.stringify(inhTemp.uniforms)}`)
        }
        const inhName = runWithTex(Object.assign(Object.create({ name: 'o0' }), { kind: 'source' }))
        if (inhName.inputs?.tex === 'global_o0' || inhName.uniforms?.hasTex !== 0) {
            throw new Error(`Inherited name leaked: inputs=${JSON.stringify(inhName.inputs)} uniforms=${JSON.stringify(inhName.uniforms)}`)
        }
        const ownSource = runWithTex({ kind: 'source', name: 'o0' })
        if (ownSource.inputs?.tex !== 'global_o0' || ownSource.uniforms?.hasTex !== 1) {
            throw new Error(`Own source descriptor broken: inputs=${JSON.stringify(ownSource.inputs)} uniforms=${JSON.stringify(ownSource.uniforms)}`)
        }
        const ownPipeline = runWithTex({ kind: 'pipeline', name: 'inputTex' })
        if (ownPipeline.inputs?.tex !== 'inputTex' || ownPipeline.uniforms?.hasTex !== 1) {
            throw new Error(`Own pipeline descriptor broken: inputs=${JSON.stringify(ownPipeline.inputs)} uniforms=${JSON.stringify(ownPipeline.uniforms)}`)
        }
        const ownTempWithInhIndex = expand({
            plans: [{
                chain: [
                    { temp: 0, op: 'test.texArgProbe761', args: {} },
                    { temp: 1, op: 'test.texArgProbe761', args: { tex: Object.assign(Object.create({ index: 0 }), { kind: 'temp' }) } },
                ],
                write: { kind: 'output', name: 'o0' },
            }],
        }).passes[1]
        if (ownTempWithInhIndex.inputs?.tex !== 'none' || ownTempWithInhIndex.uniforms?.hasTex !== 0) {
            throw new Error(`Inherited temp index leaked: inputs=${JSON.stringify(ownTempWithInhIndex.inputs)} uniforms=${JSON.stringify(ownTempWithInhIndex.uniforms)}`)
        }
    } finally {
        unregisterEffect('test.texArgProbe761')
    }
})

await testAsync('GAP-765: expand requires own kind and name in _write, inlineWrite, and plan.write', async () => {
    const { expand } = await import('../src/runtime/expander.js')
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerEffect('test.inlineW765', {
        func: 'inlineW765',
        namespace: 'test',
        globals: {},
        passes: [{ program: 'p', outputs: { fragColor: 'outputTex' } }],
        shaders: { p: { glsl: 'void main(){}' } },
    })
    const runWithWrite = (tex) => expand({
        plans: [{
            chain: [
                { temp: 0, op: 'test.inlineW765', args: {} },
                { temp: 1, builtin: true, op: '_write', args: { tex } },
            ],
            write: { kind: 'output', name: 'o0' },
        }],
    }).passes
    try {
        const inhPasses = runWithWrite(Object.create({ kind: 'feedback', name: 'fb0' }))
        if (inhPasses.some(p => p.outputs?.color === 'global_fb0')) {
            throw new Error(`Inherited _write target leaked: ${JSON.stringify(inhPasses)}`)
        }
        const emptyPasses = runWithWrite({})
        if (emptyPasses.some(p => p.outputs?.color === 'global_undefined')) {
            throw new Error(`Empty _write target emitted global_undefined: ${JSON.stringify(emptyPasses)}`)
        }
        const ownPasses = runWithWrite({ kind: 'feedback', name: 'fb0' })
        if (!ownPasses.some(p => p.id === 'node_1_write_blit' && p.outputs?.color === 'global_fb0')) {
            throw new Error(`Own _write feedback target broken: ${JSON.stringify(ownPasses)}`)
        }
        const ownOutputPasses = runWithWrite({ kind: 'output', name: 'o0' })
        if (ownOutputPasses.some(p => p.id === 'final_blit_o0')) {
            throw new Error(`Own _write matching plan.write should skip final_blit_o0: ${JSON.stringify(ownOutputPasses)}`)
        }
    } finally {
        unregisterEffect('test.inlineW765')
    }
})

await testAsync('GAP-770: expand requires own kind, type, and name in _read, _read3d, and _write3d', async () => {
    const { expand } = await import('../src/runtime/expander.js')
    const { unregisterEffect } = await import('../src/runtime/registry.js')
    registerEffect('test.readWrite770', {
        func: 'readWrite770',
        namespace: 'test',
        globals: {},
        passes: [{
            program: 'p',
            inputs: { inputTex: 'inputTex', inputTex3d: 'inputTex3d', inputGeo: 'inputGeo' },
            outputs: { fragColor: 'outputTex' },
        }],
        shaders: { p: { glsl: 'void main(){}' } },
    })
    const runRead = (tex) => expand({
        plans: [{
            chain: [
                { temp: 0, builtin: true, op: '_read', args: { tex } },
                { temp: 1, op: 'test.readWrite770', args: {}, from: 0 },
            ],
            write: { kind: 'output', name: 'o0' },
        }],
    }).passes[0]
    const runRead3d = (args) => expand({
        plans: [{
            chain: [
                { temp: 0, builtin: true, op: '_read3d', args },
                { temp: 1, op: 'test.readWrite770', args: {} },
            ],
            write: { kind: 'output', name: 'o0' },
        }],
    }).passes[0]
    const runWrite3d = (args) => expand({
        plans: [{
            chain: [
                { temp: 0, builtin: true, op: '_read3d', args: { tex3d: { kind: 'vol', name: 'vol0' }, geo: { kind: 'geo', name: 'geo0' } } },
                { temp: 1, builtin: true, op: '_write3d', args },
            ],
            write: { kind: 'output', name: 'o0' },
        }],
    }).passes
    try {
        for (const badTex of [
            Object.create({ kind: 'output', name: 'o1' }),
            Object.assign(Object.create({ kind: 'output' }), { name: 'o1' }),
            Object.assign(Object.create({ name: 'o1' }), { kind: 'output' }),
            { kind: 'output', name: '' },
            { kind: 'output', name: 123 },
        ]) {
            const p = runRead(badTex)
            if (p.inputs?.inputTex !== 'inputTex') {
                throw new Error(`Invalid _read target leaked: ${JSON.stringify(p.inputs)}`)
            }
        }
        const ownRead = runRead({ kind: 'output', name: 'o1' })
        if (ownRead.inputs?.inputTex !== 'global_o1') {
            throw new Error(`Own _read target broken: ${JSON.stringify(ownRead.inputs)}`)
        }

        const inhRead3d = runRead3d({
            tex3d: Object.create({ kind: 'vol', name: 'vol1' }),
            geo: Object.create({ type: 'GeoRef', name: 'geo1' }),
        })
        if (inhRead3d.inputs?.inputTex3d !== 'inputTex3d' || inhRead3d.inputs?.inputGeo !== 'inputGeo') {
            throw new Error(`Inherited _read3d targets leaked: ${JSON.stringify(inhRead3d.inputs)}`)
        }
        const inhRead3dKind = runRead3d({
            tex3d: Object.assign(Object.create({ kind: 'vol' }), { name: 'vol1' }),
            geo: Object.assign(Object.create({ type: 'GeoRef' }), { name: 'geo1' }),
        })
        if (inhRead3dKind.inputs?.inputTex3d !== 'vol1' || inhRead3dKind.inputs?.inputGeo !== 'geo1') {
            throw new Error(`Inherited _read3d kind/type leaked global prefix: ${JSON.stringify(inhRead3dKind.inputs)}`)
        }
        const emptyRead3d = runRead3d({ tex3d: { kind: 'vol', name: '' }, geo: { kind: 'geo', name: 42 } })
        if (emptyRead3d.inputs?.inputTex3d !== 'inputTex3d' || emptyRead3d.inputs?.inputGeo !== 'inputGeo') {
            throw new Error(`Empty/non-string _read3d targets leaked: ${JSON.stringify(emptyRead3d.inputs)}`)
        }
        const ownRead3d = runRead3d({
            tex3d: { kind: 'vol', name: 'vol1' },
            geo: { type: 'GeoRef', name: 'geo1' },
        })
        if (ownRead3d.inputs?.inputTex3d !== 'global_vol1' || ownRead3d.inputs?.inputGeo !== 'global_geo1') {
            throw new Error(`Own _read3d targets broken: ${JSON.stringify(ownRead3d.inputs)}`)
        }
        const strRead3d = runRead3d({ tex3d: 'plainVol', geo: 'plainGeo' })
        if (strRead3d.inputs?.inputTex3d !== 'plainVol' || strRead3d.inputs?.inputGeo !== 'plainGeo') {
            throw new Error(`String _read3d targets broken: ${JSON.stringify(strRead3d.inputs)}`)
        }

        const inhWrite3d = runWrite3d({
            tex3d: Object.create({ name: 'vol1' }),
            geo: Object.create({ name: 'geo1' }),
        })
        if (inhWrite3d.length !== 0) {
            throw new Error(`Inherited _write3d targets emitted blits: ${JSON.stringify(inhWrite3d)}`)
        }
        const emptyWrite3d = runWrite3d({ tex3d: {}, geo: { name: '' } })
        if (emptyWrite3d.length !== 0) {
            throw new Error(`Empty _write3d targets emitted blits: ${JSON.stringify(emptyWrite3d)}`)
        }
        const numWrite3d = runWrite3d({ tex3d: { name: 123 }, geo: { name: 'none' } })
        if (numWrite3d.length !== 0) {
            throw new Error(`Non-string/none _write3d targets emitted blits: ${JSON.stringify(numWrite3d)}`)
        }
        const ownWrite3d = runWrite3d({
            tex3d: { kind: 'vol', name: 'vol1' },
            geo: { kind: 'geo', name: 'geo1' },
        })
        if (!ownWrite3d.some(p => p.id === 'node_1_write3d_vol_blit' && p.outputs?.color === 'global_vol1')
            || !ownWrite3d.some(p => p.id === 'node_1_write3d_geo_blit' && p.outputs?.color === 'global_geo1')) {
            throw new Error(`Own _write3d targets broken: ${JSON.stringify(ownWrite3d)}`)
        }
    } finally {
        unregisterEffect('test.readWrite770')
    }
})

test('GAP-820: expand requires own shaderOverrides option property', 'search synth\nsolid().write(o0)\nrender(o0)', async () => {
    const { registerEffect, unregisterEffect } = await import('../src/runtime/registry.js')
    registerEffect('test.override820', {
        shaders: { main: { glsl: 'base-glsl', wgsl: 'base-wgsl' } },
        passes: [{ program: 'main', outputs: { color: 'outputTex' } }],
    })
    try {
        const compiled = {
            plans: [{
                chain: [{ op: 'test.override820', temp: 0, args: {} }],
                write: { kind: 'Surface', name: 'o0' },
            }],
            render: { kind: 'Surface', name: 'o0' },
            diagnostics: [],
        }
        const overrides = { 0: { main: { glsl: 'override-glsl', wgsl: 'override-wgsl' } } }
        const inh = expand(compiled, Object.create({ shaderOverrides: overrides }))
        const shadowed = expand(compiled, Object.assign(Object.create({ shaderOverrides: overrides }), { shaderOverrides: undefined }))
        const own = expand(compiled, { shaderOverrides: overrides })
        if (inh.programs.node_0_main.wgsl !== 'base-wgsl') {
            throw new Error(`Inherited shaderOverrides applied: ${inh.programs.node_0_main.wgsl}`)
        }
        if (shadowed.programs.node_0_main.wgsl !== 'base-wgsl') {
            throw new Error(`Shadowed shaderOverrides applied: ${shadowed.programs.node_0_main.wgsl}`)
        }
        if (own.programs.node_0_main.wgsl !== 'override-wgsl') {
            throw new Error(`Own shaderOverrides ignored: ${own.programs.node_0_main.wgsl}`)
        }
    } finally {
        unregisterEffect('test.override820')
    }
})
