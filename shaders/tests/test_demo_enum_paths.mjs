import assert from 'node:assert/strict'
import { UIController } from '../../demo/shaders/lib/demo-ui.js'

function makeHarness() {
    const controls = []
    const stateWrites = []

    const ui = Object.create(UIController.prototype)
    Object.assign(ui, {
        _renderer: {
            enums: {
                oscType: {
                    sine: { value: 0 },
                    tri: { value: 1 },
                },
                nested: {
                    modes: {
                        alpha: { value: 0 },
                        beta: { value: 1 },
                    },
                },
            },
        },
        _controlFactory: {
            createSelect(opts) {
                const record = { kind: 'select', choices: opts.choices, value: opts.value }
                controls.push(record)
                return {
                    element: { kind: 'select', addEventListener() {} },
                    getValue: () => opts.value,
                    setValue() {},
                }
            },
            createSlider(opts) {
                const record = { kind: 'slider', min: opts.min, max: opts.max, value: opts.value }
                controls.push(record)
                return {
                    element: { kind: 'slider', addEventListener() {} },
                    getValue: () => opts.value,
                    setValue() {},
                }
            },
        },
        _programState: {
            setValue(effectKey, key, value) {
                stateWrites.push({ effectKey, key, value })
            },
        },
        _onControlChange() {},
    })

    const makeContainer = () => {
        const children = []
        return {
            children,
            appendChild(el) {
                children.push(el)
            },
        }
    }

    return { ui, controls, stateWrites, makeContainer }
}

// 1. Valid enum paths keep their select control, choices, and initial state value
{
    const { ui, controls, stateWrites, makeContainer } = makeHarness()

    const cInt = makeContainer()
    ui._createEnumIntControl(cInt, 'mode', { type: 'int', enum: 'oscType', min: 0, max: 1 }, 0, 'step_0')
    assert.equal(controls.length, 1)
    assert.equal(controls[0].kind, 'select')
    assert.equal(controls[0].choices.length, 2)
    assert.equal(cInt.children.length, 1)

    const cMember = makeContainer()
    ui._createMemberControl(cMember, 'mode', { type: 'member', enum: 'oscType' }, 0, 'step_0')
    assert.equal(controls.length, 2)
    assert.equal(controls[1].kind, 'select')
    assert.equal(controls[1].choices.length, 2)
    assert.equal(cMember.children.length, 1)
    assert.deepEqual(stateWrites, [{ effectKey: 'step_0', key: 'mode', value: 'oscType.sine' }])

    const cNested = makeContainer()
    ui._createMemberControl(cNested, 'sub', { type: 'member', enumPath: 'nested.modes' }, 1, 'step_1')
    assert.equal(controls.length, 3)
    assert.equal(controls[2].kind, 'select')
    assert.equal(controls[2].choices.length, 2)
    assert.deepEqual(stateWrites[1], { effectKey: 'step_1', key: 'sub', value: 'nested.modes.beta' })

    const cDefaultValid = makeContainer()
    ui._createMemberControl(cDefaultValid, 'defMode', { type: 'member', default: 'oscType.tri' }, 'oscType.tri', 'step_2')
    assert.equal(controls.length, 4)
    assert.equal(controls[3].kind, 'select')
    assert.equal(controls[3].choices.length, 2)
    assert.deepEqual(stateWrites[2], { effectKey: 'step_2', key: 'defMode', value: 'oscType.tri' })
}

// 2. Unknown enum path falls back to slider (int) or no control and no state write (member)
{
    const { ui, controls, stateWrites, makeContainer } = makeHarness()

    const cInt = makeContainer()
    ui._createEnumIntControl(cInt, 'mode', { type: 'int', enum: 'noSuchTable', min: 0, max: 5 }, 0, 'step_0')
    assert.equal(controls.length, 1)
    assert.equal(controls[0].kind, 'slider')
    assert.equal(cInt.children.length, 1)

    const cMember = makeContainer()
    ui._createMemberControl(cMember, 'mode', { type: 'member', enum: 'noSuchTable' }, 0, 'step_0')
    assert.equal(controls.length, 1)
    assert.equal(cMember.children.length, 0)
    assert.deepEqual(stateWrites, [])
}

// 3. Inherited prototype paths must be treated as missing, not resolved as enum tables
for (const badPath of ['__proto__', 'constructor', 'toString', 'oscType.__proto__', 'oscType.constructor']) {
    const { ui, controls, stateWrites, makeContainer } = makeHarness()

    const cInt = makeContainer()
    ui._createEnumIntControl(cInt, 'mode', { type: 'int', enum: badPath, min: 0, max: 5 }, 0, 'step_0')
    assert.equal(controls.length, 1, `int ${badPath}: expected one fallback control`)
    assert.equal(controls[0].kind, 'slider', `int ${badPath}: expected slider fallback, got ${controls[0].kind}`)
    assert.equal(cInt.children.length, 1)

    const cMemberEnum = makeContainer()
    ui._createMemberControl(cMemberEnum, 'mode', { type: 'member', enum: badPath }, 0, 'step_0')
    assert.equal(controls.length, 1, `member enum=${badPath}: expected no control`)
    assert.equal(cMemberEnum.children.length, 0, `member enum=${badPath}: expected empty container`)
    assert.deepEqual(stateWrites, [], `member enum=${badPath}: must not write program state`)

    const cMemberEnumPath = makeContainer()
    ui._createMemberControl(cMemberEnumPath, 'mode', { type: 'member', enumPath: badPath }, 0, 'step_0')
    assert.equal(controls.length, 1, `member enumPath=${badPath}: expected no control`)
    assert.equal(cMemberEnumPath.children.length, 0, `member enumPath=${badPath}: expected empty container`)
    assert.deepEqual(stateWrites, [], `member enumPath=${badPath}: must not write program state`)
}

// 4. _createMemberControl deriving enumPath from spec.default (no enum or enumPath)
for (const badDefault of ['constructor.x', '__proto__.x', 'toString.x', 'oscType.constructor.x']) {
    const { ui, controls, stateWrites, makeContainer } = makeHarness()
    const cMember = makeContainer()
    ui._createMemberControl(cMember, 'mode', { type: 'member', default: badDefault }, badDefault, 'step_0')
    assert.equal(controls.length, 0, `member default=${badDefault}: expected no control`)
    assert.equal(cMember.children.length, 0, `member default=${badDefault}: expected empty container`)
    assert.deepEqual(stateWrites, [], `member default=${badDefault}: must not write program state`)
}

console.log('PASS demo enum paths read own properties only')
