#!/usr/bin/env node
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { readCatalogMetadata } from './lib/portable-catalog.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
export const DEFAULT_EFFECTS_DIR = path.resolve(__dirname, '..', 'shaders', 'effects')

// Find all WGSL files
export function findWgslFiles(dir) {
    const files = []
    if (typeof dir !== 'string' || !dir || !fs.existsSync(dir)) return files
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

// The programs an effect's passes name, from its metadata through the catalog
// reader: the same from its definition.json as from its legacy definition.js.
export async function findReferencedPrograms(definitionPath) {
    if (typeof definitionPath !== 'string' || !definitionPath.trim() || definitionPath.includes('\0')) {
        throw new TypeError('findReferencedPrograms requires a non-empty definitionPath string without NUL bytes')
    }
    const definition = await readCatalogMetadata(path.dirname(path.resolve(definitionPath)))
    const rawPasses = definition?.passes
    const passes = Array.isArray(rawPasses)
        ? rawPasses
        : (rawPasses && typeof rawPasses === 'object' ? Object.values(rawPasses) : [])
    return new Set(passes.map(pass => pass?.program).filter(program => typeof program === 'string'))
}

export function findDefinitionDirs(dir) {
    const dirs = []
    if (typeof dir !== 'string' || !dir || !fs.existsSync(dir)) return dirs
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
    const resolvedRoot = path.resolve(effectsDir)
    const wgslFiles = findWgslFiles(resolvedRoot)
    const defDirs = findDefinitionDirs(resolvedRoot)

    const usedWgslFiles = new Set()
    const missingPrograms = []

    for (const defDir of defDirs) {
        const wgslDir = path.resolve(defDir, 'wgsl')
        const defMarker = fs.existsSync(path.join(defDir, 'definition.json'))
            ? path.join(defDir, 'definition.json')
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
            if (insideWgslDir && fs.existsSync(wgslFile) && fs.statSync(wgslFile).isFile()) {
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
    for (const arg of args) {
        if (typeof arg !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    if (args.length > 0) {
        throw new Error(`Unknown argument: ${args[0]}`)
    }
    return {}
}

function isDirectEntry() {
    if (!process.argv[1]) return false
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename)
    } catch {
        return path.resolve(process.argv[1]) === __filename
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
