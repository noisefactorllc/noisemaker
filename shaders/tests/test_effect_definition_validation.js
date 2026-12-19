import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { normalizePortableDefinition } from '../src/portable/definition.js'
import { Effect } from '../src/runtime/effect.js'

// Full definition-grammar validation contract.
//
// validateEffectDefinition(def) is a deterministic, side-effect-free structure
// check over the definition schema actually consumed by effect.js, expander.js,
// compiler.js, uniform packing (pipeline/backends), and the UI control layer.
// Public contract: returns an array of error strings; [] for valid input;
// never throws for malformed/null/array/non-object containers; never mutates
// the input; never invokes lifecycle hooks; never sorts globals.
//
// Declaration/schema validation is distinct from shader compilation, GPU
// capability checks, and runtime behavior: this validator proves structure
// only.

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// A complete, valid plain-object definition exercising the schema surface.
const validDefinition = () => ({
    name: 'Validator Probe',
    namespace: 'synth',
    func: 'validatorProbe',
    description: 'Used by the definition-validator tests',
    tags: ['noise', 'util'],
    openCategories: ['general'],
    defaultProgram: 'search synth\nvalidatorProbe().write(o0)',
    hidden: false,
    uniformLayout: {
        resolution: { slot: 0, components: 'xy' },
        time: { slot: 0, components: 'z' }
    },
    uniformLayouts: {
        alt: { amount: { slot: 0, components: 'x' } }
    },
    textures: {
        scratch: { width: 64, height: '100%', format: 'rgba16f' },
        scaled: { width: { param: 'volumeSize', power: 2, default: 1024 }, height: { screenDivide: 'zoom', default: 8 } }
    },
    globals: {
        amount: {
            type: 'float',
            default: 0.5,
            uniform: 'amount',
            min: 0,
            max: 1,
            step: 0.01,
            zero: 0,
            ui: { label: 'amount', control: 'slider', category: 'effect' }
        },
        mode: {
            type: 'int',
            default: 1,
            uniform: 'mode',
            define: 'PROBE_MODE',
            choices: { off: 0, on: 1, 'Group:': null },
            ui: { label: 'mode', control: 'dropdown', enabledBy: 'amount' }
        },
        flag: {
            type: 'boolean',
            default: true,
            uniform: 'flag',
            ui: { label: 'flag', control: 'checkbox', enabledBy: { param: 'mode', eq: 1 } }
        },
        tint: {
            type: 'color',
            default: [1, 0, 0],
            uniform: 'tint',
            ui: { label: 'tint', control: 'color' }
        },
        point: {
            type: 'vec3',
            default: [0, 0, 0],
            uniform: 'point',
            min: [-1, -1, -1],
            max: [1, 1, 1],
            ui: { label: 'point', control: 'vector3', format: 'x/y/z' }
        },
        table: {
            type: 'int',
            default: 7,
            choices: { a: 7, b: 9 },
            ui: { label: 'table', control: 'dropdown', hidden: true }
        },
        surfaceIn: {
            type: 'surface',
            default: 'none',
            colorModeUniform: 'surfaceActive',
            ui: { label: 'surface', control: false }
        }
    },
    passes: [
        {
            name: 'render',
            program: 'probe',
            type: 'compute',
            drawMode: 'points',
            count: 'input',
            countUniform: 'mode',
            repeat: 2,
            blend: ['ONE', 'ONE_MINUS_SRC_ALPHA'],
            drawBuffers: 2,
            workgroups: [8, 8, 1],
            viewport: { width: { param: 'volumeSize', paramDefault: 64 }, height: 32 },
            conditions: {
                runIf: [{ uniform: 'mode', equals: 1 }],
                skipIf: [{ uniform: 'flag', equals: false }]
            },
            uniforms: { amount: 'amount', literal: 3 },
            inputs: { srcTex: 'inputTex', scratchTex: 'scratch', paramTex: 'surfaceIn' },
            outputs: { fragColor: 'outputTex' }
        }
    ]
})

const validate = (def) => validateEffectDefinition(def)

test('enabledBy detects cycles without rejecting shared conditions', () => {
    const negation = {}
    negation.not = negation
    const group = {}
    group.and = [{ or: [group] }]
    for (const condition of [negation, group]) {
        const def = validDefinition()
        def.globals.amount.ui.enabledBy = condition
        assert.ok(validate(def).some(error => /enabledBy.*cycle/.test(error)))
    }

    const shared = { param: 'mode', eq: 1 }
    const def = validDefinition()
    def.globals.amount.ui.enabledBy = { or: [shared, shared] }
    assert.deepEqual(validate(def), [])
})

test('invalid feature values produce string diagnostics even when JSON encoding fails', () => {
    const cycle = {}
    cycle.self = cycle
    for (const feature of [cycle, 2n, Symbol('bad'), Object.create(null)]) {
        const errors = validate({ ...validDefinition(), feature })
        assert.equal(errors.length, 1)
        assert.match(errors[0], /"feature"/)
    }
})

