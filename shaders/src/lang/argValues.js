/**
 * A text for a compiled argument value, as JSON with these changes: numbers
 * keep NaN, the infinities and -0, and object keys are sorted, so the same
 * value rebuilt in another key order gives the same text. As in JSON,
 * undefined reads as null, and undefined and function members are left out. The
 * validator records it for the values a let call compiled to, and the
 * unparser compares it to find a value a host changed in place.
 */
const MAX_TO_JSON_DEPTH = 32
const ARRAY_SORT = Array.prototype.sort
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const DATAVIEW_BUFFER = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')?.get
const DATAVIEW_BYTE_LENGTH = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')?.get
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get
const MAP_DELETE = Map.prototype.delete
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get

function isBufferDetached(buffer) {
    if (!buffer || typeof buffer !== 'object') return false
    if (ARRAY_BUFFER_DETACHED) {
        try {
            return Boolean(ARRAY_BUFFER_DETACHED.call(buffer))
        } catch {
            return false
        }
    }
    return Boolean(buffer.detached)
}

function isViewDetachedOrOob(value) {
    if (TYPED_ARRAY_TAG && TYPED_ARRAY_AT) {
        let isTyped = false
        try {
            isTyped = typeof TYPED_ARRAY_TAG.call(value) === 'string'
        } catch {
            isTyped = false
        }
        if (isTyped) {
            try {
                TYPED_ARRAY_AT.call(value, 0)
                return isBufferDetached(TYPED_ARRAY_BUFFER.call(value))
            } catch {
                return true
            }
        }
    }
    try {
        DATAVIEW_BYTE_LENGTH.call(value)
        return isBufferDetached(DATAVIEW_BUFFER.call(value))
    } catch {
        return true
    }
}

function argumentKind(value) {
    if (ArrayBuffer.isView(value)) return isViewDetachedOrOob(value) ? 'detached' : undefined
    if (MAP_SIZE) {
        try {
            MAP_SIZE.call(value)
            return 'map'
        } catch { /* not a Map */ }
    }
    if (SET_SIZE) {
        try {
            SET_SIZE.call(value)
            return 'set'
        } catch { /* not a Set */ }
    }
    if (ARRAY_BUFFER_DETACHED) {
        try {
            return ARRAY_BUFFER_DETACHED.call(value) ? 'detached' : undefined
        } catch { /* not an ArrayBuffer */ }
    }
    return undefined
}

function safeArrayLength(value) {
    const length = value.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : -1
}

function appendOwnArrayItem(list, item) {
    Object.defineProperty(list, list.length, {
        __proto__: null,
        value: item, writable: true, enumerable: true, configurable: true
    })
}

function joinEncoded(items) {
    let text = ''
    for (let i = 0; i < items.length; i++) {
        if (i) text += ','
        text += items[i]
    }
    return text
}

// Snapshot the collection before serializing entries that can mutate it.
function snapshotCollection(collection) {
    const items = []
    for (const item of collection) appendOwnArrayItem(items, item)
    return items
}

