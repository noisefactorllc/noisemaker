/**
 * A text for a compiled argument value, as JSON with these changes: numbers
 * keep NaN, the infinities and -0, and object keys are sorted, so the same
 * value rebuilt in another key order gives the same text. As in JSON,
 * undefined reads as null, and undefined and function members are left out. The
 * validator records it for the values a let call compiled to, and the
 * unparser compares it to find a value a host changed in place.
 */
const MAX_TO_JSON_DEPTH = 32

function serializeArgValue(raw, key, active, toJsonDepth = 0) {
    if (raw === null) return 'null'
    if (raw && typeof raw === 'object') {
        if (active.has(raw)) return JSON.stringify(`\u0000circular:${active.get(raw)}`)
        active.set(raw, active.size)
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
            if ((ArrayBuffer.isView(v) && v.buffer?.detached) || (v instanceof ArrayBuffer && v.detached)) {
                return JSON.stringify('\u0000detached')
            }
            if (Array.isArray(v)) {
                const items = new Array(v.length)
                for (let index = 0; index < v.length; index++) {
                    if (!Object.hasOwn(v, index)) {
                        items[index] = 'null'
                        continue
                    }
                    let item
                    try {
                        item = v[index]
                    } catch {
                        items[index] = JSON.stringify('\u0000error:getter')
                        continue
                    }
                    const encoded = serializeArgValue(item, String(index), active, toJsonDepth)
                    items[index] = encoded === undefined ? 'null' : encoded
                }
                return `[${items.join(',')}]`
            }
            if (v instanceof Map) {
                let pairs
                try {
                    pairs = [...v]
                } catch {
                    return JSON.stringify('\u0000error:iterator')
                }
                const entries = []
                for (const pair of pairs) {
                    if (!Array.isArray(pair) || pair.length < 2) {
                        return JSON.stringify('\u0000error:iterator')
                    }
                    let k
                    if (!Object.hasOwn(pair, 0)) {
                        k = 'null'
                    } else {
                        let entryKey
                        let keyFailed = false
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
                    let val
                    if (!Object.hasOwn(pair, 1)) {
                        val = 'null'
                    } else {
                        let entryVal
                        let valFailed = false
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
                    entries.push(`[${k},${val}]`)
                }
                return `{${JSON.stringify('\u0000map')}:[${entries.join(',')}]}`
            }
            if (v instanceof Set) {
                let values
                try {
                    values = [...v]
                } catch {
                    return JSON.stringify('\u0000error:iterator')
                }
                const items = values.map((item, index) => {
                    const encoded = serializeArgValue(item, String(index), active, toJsonDepth)
                    return encoded === undefined ? 'null' : encoded
                })
                return `{${JSON.stringify('\u0000set')}:[${items.join(',')}]}`
            }
            let keys
            try {
                keys = Object.keys(v).sort()
            } catch {
                return JSON.stringify('\u0000error:keys')
            }
            const parts = []
            for (const k of keys) {
                let propVal
                try {
                    propVal = v[k]
                } catch {
                    parts.push(`${JSON.stringify(k)}:${JSON.stringify('\u0000error:getter')}`)
                    continue
                }
                const encoded = serializeArgValue(propVal, k, active, toJsonDepth)
                if (encoded !== undefined) parts.push(`${JSON.stringify(k)}:${encoded}`)
            }
            return `{${parts.join(',')}}`
        } finally {
            active.delete(raw)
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
