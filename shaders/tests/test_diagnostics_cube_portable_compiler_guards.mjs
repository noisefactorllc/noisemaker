import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
    ShaderDiagnostic,
    parseWebGPUCompilationMessages,
    toDiagnostic,
    validateDefineEntry,
} from '../src/runtime/backends/diagnostics.js'
import { directionToFaceUV } from '../src/renderer/cubeCamera.js'
import { createCapabilityRegistry } from '../src/portable/capabilities.js'
import { instantiatePortableEffect } from '../src/portable/instantiate.js'
import {
    PointAttributeLayoutError,
    checkPointAttributeLayoutCompatibility,
    normalizePointAttributeLayout,
    validatePackagePointAttributePayloads,
} from '../src/portable/point-attribute-layout.js'
import { swapGraph } from '../src/runtime/compiler.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('WebGPU diagnostics read each source position once and reject invalid indices', () => {
    let reads = 0
    const [first, second, third] = parseWebGPUCompilationMessages([
        { get lineNum() { return ++reads === 1 ? 5 : NaN }, linePos: -1 },
        { lineNum: 1.5, linePos: Number.MAX_SAFE_INTEGER + 1 },
        { lineNum: 0, linePos: 0 },
    ])
    assert.equal(reads, 1)
    assert.equal(first.line, 5)
    assert.equal(first.column, undefined)
    assert.equal(second.line, undefined)
    assert.equal(second.column, undefined)
    assert.equal(third.line, 0)
    assert.equal(third.column, 0)
})

