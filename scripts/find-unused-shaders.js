#!/usr/bin/env node
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { readCatalogMetadata } from './lib/portable-catalog.mjs'
import { assertDirectoryPath } from './lib/effects-tree.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
export const DEFAULT_EFFECTS_DIR = path.resolve(__dirname, '..', 'shaders', 'effects')

function isExistingDirectory(targetPath) {
    if (typeof targetPath !== 'string' || !targetPath || targetPath.includes('\0')) return false
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function isExistingFile(targetPath) {
    if (typeof targetPath !== 'string' || !targetPath || targetPath.includes('\0')) return false
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

// Find all WGSL files
export function findWgslFiles(dir) {
    const files = []
    if (!isExistingDirectory(dir)) return files
    function walk(d) {
        const entries = fs.readdirSync(d, { withFileTypes: true })
        for (const e of entries) {
            const full = path.join(d, e.name)
            if (e.isDirectory()) walk(full)
            else if (e.isFile() && e.name.endsWith('.wgsl')) files.push(full)
        }
    }
    walk(dir)
    return files.sort()
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

// The programs an effect's passes name, from its metadata through the catalog
// reader: the same from its definition.json as from its legacy definition.js.
export async function findReferencedPrograms(definitionPath) {
    if (typeof definitionPath !== 'string' || !definitionPath.trim() || definitionPath.includes('\0')) {
        throw new TypeError('findReferencedPrograms requires a non-empty definitionPath string without NUL bytes')
    }
    const definition = await readCatalogMetadata(path.dirname(path.resolve(definitionPath)))
    const rawPasses = ownProp(definition, 'passes')
    const passes = Array.isArray(rawPasses)
        ? rawPasses
        : (isRecord(rawPasses) ? Object.values(rawPasses) : [])
    const programs = new Set()
    for (let i = 0; i < passes.length; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const program = ownProp(passes[i], 'program')
        if (typeof program === 'string' && program.trim()) programs.add(program)
    }
    return programs
}

export function findDefinitionDirs(dir) {
    const dirs = []
    if (!isExistingDirectory(dir)) return dirs
    function walk(d) {
        const entries = fs.readdirSync(d, { withFileTypes: true })
        const hasDef = entries.some(e => e.isFile() && (e.name === 'definition.json' || e.name === 'definition.js'))
        if (hasDef) {
            dirs.push(d)
        }
        for (const e of entries) {
            if (e.isDirectory()) walk(path.join(d, e.name))
        }
    }
    walk(dir)
    return dirs.sort()
}

export async function analyzeUnusedShaders(effectsDir = DEFAULT_EFFECTS_DIR) {
    if (typeof effectsDir !== 'string' || !effectsDir.trim() || effectsDir.includes('\0')) {
        throw new TypeError('analyzeUnusedShaders requires a non-empty effectsDir string without NUL bytes')
    }
    const resolvedRoot = assertDirectoryPath(effectsDir, 'effectsDir')
    const wgslFiles = findWgslFiles(resolvedRoot)
    const defDirs = findDefinitionDirs(resolvedRoot)

    const usedWgslFiles = new Set()
    const missingPrograms = []

    for (const defDir of defDirs) {
        const wgslDir = path.resolve(defDir, 'wgsl')
        const defJsonPath = path.join(defDir, 'definition.json')
        const defMarker = isExistingFile(defJsonPath)
            ? defJsonPath
            : path.join(defDir, 'definition.js')
        const programs = await findReferencedPrograms(defMarker)

        for (const prog of programs) {
            const safeProg =
                typeof prog === 'string' &&
                prog.length > 0 &&
                !prog.includes('\0') &&
                !prog.includes('/') &&
                !prog.includes('\\') &&
                prog !== '.' &&
                prog !== '..'
            const wgslFile = path.resolve(wgslDir, `${prog}.wgsl`)
            const insideWgslDir = safeProg && wgslFile.startsWith(`${wgslDir}${path.sep}`)
            if (insideWgslDir && isExistingFile(wgslFile)) {
                usedWgslFiles.add(wgslFile)
            } else {
                missingPrograms.push({ def: defMarker, prog, expected: wgslFile })
            }
        }
    }

    const unused = wgslFiles.filter(f => !usedWgslFiles.has(f)).sort()
    return { wgslFiles, usedWgslFiles, unused, missingPrograms }
}

export function parseFindUnusedShadersArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseFindUnusedShadersArgs requires an argument array')
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    if (args.length > 0) {
        throw new Error(`Unknown argument: ${args[0]}`)
    }
    return {}
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(__filename)
    } catch {
        return path.resolve(argv1) === __filename
    }
}

if (isDirectEntry()) {
    try {
        parseFindUnusedShadersArgs(process.argv.slice(2))
    } catch (err) {
        console.error(err?.message || String(err))
        process.exit(2)
    }
    const { wgslFiles, usedWgslFiles, unused, missingPrograms } = await analyzeUnusedShaders(DEFAULT_EFFECTS_DIR)

    console.log('=== ANALYSIS ===')
    console.log('Total WGSL files:', wgslFiles.length)
    console.log('Referenced by definitions:', usedWgslFiles.size)
    console.log('Unused:', unused.length)
    console.log('Missing programs:', missingPrograms.length)

    if (unused.length > 0) {
        console.log('\n=== UNUSED WGSL FILES ===')
        for (const f of unused) {
            console.log(f)
        }
    }

    if (missingPrograms.length > 0) {
        console.log('\n=== MISSING PROGRAMS (referenced but file not found) ===')
        for (const { def, prog, expected } of missingPrograms) {
            console.log(`${def}: program "${prog}" -> ${expected}`)
        }
    }
}
