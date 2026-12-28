#!/usr/bin/env node
/**
 * Build individual mini-bundles for each shader effect with esbuild.
 *
 * Each effect gets a single self-contained bundle with:
 * - The effect definition
 * - All shader sources (GLSL/WGSL) inlined (optionally minified)
 * - Help documentation (help.md) with auto-generated Usage section
 *
 * Output structure:
 *   dist/effects/
 *     manifest.json
 *     strings.<locale>.json
 *     {namespace}/{effectName}.js
 *
 * Usage:
 *   node scripts/bundle-effects.js [--namespace <name>] [--effect <name>] [--minify-shaders] [--effects-root <dir> --effects-tree <sha>] [--shared-root <dir>] [--out <dir>]
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { build } from 'esbuild'
import { minifyShader } from './shader-minifier.js'
import { assertNativeCatalogIfRetired } from './lib/portable-catalog.mjs'
import { assertManifestCopyPaths, resolveEffectsRootOptions } from './lib/effects-tree.mjs'
import { resolvePackageIncludes } from '../shaders/src/portable/includes.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const shadersDir = path.join(repoRoot, 'shaders')
const effectsDir = path.join(shadersDir, 'effects')
const distDir = path.join(repoRoot, 'dist', 'effects')

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function readDefProp(obj, key) {
    if (!isRecord(obj)) return undefined
    for (let cur = obj; cur && cur !== Object.prototype; cur = Object.getPrototypeOf(cur)) {
        if (Object.hasOwn(cur, key)) return Reflect.get(cur, key, obj)
    }
    return undefined
}

function hasDefTag(effectDef, tag) {
    const tags = readDefProp(effectDef, 'tags')
    if (!Array.isArray(tags)) return false
    for (let i = 0; i < tags.length; i++) {
        if (Object.hasOwn(tags, i) && tags[i] === tag) return true
    }
    return false
}

/**
 * Check if effect is a starter (generator) - no input texture required
 */
export function isStarterEffect(effectDef) {
    if (!isRecord(effectDef)) return false

    // Check tags for 'starter'
    if (hasDefTag(effectDef, 'starter')) return true

    // Check if it has no inputTex in passes
    const passes = readDefProp(effectDef, 'passes')
    if (Array.isArray(passes)) {
        for (let i = 0; i < passes.length; i++) {
            if (!Object.hasOwn(passes, i)) continue
            const inputs = readDefProp(passes[i], 'inputs')
            if (isRecord(inputs)) {
                if (Object.values(inputs).includes('inputTex')) return false
            }
        }
        return true
    }

    return false
}

/**
 * Return the name of an effect's primary surface parameter, if any.
 */
export function getPrimarySurfaceParam(effectDef) {
    const globals = readDefProp(effectDef, 'globals')
    if (!isRecord(globals)) return null
    if (ownProp(ownProp(globals, 'tex'), 'type') === 'surface') return 'tex'
    for (const [key, spec] of Object.entries(globals)) {
        if (ownProp(spec, 'type') === 'surface') return key
    }
    return null
}

/**
 * Check if effect has a surface input parameter
 */
export function hasTexSurfaceParam(effectDef) {
    return getPrimarySurfaceParam(effectDef) !== null
}

/**
 * Check if effect has explicit surface parameter (not inputTex default)
 */
export function hasExplicitTexParam(effectDef) {
    const key = getPrimarySurfaceParam(effectDef)
    if (!key) return false
    const globals = readDefProp(effectDef, 'globals')
    return ownProp(ownProp(globals, key), 'default') !== 'inputTex'
}

/**
 * Check if effect is a 3D volume generator
 */
export function is3dGenerator(effectDef) {
    if (!isRecord(effectDef)) return false
    return readDefProp(effectDef, 'namespace') === 'synth3d' || hasDefTag(effectDef, '3d-gen')
}

/**
 * Check if effect is a 3D processor
 */
export function is3dProcessor(effectDef) {
    if (!isRecord(effectDef)) return false
    return readDefProp(effectDef, 'namespace') === 'filter3d' || hasDefTag(effectDef, '3d-proc')
}

/**
 * Get volume and geometry parameters from effect
 */
