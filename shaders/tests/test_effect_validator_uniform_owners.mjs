import assert from 'node:assert/strict'
import test from 'node:test'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'

function checkUniform(uniform) {
    const one = { type: 'float', default: 1, uniform: 'uX' }
    const globals = { one, two: { ...one, uniform } }
    const pass = { name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }
    return validateEffectDefinition({ name: 'tint', func: 'tint', passes: [pass], globals })
}

for (const method of ['get', 'set']) {
    test(`uniform conflicts retain the first owner after Map.${method} changes`, () => {
        const original = Map.prototype[method]
        let distinct
        let conflict
        try {
            Map.prototype[method] = () => undefined
            distinct = checkUniform('uY')
            conflict = checkUniform('uX')
        } finally {
            Map.prototype[method] = original
        }
        assert.deepEqual(distinct, [])
        assert.deepEqual(conflict, ["Global 'two': uniform 'uX' conflicts with global 'one'"])
    })
}
