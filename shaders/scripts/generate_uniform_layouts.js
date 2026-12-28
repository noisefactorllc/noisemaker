#!/usr/bin/env node
/**
 * Generate uniformLayouts specifications from existing WGSL shaders.
 *
 * This script parses WGSL shaders that use the uniforms.data[N] pattern
 * and generates per-program uniformLayouts objects for effect definitions.
 *
 * Multi-pass effects get a uniformLayouts object with one entry per program:
 *   uniformLayouts = {
 *       programA: { time: { slot: 0, components: 'z' }, ... },
 *       programB: { resolution: { slot: 0, components: 'xy' }, ... }
 *   };
 *
 * Single-shader effects get a simple uniformLayout object for backward compatibility.
 *
 * Usage:
 *   node scripts/generate_uniform_layouts.js [effect-id]
 *   node scripts/generate_uniform_layouts.js nd/noise
 *   node scripts/generate_uniform_layouts.js nd/cellularAutomata
 *   node scripts/generate_uniform_layouts.js --all
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
export const EFFECTS_ROOT = path.resolve(__dirname, '..', 'effects')
const EFFECT_ID_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/
const JS_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

function isSafeJsPropertyIdent(name) {
    return JS_IDENT_RE.test(name) && name !== '__proto__'
}

/**
 * Parse a WGSL shader and extract uniform layout from uniforms.data[N] patterns.
 */
function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    })
}

export function parseUniformLayout(source) {
    if (typeof source !== 'string' || !source) return {}
    if (source.includes('\0')) {
        throw new TypeError('parseUniformLayout source must not contain NUL bytes')
    }
    const cleaned = WebGPUBackend.prototype.stripWGSLComments(source)
    const layout = {}

    // Match swizzled access patterns:
    // - varName = uniforms.data[N].xyz;
    // - let varName: type = uniforms.data[N].xyz;
    // - varName = i32(uniforms.data[N].x);
    // - varName = uniforms.data[N].xyz > 0.5; (for booleans)
    // - varName = max(1, i32(uniforms.data[N].w)); (for clamped values)
    const swizzleRegex = /(?:let\s+)?(\w+)(?:\s*:\s*[^\n=]+)?\s*=\s*(?:max\s*\([^,]+,\s*)?(?:i32\s*\(\s*(?:round\s*\(\s*)?)?uniforms\.data\[\s*(\d+)[ui]?\s*\]\s*\.\s*([xyzw]+)/g

    let match
    while ((match = swizzleRegex.exec(cleaned)) !== null) {
        const name = match[1]
        const slot = parseInt(match[2], 10)
        const components = match[3]

        if (!Number.isSafeInteger(slot) || components.length > 4) {
            continue
        }

        // Skip internal names that shouldn't be exposed as uniforms
        if (name === 'uv' || name === 'st') {
            continue
        }

        defineOwn(layout, name, { slot, components })
    }

    // Match full vec4 access (no swizzle):
    // - let varName: vec4<f32> = uniforms.data[N];
    const fullVec4Regex = /let\s+(\w+)\s*:\s*vec4(?:<f32>|f)\s*=\s*uniforms\.data\[\s*(\d+)[ui]?\s*\](?!\s*\.)/g

    while ((match = fullVec4Regex.exec(cleaned)) !== null) {
        const name = match[1]
        const slot = parseInt(match[2], 10)

        if (!Number.isSafeInteger(slot)) {
            continue
        }

        defineOwn(layout, name, { slot, components: 'xyzw' })
    }

    return layout
}

function formatId(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable]'
        }
    }
}

function canonicalizeLayout(layout) {
    return JSON.stringify(
        Object.keys(layout).sort().map(key => [key, layout[key].slot, layout[key].components])
    )
}

/**
 * Find all WGSL shaders in an effect directory.
 * Returns array of { name: string, path: string }
 */
function findWGSLShaders(effectDir) {
    const wgslDir = path.join(effectDir, 'wgsl')
    if (!isDirectory(wgslDir)) {
        return []
    }

    return fs.readdirSync(wgslDir)
        .sort()
        .filter(f => f.length > 5 && f.endsWith('.wgsl') && isRegularFile(path.join(wgslDir, f)))
        .map(f => ({
            name: f.slice(0, -5),  // Program name derived from filename
            path: path.join(wgslDir, f)
        }))
}

/**
 * Process a single effect and generate per-program uniformLayouts.
 * Returns { programs: { [name]: layout }, isSingleProgram: boolean }
 */
function resolveEffectDir(effectId, effectsRoot) {
    if (typeof effectId !== 'string' || !EFFECT_ID_RE.test(effectId)) {
        return null
    }
    const [namespace, effectName] = effectId.split('/')
    const baseRoot = path.resolve(effectsRoot)
    const effectDir = path.resolve(baseRoot, namespace, effectName)
    const rel = path.relative(baseRoot, effectDir)
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        return null
    }
    return effectDir
}