export function getVolGeoParams(effectDef) {
    const globals = readDefProp(effectDef, 'globals')
    if (!isRecord(globals)) {
        return { volParam: null, geoParam: null }
    }
    let volParam = null
    let geoParam = null
    for (const [key, spec] of Object.entries(globals)) {
        const type = ownProp(spec, 'type')
        if (type === 'volume' && !volParam) volParam = key
        if (type === 'geometry' && !geoParam) geoParam = key
    }
    return { volParam, geoParam }
}

/**
 * Build DSL usage source for an effect - matches demo/shaders patterns
 */
export function buildDslSource(effectDef) {
    if (!isRecord(effectDef)) return ''

    const rawNamespace = readDefProp(effectDef, 'namespace')
    const namespace = typeof rawNamespace === 'string' && rawNamespace.trim() ? rawNamespace.trim() : ''
    const defaultProgram = readDefProp(effectDef, 'defaultProgram')
    if ((namespace === 'flows' || namespace === 'scenery') && typeof defaultProgram === 'string' && defaultProgram.trim()) return defaultProgram
    const funcName = readDefProp(effectDef, 'func')
    if (typeof funcName !== 'string' || !funcName.trim()) return ''

    // Determine search directive
    let searchNs = namespace
    if (['filter', 'mixer'].includes(namespace)) {
        searchNs = `${namespace}, synth`
    } else if (namespace === 'points') {
        searchNs = 'synth, points, render'
    } else if (namespace === 'render') {
        searchNs = 'synth, filter, render'
    } else if (namespace === 'classicNoisedeck') {
        searchNs = 'classicNoisedeck, synth'
    } else if (namespace === 'synth3d' || namespace === 'filter3d') {
        searchNs = 'synth3d, filter3d, render'
    }
    const searchDirective = searchNs ? `search ${searchNs}\n\n` : ''

    // Special case: pointsEmit and pointsRender must be paired
    if (funcName === 'pointsEmit' || funcName === 'pointsRender') {
        return `search points, synth, render\n\nnoise()\n  .pointsEmit()\n  .physical()\n  .pointsRender()\n  .write(o0)\n\nrender(o0)`
    }

    // Points namespace behaviors need pointsEmit before and pointsRender after
    if (namespace === 'points') {
        const pointsRenderArgs = funcName === 'attractor' ? 'viewMode: ortho' : ''
        return `search points, synth, render\n\nnoise()\n  .pointsEmit()\n  .${funcName}()\n  .pointsRender(${pointsRenderArgs})\n  .write(o0)\n\nrender(o0)`
    }

    // 3D processors - check BEFORE starter check since they may not have inputTex
    if (is3dProcessor(effectDef)) {
        const renderSuffix = funcName === 'render3d' ? '' : '\n  .render3d()'
        return `${searchDirective}noise3d(volumeSize: x32)\n  .${funcName}()${renderSuffix}\n  .write(o0)\n\nrender(o0)`
    }

    // 3D volume generators
    if (is3dGenerator(effectDef)) {
        const { volParam, geoParam } = getVolGeoParams(effectDef)
        const hasVolGeo = volParam && geoParam
        if (hasVolGeo) {
            return `${searchDirective}noise3d(volumeSize: x32)\n  .write3d(vol0, geo0)\n\n${funcName}(${volParam}: read3d(vol0, geo0), ${geoParam}: read3d(vol0, geo0))\n  .render3d()\n  .write(o0)\n\nrender(o0)`
        }
        return `${searchDirective}${funcName}()\n  .render3d()\n  .write(o0)\n\nrender(o0)`
    }

    const starter = isStarterEffect(effectDef)
    const primarySurface = getPrimarySurfaceParam(effectDef)
    const hasTex = hasTexSurfaceParam(effectDef)
    const hasExplicitTex = hasExplicitTexParam(effectDef)
    const { volParam, geoParam } = getVolGeoParams(effectDef)
    const hasVolGeo = volParam && geoParam

    const noiseCall = 'noise(seed: 1, ridges: true)'

    // Effects with explicit vol/geo parameters
    if (hasVolGeo) {
        return `search synth3d, filter3d, render\n\nnoise3d(volumeSize: x32)\n  .write3d(vol0, geo0)\n\n${funcName}(${volParam}: read3d(vol0, geo0), ${geoParam}: read3d(vol0, geo0))\n  .render3d()\n  .write(o0)\n\nrender(o0)`
    }

    // Effects with explicit surface param
    if (hasExplicitTex) {
        if (starter) {
            return `${searchDirective}${noiseCall}\n  .write(o0)\n\n${funcName}(${primarySurface}: read(o0))\n  .write(o1)\n\nrender(o1)`
        } else {
            return `${searchDirective}${noiseCall}\n  .write(o0)\n\nnoise(seed: 2, ridges: true)\n  .${funcName}(${primarySurface}: read(o0))\n  .write(o1)\n\nrender(o1)`
        }
    }

    if (starter) {
        if (hasTex) {
            const sourceSurface = 'o0'
            const outputSurface = 'o1'
            return `${searchDirective}${noiseCall}\n  .write(${sourceSurface})\n\n${funcName}(${primarySurface}: read(${sourceSurface}))\n  .write(${outputSurface})\n\nrender(${outputSurface})`
        }
        return `${searchDirective}${funcName}()\n  .write(o0)\n\nrender(o0)`
    } else if (hasTex) {
        return `${searchDirective}${noiseCall}\n  .write(o0)\n\nnoise(seed: 2, ridges: true)\n  .${funcName}(${primarySurface}: read(o0))\n  .write(o1)\n\nrender(o1)`
    } else {
        return `${searchDirective}${noiseCall}\n  .${funcName}()\n  .write(o0)\n\nrender(o0)`
    }
}

