/**
 * DSL Utilities for Noisemaker
 *
 * Shared utilities for parsing and extracting information from DSL text.
 * Extracted to avoid circular dependencies between program-state.js and demo-ui.js.
 *
 * @module lib/dsl-utils
 */

import { compile, formatDslError, isDslSyntaxError } from '../../../shaders/src/lang/index.js'

function isRecord(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isAutomationBinding(value) {
    if (!isRecord(value)) return false
    const ownType = ownProp(value, 'type')
    if (ownType === 'Oscillator' || ownType === 'Midi' || ownType === 'Audio') return true
    const astType = ownProp(ownProp(value, '_ast'), 'type')
    return astType === 'Oscillator' || astType === 'Midi' || astType === 'Audio'
}

/** Chain order matches the unparser's global cursor. Keep the owner for structural edits. */
export function* chainPlans(plans) {
    if (!Array.isArray(plans)) return
    for (let index = 0; index < plans.length; index++) {
        if (!Object.hasOwn(plans, index)) continue
        const plan = plans[index]
        if (Array.isArray(ownProp(plan, 'chain'))) {
            yield { plan, plans, index }
        } else if (ownProp(plan, 'type') === 'Branch') {
            yield* chainPlans(ownProp(plan, 'then'))
            const alternatives = ownProp(plan, 'elif')
            if (Array.isArray(alternatives)) {
                for (let i = 0; i < alternatives.length; i++) {
                    if (Object.hasOwn(alternatives, i)) yield* chainPlans(ownProp(alternatives[i], 'then'))
                }
            }
            yield* chainPlans(ownProp(plan, 'else'))
        }
    }
}

/**
 * @typedef {object} EffectInfo
 * @property {string} effectKey - Full effect identifier (e.g., "synth.noise")
 * @property {string|null} namespace - Effect namespace (e.g., "synth")
 * @property {string} name - Short effect name (e.g., "noise")
 * @property {string} fullName - Full operation name
 * @property {object} args - Resolved argument values
 * @property {object} rawKwargs - Original kwargs from AST (before validation)
 * @property {number} stepIndex - Global step index in the chain
 * @property {number} temp - Temporary texture index for this step
 */

/**
 * Extract effect information from DSL text
 *
 * Parses DSL to extract the chain of effects with their arguments,
 * step indices, and other metadata needed for UI generation.
 *
 * @param {string} dsl - DSL source text
 * @returns {EffectInfo[]} Array of effect info objects, empty array on parse failure
 *
 * @example
 * const effects = extractEffectsFromDsl('noise().grade().write(o0)')
 * // Returns:
 * // [
 * //   { effectKey: 'synth.noise', name: 'noise', stepIndex: 0, ... },
 * //   { effectKey: 'filter.grade', name: 'grade', stepIndex: 1, ... },
 * //   { effectKey: 'render.write', name: 'write', stepIndex: 2, ... }
 * // ]
 */
export function extractEffectsFromDsl(dsl) {
    const effects = []
    if (!dsl || typeof dsl !== 'string') return effects

    try {
        // Compile to get resolved args with rawKwargs preserved on each step
        const result = compile(dsl)
        const plans = ownProp(result, 'plans')
        if (!Array.isArray(plans)) return effects

        let globalStepIndex = 0
        for (const { plan } of chainPlans(plans)) {
            const chain = plan.chain
            for (let s = 0; s < chain.length; s++) {
                if (!Object.hasOwn(chain, s)) continue
                const step = chain[s]
                const fullOpName = ownProp(step, 'op')
                if (typeof fullOpName !== 'string') continue
                const nsObj = ownProp(step, 'namespace')
                const namespace = ownProp(nsObj, 'namespace') || ownProp(nsObj, 'resolved') || null

                let shortName = fullOpName
                if (fullOpName.includes('.')) {
                    shortName = fullOpName.split('.').pop()
                }

                // Use rawKwargs directly from the compiled step (set by validator)
                const rawKwargsVal = ownProp(step, 'rawKwargs')
                const rawArgs = isRecord(rawKwargsVal) ? rawKwargsVal : {}
                const stepArgsVal = ownProp(step, 'args')
                const args = {}
                if (isRecord(stepArgsVal)) {
                    for (const [key, val] of Object.entries(stepArgsVal)) {
                        Object.defineProperty(args, key, {
                            value: val,
                            writable: true,
                            enumerable: true,
                            configurable: true,
                        })
                    }
                }

                // Preserve automation bindings even if validation normalized them to scalars
                for (const [paramName, rawVal] of Object.entries(rawArgs)) {
                    const isRawAutomation = isAutomationBinding(rawVal)
                    const currentVal = Object.hasOwn(args, paramName) ? args[paramName] : undefined
                    const isArgAutomation = isAutomationBinding(currentVal)
                    if (isRawAutomation && !isArgAutomation) {
                        Object.defineProperty(args, paramName, {
                            value: rawVal,
                            writable: true,
                            enumerable: true,
                            configurable: true,
                        })
                    }
                }

                effects.push({
                    effectKey: fullOpName,
                    namespace,
                    name: shortName,
                    fullName: fullOpName,
                    args,
                    rawKwargs: rawArgs,
                    stepIndex: globalStepIndex,
                    temp: ownProp(step, 'temp')
                })
                globalStepIndex++
            }
        }
    } catch (err) {
        if (isDslSyntaxError(err)) {
            console.warn('DSL Syntax Error:\n' + formatDslError(dsl, err))
        } else {
            console.warn('Failed to parse DSL for effect extraction:', err)
        }
    }

    return effects
}
