/**
 * Test to verify two-input mixer effects take the chain input as inputTex and
 * bind their role-named secondary surface input to the shader's tex sampler
 * while retaining the deprecated `tex` alias.
 *
 * The nd mixers this test first covered were renamed into classicNoisedeck or
 * removed (73ec67c5, a4eeaa88, 9a0fe987), and coalesce and composite later
 * moved into mixer/. It covers every current two-input mixer in mixer/.
 */

import { existsSync, readdirSync } from 'node:fs'

const effectsRoot = new URL('../effects/', import.meta.url)
const candidates = readdirSync(new URL('mixer/', effectsRoot)).map((name) => `mixer/${name}`)

const mixerEffects = []
for (const id of candidates) {
    const definitionUrl = new URL(`${id}/definition.js`, effectsRoot)
    if (!existsSync(definitionUrl)) continue
    const definition = (await import(definitionUrl.href)).default
    const effect = typeof definition === 'function' ? new definition() : definition
    const firstPass = effect.passes?.[0]
    if (firstPass?.inputs?.inputTex === 'inputTex' && firstPass?.inputs?.tex) {
        mixerEffects.push({ name: id, effect, secondaryParam: firstPass.inputs.tex })
    }
}

function test(name, fn) {
    try {
        console.log(`Running test: ${name}`)
        fn()
        console.log(`✓ PASS: ${name}`)
        return true
    } catch (e) {
        console.error(`✗ FAIL: ${name}`)
        console.error(e)
        return false
    }
}

let passed = 0
let failed = 0


// Test each mixer effect
if (mixerEffects.length < 15) {
    console.error(`✗ FAIL: expected at least 15 two-input mixers, found ${mixerEffects.length}`)
    failed++
}

for (const { name, effect, secondaryParam } of mixerEffects) {
    if (test(`${name} - uses inputTex and role-named ${secondaryParam} (with tex alias)`, () => {
        const firstPass = effect.passes[0]

        if (!firstPass.inputs) {
            throw new Error(`${name} doesn't have inputs`)
        }

        if (firstPass.inputs.inputTex !== 'inputTex') {
            throw new Error(`${name} inputTex maps to ${firstPass.inputs.inputTex}, expected "inputTex"`)
        }

        if (secondaryParam === 'tex') {
            throw new Error(`${name} still uses role-less parameter name "tex"`)
        }

        const spec = effect.globals?.[secondaryParam]
        if (spec?.type !== 'surface') {
            throw new Error(`${name} secondary input ${secondaryParam} is not a surface global`)
        }
        if (spec.ui?.category !== 'input' || spec.ui?.control !== 'surface' || !spec.unset) {
            throw new Error(`${name}.${secondaryParam} is missing input category, surface control, or unset declaration`)
        }
        if (effect.paramAliases?.tex !== secondaryParam) {
            throw new Error(`${name} paramAliases.tex is ${JSON.stringify(effect.paramAliases?.tex)}, expected ${JSON.stringify(secondaryParam)}`)
        }
    })) {
        passed++
    } else {
        failed++
    }
}



console.log(`\n============================================================`)
console.log(`Results: ${passed} passed, ${failed} failed (out of ${passed + failed} tests)`)
console.log(`============================================================`)

process.exit(failed > 0 ? 1 : 0)
