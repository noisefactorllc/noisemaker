import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const GIT_TREE_ID_RE = /^[0-9a-f]{40}$/i
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

function compareGitTreeEntries(a, b) {
    const nameA = a.isDir ? `${a.name}/` : a.name
    const nameB = b.isDir ? `${b.name}/` : b.name
    const bufA = Buffer.from(nameA, 'utf8')
    const bufB = Buffer.from(nameB, 'utf8')
    return Buffer.compare(bufA, bufB)
}

function hashGitObject(type, body) {
    const header = Buffer.from(`${type} ${body.length}\0`, 'utf8')
    return crypto.createHash('sha1').update(header).update(body).digest()
}

export function assertGitTreeId(treeId, label = 'effectsTreeId') {
    if (typeof treeId !== 'string' || !treeId.trim() || treeId.includes('\0') || treeId !== treeId.trim()) {
        throw new TypeError(`${label} must be a 40-character hexadecimal Git tree ID`)
    }
    if (!GIT_TREE_ID_RE.test(treeId)) {
        throw new Error(`Invalid ${label}: ${treeId} (expected 40-character hexadecimal Git tree ID)`)
    }
    return treeId.toLowerCase()
}

export function assertDirectoryPath(targetPath, label = 'effectsRoot') {
    if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
        throw new TypeError(`${label} must be a non-empty directory path without NUL bytes`)
    }
    let stat
    try {
        stat = fs.lstatSync(targetPath)
    } catch (err) {
        throw new Error(`${label} does not exist or cannot be inspected: ${targetPath} (${err.message})`)
    }
    if (!stat.isDirectory()) {
        throw new Error(`${label} must be an existing directory: ${targetPath}`)
    }
    return fs.realpathSync(targetPath)
}

/**
 * Compute the exact Git tree SHA-1 and sorted POSIX relative file list for a directory.
 * Rejects symlinks and non-regular entries.
 */
export function computeDirectoryGitTreeId(rootDir) {
    const resolvedRoot = assertDirectoryPath(rootDir, 'effectsRoot')
    const files = []
    const blobs = new Map()

    function walk(absDir, relPrefix) {
        const names = fs.readdirSync(absDir)
        const entries = []
        for (const name of names) {
            if (name.includes('\0') || name.includes('/') || name === '.' || name === '..') {
                throw new Error(`Invalid entry name in effects directory: ${name}`)
            }
            const fullPath = path.join(absDir, name)
            const relPath = relPrefix ? `${relPrefix}/${name}` : name
            const stat = fs.lstatSync(fullPath)
            if (stat.isSymbolicLink()) {
                throw new Error(`Effects directory must not contain symbolic links: ${relPath}`)
            }
            if (stat.isDirectory()) {
                const sub = walk(fullPath, relPath)
                if (sub) {
                    entries.push({ name, isDir: true, mode: '40000', oid: sub })
                }
            } else if (stat.isFile()) {
                const bytes = fs.readFileSync(fullPath)
                const mode = (stat.mode & 0o100) !== 0 ? '100755' : '100644'
                const oid = hashGitObject('blob', bytes)
                entries.push({ name, isDir: false, mode, oid })
                files.push(relPath)
                blobs.set(relPath, `${mode} ${oid.toString('hex')}`)
            } else {
                throw new Error(`Effects directory entry must be a regular file or directory: ${relPath}`)
            }
        }
        if (entries.length === 0) return null
        entries.sort(compareGitTreeEntries)
        const chunks = []
        for (const entry of entries) {
            chunks.push(Buffer.from(`${entry.mode} ${entry.name}\0`, 'utf8'))
            chunks.push(entry.oid)
        }
        return hashGitObject('tree', Buffer.concat(chunks))
    }

    const rootOid = walk(resolvedRoot, '')
    const treeId = rootOid
        ? rootOid.toString('hex')
        : hashGitObject('tree', Buffer.alloc(0)).toString('hex')
    files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return { treeId, files, blobs, effectsRoot: resolvedRoot }
}

function readExpectedGitTree(gitCwd, treeId) {
    if (typeof gitCwd !== 'string' || !gitCwd.trim() || gitCwd.includes('\0')) return null
    const result = spawnSync('git', ['--no-replace-objects', 'ls-tree', '-r', '-z', treeId], {
        cwd: gitCwd,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
    })
    if (result.status !== 0) return null
    const map = new Map()
    for (const row of result.stdout.split('\0').filter(Boolean)) {
        const tab = row.indexOf('\t')
        if (tab === -1) continue
        const meta = row.slice(0, tab).split(' ')
        const relPath = row.slice(tab + 1)
        if (meta.length >= 3) map.set(relPath, `${meta[0]} ${meta[2]}`)
    }
    return map
}

