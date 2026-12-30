import { stdEnums } from './std_enums.js'
import enums from './enums.js'
import { descriptorEnumFields, isBareName } from './descriptorEnums.js'
import { ops } from './ops.js'
import { getParamAliases } from './paramAliases.js'

const MAP_HAS = Map.prototype.has
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add

function* ownArrayItems(array) {
    const count = arrayLength(array)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(array, i)) yield array[i]
    }
}

function appendOwnArrayItem(list, item) {
    Object.defineProperty(list, list.length, {
        __proto__: null,
        value: item, writable: true, enumerable: true, configurable: true
    })
}

function arrayLength(items) {
    const length = items.length
    return Number.isInteger(length) && length >= 0 && length <= 0xFFFFFFFF ? length : -1
}

export function normalizeMemberPath(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? [String(value)] : null
    }
    if (!value) { return null }
    if (Array.isArray(value)) {
        const parts = []
        const length = arrayLength(value)
        for (let i = 0; i < length; i++) {
            if (!Object.hasOwn(value, i)) continue
            const seg = value[i]
            if (typeof seg !== 'string') continue
            const trimmed = seg.trim()
            if (trimmed) appendOwnArrayItem(parts, trimmed)
        }
        return parts.length ? parts : null
    }
    if (typeof value === 'string') {
        return normalizeMemberPath(value.split('.'))
    }
    return null
}

export function pathStartsWith(path, prefix) {
    const length = Array.isArray(prefix) ? arrayLength(prefix) : 0
    if (!length) return true
    if (length < 0 || !Array.isArray(path) || (path !== prefix && arrayLength(path) < length)) return false
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(path, i) || (path !== prefix && !Object.hasOwn(prefix, i))) return false
        const segment = path[i]
        // Reading the segment can delete the corresponding prefix slot.
        if (path === prefix) {
            if (Number.isNaN(segment)) return false
        } else if (!Object.hasOwn(prefix, i) || segment !== prefix[i]) return false
    }
    return true
}

function ownElements(arr, length, start = 0) {
    const out = []
    for (let i = start; i < length; i++) {
        if (Object.hasOwn(arr, i)) appendOwnArrayItem(out, arr[i])
    }
    return out
}

function prependSegments(prefix, count, path) {
    const out = ownElements(prefix, count)
    for (const segment of ownArrayItems(path)) appendOwnArrayItem(out, segment)
    return out
}

export function applyEnumPrefix(path, prefix) {
    const pathLength = Array.isArray(path) ? arrayLength(path) : 0
    if (!pathLength) { return path }
    const densePath = ownElements(path, pathLength)
    if (!densePath.length) { return densePath }
    if (!Array.isArray(prefix)) { return densePath }
    const densePrefix = prefix === path ? densePath : ownElements(prefix, arrayLength(prefix))
    if (!densePrefix.length) { return densePath }
    if (pathStartsWith(densePath, densePrefix)) { return densePath }
    for (let i = 1; i < densePrefix.length; i++) {
        const suffix = ownElements(densePrefix, densePrefix.length, i)
        if (pathStartsWith(densePath, suffix)) {
            return prependSegments(densePrefix, i, densePath)
        }
    }
    return prependSegments(densePrefix, densePrefix.length, densePath)
}