/**
 * Discover all effect namespaces from the effects directory
 */
function discoverNamespaces(effectsRoot = effectsDir) {
    const entries = fs.readdirSync(effectsRoot, { withFileTypes: true })
    return entries
        .filter(e => e.isDirectory())
        .map(e => e.name)
        .sort()
}

function statOrNull(targetPath) {
    try {
        return fs.statSync(targetPath)
    } catch {
        return null
    }
}

function isRegularFile(filePath) {
    return statOrNull(filePath)?.isFile() ?? false
}

function isDirectory(dirPath) {
    return statOrNull(dirPath)?.isDirectory() ?? false
}

function formatDiagValue(value) {
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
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

function hasControlCharsOrLineTerminators(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i)
        if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) return true
    }
    return false
}

/**
 * Discover all effects within a namespace
 */
function discoverEffects(namespace, effectsRoot = effectsDir) {
    const nsDir = path.join(effectsRoot, namespace)
    if (!isDirectory(nsDir)) return []

    const entries = fs.readdirSync(nsDir, { withFileTypes: true })
    return entries
        .filter(e => e.isDirectory())
        .filter(e => isRegularFile(path.join(nsDir, e.name, 'definition.js')))
        .map(e => e.name)
        .sort()
}

/**
 * Read shader source from file
 */
function readShaderSource(filePath) {
    if (!isRegularFile(filePath)) return null
    return fs.readFileSync(filePath, 'utf8')
}

/**
 * Read help.md file for an effect
 */
function readHelpFile(namespace, effectName, effectsRoot = effectsDir) {
    const helpPath = path.join(effectsRoot, namespace, effectName, 'help.md')
    if (!isRegularFile(helpPath)) return null
    return fs.readFileSync(helpPath, 'utf8')
}

/**
 * Load all shader sources for an effect based on manifest.
 */
function isSafeEffectSegment(value) {
    return typeof value === 'string'
        && value.length > 0
        && value === value.trim()
        && !hasControlCharsOrLineTerminators(value)
        && !value.includes('/')
        && !value.includes('\\')
        && value !== '.'
        && value !== '..'
}

