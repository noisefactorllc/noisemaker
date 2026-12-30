import { stdEnums } from './std_enums.js'
import enums from './enums.js'
import { descriptorEnumFields, isBareName } from './descriptorEnums.js'
import { ops } from './ops.js'
import { getParamAliases } from './paramAliases.js'

export function normalizeMemberPath(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? [String(value)] : null
    }
    if (!value) { return null }
    if (Array.isArray(value)) {
        const parts = []
        const length = value.length
        for (let i = 0; i < length; i++) {
            if (!Object.hasOwn(value, i)) continue
            const seg = value[i]
            if (typeof seg !== 'string') continue
            const trimmed = seg.trim()
            if (trimmed) parts.push(trimmed)
        }
        return parts.length ? parts : null
    }
    if (typeof value === 'string') {
        const parts = value
            .split('.')
            .map(seg => seg.trim())
            .filter(Boolean)
        return parts.length ? parts : null
    }
    return null
}

export function pathStartsWith(path, prefix) {
    const length = Array.isArray(prefix) ? prefix.length : 0
    if (!length) { return true }
    if (!Array.isArray(path) || path.length < length) { return false }
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(path, i) || !Object.hasOwn(prefix, i)) { return false }
        if (path[i] !== prefix[i]) { return false }
    }
    return true
}

function ownElements(arr, length) {
    const out = []
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(arr, i)) out.push(arr[i])
    }
    return out
}

export function applyEnumPrefix(path, prefix) {
    const pathLength = Array.isArray(path) ? path.length : 0
    if (!pathLength) { return path }
    const densePath = ownElements(path, pathLength)
    if (!densePath.length) { return densePath }
    if (!Array.isArray(prefix)) { return densePath }
    const densePrefix = ownElements(prefix, prefix.length)
    if (!densePrefix.length) { return densePath }
    if (pathStartsWith(densePath, densePrefix)) { return densePath }
    for (let i = 1; i < densePrefix.length; i++) {
        const suffix = densePrefix.slice(i)
        if (pathStartsWith(densePath, suffix)) {
            return densePrefix.slice(0, i).concat(densePath)
        }
    }
    return densePrefix.concat(densePath)
}

