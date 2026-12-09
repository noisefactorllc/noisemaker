export function normalizeMemberPath(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? [String(value)] : null
    }
    if (!value) { return null }
    if (Array.isArray(value)) {
        const parts = value
            .filter(seg => typeof seg === 'string')
            .map(seg => seg.trim())
            .filter(Boolean)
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
    if (!Array.isArray(prefix) || !prefix.length) { return true }
    if (!Array.isArray(path) || path.length < prefix.length) { return false }
    for (let i = 0; i < prefix.length; i++) {
        if (path[i] !== prefix[i]) { return false }
    }
    return true
}

export function applyEnumPrefix(path, prefix) {
    if (!Array.isArray(path) || !path.length) { return path }
    if (!Array.isArray(prefix) || !prefix.length) { return path.slice ? path.slice() : path }
    if (pathStartsWith(path, prefix)) { return path.slice() }
    for (let i = 1; i < prefix.length; i++) {
        const suffix = prefix.slice(i)
        if (pathStartsWith(path, suffix)) {
            return prefix.slice(0, i).concat(path)
        }
    }
    return prefix.concat(path)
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

export default {
    normalizeMemberPath,
    pathStartsWith,
    applyEnumPrefix,
    stripEnumPrefix,
}