export function loadEffectShaders(
    namespace,
    effectName,
    manifest,
    minifyShaders,
    options = {}
) {
    if (!isSafeEffectSegment(namespace) || !isSafeEffectSegment(effectName)) {
        throw new TypeError('loadEffectShaders requires valid namespace and effectName identifiers')
    }
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('loadEffectShaders options must be a plain object')
    }
    const safeOptions = isRecord(options) ? options : {}
    const effectsRoot = ownOrDefault(safeOptions, 'effectsRoot', effectsDir)
    const sharedRoot = ownOrDefault(safeOptions, 'sharedRoot', shadersDir)
    if (typeof effectsRoot !== 'string' || !effectsRoot.trim() || effectsRoot.includes('\0')) {
        throw new TypeError('loadEffectShaders requires a non-empty effectsRoot path without NUL bytes')
    }
    if (typeof sharedRoot !== 'string' || !sharedRoot.trim() || sharedRoot.includes('\0')) {
        throw new TypeError('loadEffectShaders requires a non-empty sharedRoot path without NUL bytes')
    }
    const effectId = `${namespace}/${effectName}`
    if (!isRecord(manifest) || !Object.hasOwn(manifest, effectId)) return {}
    const effectManifest = manifest[effectId]
    const effectDir = path.join(effectsRoot, namespace, effectName)

    if (!isRecord(effectManifest)) return {}

    const shaders = {}
    const stageEntries = []
    const maybeMinify = (src) => (minifyShaders ? minifyShader(src) : src)

    const isSafeProgramName = (prog) => (
        isSafeEffectSegment(prog)
        && prog !== '__proto__'
        && prog !== 'prototype'
        && prog !== 'constructor'
    )
    const ensureShaderSlot = (prog) => {
        if (!isSafeProgramName(prog)) {
            throw new Error(`${effectId}: invalid shader program name: ${prog}`)
        }
        if (!Object.hasOwn(shaders, prog)) {
            Object.defineProperty(shaders, prog, {
                value: {},
                enumerable: true,
                writable: true,
                configurable: true,
            })
        }
        return shaders[prog]
    }

    // Load GLSL shaders
    const rawGlsl = ownProp(effectManifest, 'glsl')
    if (rawGlsl !== undefined && rawGlsl !== null) {
        if (!isRecord(rawGlsl)) {
            throw new TypeError(`${effectId}: manifest glsl map must be a plain object`)
        }
        for (const [prog, info] of Object.entries(rawGlsl)) {
            const slot = ensureShaderSlot(prog)

            if (info === 'combined') {
                const src = readShaderSource(path.join(effectDir, 'glsl', `${prog}.glsl`))
                if (src) {
                    slot.glsl = src
                    stageEntries.push({ stagePath: `glsl/${prog}.glsl`, language: 'glsl', program: prog, key: 'glsl', source: src })
                }
            } else if (isRecord(info)) {
                if (ownProp(info, 'v')) {
                    const src = readShaderSource(path.join(effectDir, 'glsl', `${prog}.vert`))
                    if (src) {
                        slot.vertex = src
                        stageEntries.push({ stagePath: `glsl/${prog}.vert`, language: 'glsl', program: prog, key: 'vertex', source: src })
                    }
                }
                if (ownProp(info, 'f')) {
                    const src = readShaderSource(path.join(effectDir, 'glsl', `${prog}.frag`))
                    if (src) {
                        slot.fragment = src
                        stageEntries.push({ stagePath: `glsl/${prog}.frag`, language: 'glsl', program: prog, key: 'fragment', source: src })
                    }
                }
            }
        }
    }

    // Load WGSL shaders
    const rawWgsl = ownProp(effectManifest, 'wgsl')
    if (rawWgsl !== undefined && rawWgsl !== null) {
        if (!isRecord(rawWgsl)) {
            throw new TypeError(`${effectId}: manifest wgsl map must be a plain object`)
        }
        for (const [prog, info] of Object.entries(rawWgsl)) {
            const slot = ensureShaderSlot(prog)

            if (info === 1 || info === 'combined') {
                const src = readShaderSource(path.join(effectDir, 'wgsl', `${prog}.wgsl`))
                if (src) {
                    slot.wgsl = src
                    stageEntries.push({ stagePath: `wgsl/${prog}.wgsl`, language: 'wgsl', program: prog, key: 'wgsl', source: src })
                }
            }
        }
    }

    // Resolve declared shared/#include dependencies before shader minification
    // and inlining so built bundles carry expanded source with no runtime fetch.
    const rawIncludes = ownProp(effectManifest, 'includes')
    if (rawIncludes !== undefined && rawIncludes !== null && !Array.isArray(rawIncludes)) {
        throw new TypeError(`${effectId}: manifest includes must be an array`)
    }
    const declaredIncludes = Array.isArray(rawIncludes) ? rawIncludes : []
    if (declaredIncludes.length > 0) {
        const sharedFileMap = new Map()
        const sharedBase = path.join(sharedRoot, 'shared')
        const hasSharedDir = isDirectory(sharedBase)
        const resolvedSharedRoot = hasSharedDir
            ? fs.realpathSync(sharedBase)
            : path.resolve(sharedBase)
        for (let i = 0; i < declaredIncludes.length; i++) {
            const inc = Object.hasOwn(declaredIncludes, i) ? declaredIncludes[i] : undefined
            if (typeof inc !== 'string' || !inc.startsWith('shared/') || inc.includes('\0') || inc.includes('\\')) {
                throw new Error(`${effectId}: invalid shared shader include path: ${formatDiagValue(inc)}`)
            }
            const fullPath = path.resolve(resolvedSharedRoot, inc.slice('shared/'.length))
            if (!fullPath.startsWith(`${resolvedSharedRoot}${path.sep}`)) {
                throw new Error(`${effectId}: invalid shared shader include path: ${formatDiagValue(inc)}`)
            }
            if (!hasSharedDir || !isRegularFile(fullPath)) {
                throw new Error(`${effectId}: missing shared shader shaders/${inc}`)
            }
            const realFullPath = fs.realpathSync(fullPath)
            if (!realFullPath.startsWith(`${resolvedSharedRoot}${path.sep}`)) {
                throw new Error(`${effectId}: invalid shared shader include path: ${formatDiagValue(inc)}`)
            }
            sharedFileMap.set(inc, new Uint8Array(fs.readFileSync(realFullPath)))
        }
        const resolved = resolvePackageIncludes({
            stageEntries,
            declaredIncludes,
            fileMap: sharedFileMap,
        })
        if (resolved.diagnostics.length > 0) {
            const detail = resolved.diagnostics.map((d) => `${d.message} (${d.path})`).join('; ')
            throw new Error(`${effectId}: shader include resolution failed: ${detail}`)
        }
        for (const entry of stageEntries) {
            shaders[entry.program][entry.key] = resolved.expandedByStagePath.get(entry.stagePath)
        }
    }

    if (minifyShaders) {
        for (const stages of Object.values(shaders)) {
            for (const [stageKey, src] of Object.entries(stages)) {
                stages[stageKey] = maybeMinify(src)
            }
        }
    }

    return shaders
}

