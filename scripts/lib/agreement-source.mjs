import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

function isDirectory(targetPath) {
    try {
        return fsSync.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function resolveContainedPath(baseDir, relPath) {
    if (typeof relPath !== 'string' || !relPath || relPath.includes('\0')) return null
    const rootDir = path.resolve(baseDir)
    const resolved = path.resolve(rootDir, relPath)
    const rel = path.relative(rootDir, resolved)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
    return resolved
}

export async function agreementFingerprint(root) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
        throw new TypeError('agreementFingerprint root must be a non-empty directory path without NUL bytes')
    }
    if (!isDirectory(root)) {
        throw new Error(`agreementFingerprint requires an existing root directory: ${root}`)
    }
    const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
    const hash = createHash('sha256').update(git(['rev-parse', 'HEAD']))
    const inputs = ['shaders/src', 'shaders/effects', 'demo/shaders/lib', 'demo/shaders/img', 'share/meshes', 'share/palettes.json',
        'vendor/shade-mcp/harness', 'package.json', 'package-lock.json',
        'scripts/cross-backend-agreement.mjs', 'scripts/lib/agreement-browser.mjs', 'scripts/lib/agreement-source.mjs',
        'scripts/lib/shader-test-browser.mjs', 'scripts/lib/shader-parity-attestation.mjs', 'shaders/tests/agreement-cases.mjs', 'shaders/tests/blank.html']
    const files = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...inputs]).split('\0').filter(Boolean)
    for (const file of [...new Set(files)].sort()) {
        const fullPath = resolveContainedPath(root, file)
        if (!fullPath) {
            throw new Error(`agreementFingerprint refused path outside root: ${file}`)
        }
        const stat = await fs.stat(fullPath)
        if (!stat.isFile()) {
            throw new Error(`agreementFingerprint requires a regular file: ${file}`)
        }
        hash.update(file + '\0').update(await fs.readFile(fullPath)).update('\0')
    }
    return hash.digest('hex')
}
