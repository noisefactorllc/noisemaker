import test from 'node:test'
import assert from 'node:assert/strict'

import { Effect } from '../shaders/src/runtime/effect.js'
import { validateEffectDefinition } from '../shaders/src/runtime/effect-validator.js'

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

function validDef(overrides = {}) {
    return {
        name: 'TestEffect',
        namespace: 'filter',
        func: 'testEffect',
        globals: {
            amount: { type: 'float', default: 0.5, ui: { label: 'amount' } },
        },
        textures: {
            texA: { width: 64, height: 64 },
        },
        passes: [
            { name: 'main', program: 'main' },
        ],
        ...overrides,
    }
}

test('validateEffectDefinition ignores inherited Object.prototype fields across top-level, globals, ui, textures, and passes', () => {
    const def = validDef()
    withProtoProps(
        {
            description: 123,
            feature: 'nonexistent-feature',
            tags: 'not-an-array',
            openCategories: 'not-an-array',
            defaultProgram: 123,
            loopLevel: 'bogusLoop',
            hidden: 'not-a-bool',
            deprecatedBy: 123,
            externalTexture: 123,
            externalMesh: 123,
            builtinMeshes: 'not-an-object',
            outputTex: 123,
            outputTex3d: 123,
            outputGeo: 123,
            textures3d: 'not-an-object',
            cooperatingGroups: 'not-an-array',
            shaders: 'not-an-object',
            uniformLayout: 'not-an-object',
            uniformLayouts: 'not-an-object',
            paramAliases: 'not-an-object',
            onInit: 'not-a-function',
            unset: 'bogusUnset',
            min: 'not-a-number',
            max: 'not-a-number',
            step: 'not-a-number',
            zero: 'not-a-number',
            randMin: 'not-a-number',
            randMax: 'not-a-number',
            randChance: 'not-a-number',
            inheritsSeed: 'not-true',
            randChoices: 'not-an-array',
            uniform: 123,
            define: 123,
            colorModeUniform: 123,
            choices: 'not-an-object',
            enum: 123,
            displayOrder: 'not-an-array',
            control: 'bogusControl',
            category: 123,
            multiline: 'not-a-bool',
            resetOnChange: 'not-a-bool',
            hint: 123,
            buttonLabel: 123,
            enabledBy: 123,
            depth: -5,
            format: 'bogusFormat',
            is3D: 'not-a-bool',
            filter: 'bogusFilter',
            mipmaps: 'not-a-bool',
            persistent: 'not-a-bool',
            entryPoint: 123,
            drawMode: 'bogusDrawMode',
            drawBuffers: 0,
            count: 0,
            countUniform: 123,
            repeat: 0,
            blend: 'not-a-blend',
            clear: 'not-a-bool',
            samplerTypes: 'not-an-object',
            workgroups: 'not-an-array',
            storageBuffers: 'not-an-object',
            storageTextures: 'not-an-object',
            viewport: 'not-an-object',
            conditions: 'not-an-object',
            uniforms: 'not-an-object',
            defines: 'not-an-object',
            inputs: 'not-an-object',
            outputs: 'not-an-object',
        },
        () => {
            assert.deepEqual(validateEffectDefinition(def), [])
        },
    )

    withProtoProps(
        {
            type: 'bogusPassType',
            ui: 'not-an-object',
            not: 'badNot',
            and: 'badAnd',
            or: 'badOr',
            in: 'badIn',
            notIn: 'badNotIn',
            layout: 'not-an-array',
        },
        () => {
            const condDef = validDef({
                globals: {
                    flag: { type: 'boolean', default: true },
                    amount: {
                        type: 'float',
                        default: 0.5,
                        ui: {
                            label: 'amount',
                            enabledBy: { param: 'flag', eq: true },
                        },
                    },
                },
                uniformLayout: {
                    amount: { slot: 0, components: 'x' },
                },
            })
            assert.deepEqual(validateEffectDefinition(condDef), [])
        },
    )
})