test('invalid enum values and layout names can be reported without string coercion errors', () => {
    for (const value of [Symbol('bad'), Object.create(null)]) {
        const def = validDefinition()
        def.globals.amount.ui.control = value
        def.globals.mode.type = value
        def.textures.scratch.format = value
        def.textures3d = { volume: { width: 8, height: 8, depth: 8, filter: value } }
        def.passes[0].type = value
        def.passes[0].drawMode = value
        def.uniformLayout = [
            { name: value, slot: 0, components: 'xy' },
            { name: 'time', slot: 0, components: 'y' }
        ]
        const errors = validate(def)
        for (const message of ['unknown control', 'Unknown type', 'unknown format', 'unknown filter',
            'unknown pass type', 'unknown drawMode', 'layout conflict']) {
            assert.ok(errors.some(error => error.includes(message)), message)
        }
    }
})

test('invalid texture containers do not declare numbered input or output names', () => {
    for (const invalid of ['abc', [{}, {}]]) {
        for (const key of ['textures', 'textures3d']) {
            const def = validDefinition()
            def[key] = invalid
            def.passes = [{ program: 'probe', inputs: { tex: '0' }, outputs: { color: '1' } }]
            const errors = validate(def)
            assert.ok(errors.some(error => error.includes("unsupported texture '0'")))
            assert.ok(errors.some(error => error.includes("unsupported output '1'")))
        }
    }
})

test('null, undefined, array, and primitive containers produce errors without throwing', () => {
    assert.deepEqual(validate(null), ['Effect definition is null or undefined'])
    assert.deepEqual(validate(undefined), ['Effect definition is null or undefined'])
    for (const bad of [[], ['x'], 'string', 42, true]) {
        const errors = validate(bad)
        assert.ok(Array.isArray(errors), `expected array for ${JSON.stringify(bad)}`)
        assert.ok(errors.length > 0, `expected errors for ${JSON.stringify(bad)}`)
        for (const e of errors) assert.equal(typeof e, 'string')
    }
})

test('valid plain-object definition returns no errors', () => {
    assert.deepEqual(validate(validDefinition()), [])
})

test('unknown top-level declarative fields on plain objects are diagnosed', () => {
    const def = validDefinition()
    def.globalz = def.globals
    const errors = validate(def)
    assert.equal(errors.filter(e => /globalz/.test(e)).length, 1)
})

test('unknown global-spec, ui, pass, and texture-spec fields are diagnosed (including on instances)', () => {
    const def = validDefinition()
    def.globals.amount.unkown = 1 // typo field
    def.globals.mode.ui.colour = 'red'
    def.passes[0].progam = 'typo'
    def.textures.scratch.widht = 8
    const errors = validate(def)
    assert.equal(errors.filter(e => /unkown/.test(e)).length, 1)
    assert.equal(errors.filter(e => /colour/.test(e)).length, 1)
    assert.equal(errors.filter(e => /progam/.test(e)).length, 1)
    assert.equal(errors.filter(e => /widht/.test(e)).length, 1)
    // Nested diagnosis still applies to Effect instances.
    const inst = new Effect(validDefinition())
    inst.globals.amount.unkown = 1
    assert.equal(validate(inst).filter(e => /unkown/.test(e)).length, 1)
})

test('ui.resetOnChange is accepted as a boolean and diagnosed otherwise', () => {
    const def = validDefinition()
    def.globals.mode.ui.resetOnChange = true
    assert.deepEqual(validate(def), [])
    def.globals.mode.ui.resetOnChange = 'yes'
    assert.equal(validate(def).filter(e => /resetOnChange/.test(e)).length, 1)
})

test('legacy inherit texture dimension is accepted as an inert boolean on JS definitions and diagnosed otherwise', () => {
    const def = validDefinition()
    def.textures.state = { width: { param: 'stateSize', inherit: true }, height: { param: 'stateSize', default: 256 } }
    assert.deepEqual(validate(def), [])
    def.textures.state.width.inherit = 'yes'
    assert.equal(validate(def).filter(e => /inherit/.test(e)).length, 1)
})

test('paramAliases mapping to declared globals are accepted', () => {
    const def = validDefinition()
    def.paramAliases = { amt: 'amount' }
    assert.deepEqual(validate(def), [])
})

test('pass clear and samplerTypes, consumed by the runtime, are validated', () => {
    const def = validDefinition()
    def.passes[0].clear = true
    def.passes[0].samplerTypes = { srcTex: 'nearest', scratchTex: 'mipmap' }
    assert.deepEqual(validate(def), [])
    def.passes[0].clear = 'yes'
    def.passes[0].samplerTypes = { srcTex: 'bilinear' }
    const errors = validate(def)
    assert.equal(errors.filter(e => /"clear" must be a boolean/.test(e)).length, 1)
    assert.equal(errors.filter(e => /samplerTypes 'srcTex'/.test(e)).length, 1)
})

