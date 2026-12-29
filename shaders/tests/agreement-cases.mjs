import { UIController, isStarterEffect } from '../../demo/shaders/lib/demo-ui.js'
import { lex, parse, unparseCall } from '../src/lang/index.js'

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function agreementProgram(effect, params = {}) {
    if (!isPlainRecord(effect)) {
        throw new TypeError('agreementProgram requires an effect object')
    }
    const namespace = ownProp(effect, 'namespace')
    if (typeof namespace !== 'string' || !namespace.trim() || namespace.includes('\0')) {
        throw new TypeError('agreementProgram requires effect.namespace to be a non-empty string without NUL bytes')
    }
    const instance = ownProp(effect, 'instance')
    const func = ownProp(instance, 'func')
    if (!isPlainRecord(instance) || typeof func !== 'string' || !func.trim() || func.includes('\0')) {
        throw new TypeError('agreementProgram requires effect.instance with a non-empty func string without NUL bytes')
    }
    if (!isPlainRecord(params)) {
        throw new TypeError('agreementProgram requires a plain params object')
    }
    const ui = Object.create(UIController.prototype)
    ui._parameterValues = {}
    function targetCalls(program) {
        const source = ui.buildDslSource(program)
        const tokens = lex(source).filter(token => token.type !== 'COMMENT')
        const targets = tokens.flatMap((token, i) => token.type === 'IDENT' && token.lexeme === func && tokens[i + 1]?.type === 'LPAREN' ? [i] : [])
        return { source, tokens, targets }
    }
    let { source, tokens, targets } = targetCalls(effect)
    if (targets.length > 1 && isStarterEffect(effect)) {
        const { plans } = parse(lex(source))
        // A scene can paint several surfaces with the same generator. Sweep the
        // generator's own starter so the agreement case still has one target.
        if (plans.some(plan => plan.chain[0]?.name === 'scene') &&
            plans.filter(plan => plan.chain[0]?.name === func).length === targets.length) {
            // Effect.starter is non-enumerable, even for a generator that also takes chain input.
            ({ source, tokens, targets } = targetCalls({ namespace, instance: { ...instance, starter: true, defaultProgram: undefined } }))
        }
    }
    if (targets.length !== 1) throw new Error(`Expected one target call for ${namespace}/${func}`)
    const start = targets[0]
    let depth = 1
    let end = start + 2
    for (; end < tokens.length && depth; end++) {
        if (tokens[end].type === 'LPAREN') depth++
        if (tokens[end].type === 'RPAREN') depth--
    }
    if (depth) throw new Error('Unclosed target call')
    const callSource = source.slice(tokens[start].position.start, tokens[end - 1].position.end)
    const call = parse(lex(`search ${namespace}\n${callSource}`)).plans[0].chain[0]
    // Keep the demo's input wiring, but let the engine supply every target
    // default. Demo-specific artistic settings are not default parameters.
    const globals = ownProp(instance, 'globals')
    const inputs = Object.fromEntries(Object.entries(call.kwargs || {}).filter(([name]) =>
        ['surface', 'volume', 'geometry'].includes(ownProp(ownProp(globals, name), 'type'))))
    const replacement = unparseCall({ name: func, args: [], kwargs: { ...inputs, ...params } })
    return source.slice(0, tokens[start].position.start) + replacement + source.slice(tokens[end - 1].position.end)
}

export function parameterCases(definition) {
    if (!isPlainRecord(definition)) {
        throw new TypeError('parameterCases requires a definition object')
    }
    const cases = [{ name: 'default', params: {} }]
    const globals = ownProp(definition, 'globals')
    for (const [name, spec] of Object.entries(isPlainRecord(globals) ? globals : {})) {
        if (!isPlainRecord(spec)) continue
        const specType = ownProp(spec, 'type')
        const specUi = ownProp(spec, 'ui')
        const add = (label, value) => cases.push({ name: `${name}:${label}`, params: { [name]: value } })
        if (['int', 'float'].includes(specType)) {
            const specChoices = ownProp(spec, 'choices')
            const choices = isPlainRecord(specChoices) ? [...new Set(Object.values(specChoices).filter(Number.isFinite))].sort((a, b) => a - b) : null
            // Match the existing scalar slider's fallback range. Internal
            // storage fields have no UI range and stay at their defaults.
            const publicControl = ownProp(specUi, 'control') !== false && !ownProp(specUi, 'hidden')
            const min = ownProp(spec, 'min') ?? (publicControl ? 0 : undefined)
            const max = ownProp(spec, 'max') ?? (publicControl ? 100 : undefined)
            if (choices?.length && choices.every(Number.isFinite)) {
                for (const index of new Set([0, Math.floor((choices.length - 1) / 2), choices.length - 1])) add(choices[index], choices[index])
            } else if (Number.isFinite(min) && Number.isFinite(max)) {
                const midpoint = (min + max) / 2
                const values = [min, specType === 'int' ? Math.floor(midpoint) : midpoint, max]
                if (/seed/i.test(name)) {
                    for (let seed = 0; seed < 16; seed++) if (seed >= min && seed <= max) values.push(seed)
                }
                for (const value of [...new Set(values)].sort((a, b) => a - b)) add(value, value)
            } else if (/seed/i.test(name)) {
                throw new Error(`Seed parameter ${name} has no finite range`)
            }
        } else if (/^vec[234]$/.test(specType) && Array.isArray(ownProp(spec, 'default'))) {
            const specDefault = ownProp(spec, 'default')
            let denseDefault = true
            for (let j = 0; j < specDefault.length; j++) {
                if (!Object.hasOwn(specDefault, j)) {
                    denseDefault = false
                    break
                }
            }
            if (!denseDefault) continue
            const specMin = ownProp(spec, 'min')
            const specMax = ownProp(spec, 'max')
            for (let i = 0; i < specDefault.length; i++) {
                const publicVector = specType === 'vec3' && ownProp(specUi, 'control') !== false && !ownProp(specUi, 'hidden')
                const min = (Array.isArray(specMin) ? (Object.hasOwn(specMin, i) ? specMin[i] : undefined) : specMin) ?? (publicVector ? -1 : undefined)
                const max = (Array.isArray(specMax) ? (Object.hasOwn(specMax, i) ? specMax[i] : undefined) : specMax) ?? (publicVector ? 1 : undefined)
                if (!Number.isFinite(min) || !Number.isFinite(max)) continue
                for (const value of new Set([min, (min + max) / 2, max])) {
                    const vector = [...specDefault]
                    vector[i] = value
                    add(`${i}:${value}`, vector)
                }
            }
        }
    }
    return cases
}