/**
 * Calculate relative path from temp dir to target
 */
function relPath(tempDir, target) {
    const resolvedTemp = fs.existsSync(tempDir) ? fs.realpathSync(tempDir) : path.resolve(tempDir)
    const resolvedTarget = fs.existsSync(target) ? fs.realpathSync(target) : path.resolve(target)
    return path.relative(resolvedTemp, resolvedTarget).replace(/\\/g, '/')
}

/**
 * Load effect definition at build time
 */
async function loadEffectDefinition(namespace, effectName, effectsRoot = effectsDir) {
    const effectDir = path.join(effectsRoot, namespace, effectName)
    const definitionPath = path.join(effectDir, 'definition.js')

    if (!isRegularFile(definitionPath)) return null

    try {
        const module = await import(pathToFileURL(definitionPath).href)
        let effectDef = module.default

        // Handle class-based effects (like Text which extends Effect)
        // If it's a class (function), instantiate it
        if (typeof effectDef === 'function') {
            effectDef = new effectDef()
        }

        return effectDef
    } catch (e) {
        console.warn(`  Warning: Could not load definition for ${namespace}/${effectName}: ${e.message}`)
        return null
    }
}

/**
 * Append Usage section to help content
 */
function appendUsageToHelp(helpContent, dslSource) {
    if (!helpContent || !dslSource) return helpContent

    // Add Usage section at the end
    return `${helpContent.trimEnd()}

## Usage

\`\`\`
${dslSource}
\`\`\`
`
}

/**
 * Generate a self-contained effect module with inlined shaders
 */