export function processEffect(effectId, effectsRoot = EFFECTS_ROOT) {
    if (typeof effectsRoot !== 'string' || !effectsRoot.trim() || effectsRoot.includes('\0')) {
        throw new TypeError('processEffect requires a non-empty effectsRoot path without NUL bytes')
    }
    const effectDir = resolveEffectDir(effectId, effectsRoot)
    if (!effectDir || !isDirectory(effectDir)) {
        console.error(`Effect not found: ${formatId(effectId)}`)
        return null
    }

    const shaders = findWGSLShaders(effectDir)
    if (shaders.length === 0) {
        console.log(`No WGSL shaders found for ${effectId}`)
        return null
    }

    // Generate per-program layouts
    const programs = {}
    let hasAnyLayout = false

    for (const shader of shaders) {
        const source = fs.readFileSync(shader.path, 'utf-8')

        // Skip shaders that don't use packed uniforms
        if (!source.includes('uniforms.data[')) {
            continue
        }

        const layout = parseUniformLayout(source)
        if (Object.keys(layout).length > 0) {
            defineOwn(programs, shader.name, layout)
            hasAnyLayout = true
        }
    }

    if (!hasAnyLayout) {
        console.log(`No uniforms.data[] pattern found in ${effectId}`)
        return null
    }

    // Check if all programs have identical layouts (can use single uniformLayout)
    const programNames = Object.keys(programs)
    const isSingleProgram = programNames.length === 1

    // Check if layouts are identical across programs
    let areLayoutsIdentical = true
    if (programNames.length > 1) {
        const firstLayout = canonicalizeLayout(programs[programNames[0]])
        for (let i = 1; i < programNames.length; i++) {
            const thisLayout = canonicalizeLayout(programs[programNames[i]])
            if (thisLayout !== firstLayout) {
                areLayoutsIdentical = false
                break
            }
        }
    }

    return {
        programs,
        isSingleProgram,
        areLayoutsIdentical,
        effectId
    }
}

/**
 * Find all effects in the effects directory.
 */
export function findAllEffects(effectsRoot = EFFECTS_ROOT) {
    if (typeof effectsRoot !== 'string' || !effectsRoot.trim() || effectsRoot.includes('\0')) {
        throw new TypeError('findAllEffects requires a non-empty effectsRoot path without NUL bytes')
    }
    const effects = []
    if (!isDirectory(effectsRoot)) return effects

    for (const namespace of fs.readdirSync(effectsRoot).sort()) {
        const namespaceDir = path.join(effectsRoot, namespace)
        if (!isDirectory(namespaceDir)) continue

        for (const effectName of fs.readdirSync(namespaceDir).sort()) {
            const effectDir = path.join(namespaceDir, effectName)
            if (!isDirectory(effectDir)) continue

            // Check if it has a definition.json or definition.js regular file
            const defJson = path.join(effectDir, 'definition.json')
            const defJs = path.join(effectDir, 'definition.js')
            const hasDefJson = isRegularFile(defJson)
            const hasDefJs = isRegularFile(defJs)
            if (hasDefJson || hasDefJs) {
                effects.push(`${namespace}/${effectName}`)
            }
        }
    }

    return effects
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

/**
 * Format a single layout as JavaScript object entries.
 */
function formatLayoutEntries(layout, indent = '        ') {
    if (!isRecord(layout)) {
        throw new TypeError('formatLayoutEntries requires a plain layout object')
    }
    const entries = Object.entries(layout)
    for (const [name, spec] of entries) {
        if (!isSafeJsPropertyIdent(name)) {
            throw new TypeError('Uniform layout name must be a valid JavaScript identifier')
        }
        const slot = ownProp(spec, 'slot')
        const components = ownProp(spec, 'components')
        if (
            !isRecord(spec)
            || !Number.isSafeInteger(slot)
            || slot < 0
            || typeof components !== 'string'
            || !components || !'xyzw'.includes(components)
        ) {
            throw new TypeError(`Invalid uniform layout spec for ${name}`)
        }
    }
    const compOrder = { x: 0, y: 1, z: 2, w: 3 }
    entries.sort((a, b) => {
        // Sort by slot, then by component
        const slotA = ownProp(a[1], 'slot')
        const slotB = ownProp(b[1], 'slot')
        if (slotA !== slotB) return slotA - slotB
        const compA = ownProp(a[1], 'components')[0]
        const compB = ownProp(b[1], 'components')[0]
        const orderA = Object.hasOwn(compOrder, compA) ? compOrder[compA] : 4
        const orderB = Object.hasOwn(compOrder, compB) ? compOrder[compB] : 4
        return orderA - orderB
    })

    return entries.map(([name, spec]) => {
        return `${indent}${name}: { slot: ${ownProp(spec, 'slot')}, components: '${ownProp(spec, 'components')}' }`
    }).join(',\n')
}

/**
 * Format layouts for output - chooses between single layout and per-program layouts.
 */
export function formatLayouts(result) {
    if (!isRecord(result)) {
        throw new TypeError('formatLayouts requires a layout result object')
    }
    const programs = ownProp(result, 'programs')
    const isSingleProgram = ownProp(result, 'isSingleProgram')
    const areLayoutsIdentical = ownProp(result, 'areLayoutsIdentical')
    if (!isRecord(programs)) {
        throw new TypeError('formatLayouts requires a programs object')
    }
    const programNames = Object.keys(programs)
    if (programNames.length === 0) {
        throw new Error('formatLayouts requires at least one program layout')
    }
    for (const name of programNames) {
        if (!isSafeJsPropertyIdent(name)) {
            throw new TypeError('Program layout name must be a valid JavaScript identifier')
        }
    }

    // Single program or identical layouts: use simple uniformLayout
    if (isSingleProgram || areLayoutsIdentical) {
        const layout = programs[programNames[0]]
        const entries = formatLayoutEntries(layout)
        return `  // WGSL uniform packing layout\n  uniformLayout = {\n${entries}\n  };`
    }

    // Multiple programs with different layouts: use uniformLayouts
    const programSections = programNames.map(name => {
        const entries = formatLayoutEntries(programs[name], '            ')
        return `        ${name}: {\n${entries}\n        }`
    }).join(',\n')

    return `  // WGSL uniform packing layouts (per-program for multi-pass effects)\n  uniformLayouts = {\n${programSections}\n  };`
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(__filename)
    } catch {
        return path.resolve(argv1) === __filename
    }
}