function formatTreeMismatch(expectedTreeId, actualTreeId, expectedMap, actualBlobs) {
    const base = `Effects directory does not match Git tree ${expectedTreeId} (computed ${actualTreeId})`
    if (!expectedMap) return base
    const extra = []
    const missing = []
    const changed = []
    for (const [relPath, actual] of actualBlobs) {
        if (!expectedMap.has(relPath)) {
            extra.push(relPath)
        } else if (expectedMap.get(relPath) !== actual) {
            changed.push(relPath)
        }
    }
    for (const relPath of expectedMap.keys()) {
        if (!actualBlobs.has(relPath)) missing.push(relPath)
    }
    const sortLex = list => list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const parts = []
    if (extra.length) parts.push(`extra: ${sortLex(extra).slice(0, 5).join(', ')}`)
    if (missing.length) parts.push(`missing: ${sortLex(missing).slice(0, 5).join(', ')}`)
    if (changed.length) parts.push(`changed: ${sortLex(changed).slice(0, 5).join(', ')}`)
    return parts.length ? `${base}; ${parts.join('; ')}` : base
}

/**
 * Verify that `effectsRoot` matches the exact Git tree object `expectedTreeId`.
 * Rejects any extra, missing, modified, symlink, or non-regular entry.
 */
export function hashGitBlobEntry(filePath) {
    const stat = fs.lstatSync(filePath)
    if (stat.isSymbolicLink()) {
        throw new Error(`Expected regular file, found symbolic link: ${filePath}`)
    }
    if (!stat.isFile()) {
        throw new Error(`Expected regular file: ${filePath}`)
    }
    const bytes = fs.readFileSync(filePath)
    const mode = (stat.mode & 0o100) !== 0 ? '100755' : '100644'
    const oid = hashGitObject('blob', bytes).toString('hex')
    return `${mode} ${oid}`
}

export function verifyEffectsTree(effectsRoot, expectedTreeId, { gitCwd = null } = {}) {
    const expected = assertGitTreeId(expectedTreeId)
    const computed = computeDirectoryGitTreeId(effectsRoot)
    if (computed.treeId !== expected) {
        const expectedMap = readExpectedGitTree(gitCwd, expected)
        throw new Error(formatTreeMismatch(expected, computed.treeId, expectedMap, computed.blobs))
    }
    return {
        effectsRoot: computed.effectsRoot,
        effectsTreeId: expected,
        files: new Set(computed.files),
        fileList: computed.files,
        blobs: computed.blobs,
    }
}

/**
 * Shared option resolver for tools accepting optional `{ effectsRoot, effectsTreeId }`.
 * When either option is supplied, both are required and the directory is verified against
 * the exact Git tree ID (rejecting any extra file).
 */
export function resolveEffectsRootOptions(options, defaultEffectsRoot, { gitCwd = null } = {}) {
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('options must be a plain object')
    }
    const safeOptions = isRecord(options) ? options : {}
    const rawRoot = ownProp(safeOptions, 'effectsRoot')
    const rawTree = ownProp(safeOptions, 'effectsTreeId')
    const hasRoot = rawRoot !== undefined && rawRoot !== null
    const hasTree = rawTree !== undefined && rawTree !== null
    if (!hasRoot && !hasTree) {
        return {
            explicit: false,
            effectsRoot: defaultEffectsRoot,
            effectsTreeId: null,
            files: null,
            fileList: null,
            blobs: null,
        }
    }
    if (!hasRoot || !hasTree) {
        throw new TypeError('effectsRoot and effectsTreeId must be provided together')
    }
    const verified = verifyEffectsTree(rawRoot, rawTree, { gitCwd })
    return {
        explicit: true,
        effectsRoot: verified.effectsRoot,
        effectsTreeId: verified.effectsTreeId,
        files: verified.files,
        fileList: verified.fileList,
        blobs: verified.blobs,
    }
}

export function isContainedWithin(baseDir, targetPath) {
    const rel = path.relative(baseDir, targetPath)
    return Boolean(rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function statOrNull(targetPath) {
    try {
        return fs.statSync(targetPath)
    } catch {
        return null
    }
}

function canonicalPath(targetPath) {
    try {
        return fs.realpathSync(targetPath)
    } catch {
        return path.resolve(targetPath)
    }
}

export function assertManifestCopyPaths(manifestSrc, manifestDest) {
    if (typeof manifestSrc !== 'string' || !manifestSrc.trim() || manifestSrc.includes('\0')) {
        throw new TypeError('manifest source must be a non-empty string without NUL bytes')
    }
    if (typeof manifestDest !== 'string' || !manifestDest.trim() || manifestDest.includes('\0')) {
        throw new TypeError('manifest destination must be a non-empty string without NUL bytes')
    }
    const srcStat = statOrNull(manifestSrc)
    if (!srcStat) return false
    if (!srcStat.isFile()) {
        throw new Error(`manifest source must be a regular file: ${manifestSrc}`)
    }
    if (canonicalPath(manifestSrc) === canonicalPath(manifestDest)) {
        throw new Error(`manifest destination must not match source: ${manifestDest}`)
    }
    const destStat = statOrNull(manifestDest)
    if (destStat && destStat.isDirectory()) {
        throw new Error(`manifest destination must not be a directory: ${manifestDest}`)
    }
    return true
}