async function generateEffectModule(
    namespace,
    effectName,
    manifest,
    tempDir,
    minifyShaders,
    { effectsRoot = effectsDir, sharedRoot = shadersDir } = {}
) {
    const effectDir = path.join(effectsRoot, namespace, effectName)
    const definitionPath = relPath(tempDir, path.join(effectDir, 'definition.js'))
    const shaders = loadEffectShaders(namespace, effectName, manifest, minifyShaders, { effectsRoot, sharedRoot })

    // Load effect definition to generate DSL
    const effectDef = await loadEffectDefinition(namespace, effectName, effectsRoot)
    const dslSource = effectDef ? buildDslSource(effectDef) : ''

    // Read help content and append Usage section
    let helpContent = readHelpFile(namespace, effectName, effectsRoot)
    if (helpContent && dslSource) {
        helpContent = appendUsageToHelp(helpContent, dslSource)
    }

    const code = `
// Mini-bundle for effect: ${namespace}/${effectName}
// Contains definition + inlined shader sources + help

import effectDef from ${JSON.stringify(definitionPath)};

// Shader sources - inlined at build time
const SHADER_SOURCES = ${JSON.stringify(shaders, null, 2)};

// Help documentation - inlined at build time (includes auto-generated Usage)
export const help = ${helpContent ? JSON.stringify(helpContent) : 'null'};

// Apply shaders to effect definition
if (effectDef && Object.keys(SHADER_SOURCES).length > 0) {
    if (!effectDef.shaders) effectDef.shaders = {};
    for (const [prog, sources] of Object.entries(SHADER_SOURCES)) {
        effectDef.shaders[prog] = { ...sources };
    }
}

// Attach help to effect definition
if (effectDef && help) {
    effectDef.help = help;
}

// Export effect ID for registration
export const effectId = ${JSON.stringify(`${namespace}/${effectName}`)};
export const namespace = ${JSON.stringify(namespace)};
export const effectName = ${JSON.stringify(effectName)};

// Export the effect definition
export default effectDef;
`

    return code
}

/**
 * Build mini-bundle for a single effect
 */
export async function buildEffectBundle(
    namespace,
    effectName,
    manifest,
    minifyShaders,
    options = {}
) {
    if (!isSafeEffectSegment(namespace) || !isSafeEffectSegment(effectName)) {
        throw new TypeError('buildEffectBundle requires valid namespace and effectName identifiers')
    }
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('buildEffectBundle options must be a plain object')
    }
    const safeOptions = isRecord(options) ? options : {}
    const effectsRoot = ownOrDefault(safeOptions, 'effectsRoot', effectsDir)
    const sharedRoot = ownOrDefault(safeOptions, 'sharedRoot', shadersDir)
    const outRoot = ownOrDefault(safeOptions, 'outRoot', distDir)
    if (typeof effectsRoot !== 'string' || !effectsRoot.trim() || effectsRoot.includes('\0')) {
        throw new TypeError('buildEffectBundle requires a non-empty effectsRoot path without NUL bytes')
    }
    if (typeof sharedRoot !== 'string' || !sharedRoot.trim() || sharedRoot.includes('\0')) {
        throw new TypeError('buildEffectBundle requires a non-empty sharedRoot path without NUL bytes')
    }
    if (typeof outRoot !== 'string' || !outRoot.trim() || outRoot.includes('\0')) {
        throw new TypeError('buildEffectBundle requires a non-empty outRoot path without NUL bytes')
    }
    const effectDir = path.join(effectsRoot, namespace, effectName)
    assertNativeCatalogIfRetired(effectDir, {
        effectId: `${namespace}/${effectName}`,
    })
    if (!isDirectory(effectsRoot)) {
        throw new Error(`buildEffectBundle requires an existing effectsRoot directory (missing: ${effectsRoot})`)
    }
    if (!isRegularFile(path.join(effectDir, 'definition.js'))) {
        throw new Error(`${namespace}/${effectName}: missing effect definition file`)
    }
    const outRootStat = statOrNull(outRoot)
    if (outRootStat && !outRootStat.isDirectory()) {
        throw new Error(`buildEffectBundle outRoot exists and is not a directory: ${outRoot}`)
    }
    const outDir = path.join(outRoot, namespace)
    const outDirStat = statOrNull(outDir)
    if (outDirStat && !outDirStat.isDirectory()) {
        throw new Error(`buildEffectBundle output directory path exists and is not a directory: ${outDir}`)
    }

    const tempRoot = path.join(outRoot, '.temp')
    const tempRootStat = statOrNull(tempRoot)
    if (tempRootStat && !tempRootStat.isDirectory()) {
        throw new Error(`buildEffectBundle temp directory path exists and is not a directory: ${tempRoot}`)
    }
    const tempDir = path.join(tempRoot, namespace)
    const banner = `/* ${namespace}/${effectName} */`
    const outfile = path.join(outDir, `${effectName}.js`)
    const outfileStat = statOrNull(outfile)
    if (outfileStat && !outfileStat.isFile()) {
        throw new Error(`buildEffectBundle output file path exists and is not a regular file: ${outfile}`)
    }

    // ESM build, minified (for dynamic import)
    try {
        fs.mkdirSync(tempDir, { recursive: true })

        const moduleCode = await generateEffectModule(namespace, effectName, manifest, tempDir, minifyShaders, {
            effectsRoot,
            sharedRoot,
        })
        const tempFile = path.join(tempDir, `${effectName}.entry.js`)
        fs.writeFileSync(tempFile, moduleCode)

        fs.mkdirSync(outDir, { recursive: true })

        await build({
            entryPoints: [tempFile],
            bundle: true,
            format: 'esm',
            platform: 'browser',
            target: ['es2020'],
            outfile,
            minify: true,
            legalComments: 'none',
            logLevel: 'warning',
            banner: { js: banner },
        })
        return outfile
    } finally {
        if (outRoot !== distDir) {
            cleanup(outRoot)
        }
    }
}