export function stripEnumPrefix(path, prefix) {
    const normalizedPath = normalizeMemberPath(path)
    const normalizedPrefix = path === prefix ? normalizedPath : normalizeMemberPath(prefix)
    if (!normalizedPath || !normalizedPath.length) { return normalizedPath }
    if (!normalizedPrefix || !normalizedPrefix.length) { return normalizedPath }
    if (pathStartsWith(normalizedPath, normalizedPrefix)) {
        return ownElements(normalizedPath, normalizedPath.length, normalizedPrefix.length)
    }
    for (let i = 1; i < normalizedPrefix.length; i++) {
        const suffix = ownElements(normalizedPrefix, normalizedPrefix.length, i)
        if (pathStartsWith(normalizedPath, suffix)) {
            return ownElements(normalizedPath, normalizedPath.length, suffix.length)
        }
    }
    return normalizedPath
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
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
    for (const segment of ownArrayItems(path)) {
        const type = ownProp(table, 'type')
        if (!isPlainRecord(table) || typeof type === 'string' || !Object.hasOwn(table, segment)) {
            return choices
        }
        table = segment === 'type' ? type : table[segment]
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
    const length = arrayLength(rawPath)
    const path = ownElements(rawPath, length)
    if (path.length !== length || length < 2) return undefined
    const name = path[length - 1]
    if (!isBareName(name)) return undefined
    const choices = ownProp(spec, 'choices')
    const prefix = normalizeMemberPath(ownProp(spec, 'enum') || ownProp(spec, 'enumPath'))
    const table = choicesAtPath(choices, prefix, enums)
    if (!isPlainRecord(table)) return undefined
    const matches = prefix && path.length === prefix.length + 1 && pathStartsWith(path, prefix)
    const direct = matches ? choiceValue(table, name) : undefined
    if (direct !== undefined) return name
    if (path.length !== 2 || typeof path[0] !== 'string' || !Object.hasOwn(stdEnums, path[0])) return undefined
    const standard = stdEnums[path[0]]
    const value = matches && table === standard ? direct : choiceValue(standard, name)
    if (value === undefined) return undefined
    if (table === standard || (!matches && choiceValue(table, name) === value)) return name
    for (const key of ownArrayItems(Object.keys(table))) {
        if (key !== name && choiceValue(table, key) === value && isBareName(key)) return key
    }
    return undefined
}

// Identify typed slots before let substitution and when writing source.
// A pick has the type of its destination. Its seed and choices() arguments
// are independent expressions.
export function enumArguments(call, searchOrder, fallback) {
    const slots = new Map()
    if (!isPlainRecord(call)) return slots
    const typed = new WeakMap()
    const kinds = new WeakMap()
    function add(value, spec) {
        if (!isPlainRecord(value) || !isPlainRecord(spec)) return
        if (!typed.has(spec)) typed.set(spec, Boolean(ownProp(spec, 'choices') || ownProp(spec, 'enumPath') || ownProp(spec, 'enum')))
        if (!typed.get(spec)) return
        if (!kinds.has(value)) {
            const type = ownProp(value, 'type')
            kinds.set(value, { type, pick: type === 'Random' && ownProp(value, 'fn') === 'pick' })
        }
        const { type, pick } = kinds.get(value)
        if (pick) {
            if (MAP_HAS.call(slots, value)) return
            MAP_SET.call(slots, value, spec)
            const pickArgs = ownProp(value, 'args')
            if (Array.isArray(pickArgs)) {
                const length = arrayLength(pickArgs)
                for (let i = 0; i < length; i++) {
                    if (Object.hasOwn(pickArgs, i)) add(pickArgs[i], spec)
                }
            }
        } else if (type === 'Member' || type === 'Ident') {
            MAP_SET.call(slots, value, spec)
        }
    }
    const callType = ownProp(call, 'type')
    const callName = ownProp(call, 'name')
    if (typeof callType === 'string' && Object.hasOwn(descriptorEnumFields, callType)) {
        for (const { 0: key, 1: name } of ownArrayItems(Object.entries(descriptorEnumFields[callType]))) {
            add(ownProp(call, key), { enum: name })
        }
    } else if (callType === 'Call' && typeof callName === 'string') {
        const callNamespace = ownProp(call, 'namespace')
        const nsOrder = ownProp(callNamespace, 'searchOrder')
        const order = Array.isArray(nsOrder)
            ? nsOrder
            : (Array.isArray(searchOrder) ? searchOrder : [])
        const orderLength = arrayLength(order)
        for (let i = 0; i < orderLength; i++) {
            if (!Object.hasOwn(order, i)) continue
            const ns = order[i]
            if (typeof ns !== 'string' || !ns) continue
            const op = `${ns}.${callName}`
            const opEntry = Object.hasOwn(ops, op) ? ops[op] : undefined
            const opArgs = ownProp(opEntry, 'args')
            const args = Array.isArray(opArgs) ? opArgs : ownProp(fallback, op)
            if (!Array.isArray(args)) continue
            const specCount = arrayLength(args)
            const specs = new Map()
            function specAt(index) {
                if (!MAP_HAS.call(specs, index)) {
                    const spec = Object.hasOwn(args, index) ? args[index] : undefined
                    MAP_SET.call(specs, index, { spec, name: ownProp(spec, 'name') })
                }
                return MAP_GET.call(specs, index)
            }
            const aliases = getParamAliases(op)
            const filled = new Set()
            const callKwargs = ownProp(call, 'kwargs')
            if (isPlainRecord(callKwargs)) {
                for (const { 0: key, 1: value } of ownArrayItems(Object.entries(callKwargs))) {
                    const name = Object.hasOwn(aliases, key) ? aliases[key] : key
                    SET_ADD.call(filled, name)
                    let matchedSpec
                    for (let j = 0; j < specCount; j++) {
                        const candidate = specAt(j)
                        if (candidate.name === name) {
                            matchedSpec = candidate.spec
                            break
                        }
                    }
                    add(value, matchedSpec)
                }
            }
            const callArgs = ownProp(call, 'args')
            const positionalsByIndex = Boolean(ownProp(call, 'positionalsByIndex'))
            if (Array.isArray(callArgs)) {
                const argCount = arrayLength(callArgs)
                let index = 0
                for (let j = 0; j < specCount && index < argCount; j++) {
                    const { spec, name } = specAt(j)
                    if (!isPlainRecord(spec)) continue
                    if (SET_HAS.call(filled, name) && !positionalsByIndex) continue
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