export function effectCases(effect) {
    if (!isPlainRecord(effect)) {
        throw new TypeError('effectCases requires an effect object')
    }
    const namespace = ownProp(effect, 'namespace')
    if (typeof namespace !== 'string' || !namespace.trim() || namespace.includes('\0')) {
        throw new TypeError('effectCases requires effect.namespace to be a non-empty string without NUL bytes')
    }
    const instance = ownProp(effect, 'instance')
    const func = ownProp(instance, 'func')
    if (!isPlainRecord(instance) || typeof func !== 'string' || !func.trim() || func.includes('\0')) {
        throw new TypeError('effectCases requires effect.instance with a non-empty func string without NUL bytes')
    }
    const cases = parameterCases(instance).map(c => ({ ...c, dsl: agreementProgram(effect, c.params) }))
    // Empty default polygons cannot exercise routed input. Keep the default
    // sweep and also run the effect's authored populated fixture.
    if (namespace === 'synth' && func === 'remap') {
        cases.push({ name: 'active-input', params: {}, dsl: ownProp(instance, 'defaultProgram') })
    }
    return cases
}

function isFrameDataBuffer(data) {
    return Array.isArray(data) || (ArrayBuffer.isView(data) && !(data instanceof DataView) && !(data instanceof BigInt64Array) && !(data instanceof BigUint64Array))
}

function isDetachedFrameBuffer(data) {
    return ArrayBuffer.isView(data) && Boolean(data.buffer?.detached)
}

export function compareFrames(a, b) {
    if (!a || typeof a !== 'object' || Array.isArray(a) || !b || typeof b !== 'object' || Array.isArray(b)) {
        throw new TypeError('compareFrames requires two frame objects with width, height, and data')
    }
    const dataA = ownProp(a, 'data')
    const dataB = ownProp(b, 'data')
    if (!isFrameDataBuffer(dataA) || !isFrameDataBuffer(dataB)) {
        throw new TypeError('Frame data must be a typed array or array')
    }
    if (isDetachedFrameBuffer(dataA) || isDetachedFrameBuffer(dataB)) {
        throw new TypeError('Frame data buffer is detached')
    }
    const widthA = ownProp(a, 'width')
    const heightA = ownProp(a, 'height')
    const widthB = ownProp(b, 'width')
    const heightB = ownProp(b, 'height')
    if (
        !Number.isSafeInteger(widthA) || !Number.isSafeInteger(heightA)
        || !Number.isSafeInteger(widthB) || !Number.isSafeInteger(heightB)
        || widthA !== widthB || heightA !== heightB || !(widthA > 0 && heightA > 0)
    ) {
        throw new Error('Frame dimensions differ or are empty')
    }
    const pixelCount = widthA * heightA
    const expectedLength = pixelCount * 4
    if (!Number.isSafeInteger(expectedLength)) {
        throw new RangeError('Frame dimensions overflow safe RGBA byte length')
    }
    if (dataA.length !== expectedLength || dataB.length !== expectedLength) throw new Error('Invalid frame data length')
    const isArrA = Array.isArray(dataA)
    const isArrB = Array.isArray(dataB)
    let differingPixels = 0
    let maxDifference = 0
    for (let i = 0; i < dataA.length; i += 4) {
        let difference = 0
        for (let c = 0; c < 4; c++) {
            const idx = i + c
            if ((isArrA && !Object.hasOwn(dataA, idx)) || (isArrB && !Object.hasOwn(dataB, idx))) {
                throw new RangeError(`Sparse frame channel slot at index ${idx}`)
            }
            const av = dataA[idx]
            const bv = dataB[idx]
            if (typeof av !== 'number' || typeof bv !== 'number' || !Number.isFinite(av) || !Number.isFinite(bv)) {
                throw new RangeError(`Non-finite frame channel value at index ${idx}`)
            }
            difference = Math.max(difference, Math.abs(av - bv))
        }
        if (difference > 2) differingPixels++
        maxDifference = Math.max(maxDifference, difference)
    }
    return { differingPixels, pixelCount, fractionAbove2: differingPixels / pixelCount, maxDifference, pass: differingPixels === 0 }
}