function serializeArgValue(raw, key, active, toJsonDepth = 0) {
    if (raw === null) return 'null'
    if (raw && typeof raw === 'object') {
        if (MAP_HAS.call(active, raw)) return JSON.stringify(`\u0000circular:${MAP_GET.call(active, raw)}`)
        MAP_SET.call(active, raw, MAP_SIZE.call(active))
        try {
            let v = raw
            let toJsonFn
            try {
                toJsonFn = raw.toJSON
            } catch {
                return JSON.stringify('\u0000error:toJSON')
            }
            if (typeof toJsonFn === 'function') {
                if (toJsonDepth >= MAX_TO_JSON_DEPTH) {
                    return JSON.stringify('\u0000circular:toJSON')
                }
                try {
                    v = toJsonFn.call(raw, key)
                } catch {
                    return JSON.stringify('\u0000error:toJSON')
                }
                if (v !== raw) return serializeArgValue(v, key, active, toJsonDepth + 1)
            }
            if (Array.isArray(v)) {
                let length
                try {
                    length = safeArrayLength(v)
                } catch {
                    return JSON.stringify('\u0000error:length')
                }
                if (length < 0) {
                    return JSON.stringify('\u0000error:length')
                }
                const items = []
                for (let index = 0; index < length; index++) {
                    let hasOwn
                    try {
                        hasOwn = Object.hasOwn(v, index)
                    } catch {
                        appendOwnArrayItem(items, JSON.stringify('\u0000error:getter'))
                        continue
                    }
                    if (!hasOwn) {
                        appendOwnArrayItem(items, 'null')
                        continue
                    }
                    let item
                    try {
                        item = v[index]
                    } catch {
                        appendOwnArrayItem(items, JSON.stringify('\u0000error:getter'))
                        continue
                    }
                    const encoded = serializeArgValue(item, String(index), active, toJsonDepth)
                    appendOwnArrayItem(items, encoded === undefined ? 'null' : encoded)
                }
                return `[${joinEncoded(items)}]`
            }
            const kind = argumentKind(v)
            if (kind === 'detached') return JSON.stringify('\u0000detached')
            if (kind === 'map') {
                let pairs
                try {
                    pairs = snapshotCollection(v)
                } catch {
                    return JSON.stringify('\u0000error:iterator')
                }
                const entries = []
                for (let i = 0; i < pairs.length; i++) {
                    const pair = pairs[i]
                    let pairLen
                    try {
                        if (!Array.isArray(pair)) {
                            return JSON.stringify('\u0000error:iterator')
                        }
                        pairLen = safeArrayLength(pair)
                    } catch {
                        return JSON.stringify('\u0000error:iterator')
                    }
                    if (pairLen < 2) {
                        return JSON.stringify('\u0000error:iterator')
                    }
                    let k
                    let hasKey = false
                    let keyFailed = false
                    try {
                        hasKey = Object.hasOwn(pair, 0)
                    } catch {
                        keyFailed = true
                        k = JSON.stringify('\u0000error:getter')
                    }
                    if (!keyFailed) {
                        if (!hasKey) {
                            k = 'null'
                        } else {
                            let entryKey
                            try {
                                entryKey = pair[0]
                            } catch {
                                keyFailed = true
                                k = JSON.stringify('\u0000error:getter')
                            }
                            if (!keyFailed) {
                                const encodedKey = serializeArgValue(entryKey, '0', active, toJsonDepth)
                                k = encodedKey === undefined ? 'null' : encodedKey
                            }
                        }
                    }
                    let val
                    let hasVal = false
                    let valFailed = false
                    try {
                        hasVal = Object.hasOwn(pair, 1)
                    } catch {
                        valFailed = true
                        val = JSON.stringify('\u0000error:getter')
                    }
                    if (!valFailed) {
                        if (!hasVal) {
                            val = 'null'
                        } else {
                            let entryVal
                            try {
                                entryVal = pair[1]
                            } catch {
                                valFailed = true
                                val = JSON.stringify('\u0000error:getter')
                            }
                            if (!valFailed) {
                                const encodedVal = serializeArgValue(entryVal, '1', active, toJsonDepth)
                                val = encodedVal === undefined ? 'null' : encodedVal
                            }
                        }
                    }
                    appendOwnArrayItem(entries, `[${k},${val}]`)
                }
                return `{${JSON.stringify('\u0000map')}:[${joinEncoded(entries)}]}`
            }
            if (kind === 'set') {
                let values
                try {
                    values = snapshotCollection(v)
                } catch {
                    return JSON.stringify('\u0000error:iterator')
                }
                const items = []
                for (let i = 0; i < values.length; i++) {
                    const item = values[i]
                    const encoded = serializeArgValue(item, String(items.length), active, toJsonDepth)
                    appendOwnArrayItem(items, encoded === undefined ? 'null' : encoded)
                }
                return `{${JSON.stringify('\u0000set')}:[${joinEncoded(items)}]}`
            }
            let keys
            try {
                keys = ARRAY_SORT.call(Object.keys(v))
            } catch {
                return JSON.stringify('\u0000error:keys')
            }
            const parts = []
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i]
                let propVal
                try {
                    if (!Object.prototype.propertyIsEnumerable.call(v, k)) continue
                    propVal = v[k]
                } catch {
                    appendOwnArrayItem(parts, `${JSON.stringify(k)}:${JSON.stringify('\u0000error:getter')}`)
                    continue
                }
                const encoded = serializeArgValue(propVal, k, active, toJsonDepth)
                if (encoded !== undefined) appendOwnArrayItem(parts, `${JSON.stringify(k)}:${encoded}`)
            }
            return `{${joinEncoded(parts)}}`
        } finally {
            MAP_DELETE.call(active, raw)
        }
    }
    switch (typeof raw) {
        case 'undefined':
        case 'function':
        case 'symbol':
            return undefined
        case 'boolean':
        case 'string':
            return JSON.stringify(raw)
        case 'bigint':
            return JSON.stringify(`\u0000bigint:${raw.toString()}`)
        case 'number':
            if (Number.isNaN(raw)) return JSON.stringify('\u0000NaN')
            if (raw === Infinity) return JSON.stringify('\u0000Infinity')
            if (raw === -Infinity) return JSON.stringify('\u0000-Infinity')
            if (Object.is(raw, -0)) return JSON.stringify('\u0000-0')
            return JSON.stringify(raw)
        default:
            return undefined
    }
}

