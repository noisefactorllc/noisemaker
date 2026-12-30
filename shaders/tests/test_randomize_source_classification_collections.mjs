import assert from 'node:assert/strict'
import test from 'node:test'
import { sourceCallsRandom } from '../src/lang/randomize.js'

function withPatchedProto(proto, key, value, run) {
    const prior = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, { ...prior, value })
    try {
        return run()
    } finally {
        Object.defineProperty(proto, key, prior)
    }
}

test('sourceCallsRandom recognizes scene random calls and preserves controls under late Set.prototype.has replacement', () => {
    const positiveCases = [
        'search synth\nscene(mesh("box", pos: [rand(-1, 1), 0, 0])).write(o0)\nrender(o0)',
        'mesh("box", pos: [randInt(0, 4), 0, 0])',
        'mesh("box", pos: [pick(1, 2, 3), 0, 0])',
        'if (chance(0.5)) { mesh("box") }',
        'solid(color: randColor())',
        'pick(choices(noise, type))',
        '((rand))(-1, 1)',
        'rand?.(-1, 1)'
    ]

    const controlCases = [
        // Member accesses must not be treated as bare random calls.
        'mesh("box", pos: [obj.rand(-1, 1), 0, 0])',
        'mesh("box", pos: [obj?.pick(1, 2), 0, 0])',
        // Comments mentioning random calls must be ignored.
        '// rand(-1, 1)\nmesh("box", pos: [0, 0, 0])',
        '/* randInt(0, 4) pick(1, 2) */ mesh("box", pos: [0, 0, 0])',
        // Strings and template literals mentioning random calls must be ignored.
        'mesh("rand(-1, 1)", pos: [0, 0, 0])',
        "let label = 'chance(0.5)'",
        'let label = `randColor()`',
        // Bare identifier without a call and ordinary function calls must stay false.
        'mesh("box", pos: [rand, 0, 0])',
        'mesh("box", pos: [sin(time), 0, 0])',
        null,
        undefined,
        42
    ]

    for (const src of positiveCases) {
        assert.equal(sourceCallsRandom(src), true, `baseline positive failed: ${src}`)
    }
    for (const src of controlCases) {
        assert.equal(sourceCallsRandom(src), false, `baseline control failed: ${String(src)}`)
    }

    // Late Set.prototype.has returning false must not miss scene random calls.
    withPatchedProto(Set.prototype, 'has', () => false, () => {
        for (const src of positiveCases) {
            assert.equal(sourceCallsRandom(src), true, `tampered false positive failed: ${src}`)
        }
        for (const src of controlCases) {
            assert.equal(sourceCallsRandom(src), false, `tampered false control failed: ${String(src)}`)
        }
    })

    // Late Set.prototype.has returning true must not misclassify non-random calls or controls.
    withPatchedProto(Set.prototype, 'has', () => true, () => {
        for (const src of positiveCases) {
            assert.equal(sourceCallsRandom(src), true, `tampered true positive failed: ${src}`)
        }
        for (const src of controlCases) {
            assert.equal(sourceCallsRandom(src), false, `tampered true control failed: ${String(src)}`)
        }
    })
})