const USAGE = 'Usage: node shaders/scripts/generate_uniform_layouts.js <effect-id|--all>'

export function parseGenerateUniformLayoutsArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseGenerateUniformLayoutsArgs requires an argument array')
    }
    if (args.length === 0) {
        throw new Error(USAGE)
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
        if (args[i].includes('\0')) {
            throw new Error('CLI arguments must not contain NUL bytes')
        }
    }
    if (args[0] === '--all') {
        if (args.length > 1) {
            throw new Error(`Unexpected extra argument: ${args[1]}`)
        }
        return { all: true, effectId: null }
    }
    if (args[0].startsWith('-')) {
        throw new Error(`Unknown argument: ${args[0]}`)
    }
    if (args.length > 1) {
        throw new Error(`Unexpected extra argument: ${args[1]}`)
    }
    if (!args[0].trim()) {
        throw new Error('Effect ID must be a non-empty string')
    }
    if (args[0].includes('\0')) {
        throw new Error('Effect ID must be without NUL bytes')
    }
    if (!EFFECT_ID_RE.test(args[0])) {
        throw new Error(`Invalid effect ID: ${args[0]} (expected namespace/effect)`)
    }
    return { all: false, effectId: args[0] }
}

// Main
if (isDirectEntry()) {
    let parsed
    try {
        parsed = parseGenerateUniformLayoutsArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error?.message || String(error))
        process.exit(1)
    }

    if (parsed.all) {
        const effects = findAllEffects()
        let singleCount = 0
        let multiCount = 0

        for (const effectId of effects) {
            const result = processEffect(effectId)
            if (result && Object.keys(result.programs).length > 0) {
                console.log(`\n// ${effectId}`)
                console.log(formatLayouts(result))

                if (result.isSingleProgram || result.areLayoutsIdentical) {
                    singleCount++
                } else {
                    multiCount++
                }
            }
        }

        console.log(`\nGenerated layouts for ${singleCount + multiCount} effects`)
        console.log(`  ${singleCount} single-layout effects`)
        console.log(`  ${multiCount} multi-layout effects`)
    } else {
        const effectId = parsed.effectId
        const result = processEffect(effectId)

        if (result && Object.keys(result.programs).length > 0) {
            console.log(`\n// ${effectId}`)
            console.log(formatLayouts(result))

            // Show individual program details
            const programNames = Object.keys(result.programs)
            if (programNames.length > 1) {
                console.log(`\n// Programs: ${programNames.join(', ')}`)
                if (result.areLayoutsIdentical) {
                    console.log('// Note: All programs have identical layouts, using single uniformLayout')
                }
            }
        } else {
            if (!isDirectory(resolveEffectDir(effectId, EFFECTS_ROOT))) process.exitCode = 1
            console.log('No layout generated')
        }
    }
}