test('backend diagnostics reattach JSDoc blocks and enforce own/non-array/sparse guards', () => {
    const source = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/src/runtime/backends/diagnostics.js'),
        'utf8'
    )
    assert.match(
        source,
        /structured records instead of silence\.\n \*\/\nexport class DiagnosticCollector \{/
    )
    assert.match(
        source,
        /@returns \{DiagnosticMessage\[\]\}\n \*\/\nexport function parseGLSLInfoLog\(/
    )
    assert.match(
        source,
        /@returns \{ShaderDiagnostic\}\n \*\/\nexport function toDiagnostic\(/
    )

    const inheritedSpec = Object.create({
        code: 'ERR_LEAKED',
        backend: 'webgpu',
        stage: 'compile',
        detail: 'inherited detail',
        program: 'prog',
        source: 'src',
        bindingIndex: 3,
        messages: [{ severity: 'error', message: 'leaked' }],
    })
    const diag = new ShaderDiagnostic(inheritedSpec)
    assert.equal(diag.code, undefined)
    assert.equal(diag.backend, undefined)
    assert.equal(diag.stage, undefined)
    assert.equal(diag.detail, '')
    assert.equal(diag.program, undefined)
    assert.equal(diag.source, undefined)
    assert.equal(diag.bindingIndex, undefined)
    assert.deepEqual(diag.messages, [])

    withArrayPrototypePollution('0', { type: 'error', lineNum: 1, linePos: 2, message: 'proto' }, () => {
        const sparse = []
        sparse.length = 1
        assert.deepEqual(parseWebGPUCompilationMessages(sparse), [])
    })
    const arrayEntry = Object.assign([], { type: 'error', lineNum: 1, linePos: 2, message: 'arr' })
    const webidlProto = Object.defineProperties({}, {
        type: { get() { return 'warning' } },
        lineNum: { get() { return 4 } },
        linePos: { get() { return 7 } },
        message: { get() { return 'from-webidl' } },
    })
    const webidlEntry = Object.create(webidlProto)
    assert.deepEqual(parseWebGPUCompilationMessages([arrayEntry, webidlEntry]), [
        { severity: 'warning', line: 4, column: 7, message: 'from-webidl' },
    ])

    assert.doesNotThrow(() => validateDefineEntry('FOO', 1, 'webgpu', null))
    assert.doesNotThrow(() => validateDefineEntry('FOO', 2147483648, 'webgpu', Object.create({ checkInt32: true })))
    assert.doesNotThrow(() => validateDefineEntry('FOO', 2147483648, 'webgpu', Object.assign([], { checkInt32: true })))
    assert.throws(() => validateDefineEntry(Symbol('FOO'), 1, 'webgpu'), ShaderDiagnostic)
    assert.throws(() => validateDefineEntry({ toString() { return 'FOO' } }, 1, 'webgpu'), ShaderDiagnostic)

    const diagFromInheritedCtx = toDiagnostic(
        new Error('boom'),
        Object.create({ backend: 'webgpu', stage: 'compile', program: 'p0' })
    )
    assert.equal(diagFromInheritedCtx.backend, undefined)
    assert.equal(diagFromInheritedCtx.stage, undefined)
    assert.equal(diagFromInheritedCtx.program, undefined)

    const diagFromArrayCtx = toDiagnostic(
        new Error('boom'),
        Object.assign([], { backend: 'webgpu', stage: 'compile', program: 'p0' })
    )
    assert.equal(diagFromArrayCtx.backend, undefined)
    assert.equal(diagFromArrayCtx.stage, undefined)
    assert.equal(diagFromArrayCtx.program, undefined)
})

test('cube projection uses the vector that passed validation', () => {
    const values = [1, -2, 4]
    const reads = [0, 0, 0]
    const direction = []
    for (const [index, value] of values.entries()) {
        Object.defineProperty(direction, index, {
            get() { return ++reads[index] === 1 ? value : NaN }
        })
    }
    assert.deepEqual(directionToFaceUV(direction), directionToFaceUV(values))
    assert.deepEqual(reads, [1, 1, 1])
})

test('cubeCamera directionToFaceUV rejects plain array-like objects, DataView, and BigInt views', () => {
    assert.throws(() => directionToFaceUV({ 0: 1, 1: 0, 2: 0, length: 3 }), RangeError)
    const dv = Object.assign(new DataView(new ArrayBuffer(12)), { length: 3, 0: 1, 1: 0, 2: 0 })
    assert.throws(() => directionToFaceUV(dv), RangeError)
    assert.throws(
        () => directionToFaceUV(new BigInt64Array([1n, 0n, 0n])),
        /3-element numeric vector/
    )
    assert.equal(directionToFaceUV([1, 0, 0]).face, 0)
    assert.equal(directionToFaceUV(new Float32Array([0, 1, 0])).face, 2)
})

test('instantiatePortableEffect uses the namespace it validated for the effect', () => {
    let reads = 0
    const definition = {
        name: 'stableNamespace',
        get namespace() { return ++reads === 1 ? 'user' : 'other' },
        passes: [],
    }
    const effect = instantiatePortableEffect({ definition })
    assert.equal(effect.namespace, 'user')
    assert.equal(reads, 1)
})

test('instantiatePortableEffect keeps the first provider failure message', () => {
    const capabilities = createCapabilityRegistry()
    const descriptor = { id: 'test/failure-message', version: 1, methods: [] }
    let reads = 0
    capabilities.register({
        id: descriptor.id, version: 1, descriptor,
        create() {
            throw Object.defineProperty(new Error(), 'message', {
                get() { return ++reads === 1 ? 'first problem' : 'changed' },
            })
        },
    })
    const definition = {
        name: 'failureMessage',
        capabilities: [{ id: descriptor.id, version: 1 }],
        passes: [],
    }
    assert.throws(() => instantiatePortableEffect({ definition }, { capabilities }), /first problem/)
    assert.equal(reads, 1)
})

test('instantiatePortableEffect accepts class-instance prototype lifecycle hooks, requires own methods container, and rejects array onUpdate return', async () => {
    const baseDef = (capId) => ({
        name: 'probeOwnLifecycle',
        func: 'probeOwnLifecycle',
        namespace: 'user',
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        capabilities: [{ id: capId, version: 1 }],
    })
    const shaders = { main: { glsl: 'void main() {}' } }

    const events = []
    class ClassLifecycle {
        onInit() { events.push('init') }
        onUpdate() { events.push('update'); return { u_from_class: 42 } }
        async asyncInit() { events.push('asyncInit') }
        onDestroy() { events.push('destroy') }
    }
    const regClassLifecycle = createCapabilityRegistry()
    const descClassLifecycle = { id: 'test/class-lifecycle', version: 1, methods: [] }
    regClassLifecycle.register({
        id: descClassLifecycle.id,
        version: descClassLifecycle.version,
        descriptor: descClassLifecycle,
        create() {
            return new ClassLifecycle()
        },
    })
    const effectClass = instantiatePortableEffect(
        { definition: baseDef(descClassLifecycle.id), shaders },
        { capabilities: regClassLifecycle }
    )
    assert.equal(typeof effectClass.onInit, 'function')
    assert.equal(typeof effectClass.onUpdate, 'function')
    assert.equal(typeof effectClass.asyncInit, 'function')
    assert.equal(typeof effectClass.onDestroy, 'function')
    effectClass.onInit()
    assert.deepEqual(effectClass.onUpdate({}), { u_from_class: 42 })
    await effectClass.asyncInit({})
    effectClass.onDestroy()
    assert.deepEqual(events, ['init', 'update', 'asyncInit', 'destroy'])

    const regInheritedBadMethods = createCapabilityRegistry()
    const descNoMethods = { id: 'test/inherited-bad-methods', version: 1, methods: [] }
    regInheritedBadMethods.register({
        id: descNoMethods.id,
        version: descNoMethods.version,
        descriptor: descNoMethods,
        create() {
            return Object.create({ methods: 'not-an-object' })
        },
    })
    assert.doesNotThrow(() => instantiatePortableEffect(
        { definition: baseDef(descNoMethods.id), shaders },
        { capabilities: regInheritedBadMethods }
    ))

    const regInheritedMethods = createCapabilityRegistry()
    const descWithMethod = { id: 'test/inherited-methods', version: 1, methods: ['ping'] }
    regInheritedMethods.register({
        id: descWithMethod.id,
        version: descWithMethod.version,
        descriptor: descWithMethod,
        create() {
            return Object.create({ methods: { ping() { return 'pong' } } })
        },
    })
    assert.throws(
        () => instantiatePortableEffect(
            { definition: baseDef(descWithMethod.id), shaders },
            { capabilities: regInheritedMethods }
        ),
        /does not give the method ping/
    )

    const regArrayUpdate = createCapabilityRegistry()
    const descArrayUpdate = { id: 'test/array-update', version: 1, methods: [] }
    regArrayUpdate.register({
        id: descArrayUpdate.id,
        version: descArrayUpdate.version,
        descriptor: descArrayUpdate,
        create() {
            return {
                onUpdate() {
                    return Object.assign(['ignored'], { u_leaked: 7 })
                },
            }
        },
    })
    const effectArrayUpdate = instantiatePortableEffect(
        { definition: baseDef(descArrayUpdate.id), shaders },
        { capabilities: regArrayUpdate }
    )
    assert.deepEqual(effectArrayUpdate.onUpdate({}), {})
})

test('point-attribute-layout guards sparse diagnostics, inherited error entries, array options/layouts, and sparse attributes', () => {
    const sparseDiags = []
    sparseDiags.length = 2
    const errFromSparse = new PointAttributeLayoutError(sparseDiags)
    assert.equal(errFromSparse.code, 'invalid-point-attribute-layout')
    assert.equal(errFromSparse.diagnostics.length, 1)

    withArrayPrototypePollution('0', { code: 'proto-code', path: 'proto', message: 'proto msg' }, () => {
        const holeOnly = []
        holeOnly.length = 1
        const err = new PointAttributeLayoutError(holeOnly)
        assert.equal(err.code, 'invalid-point-attribute-layout')
        assert.equal(err.diagnostics[0].path, 'pointAttributeLayout')
    })

    const inheritedEntry = Object.create({ code: 'proto-code', path: 'proto-path', message: 'proto-msg' })
    const errFromInherited = new PointAttributeLayoutError([inheritedEntry])
    assert.equal(errFromInherited.code, 'invalid-point-attribute-layout')
    assert.equal(errFromInherited.diagnostics[0].path, '')
    assert.equal(errFromInherited.diagnostics[0].message, 'invalid point attribute layout')

    const arrayBaseOpts = Object.assign([], { basePath: 'arrBase' })
    assert.equal(normalizePointAttributeLayout(null, arrayBaseOpts).diagnostics[0].path, 'pointAttributeLayout')

    const arrayLayout = Object.assign([], { attributes: [] })
    const payloadOnArrayLayout = validatePackagePointAttributePayloads(arrayLayout, new Map())
    assert.equal(payloadOnArrayLayout.length, 1)
    assert.equal(payloadOnArrayLayout[0].code, 'invalid-value')

    const arrayPayloadOpts = Object.assign([], { requireAllPayloads: true, basePath: 'arrBase' })
    assert.deepEqual(
        validatePackagePointAttributePayloads({ attributes: [{ name: 'xyz' }] }, new Map(), arrayPayloadOpts),
        []
    )

    withArrayPrototypePollution('0', { name: 'leaked', format: 'rgba32f' }, () => {
        const sparseAttrs = []
        sparseAttrs.length = 1
        assert.deepEqual(
            validatePackagePointAttributePayloads(
                { version: 1, kind: 'points', width: 2, height: 2, attributes: sparseAttrs },
                new Map(),
                { requireAllPayloads: true }
            ),
            []
        )

        const sparseLayout = { version: 1, kind: 'points', width: 2, height: 2, attributes: sparseAttrs }
        const compatSparse = checkPointAttributeLayoutCompatibility(sparseLayout, sparseLayout)
        assert.equal(compatSparse.ok, true)
        assert.deepEqual(compatSparse.diagnostics, [])
    })

    const compatArrayLayout = checkPointAttributeLayoutCompatibility(arrayLayout, { version: 1, kind: 'points', width: 2, height: 2, attributes: [] })
    assert.equal(compatArrayLayout.ok, false)
    assert.equal(compatArrayLayout.diagnostics[0].code, 'invalid-value')

    const cur = { version: 1, kind: 'points', width: 2, height: 2, attributes: [] }
    const cand = { version: 1, kind: 'points', width: 4, height: 4, attributes: [] }
    const compatArrayOpts = checkPointAttributeLayoutCompatibility(
        cur,
        cand,
        Object.assign([], { requireMatchingDimensions: true, basePath: 'arrBase' })
    )
    assert.equal(compatArrayOpts.ok, true)
    assert.deepEqual(compatArrayOpts.diagnostics, [])
})

test('compiler formatError skips sparse holes in ERR_COMPILATION_FAILED diagnostics and ERR_EXPANSION_FAILED errors', () => {
    const logged = []
    const origError = console.error
    console.error = (...args) => logged.push(args.join(' '))
    try {
        withArrayPrototypePollution('0', { severity: 'error', message: 'leaked-proto-diag' }, () => {
            const sparseDiagnostics = []
            sparseDiagnostics.length = 1
            const pipeline = {
                runPendingLifecycleInits() {
                    throw { code: 'ERR_COMPILATION_FAILED', diagnostics: sparseDiagnostics }
                },
            }
            assert.equal(swapGraph(pipeline, {}), false)
        })

        withArrayPrototypePollution('0', { message: 'leaked-proto-expand' }, () => {
            const sparseErrors = []
            sparseErrors.length = 1
            const pipeline = {
                runPendingLifecycleInits() {
                    throw { code: 'ERR_EXPANSION_FAILED', errors: sparseErrors }
                },
            }
            assert.equal(swapGraph(pipeline, {}), false)
        })
    } finally {
        console.error = origError
    }

    assert.equal(logged.length, 2)
    assert.ok(!logged[0].includes('leaked-proto-diag'), `unexpected prototype diagnostic leak: ${logged[0]}`)
    assert.ok(!logged[1].includes('leaked-proto-expand'), `unexpected prototype error leak: ${logged[1]}`)
})

test('portable lifecycle lookup bypasses inherited iteration for its visited set', () => {
    const registry = createCapabilityRegistry()
    const descriptor = { id: 'test/scene-iteration', version: 1, methods: [] }
    const lifecycle = Object.create({ onUpdate() { return { amount: 1 } } })
    registry.register({ id: descriptor.id, version: 1, descriptor, create: () => lifecycle })
    const definition = {
        name: 'sceneIteration', func: 'sceneIteration', namespace: 'user',
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        capabilities: [{ id: descriptor.id, version: 1 }],
    }
    const original = Array.prototype[Symbol.iterator]
    let effect
    try {
        Array.prototype[Symbol.iterator] = function () {
            if (this.length === 1 && this[0] === lifecycle) throw new Error('inherited lifecycle iterator')
            return original.call(this)
        }
        effect = instantiatePortableEffect({ definition, shaders: { main: { glsl: 'void main() {}' } } },
            { capabilities: registry })
    } finally {
        Array.prototype[Symbol.iterator] = original
    }
    assert.deepEqual(effect.onUpdate({}), { amount: 1 })
})

test('point layout setup ignores inherited grammar and byte-order iterators', async () => {
    const grammar = await import('../src/portable/grammar.js')
    const original = Array.prototype[Symbol.iterator]
    let layout
    try {
        Array.prototype[Symbol.iterator] = function () {
            if (this === grammar.POINT_ATTRIBUTE_FORMATS || this === grammar.POINT_ATTRIBUTE_KINDS ||
                this === grammar.POINT_ATTRIBUTE_ROLES || (this.length === 1 && this[0] === 1)) {
                throw new Error('inherited layout iterator')
            }
            return original.call(this)
        }
        layout = await import('../src/portable/point-attribute-layout.js?guarded-iteration')
    } finally {
        Array.prototype[Symbol.iterator] = original
    }
    assert.equal(layout.expectedPointAttributePayloadBytes(2, 3, 'rgba32f'), 96)
    assert.equal(layout.expectedPointAttributePayloadBytes(2, 3, 'rgba8'), 24)
})
