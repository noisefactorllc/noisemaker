#!/usr/bin/env node
/**
 * Check a Portable effect package, as a directory or a ZIP archive.
 *
 *   node scripts/validate-portable.mjs [package] [--backend webgl2|webgpu]
 *
 * With no package it checks the starter example,
 * shaders/portable/examples/gradient-sweep/. The checks are the engine's own:
 * loadPortablePackage() (docs/shaders/effects.rst Section 8), and the one
 * refusal that registration adds to it, a declared paramAliases. The script
 * reads no effect catalog and runs no code from the package.
 *
 * It prints each problem on stderr as a FAIL line, and exits 0 when there is
 * none and 1 otherwise. It replaces Portable's validator, test-definition.mjs
 * (https://github.com/noisefactorllc/portable at 6f211e44), whose stricter
 * rules the engine does not apply.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileMapFromZip, loadPortablePackage } from '../shaders/src/portable/package.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_PACKAGE = path.join(REPO_ROOT, 'shaders/portable/examples/gradient-sweep')

/** A package directory's files, by their path from its root, as bytes. */
export function readPackageDirectory(dir) {
    if (typeof dir !== 'string' || !dir.trim() || dir.includes('\0')) {
        throw new TypeError('readPackageDirectory requires a non-empty directory path without NUL bytes')
    }
    const dirStat = fs.statSync(dir)
    if (typeof dirStat?.isDirectory === 'function' && !dirStat.isDirectory()) {
        throw new TypeError(`readPackageDirectory path is not a directory: ${dir}`)
    }
    const files = new Map()
    const walk = (folder, prefix) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
            const relative = prefix + entry.name
            const full = path.join(folder, entry.name)
            if (entry.isDirectory()) walk(full, `${relative}/`)
            else if (entry.isFile()) files.set(relative, new Uint8Array(fs.readFileSync(full)))
        }
    }
    walk(dir, '')
    return files
}

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)

function formatOptionValue(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function safeErrorMessage(error, fallback) {
    if (error && typeof error === 'object') {
        try {
            if (typeof error.message === 'string' && error.message) {
                return error.message
            }
        } catch {
            // Fall through to fallback
        }
    }
    return fallback
}

/**
 * The problems of the package at `location`, as { code, path, message }.
 * An empty list means that the engine loads and registers it.
 */
export async function validatePortable(location, options = {}) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('validatePortable options must be a plain object')
    }
    const backend = options != null ? ownProp(options, 'backend') : undefined
    if (backend !== undefined && !VALID_BACKENDS.has(backend)) {
        throw new Error(`--backend must be webgl2 or webgpu, not ${formatOptionValue(backend)}`)
    }
    if (typeof location !== 'string' || !location.trim() || location.includes('\0')) {
        return [{ code: 'missing-package', path: '', message: 'invalid package location' }]
    }
    let stat
    try {
        stat = fs.statSync(location)
    } catch {
        return [{ code: 'missing-package', path: '', message: `no package at ${location}` }]
    }
    let files
    try {
        if (stat.isDirectory()) {
            files = readPackageDirectory(location)
        } else if (typeof stat.isFile === 'function' && !stat.isFile()) {
            return [{ code: 'unreadable-package', path: '', message: `package at ${location} is not a regular file or directory` }]
        } else {
            const read = await fileMapFromZip(new Uint8Array(fs.readFileSync(location)))
            if (!read.files) return read.diagnostics
            files = read.files
        }
    } catch (error) {
        return [{ code: 'unreadable-package', path: '', message: safeErrorMessage(error, `could not read package at ${location}`) }]
    }
    const loaded = loadPortablePackage(files, backend === undefined ? {} : { backend })
    const problems = [...loaded.diagnostics]
    // Registration refuses a declared paramAliases in every profile, even an
    // empty or null one (CanvasRenderer.registerPortableEffect). A version 2
    // package already has the loader's diagnostic for it.
    const definition = loaded.definition ?? readDeclared(files)
    if (isPlainObject(definition) && Object.hasOwn(definition, 'paramAliases') && !problems.some(problem => problem.path === 'paramAliases')) {
        problems.push({ code: 'unsupported-field', path: 'paramAliases', message: 'paramAliases is retired: use the canonical parameter names in the program' })
    }
    return problems
}

function readDeclared(files) {
    try {
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get('definition.json')))
    } catch {
        return null
    }
}

const VALID_BACKENDS = new Set(['webgl2', 'webgpu'])

export function parseValidatePortableArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseValidatePortableArgs requires an argument array')
    }
    for (let index = 0; index < argv.length; index++) {
        if (!Object.hasOwn(argv, index) || typeof argv[index] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    let location = null
    let backend
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index]
        if (arg === '--backend' || arg.startsWith('--backend=')) {
            if (backend !== undefined) {
                throw new Error('--backend may only be passed once')
            }
            let value
            if (arg === '--backend') {
                if (index + 1 >= argv.length || !Object.hasOwn(argv, index + 1)) {
                    throw new Error('--backend requires a value')
                }
                value = argv[++index]
            } else {
                value = arg.slice('--backend='.length)
            }
            if (typeof value !== 'string' || !value || value.startsWith('-')) {
                throw new Error('--backend requires a value')
            }
            if (!VALID_BACKENDS.has(value)) {
                throw new Error(`--backend must be webgl2 or webgpu, not ${value}`)
            }
            backend = value
        } else if (arg.startsWith('-')) {
            throw new Error(`unknown option ${arg}`)
        } else if (location !== null) {
            throw new Error(`unexpected extra package argument: ${arg}`)
        } else if (!arg.trim() || arg.includes('\0')) {
            throw new Error('package path must be a non-empty string without NUL bytes')
        } else {
            location = path.resolve(arg)
        }
    }
    return { location: location ?? DEFAULT_PACKAGE, backend }
}

async function main(argv) {
    const { location, backend } = parseValidatePortableArgs(argv)
    console.log(`Checking ${location}...`)
    const problems = await validatePortable(location, { backend })
    for (const problem of problems) {
        console.error(`  FAIL: ${problem.message} (${problem.code}${problem.path ? ` at ${problem.path}` : ''})`)
    }
    console.log('')
    if (problems.length) {
        console.error(`FAILED: ${problems.length} error(s)`)
        return 1
    }
    console.log('All definition checks passed')
    return 0
}

function isDirectEntry(argv1 = process.argv[1]) {
    if (!argv1) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    main(process.argv.slice(2)).then(code => process.exit(code), error => {
        console.error('Error:', error.message)
        process.exit(1)
    })
}