/**
 * Clean up temp files
 */
function cleanup(outRoot = distDir) {
    const tempDir = path.join(outRoot, '.temp')
    fs.rmSync(tempDir, { recursive: true, force: true })
}

export function copyEffectCatalogAssets(effectsRoot = effectsDir, outRoot = distDir) {
    const manifestSrc = path.join(effectsRoot, 'manifest.json')
    const manifestDest = path.join(outRoot, 'manifest.json')
    if (assertManifestCopyPaths(manifestSrc, manifestDest)) {
        fs.mkdirSync(outRoot, { recursive: true })
        const manifest = JSON.parse(fs.readFileSync(manifestSrc, 'utf8'))
        if (!isRecord(manifest)) {
            throw new Error('manifest.json root must be a JSON object')
        }
        for (const entry of Object.values(manifest)) {
            if (isRecord(entry)) delete entry.includes
        }
        fs.writeFileSync(manifestDest, `${JSON.stringify(manifest, null, 2)}\n`)
        console.log('  ✓ manifest.json written to effects bundle')
    }

    const stringCatalogs = fs.readdirSync(effectsRoot)
        .filter(f => /^strings\.[\w-]+\.json$/.test(f))
        .sort()
    if (stringCatalogs.length) {
        fs.mkdirSync(outRoot, { recursive: true })
        for (const f of stringCatalogs) {
            fs.copyFileSync(path.join(effectsRoot, f), path.join(outRoot, f))
        }
        console.log(`  ✓ ${stringCatalogs.length} effect-string catalog(s) copied to effects bundle`)
    }
    return { stringCatalogs }
}

export function parseBundleEffectsArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseBundleEffectsArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('parseBundleEffectsArgs entries must be strings')
        }
    }
    let specificNamespace = null
    let specificEffect = null
    let minifyShaders = false
    let effectsRoot = null
    let effectsTreeId = null
    let sharedRoot = null
    let outRoot = null
    const readFlagValue = (flag, i) => {
        const value = Object.hasOwn(argv, i + 1) ? argv[i + 1] : undefined
        if (value !== undefined && typeof value !== 'string') {
            throw new TypeError('parseBundleEffectsArgs entries must be strings')
        }
        if (typeof value !== 'string' || !value.trim() || value.startsWith('-') || value.includes('\0')) {
            throw new Error(`${flag} requires a value`)
        }
        return value
    }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--namespace') {
            if (specificNamespace !== null) {
                throw new Error('Duplicate option: --namespace')
            }
            const value = readFlagValue('--namespace', i)
            if (!isSafeEffectSegment(value)) {
                throw new Error(`Invalid --namespace value: ${value}`)
            }
            specificNamespace = value
            i++
        } else if (arg === '--effect') {
            if (specificEffect !== null) {
                throw new Error('Duplicate option: --effect')
            }
            const value = readFlagValue('--effect', i)
            if (!isSafeEffectSegment(value)) {
                throw new Error(`Invalid --effect value: ${value}`)
            }
            specificEffect = value
            i++
        } else if (arg === '--effects-root') {
            if (effectsRoot !== null) throw new Error('Duplicate option: --effects-root')
            effectsRoot = readFlagValue('--effects-root', i)
            i++
        } else if (arg === '--effects-tree') {
            if (effectsTreeId !== null) throw new Error('Duplicate option: --effects-tree')
            effectsTreeId = readFlagValue('--effects-tree', i)
            i++
        } else if (arg === '--shared-root') {
            if (sharedRoot !== null) throw new Error('Duplicate option: --shared-root')
            sharedRoot = readFlagValue('--shared-root', i)
            i++
        } else if (arg === '--out') {
            if (outRoot !== null) throw new Error('Duplicate option: --out')
            outRoot = readFlagValue('--out', i)
            i++
        } else if (arg === '--minify-shaders') {
            if (minifyShaders) {
                throw new Error('Duplicate option: --minify-shaders')
            }
            minifyShaders = true
        } else {
            throw new Error(`Unknown option: ${arg}`)
        }
    }
    if ((effectsRoot !== null) !== (effectsTreeId !== null)) {
        throw new Error('--effects-root and --effects-tree must be provided together')
    }
    const result = { specificNamespace, specificEffect, minifyShaders }
    if (effectsRoot !== null) result.effectsRoot = effectsRoot
    if (effectsTreeId !== null) result.effectsTreeId = effectsTreeId
    if (sharedRoot !== null) result.sharedRoot = sharedRoot
    if (outRoot !== null) result.outRoot = outRoot
    return result
}