test('validateEffectDefinition still reports missing own required fields when Object.prototype supplies valid values', () => {
    withProtoProps(
        {
            name: 'InheritedName',
            passes: [{ program: 'inherited' }],
            type: 'float',
            program: 'inheritedProg',
            group: 'inheritedGroup',
            role: 'producer',
            resources: { global_a: 'write' },
            uniform: 'amount',
            equals: 1,
            param: 'amount',
            eq: 1,
            slot: 0,
            components: 'x',
            offset: 0,
            size: 4,
        },
        () => {
            const emptyErrors = validateEffectDefinition({})
            assert.ok(emptyErrors.some(e => e.includes('"name"')), `expected missing name error, got ${emptyErrors}`)
            assert.ok(emptyErrors.some(e => e.includes('"passes"')), `expected missing passes error, got ${emptyErrors}`)

            const detailErrors = validateEffectDefinition({
                name: 'RealName',
                globals: {
                    amount: { ui: { enabledBy: {} } },
                },
                passes: [
                    { conditions: { runIf: [{}] } },
                ],
                cooperatingGroups: [{}],
                uniformLayout: [{}],
                uniformLayouts: {
                    p0: { type: 'byte', layout: [{}] },
                },
            })
            assert.ok(detailErrors.some(e => e.includes('Missing "type"')), `expected missing global type, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('Missing "program"')), `expected missing pass program, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('cooperatingGroups[0]: "group"')), `expected missing group, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('cooperatingGroups[0]: "role"')), `expected missing role, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('cooperatingGroups[0]: "resources"')), `expected missing resources, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('conditions.runIf: "uniform"')), `expected missing condition uniform, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('conditions.runIf: condition requires an "equals"')), `expected missing condition equals, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('"enabledBy" requires a "param"')), `expected missing enabledBy param, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('uniformLayout[0]: missing "name"')), `expected missing layout name, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('uniformLayout[0]: "slot"')), `expected missing layout slot, got ${detailErrors}`)
            assert.ok(detailErrors.some(e => e.includes('uniformLayouts[\'p0\'].layout[0]: "offset"')), `expected missing byte offset, got ${detailErrors}`)
        },
    )
})

test('validateEffectDefinition preserves Effect subclass prototype hooks and getters while ignoring Object.prototype', () => {
    class CustomEffect extends Effect {
        constructor() {
            super()
            this.name = 'CustomEffect'
            this.namespace = 'filter'
            this.func = 'customEffect'
            this.passes = [{ name: 'main', program: 'main' }]
        }
        get description() {
            return 'computed description'
        }
        onUpdate() {}
    }

    const instance = new CustomEffect()
    withProtoProps(
        {
            onDestroy: 'not-a-function',
            textures3d: 'not-an-object',
            cooperatingGroups: 'not-an-array',
            drawMode: 'bogusDrawMode',
        },
        () => {
            assert.deepEqual(validateEffectDefinition(instance), [])
        },
    )

    class BadHookEffect extends Effect {
        constructor() {
            super()
            this.name = 'BadHookEffect'
            this.passes = [{ name: 'main', program: 'main' }]
        }
    }
    BadHookEffect.prototype.onUpdate = 'broken'
    const badErrors = validateEffectDefinition(new BadHookEffect())
    assert.ok(badErrors.some(e => e.includes('"onUpdate" must be a function')), `expected subclass hook check, got ${badErrors}`)
})

test('validateEffectDefinition guards one-sided range bounds, dim specs, and thrown non-Error objects under Object.prototype pollution', () => {
    withProtoProps(
        {
            min: [999],
            max: [-999],
            clamp: 'not-an-object',
            power: 'not-a-number',
            multiply: 'not-a-number',
            scale: -1,
            screenDivide: 123,
            message: 'polluted-error-message',
        },
        () => {
            const oneSided = validDef({
                globals: {
                    lowOnly: { type: 'float', min: 0, default: 0.5 },
                    highOnly: { type: 'float', max: 1, default: 0.5 },
                },
                textures: {
                    scaled: { width: { scale: 0.5 }, height: { param: 'lowOnly' } },
                },
            })
            assert.deepEqual(validateEffectDefinition(oneSided), [])

            const throwingDef = {
                get name() {
                    throw {}
                },
            }
            const thrownErrors = validateEffectDefinition(throwingDef)
            assert.equal(thrownErrors.length, 1)
            assert.ok(!thrownErrors[0].includes('polluted-error-message'), `unexpected polluted message: ${thrownErrors[0]}`)
        },
    )
})
