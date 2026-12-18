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
    if (!dir || !fs.existsSync(dir)) return files
    function walk(d) {
        const entries = fs.readdirSync(d, { withFileTypes: true })
        for (const e of entries) {
            const full = path.join(d, e.name)
            if (e.isDirectory()) walk(full)
            else if (e.name.endsWith('.wgsl')) files.push(full)
        }
    }
    walk(dir)
    return files.sort()
}

// The programs an effect's passes name, from its metadata through the catalog
// reader: the same from its definition.json as from its legacy definition.js.
export async function findReferencedPrograms(definitionPath) {
    const definition = await readCatalogMetadata(path.dirname(path.resolve(definitionPath)))
    const rawPasses = definition?.passes
    const passes = Array.isArray(rawPasses)
        ? rawPasses
        : (rawPasses && typeof rawPasses === 'object' ? Object.values(rawPasses) : [])
    return new Set(passes.map(pass => pass?.program).filter(program => typeof program === 'string'))
}

export function findDefinitionDirs(dir) {
    const dirs = []
    if (!dir || !fs.existsSync(dir)) return dirs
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
    const resolvedRoot = path.resolve(effectsDir)
    const wgslFiles = findWgslFiles(resolvedRoot)
    const defDirs = findDefinitionDirs(resolvedRoot)

    const usedWgslFiles = new Set()
    const missingPrograms = []

    for (const defDir of defDirs) {
        const wgslDir = path.join(defDir, 'wgsl')
        const defMarker = fs.existsSync(path.join(defDir, 'definition.json'))
            ? path.join(defDir, 'definition.json')
            : path.join(defDir, 'definition.js')
        const programs = await findReferencedPrograms(defMarker)

        for (const prog of programs) {
            const wgslFile = path.join(wgslDir, prog + '.wgsl')
            if (fs.existsSync(wgslFile)) {
                usedWgslFiles.add(wgslFile)
            } else {
                missingPrograms.push({ def: defMarker, prog, expected: wgslFile })
            }
        }
    }

    const unused = wgslFiles.filter(f => !usedWgslFiles.has(f)).sort()
    return { wgslFiles, usedWgslFiles, unused, missingPrograms }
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