test('enabledBy accepts a not condition and validates what it wraps', () => {
    const def = validDefinition()
    def.globals.mode.ui.enabledBy = { not: { param: 'amount', gt: 0.5 } }
    assert.deepEqual(validate(def), [])
    def.globals.mode.ui.enabledBy = { not: { param: 'nope', gt: 0.5 } }
    assert.equal(validate(def).filter(e => /unknown global 'nope'/.test(e)).length, 1)
    def.globals.mode.ui.enabledBy = { not: 'amount', param: 'amount' }
    assert.equal(validate(def).filter(e => /unknown enabledBy field 'param'/.test(e)).length, 1)
})

test('single-channel formats both backends resolve are accepted', () => {
    for (const format of ['r8', 'r8unorm', 'r16f', 'r16float', 'r32f', 'r32float']) {
        const def = validDefinition()
        def.textures.scratch.format = format
        assert.deepEqual(validate(def), [], format)
    }
    const def = validDefinition()
    def.textures.scratch.format = 'rg8'
    assert.equal(validate(def).filter(e => /unknown format 'rg8'/.test(e)).length, 1)
})

test('malformed containers are reported without throwing', () => {
    const cases = [
        def => { def.globals = ['nope'] },
        def => { def.globals = 'nope' },
        def => { def.globals = { g: null } },
        def => { def.globals = { g: [] } },
        def => { def.globals = { g: { type: 'float', default: 0.5, ui: 'slider' } } },
        def => { def.passes = { program: 'x' } },
        def => { def.passes = [null] },
        def => { def.passes = [{ program: 'p', inputs: 'x' }] },
        def => { def.passes = [{ program: 'p', outputs: 3 }] },
        def => { def.passes = [{ program: 'p', uniforms: 'x' }] },
        def => { def.passes = [{ program: 'p', conditions: 'always' }] },
        def => { def.passes = [{ program: 'p', conditions: { runIf: [null] } }] },
        def => { def.passes = [{ program: 'p', conditions: { runIf: [{ uniform: 7 }] } }] },
        def => { def.passes = [{ program: 'p', conditions: { runIf: [{ uniform: 'mode' }] } }] },
        def => { def.passes = [{ program: 'p', conditions: { runIf: [{ uniform: 'mode', equals: undefined }] } }] },
        def => { def.textures = ['x'] },
        def => { def.textures = { t: 'big' } },
        def => { def.textures = { t: { width: 'banana' } } },
        def => { def.textures = { t: { width: { param: 42 } } } },
        def => { def.textures = { t: { width: { wrong: 1 } } } },
        def => { def.textures = { t: { width: -4 } } },
        def => { def.textures = { t: { format: 'rgba999' } } },
        def => { def.uniformLayout = { u: { slot: 'x', components: 'x' } } },
        def => { def.uniformLayout = { u: { slot: 0, components: 'xyzwq' } } },
        def => { def.uniformLayout = { u: { slot: 0, components: 'zy' } } },
        def => { def.uniformLayout = { u: { slot: 0.5, components: 'x' } } },
        def => { def.uniformLayout = { u: { slot: 0, components: 'x' }, v: { slot: 0, components: 'y' }, w: { slot: 0, components: 'x' } } },
        def => { def.uniformLayouts = { p: 'layout' } },
        def => { def.paramAliases = 'aliases' },
        def => { def.paramAliases = { amt: 'nosuchglobal' } },
        def => { def.tags = 'noise' },
        def => { def.tags = ['not-a-tag'] },
        def => { def.tags = [42] },
        def => { def.openCategories = [7] },
        def => { def.onInit = 'nope' },
        def => { def.onUpdate = 42 },
        def => { def.onDestroy = {} },
        def => { def.asyncInit = true },
        def => { def.shaders = 'inline' },
        def => { def.shaders = { main: 'source' } },
        def => { def.deprecatedBy = 5 },
        def => { def.externalTexture = 7 }
    ]
    for (const mutate of cases) {
        const def = validDefinition()
        mutate(def)
        const errors = validate(def)
        assert.ok(errors.length > 0, `expected errors for mutation: ${mutate.toString()}`)
        for (const e of errors) assert.equal(typeof e, 'string', `non-string error for ${mutate.toString()}`)
    }
})