/**
 * Main entry point
 */
async function main() {
    const parsed = parseBundleEffectsArgs(process.argv.slice(2))
    const { specificNamespace, specificEffect, minifyShaders } = parsed
    const effectsSpec = resolveEffectsRootOptions(
        parsed.effectsRoot !== undefined ? { effectsRoot: parsed.effectsRoot, effectsTreeId: parsed.effectsTreeId } : {},
        effectsDir,
        { gitCwd: repoRoot }
    )
    const activeEffectsRoot = effectsSpec.effectsRoot
    const activeSharedRoot = parsed.sharedRoot ?? shadersDir
    const activeOutRoot = parsed.outRoot ?? distDir
    const activeManifestPath = path.join(activeEffectsRoot, 'manifest.json')

    console.log('Building effect mini-bundles with esbuild...')
    console.log(`  - inlined shader minification: ${minifyShaders ? 'on' : 'off'}`)

    // Read manifest
    if (!isRegularFile(activeManifestPath)) {
        console.error(`Manifest not found: ${activeManifestPath}`)
        console.error('Run: node shaders/scripts/generate-manifest.js')
        process.exit(1)
    }
    const manifest = JSON.parse(fs.readFileSync(activeManifestPath, 'utf8'))
    if (!isRecord(manifest)) {
        throw new Error('manifest.json root must be a JSON object')
    }

    // Ensure output directory exists
    fs.mkdirSync(activeOutRoot, { recursive: true })

    // Discover namespaces and effects
    const allNamespaces = discoverNamespaces(activeEffectsRoot)
    const namespacesToBuild = specificNamespace ? [specificNamespace] : allNamespaces

    let builtEffects = 0

    try {
        for (const ns of namespacesToBuild) {
            const effects = discoverEffects(ns, activeEffectsRoot)
            const effectsToBuild = specificEffect
                ? effects.filter(e => e === specificEffect)
                : effects

            if (effectsToBuild.length === 0) continue
            console.log(`\nBuilding ${ns}/ (${effectsToBuild.length} effects)...`)

            for (const effectName of effectsToBuild) {
                await buildEffectBundle(ns, effectName, manifest, minifyShaders, {
                    effectsRoot: activeEffectsRoot,
                    sharedRoot: activeSharedRoot,
                    outRoot: activeOutRoot,
                })
                builtEffects++
                process.stdout.write(`  ✓ ${effectName}\n`)
            }
        }

        if (!specificNamespace && !specificEffect) {
            copyEffectCatalogAssets(activeEffectsRoot, activeOutRoot)
        } else if (builtEffects === 0) {
            throw new Error(`No effects matched ${specificNamespace ?? '*'}/${specificEffect ?? '*'}`)
        }

        console.log(`\n✓ Built ${builtEffects} effect bundles in ${activeOutRoot}`)

        // Summary by namespace
        for (const ns of namespacesToBuild) {
            const outDir = path.join(activeOutRoot, ns)
            if (!isDirectory(outDir)) continue

            const files = fs.readdirSync(outDir)
                .filter(f => f.endsWith('.js') && isRegularFile(path.join(outDir, f)))
            const totalSize = files.reduce((sum, f) => {
                return sum + fs.statSync(path.join(outDir, f)).size
            }, 0)
            console.log(`  - ${ns}/: ${files.length} effects (${(totalSize / 1024).toFixed(1)} KB total)`)
        }

    } finally {
        cleanup(activeOutRoot)
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    main().catch((err) => {
        console.error(err)
        process.exit(1)
    })
}