export function stripEnumPrefix(path, prefix) {
    const normalizedPath = normalizeMemberPath(path)
    const normalizedPrefix = normalizeMemberPath(prefix)
    if (!normalizedPath || !normalizedPath.length) { return normalizedPath }
    if (!normalizedPrefix || !normalizedPrefix.length) { return normalizedPath }
    if (pathStartsWith(normalizedPath, normalizedPrefix)) {
        return normalizedPath.slice(normalizedPrefix.length)
    }
    for (let i = 1; i < normalizedPrefix.length; i++) {
        const suffix = normalizedPrefix.slice(i)
        if (pathStartsWith(normalizedPath, suffix)) {
            return normalizedPath.slice(suffix.length)
        }
    }
    return normalizedPath
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

// A parameter's own table is independent of same-named program bindings.
export function parameterChoices(spec, registry = enums) {
    if (!isPlainRecord(spec)) return undefined
    const choices = ownProp(spec, 'choices')
    const path = normalizeMemberPath(ownProp(spec, 'enum') || ownProp(spec, 'enumPath'))
    return choicesAtPath(choices, path, registry)
}

function choicesAtPath(choices, path, registry) {
    if (!path) return choices
    let table = isPlainRecord(registry) && Object.hasOwn(registry, path[0]) ? registry
        : Object.hasOwn(enums, path[0]) ? enums : stdEnums
    for (const segment of path) {
        if (!isPlainRecord(table) || typeof ownProp(table, 'type') === 'string' || !Object.hasOwn(table, segment)) {
            return choices
        }
        table = table[segment]
    }
    if (!isPlainRecord(table) || typeof ownProp(table, 'type') === 'string') return choices
    return table
}

export function choiceValue(table, name) {
    if (!isPlainRecord(table) || typeof name !== 'string' || !Object.hasOwn(table, name) || name.endsWith(':')) return undefined
    const entry = table[name]
    if (typeof entry === 'number' && !Number.isFinite(entry)) return undefined
    const entryType = ownProp(entry, 'type')
    if (entryType === 'Number') {
        const val = ownProp(entry, 'value')
        return typeof val === 'number' && Number.isFinite(val) ? val : undefined
    }
    if (entryType === 'Boolean') {
        const val = ownProp(entry, 'value')
        return typeof val === 'boolean' ? val : undefined
    }
    return entry ?? undefined
}

// Only shorten a member in the slot that gives it meaning. Older programs
// may use another standard enum (e.g. oscType.linear for oscKind.tri).
export function bareMemberName(node, spec) {
    if (ownProp(node, 'type') !== 'Member') return undefined
    const rawPath = ownProp(node, 'path')
    if (!Array.isArray(rawPath)) return undefined
    const length = rawPath.length
    const path = ownElements(rawPath, length)
    if (path.length !== length || length < 2) return undefined
    const name = path[length - 1]
    if (!isBareName(name)) return undefined
    const choices = ownProp(spec, 'choices')
    const prefix = normalizeMemberPath(ownProp(spec, 'enum') || ownProp(spec, 'enumPath'))
    const table = choicesAtPath(choices, prefix, enums)
    if (!isPlainRecord(table)) return undefined
    if (prefix && path.length === prefix.length + 1 && pathStartsWith(path, prefix) &&
        choiceValue(table, name) !== undefined) return name
    if (path.length !== 2 || typeof path[0] !== 'string' || !Object.hasOwn(stdEnums, path[0])) return undefined
    const value = choiceValue(stdEnums[path[0]], name)
    if (value === undefined) return undefined
    if (choiceValue(table, name) === value) return name
    return Object.keys(table).find(key => choiceValue(table, key) === value && isBareName(key))
}

// Identify typed slots before let substitution and when writing source.
// A pick has the type of its destination. Its seed and choices() arguments
// are independent expressions.
export function enumArguments(call, searchOrder, fallback) {
    const slots = new Map()
    if (!isPlainRecord(call)) return slots
    function add(value, spec) {
        if (!isPlainRecord(value) || !isPlainRecord(spec) || !(ownProp(spec, 'choices') || ownProp(spec, 'enumPath') || ownProp(spec, 'enum'))) return
        const valueType = ownProp(value, 'type')
        if (valueType === 'Random' && ownProp(value, 'fn') === 'pick') {
            if (slots.has(value)) return
            slots.set(value, spec)
            const pickArgs = ownProp(value, 'args')
            if (Array.isArray(pickArgs)) {
                const length = pickArgs.length
                for (let i = 0; i < length; i++) {
                    if (Object.hasOwn(pickArgs, i)) add(pickArgs[i], spec)
                }
            }
        } else if (valueType === 'Member' || valueType === 'Ident') {
            slots.set(value, spec)
        }
    }
    const callType = ownProp(call, 'type')
    const callName = ownProp(call, 'name')
    if (typeof callType === 'string' && Object.hasOwn(descriptorEnumFields, callType)) {
        for (const [key, name] of Object.entries(descriptorEnumFields[callType])) add(ownProp(call, key), { enum: name })
    } else if (callType === 'Call' && typeof callName === 'string') {
        const callNamespace = ownProp(call, 'namespace')
        const nsOrder = ownProp(callNamespace, 'searchOrder')
        const order = Array.isArray(nsOrder)
            ? nsOrder
            : (Array.isArray(searchOrder) ? searchOrder : [])
        const orderLength = order.length
        for (let i = 0; i < orderLength; i++) {
            if (!Object.hasOwn(order, i)) continue
            const ns = order[i]
            if (typeof ns !== 'string' || !ns) continue
            const op = `${ns}.${callName}`
            const opEntry = Object.hasOwn(ops, op) ? ops[op] : undefined
            const opArgs = ownProp(opEntry, 'args')
            const fbArgs = isPlainRecord(fallback) && Object.hasOwn(fallback, op) ? fallback[op] : undefined
            const args = Array.isArray(opArgs) ? opArgs : (Array.isArray(fbArgs) ? fbArgs : null)
            if (!args) continue
            const specCount = args.length
            const aliases = getParamAliases(op)
            const filled = new Set()
            const callKwargs = ownProp(call, 'kwargs')
            if (isPlainRecord(callKwargs)) {
                for (const [key, value] of Object.entries(callKwargs)) {
                    const name = Object.hasOwn(aliases, key) ? aliases[key] : key
                    filled.add(name)
                    let matchedSpec
                    for (let j = 0; j < specCount; j++) {
                        if (!Object.hasOwn(args, j)) continue
                        const candidate = args[j]
                        if (ownProp(candidate, 'name') === name) {
                            matchedSpec = candidate
                            break
                        }
                    }
                    add(value, matchedSpec)
                }
            }
            const callArgs = ownProp(call, 'args')
            const positionalsByIndex = Boolean(ownProp(call, 'positionalsByIndex'))
            if (Array.isArray(callArgs)) {
                const argCount = callArgs.length
                let index = 0
                for (let j = 0; j < specCount && index < argCount; j++) {
                    if (!Object.hasOwn(args, j)) continue
                    const spec = args[j]
                    if (!isPlainRecord(spec)) continue
                    if (filled.has(ownProp(spec, 'name')) && !positionalsByIndex) continue
                    const argVal = Object.hasOwn(callArgs, index) ? callArgs[index] : undefined
                    index++
                    add(argVal, spec)
                }
            }
            break
        }
    }
    return slots
}

export default {
    normalizeMemberPath,
    pathStartsWith,
    applyEnumPrefix,
    stripEnumPrefix,
}