export function argValueKey(value) {
    return serializeArgValue(value === undefined ? null : value, '', new Map())
}

export function isReturnMathCall(call, count, mathArity) {
    return !call.kwargs && typeof call.name === 'string' && Object.hasOwn(mathArity, call.name) && mathArity[call.name] === count
}

export function isInlineAutomationMath(type, field, call, count, parameters, mathArity) {
    const inline = type === 'Oscillator'
        ? field === 'min' || field === 'max' || field === 'speed' || field === 'offset' || field === 'seed'
        : type === 'Audio'
            ? field === 'min' || field === 'max' || field === 'channel'
            : type === 'Midi' && (field === 'min' || field === 'max' || field === 'channel'
                || field === 'sensitivity' || field === 'cc' || field === 'nrpn' || field === 'members')
    return inline && isReturnAutomationMath(type, field, call, count, parameters, mathArity)
}

export function isReturnAutomationMath(type, field, call, count, parameters, mathArity) {
    const allowed = (type === 'Oscillator' && (field === 'min' || field === 'max' || field === 'speed' || field === 'offset' || field === 'seed'))
        || (type === 'Audio' && (field === 'min' || field === 'max' || field === 'channel'))
        || (type === 'Midi' && (field === 'min' || field === 'max' || field === 'channel'
            || field === 'sensitivity' || field === 'cc' || field === 'nrpn' || field === 'members'))
    return allowed && call?.type === 'Call' && (type === 'Oscillator'
        || (type === 'Audio' && (field === 'min' || field === 'max'))
        || (type === 'Midi' && (field === 'min' || field === 'max' || field === 'cc' || field === 'nrpn' || field === 'members'))
        ? isNumericReturnSignal(call, count, parameters, mathArity)
        : isReturnMathCall(call, count, mathArity))
}

export function isNestedReturnSignal(outer, outerCount, inner, innerCount, parameters, mathArity) {
    return isReturnMathCall(inner, innerCount, mathArity)
        || (inner.name === 'snoise'
            && (isReturnMathCall(outer, outerCount, mathArity) || isReturnVectorCall(outer, outerCount) || isReturnColorCall(outer, outerCount))
            && isNumericReturnSignal(inner, innerCount, parameters, mathArity))
}

export function isNumericReturnSignal(call, count, parameters, mathArity) {
    if (call.kwargs) return false
    if (call.name === 'snoise') return count > 0 && count <= parameters.snoise.length
    return isReturnMathCall(call, count, mathArity)
}

export function isReturnVectorCall(call, count) {
    return !call.kwargs && count >= 2 && count <= 4 && call.name === `vec${count}`
}

export function isInlineReturnPropertyCall(call, count, parameters, mathArity) {
    return isReturnVectorCall(call, count) || isReturnColorCall(call, count) || isNumericReturnSignal(call, count, parameters, mathArity)
        || (!call.kwargs && call.name === 'colorMix' && count === 3)
}

export function isReturnColorCall(call, count) {
    return !call.kwargs && ((count === 3 && (call.name === 'rgb' || call.name === 'hsl'))
        || (count === 4 && call.name === 'rgba'))
}

export function isReturnMapInput(call, count, fields) {
    return call?.type === 'Call' && call.name === 'map' && count > 0 && count <= fields.length
        && (!call.kwargs || hasReturnKeywordTail(call, count, fields))
}

export function isMixedReturnHslCall(call, count, fields) {
    return call?.type === 'Call' && call.name === 'hsl' && hasReturnKeywordTail(call, count, fields)
}

function hasReturnKeywordTail(call, count, fields) {
    if (!call.kwargs || typeof call.kwargs !== 'object' || Array.isArray(call.kwargs) || ArrayBuffer.isView(call.kwargs)) {
        return false
    }
    if (count < 1 || count >= fields.length) return false
    const keys = Object.keys(call.kwargs)
    if (!keys.length) return false
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        let index = -1
        for (let j = 0; j < fields.length; j++) {
            if (fields[j] === key) {
                index = j
                break
            }
        }
        if (index < count) return false
    }
    return true
}