test('global spec type and primitive constraints are enforced', () => {
    const cases = [
        def => { def.globals.amount.type = 'vec9' },
        def => { def.globals.amount.type = 3 },
        def => { def.globals.amount.default = 'high' },
        def => { def.globals.amount.default = Number.NaN },
        def => { def.globals.amount.default = Number.POSITIVE_INFINITY },
        def => { def.globals.mode.default = 1.5 },
        def => { def.globals.mode.default = 'one' },
        def => { def.globals.flag.default = 1 },
        def => { def.globals.tint.default = [1, 0] },
        def => { def.globals.tint.default = [1, 0, 'a'] },
        def => { def.globals.point.default = [0, 0] },
        def => { def.globals.point.min = [-1, -1] },
        def => { def.globals.point.max = 1 },
        def => { def.globals.point.default = [0, 0, 2] },
        def => { def.globals.amount.min = 'low' },
        def => { def.globals.amount.max = Number.NaN },
        def => { def.globals.amount.min = 0.9 },
        def => { def.globals.amount.max = 0.4 },
        def => { def.globals.amount.step = 'x' },
        def => { def.globals.amount.zero = Number.NaN },
        def => { delete def.globals.mode.choices; def.globals.mode.choices = [0, 1] },
        def => { def.globals.mode.choices = { bad: 'x' } },
        def => { def.globals.mode.default = 5 },
        def => { def.globals.table.default = 8 },
        def => { def.globals.surfaceIn.colorModeUniform = 3 },
        def => { def.globals.amount.uniform = 9 },
        def => { def.globals.mode.define = 5 }
    ]
    for (const mutate of cases) {
        const def = validDefinition()
        mutate(def)
        const errors = validate(def)
        assert.ok(errors.length > 0, `expected errors for mutation: ${mutate.toString()}`)
    }
})

test('member-typed globals must resolve through the std enum tables', () => {
    const def = validDefinition()
    def.globals.memberProbe = {
        type: 'member',
        default: 'noSuchTable.member',
        enum: 'noSuchTable',
        ui: { label: 'member', control: 'dropdown' }
    }
    assert.ok(validate(def).some(e => /noSuchTable/.test(e)))

    const def2 = validDefinition()
    def2.globals.memberProbe = {
        type: 'member',
        default: 'oscType.sine',
        enum: 'oscType',
        ui: { label: 'member', control: 'dropdown' }
    }
    assert.deepEqual(validate(def2), [])
})

