import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizePortableDefinition } from '../shaders/src/portable/definition.js'
import {
    checkCapabilityDeclarations,
    normalizeCapabilityDescriptor,
} from '../shaders/src/portable/descriptor.js'

function withProtoProps(props, fn) {
    const keys = Object.keys(props)
    try {
        for (const key of keys) {
            Object.defineProperty(Object.prototype, key, {
                value: props[key],
                configurable: true,
                writable: true,
                enumerable: false,
            })
        }
        return fn()
    } finally {
        for (const key of keys) {
            delete Object.prototype[key]
        }
    }
}

function minimalV2Package(overrides = {}) {
    return {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: 'TestEffect',
        func: 'testEffect',
        namespace: 'filter',
        passes: {
            main: {
                program: 'main',
            },
        },
        ...overrides,
    }
}

test('normalizePortableDefinition ignores inherited Object.prototype fields across package, globals, textures, capabilities, and passes', () => {
    const pkg = minimalV2Package({
        globals: {
            amount: { type: 'float', default: 0.5, ui: { label: 'amount' } },
        },
        textures: {
            texA: { width: 64, height: 64 },
        },
        capabilities: [
            { id: 'test/cap', version: 1 },
        ],
    })

    withProtoProps(
        {
            starter: 'not-a-boolean',
            includes: 'not-an-array',
            pointAttributeLayout: 'not-an-object',
            outputTex3d: 'bogusTex',
            outputGeo: 'global_bogus',
            viewport: { width: { scale: 2 } },
            workgroups: ['uniformName'],
            name: 'wrongPassName',
            outputs: { fragColor: 'outputTex3d' },
            options: 'not-an-object',
            bindings: 'not-an-object',
        },
        () => {
            const res = normalizePortableDefinition(pkg)
            assert.deepEqual(res.diagnostics, [])
            assert.equal(res.profile, 'v2')
            assert.equal(res.definition.func, 'testEffect')
        },
    )

    const noOptionalSections = minimalV2Package()
    withProtoProps(
        {
            capabilities: [{ id: 'BadID', version: 0 }],
            ui: 'not-an-object',
        },
        () => {
            const res = normalizePortableDefinition(noOptionalSections)
            assert.deepEqual(res.diagnostics, [])
            assert.equal(res.profile, 'v2')
        },
    )
})

test('normalizePortableDefinition still diagnoses missing own required fields even when Object.prototype provides them', () => {
    withProtoProps(
        {
            func: 'inheritedFunc',
            name: 'inheritedName',
            type: 'float',
            program: 'inheritedProgram',
            id: 'test/cap',
            version: 1,
            group: 'inheritedGroup',
            role: 'producer',
            resources: { global_a: 'write' },
        },
        () => {
            const missingFunc = normalizePortableDefinition({
                format: 'noisemaker-portable-effect',
                version: 2,
                namespace: 'filter',
                globals: { amount: {} },
                cooperatingGroups: [{}],
                capabilities: [{}],
                passes: { main: {} },
            })
            const paths = new Set(missingFunc.diagnostics.map(d => d.path))
            assert.ok(paths.has('name') || paths.has('func'), `expected missing func/name diagnostic, got ${[...paths]}`)
            assert.ok(paths.has('globals.amount.type'), `expected missing globals.amount.type diagnostic, got ${[...paths]}`)
            assert.ok(paths.has('passes.main.program'), `expected missing passes.main.program diagnostic, got ${[...paths]}`)
            assert.ok(paths.has('capabilities.0.id'), `expected missing capabilities.0.id diagnostic, got ${[...paths]}`)
            assert.ok(paths.has('capabilities.0.version'), `expected missing capabilities.0.version diagnostic, got ${[...paths]}`)
            assert.ok(paths.has('cooperatingGroups.0.group'), `expected invalid cooperatingGroups.0.group diagnostic, got ${[...paths]}`)
            assert.ok(paths.has('cooperatingGroups.0.role'), `expected invalid cooperatingGroups.0.role diagnostic, got ${[...paths]}`)
            assert.ok(paths.has('cooperatingGroups.0.resources'), `expected invalid cooperatingGroups.0.resources diagnostic, got ${[...paths]}`)
        },
    )
})

test('normalizeCapabilityDescriptor and checkCapabilityDeclarations ignore inherited Object.prototype properties', () => {
    const validDescriptor = {
        id: 'test/cap',
        version: 1,
        options: {
            mode: { type: 'string' },
        },
        bindings: {
            textures: {
                target: {},
            },
        },
        uploadOrientation: 'flipY',
    }

    withProtoProps(
        {
            description: 123,
            dependencies: 'not-an-object',
            methods: 'not-an-array',
            minimum: 'not-a-number',
            maximum: 'not-a-number',
            required: 'not-a-boolean',
            enum: 'not-an-array',
            properties: 'not-an-object',
            items: 'not-an-object',
            types: 'not-an-array',
            parameters: 'not-an-object',
            resources: 'not-an-array',
        },
        () => {
            const norm = normalizeCapabilityDescriptor(validDescriptor)
            assert.deepEqual(norm.diagnostics, [])
            assert.equal(norm.descriptor.id, 'test/cap')
        },
    )

    const minimalDescriptor = {
        id: 'test/minimal',
        version: 1,
    }
    withProtoProps(
        {
            options: 'not-an-object',
            bindings: 'not-an-object',
            uploadOrientation: 'bogusOrientation',
        },
        () => {
            const norm = normalizeCapabilityDescriptor(minimalDescriptor)
            assert.deepEqual(norm.diagnostics, [])
            assert.equal(norm.descriptor.id, 'test/minimal')
        },
    )

    withProtoProps({ id: 'test/inherited', version: 1 }, () => {
        const missingIdentity = normalizeCapabilityDescriptor({})
        const paths = new Set(missingIdentity.diagnostics.map(d => d.path))
        assert.ok(paths.has('id'), `expected id diagnostic, got ${[...paths]}`)
        assert.ok(paths.has('version'), `expected version diagnostic, got ${[...paths]}`)
    })

    const def = {
        globals: { speed: { type: 'float' } },
        textures: { tex: {} },
        capabilities: [
            {
                id: 'test/cap',
                version: 1,
                options: { mode: 'fast' },
                bindings: { textures: { target: 'tex' } },
            },
        ],
    }

    withProtoProps(
        {
            required: true,
            minimum: 100,
            maximum: -100,
            enum: ['only-this'],
            properties: { bogus: { type: 'string', required: true } },
            items: { type: 'integer' },
            types: ['int'],
            parameters: { ghostRole: { required: true } },
        },
        () => {
            const checked = checkCapabilityDeclarations(def, [validDescriptor])
            assert.deepEqual(checked.diagnostics, [])
            assert.equal(checked.complete, true)
        },
    )
})