test('validateEffectDefinition and normalizePortableDefinition reject prototype enum paths, malformed percentages, non-positive dims, and scalar int array bounds', () => {
    const cases = [
        [
            'prototype enum __proto__',
            {
                name: 'x',
                namespace: 'user',
                globals: { m: { type: 'int', enum: '__proto__', default: 0 } },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
        [
            'prototype enum constructor',
            {
                name: 'x',
                namespace: 'user',
                globals: { m: { type: 'int', enum: 'constructor', default: 0 } },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
        [
            'prototype enum toString',
            {
                name: 'x',
                namespace: 'user',
                globals: { m: { type: 'int', enum: 'toString', default: 0 } },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
        [
            'malformed percentage 50.5.5% and 1..2%',
            {
                name: 'x',
                namespace: 'user',
                textures: { t: { width: '50.5.5%', height: '1..2%' } },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
        [
            'non-positive scale and inverted clamp',
            {
                name: 'x',
                namespace: 'user',
                textures: {
                    t: {
                        width: { scale: -1, clamp: { min: 100, max: 10 } },
                        height: { scale: 0 }
                    }
                },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
        [
            'non-positive clamp bounds',
            {
                name: 'x',
                namespace: 'user',
                textures: {
                    t: {
                        width: { scale: 0.5, clamp: { min: 0, max: 64 } },
                        height: { scale: 0.5, clamp: { min: -4, max: -1 } }
                    }
                },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
        [
            'screenDivide non-positive default',
            {
                name: 'x',
                namespace: 'user',
                textures: { t: { width: { screenDivide: 'zoom', default: 0 }, height: { screenDivide: 'zoom', default: -2 } } },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
        [
            'array min/max bounds on scalar int',
            {
                name: 'x',
                namespace: 'user',
                globals: { n: { type: 'int', min: [1.5], max: [1e12], default: 2 } },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
        [
            'array min/max bounds on scalar float',
            {
                name: 'x',
                namespace: 'user',
                globals: { f: { type: 'float', min: [0], max: [1], default: 0.5 } },
                passes: [{ program: 'p', outputs: { color: 'outputTex' } }]
            }
        ],
    ]

    const v2Package = def => ({
        format: 'noisemaker-portable-effect',
        version: 2,
        ...def,
        passes: { main: { program: 'p', outputs: { color: 'outputTex' } } }
    })
    // The same package with no invalid value is valid, so each diagnostic
    // below comes from the value under test, not from the package shape.
    const control = normalizePortableDefinition(v2Package({ name: 'x', namespace: 'user' }))
    assert.equal(control.profile, 'v2')
    assert.deepEqual(control.diagnostics, [])

    for (const [label, def] of cases) {
        const direct = validateEffectDefinition(def)
        assert.ok(direct.length > 0, `validateEffectDefinition must diagnose ${label}`)
        const declared = [...Object.keys(def.globals ?? {}).map(name => `globals.${name}`),
            ...Object.keys(def.textures ?? {}).map(name => `textures.${name}`)]
        const portable = normalizePortableDefinition(v2Package(def))
        assert.equal(portable.profile, 'v2', `${label}: the package must take the version 2 path`)
        assert.equal(portable.definition, null, `${label}: normalizePortableDefinition must refuse the package`)
        assert.equal(portable.diagnostics.length, direct.length, `${label}: one diagnostic for each validator message`)
        for (const d of portable.diagnostics) {
            assert.equal(d.code, 'invalid-declaration', `${label}: ${d.message}`)
            assert.ok(declared.some(base => d.path === base || d.path.startsWith(`${base}.`)),
                `${label}: diagnostic path ${d.path} must name the invalid declaration`)
        }
    }
})

test('duplicate and conflicting bindings and layouts are diagnosed', () => {
    const def = validDefinition()
    def.globals.other = { type: 'float', default: 0, uniform: 'amount' }
    const errors = validate(def)
    assert.ok(errors.some(e => /amount/.test(e) && /conflict|duplicate/i.test(e)))

    const def2 = validDefinition()
    def2.uniformLayout = { a: { slot: 1, components: 'x' }, b: { slot: 1, components: 'xy' } }
    assert.ok(validate(def2).some(e => /slot 1/.test(e)))

    const def3 = validDefinition()
    def3.uniformLayout = { a: { slot: 1, components: 'x' }, b: { slot: 1, components: 'x' } }
    assert.ok(validate(def3).length > 0)
})

test('unsupported binding references are diagnosed', () => {
    const cases = [
        def => { def.passes[0].inputs.bad = 7 },
        def => { def.passes[0].inputs.bad = 'notDeclaredAnywhere' },
        def => { def.passes[0].outputs.bad = 'notDeclaredAnywhere' },
        def => { def.passes[0].uniforms.bad = [] },
        def => { def.passes[0].uniforms.bad = { ref: 1 } },
        def => { def.passes[0].conditions.runIf = [{ uniform: 'nosuch', equals: 1 }] },
        def => { def.passes[0].countUniform = 'nosuch' },
        def => { def.passes[0].count = 'banana' },
        def => { def.passes[0].count = -1 },
        def => { def.passes[0].repeat = [] },
        def => { def.passes[0].drawMode = 'hexagons' },
        def => { def.passes[0].type = 'vertex' },
        def => { def.passes[0].drawBuffers = 0 },
        def => { def.passes[0].blend = 'on' },
        def => { def.passes[0].blend = ['ONE'] },
        def => { def.passes[0].workgroups = '8' },
        def => { def.passes[0].viewport = 32 },
        def => { def.passes[0].entryPoint = 7 },
        def => { def.globals.flag.ui.enabledBy = { param: 'nosuch', eq: 1 } },
        def => { def.globals.flag.ui.enabledBy = 'nosuch' },
        def => { def.globals.flag.ui.enabledBy = { param: 'mode' } },
        def => { def.globals.flag.ui.enabledBy = { and: 'x' } },
        def => { def.globals.mode.ui.control = 'dropdownx' },
        def => { def.globals.mode.ui.label = 7 }
    ]
    for (const mutate of cases) {
        const def = validDefinition()
        mutate(def)
        const errors = validate(def)
        assert.ok(errors.length > 0, `expected errors for mutation: ${mutate.toString()}`)
    }
})

test('numeric pass-uniform literals and supported dimension expressions are preserved', () => {
    const def = validDefinition()
    assert.deepEqual(validate(def), [])
    // Numeric literal in pass uniforms must never be diagnosed as a bad reference.
    def.passes[0].uniforms.literal = 0
    def.passes[0].uniforms.another = 12.5
    assert.deepEqual(validate(def), [])
    // Supported dimension expression forms.
    def.textures.expressions = {
        width: { scale: 0.5, clamp: { min: 8, max: 256 } },
        height: { param: 'volumeSize', multiply: 2, paramDefault: 64 }
    }
    assert.deepEqual(validate(def), [])
})

test('validator does not invoke lifecycle hooks', () => {
    let calls = 0
    const def = validDefinition()
    def.onInit = () => { calls++ }
    def.onUpdate = () => { calls++ }
    def.onDestroy = () => { calls++ }
    def.asyncInit = () => { calls++ }
    assert.deepEqual(validate(def), [])
    assert.equal(calls, 0)
})

test('validator never mutates the definition', () => {
    const def = validDefinition()
    const before = JSON.stringify(def)
    assert.deepEqual(validate(def), [])
    assert.equal(JSON.stringify(def), before)

    // Frozen input: validation reads only.
    const frozen = Object.freeze(validDefinition())
    assert.deepEqual(validate(frozen), [])
})

test('validation errors follow declaration insertion order, not sorted order', () => {
    const def = validDefinition()
    def.globals = {
        zzz: { type: 'float', default: 'bad' },
        aaa: { type: 'float', default: 'bad' }
    }
    const errors = validate(def)
    const z = errors.findIndex(e => /'zzz'/.test(e))
    const a = errors.findIndex(e => /'aaa'/.test(e))
    assert.ok(z !== -1 && a !== -1, `expected both global errors, got: ${errors.join(' | ')}`)
    assert.ok(z < a, `expected zzz before aaa in insertion order, got: ${errors.join(' | ')}`)
})

test('legitimate Effect subclass instance state is not rejected', () => {
    class Probe extends Effect {
        constructor() {
            super(validDefinition())
            this.counter = 0
            this.runtimeCache = new Map()
        }

        onInit() { this.counter += 1 }
    }
    const instance = new Probe()
    const errors = validate(instance)
    assert.deepEqual(errors, [])
})

test('Effect class instances validate through the full schema', () => {
    const instance = new Effect(validDefinition())
    assert.deepEqual(validate(instance), [])
    instance.globals.amount.default = 'oops'
    assert.ok(validate(instance).some(e => /amount|default/.test(e)))
})

test('dynamic definition corpus: every tracked effect validates with explicit denominators', async () => {
    const effectsRoot = path.resolve(__dirname, '../effects')
    const files = []
    const walk = dir => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) walk(full)
            else if (entry.name === 'definition.js') files.push(full)
        }
    }
    walk(effectsRoot)
    files.sort()

    const expected = files.length
    assert.ok(expected > 0, 'expected a nonempty tracked definition inventory')

    const failures = []
    let executed = 0
    let passed = 0
    for (const file of files) {
        const id = path.relative(effectsRoot, file)
        let def = null
        try {
            const imported = await import(pathToFileURL(file))
            def = imported.default
        } catch (error) {
            // Import errors are failures, not skips.
            failures.push(`${id}: import failed: ${error && error.message}`)
            continue
        }
        if (typeof def === 'function') {
            // Effect subclass constructor: validate a constructed instance.
            try {
                def = new def()
            } catch (error) {
                failures.push(`${id}: instantiation failed: ${error && error.message}`)
                continue
            }
        }
        executed += 1
        try {
            const errors = validateEffectDefinition(def)
            for (const [name, param] of Object.entries(def.globals ?? {})) {
                if (/^(bass|mid|treble|audioLevel|audioBand)$/i.test(name) || param.ui?.category?.toLowerCase() === 'audio') {
                    errors.push(`${name}: use audio() on an existing parameter instead of an audio control`)
                }
            }
            if (def.namespace === 'vj' && !/\baudio\s*\(/.test(def.defaultProgram)) {
                errors.push('VJ default programs must automate existing parameters with audio()')
            }
            if (def.namespace === 'vj' && def.tags?.includes('audio')) {
                errors.push('the audio tag is reserved for visualizers of the audio input')
            }
            const sizes = [
                ...Object.values(def.textures ?? {}),
                ...Object.values(def.textures3d ?? {}),
                ...(def.passes ?? []).map(pass => pass.viewport).filter(Boolean)
            ]
            for (const size of sizes) {
                if (Object.values(size).some(dim => dim != null && Object.hasOwn(dim, 'inputOverride'))) {
                    errors.push('catalog dimensions must not declare the unused inputOverride field')
                    break
                }
            }
            for (const size of sizes) {
                if (Object.values(size).some(dim => dim != null && Object.hasOwn(dim, 'inherit'))) {
                    errors.push('catalog dimensions must not declare the unused inherit field')
                    break
                }
            }
            if (errors.length > 0) {
                failures.push(`${id}: ${errors.length} error(s): ${errors.join(' | ')}`)
            } else {
                passed += 1
            }
        } catch (error) {
            failures.push(`${id}: validator threw: ${error && error.message}`)
        }
    }

    const unexecuted = expected - executed
    const skipped = 0
    console.log(`[gap-003 corpus] expected=${expected} executed=${executed} pass=${passed} failure=${failures.length} skip=${skipped} unexecuted=${unexecuted}`)
    for (const failure of failures) console.log(`[gap-003 corpus] ${failure}`)

    assert.equal(unexecuted, 0, 'every tracked definition must be executed; import errors are failures')
    assert.equal(failures.length, 0, 'every tracked definition must validate cleanly')
    assert.equal(passed, expected)
})

test('GAP-285: validator never throws on cyclic enabledBy, cyclic/BigInt feature, Symbol/null-proto enum values, or string textures', () => {
    // 1. Cyclic enabledBy via not and and/or produces a cycle diagnostic without throwing; shared DAG stays valid.
    const cycNot = {}
    cycNot.not = cycNot
    const defCycNot = validDefinition()
    defCycNot.globals.amount.ui.enabledBy = cycNot
    const errCycNot = validate(defCycNot)
    assert.ok(errCycNot.some(e => /cycle/i.test(e)), `expected cycle diagnostic, got: ${errCycNot.join(' | ')}`)

    const cycA = {}
    const cycB = { or: [cycA] }
    cycA.and = [cycB]
    const defCycAnd = validDefinition()
    defCycAnd.globals.amount.ui.enabledBy = cycA
    const errCycAnd = validate(defCycAnd)
    assert.ok(errCycAnd.some(e => /cycle/i.test(e)), `expected cycle diagnostic, got: ${errCycAnd.join(' | ')}`)

    const sharedCond = { param: 'mode', eq: 1 }
    const defDag = validDefinition()
    defDag.globals.amount.ui.enabledBy = { or: [sharedCond, sharedCond] }
    assert.deepEqual(validate(defDag), [])

    // 2. Cyclic, BigInt, Symbol, and null-prototype feature values diagnose cleanly without throwing.
    const cycFeat = {}
    cycFeat.self = cycFeat
    for (const badFeature of [cycFeat, 1n, Symbol('feat'), Object.create(null)]) {
        const def = validDefinition()
        def.feature = badFeature
        const errs = validate(def)
        assert.ok(errs.some(e => /"feature"/.test(e)), `expected feature diagnostic for ${typeof badFeature}`)
    }

    // 3. Symbol and null-prototype values across control, type, format, filter, pass.type, pass.drawMode, unset default, cooperatingGroups role.
    for (const badVal of [Symbol('bad'), Object.create(null)]) {
        const d1 = validDefinition()
        d1.globals.amount.ui.control = badVal
        assert.ok(validate(d1).some(e => /unknown control/.test(e)))

        const d2 = validDefinition()
        d2.globals.amount.type = badVal
        assert.ok(validate(d2).some(e => /Unknown type/.test(e)))

        const d3 = validDefinition()
        d3.textures = { work: { width: 8, height: 8, format: badVal } }
        assert.ok(validate(d3).some(e => /unknown format/.test(e)))

        const d4 = validDefinition()
        d4.textures3d = { vol: { width: 8, height: 8, depth: 8, filter: badVal } }
        assert.ok(validate(d4).some(e => /unknown filter/.test(e)))

        const d5 = validDefinition()
        d5.passes[0].type = badVal
        assert.ok(validate(d5).some(e => /unknown pass type/.test(e)))

        const d6 = validDefinition()
        d6.passes[0].drawMode = badVal
        assert.ok(validate(d6).some(e => /unknown drawMode/.test(e)))

        const d7 = validDefinition()
        d7.globals.texIn = { type: 'surface', default: badVal, unset: 'black' }
        assert.ok(validate(d7).some(e => /unset "black"/.test(e)))

        const d8 = validDefinition()
        d8.cooperatingGroups = [{ group: 'grp', role: 'emitter', resources: { global_state: badVal } }]
        assert.ok(validate(d8).some(e => /global_state/.test(e)))
    }

    // 4. Non-object string textures/textures3d must not register numeric string indices as declared textures.
    const dStrTex = validDefinition()
    dStrTex.textures = 'abc'
    dStrTex.textures3d = 'xyz'
    dStrTex.passes[0].inputs = { src: '0' }
    dStrTex.passes[0].outputs = { color: '1' }
    const strTexErrs = validate(dStrTex)
    assert.ok(strTexErrs.some(e => /inputs\['src'\] references unsupported texture '0'/.test(e)), strTexErrs.join(' | '))
    assert.ok(strTexErrs.some(e => /outputs\['color'\] references unsupported output '1'/.test(e)), strTexErrs.join(' | '))

    // 5. Toxic objects whose toString() and [Symbol.toStringTag] getter both throw must diagnose cleanly without throwing (GAP-338).
    const toxicVal = Object.create(null)
    Object.defineProperty(toxicVal, Symbol.toStringTag, {
        get() { throw new Error('tag') }
    })
    const dToxicControl = validDefinition()
    dToxicControl.globals.amount.ui.control = toxicVal
    const toxicControlErrs = validate(dToxicControl)
    assert.ok(toxicControlErrs.some(e => /unknown control/.test(e)), toxicControlErrs.join(' | '))

    const dToxicFeature = validDefinition()
    dToxicFeature.feature = toxicVal
    const toxicFeatureErrs = validate(dToxicFeature)
    assert.ok(toxicFeatureErrs.some(e => /"feature"/.test(e)), toxicFeatureErrs.join(' | '))
})

test('validateEffectDefinition accepts implicit feedback_* inputs, rejects bare global_ and duplicate uniform names, enforces one-sided bounds, and skips subclass getters', () => {
    // 1. Implicit feedback_* textures are valid in pass.inputs (matching pass.outputs and expander)
    const dFeedback = validDefinition()
    dFeedback.tiling = 'none'
    dFeedback.tilingReason = 'reads previous-frame feedback'
    dFeedback.passes[0].inputs = { inputTex: 'inputTex', prev: 'feedback_trail' }
    dFeedback.passes[0].outputs = { fragColor: 'feedback_trail' }
    assert.deepEqual(validate(dFeedback), [])

    // Bare feedback_ and bare global_ must be rejected in both inputs and outputs
    const dBare = validDefinition()
    dBare.passes[0].inputs = { a: 'feedback_', b: 'global_' }
    dBare.passes[0].outputs = { c: 'global_' }
    const bareErrs = validate(dBare)
    assert.ok(bareErrs.some(e => /inputs\['a'\]/.test(e)), bareErrs.join(' | '))
    assert.ok(bareErrs.some(e => /inputs\['b'\]/.test(e)), bareErrs.join(' | '))
    assert.ok(bareErrs.some(e => /outputs\['c'\]/.test(e)), bareErrs.join(' | '))

    // 2. Duplicate uniform name across non-overlapping slots/components in array uniformLayout
    const dDupLayout = validDefinition()
    dDupLayout.uniformLayout = [
        { name: 'amount', slot: 0, components: 'x' },
        { name: 'amount', slot: 1, components: 'x' },
    ]
    const dupErrs = validate(dDupLayout)
    assert.ok(dupErrs.some(e => /duplicate layout entries 'amount'/.test(e)), dupErrs.join(' | '))

    // 3. One-sided min or max bounds enforce default containment (scalar and vector)
    const dMinOnly = validDefinition()
    delete dMinOnly.globals.amount.max
    dMinOnly.globals.amount.min = 0
    dMinOnly.globals.amount.default = -1
    assert.ok(validate(dMinOnly).some(e => /below the declared min/.test(e)))

    const dMaxOnly = validDefinition()
    delete dMaxOnly.globals.amount.min
    dMaxOnly.globals.amount.max = 1
    dMaxOnly.globals.amount.default = 2
    assert.ok(validate(dMaxOnly).some(e => /above the declared max/.test(e)))

    const dVecMinOnly = validDefinition()
    delete dVecMinOnly.globals.point.max
    dVecMinOnly.globals.point.min = [0, 0, 0]
    dVecMinOnly.globals.point.default = [0, -0.5, 0]
    assert.ok(validate(dVecMinOnly).some(e => /outside the declared range/.test(e)))

    // 4. Effect subclass constructor with throwing prototype getter must not throw or invoke it
    let getterCalls = 0
    class GetterSubclass extends Effect {
        get computed() {
            getterCalls++
            throw new Error('prototype getter should not be invoked')
        }
    }
    GetterSubclass.prototype.name = 'GetterSub'
    GetterSubclass.prototype.passes = [{ program: 'main', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }]
    const subErrs = validate(GetterSubclass)
    assert.deepEqual(subErrs, [])
    assert.equal(getterCalls, 0)
})

test('GAP-637: validateEffectDefinition returns error strings instead of throwing on throwing getters or Proxy traps', () => {
    const throwingName = { get name() { throw new Error('boom name') } }
    const nameErrs = validate(throwingName)
    assert.ok(nameErrs.length > 0 && nameErrs.some(e => e.includes('boom name')))

    const throwingProxy = new Proxy({}, { ownKeys() { throw new Error('boom proxy') } })
    const proxyErrs = validate(throwingProxy)
    assert.ok(proxyErrs.length > 0 && proxyErrs.some(e => e.includes('boom proxy')))

    const throwingGlobal = {
        name: 'Broken',
        passes: [{ program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        globals: { get a() { throw new Error('boom global') } },
    }
    const globalErrs = validate(throwingGlobal)
    assert.ok(globalErrs.length > 0 && globalErrs.some(e => e.includes('boom global')))

    const toxicError = {}
    Object.defineProperty(toxicError, 'message', { get() { throw new Error('nested') } })
    const throwingToxic = { get name() { throw toxicError } }
    const toxicErrs = validate(throwingToxic)
    assert.ok(toxicErrs.length > 0 && typeof toxicErrs[0] === 'string')
})

test('validate rejects unsafe integer layout and pass fields', () => {
    const big = Number.MAX_SAFE_INTEGER + 1
    const passErrs = validate({
        name: 'UnsafePass',
        func: 'unsafePass',
        namespace: 'user',
        passes: [{ name: 'main', program: 'main', type: 'render', inputs: {}, outputs: { fragColor: 'outputTex' }, drawBuffers: big, count: big, repeat: big, workgroups: [big] }],
    })
    assert.ok(passErrs.some(e => e.includes('"drawBuffers"')))
    assert.ok(passErrs.some(e => e.includes('"count"')))
    assert.ok(passErrs.some(e => e.includes('"repeat"')))
    assert.ok(passErrs.some(e => e.includes('"workgroups"')))

    const slotErrs = validate({
        name: 'UnsafeSlot',
        func: 'unsafeSlot',
        namespace: 'user',
        passes: [{ name: 'main', program: 'main', type: 'render', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        uniformLayout: { u: { slot: big, components: 'x' } },
    })
    assert.ok(slotErrs.some(e => e.includes('"slot"')))

    const byteErrs = validate({
        name: 'UnsafeByte',
        func: 'unsafeByte',
        namespace: 'user',
        passes: [{ name: 'main', program: 'main', type: 'render', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        uniformLayout: { type: 'byte', layout: [{ name: 'u', offset: big, size: big, type: 'f32' }] },
    })
    assert.ok(byteErrs.some(e => e.includes('"offset"')))
    assert.ok(byteErrs.some(e => e.includes('"size"')))
})
