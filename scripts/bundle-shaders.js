#!/usr/bin/env node
/**
 * Build Noisemaker Shader core bundle with esbuild.
 *
 * Produces a core runtime bundle with shared data (palettes, etc.) inlined,
 * plus mini-bundles for each effect.
 *
 * Output structure:
 *   dist/shaders/
 *     noisemaker-shaders-core.esm.js       - Core runtime + UI libraries (ESM)
 *     noisemaker-shaders-core.min.js       - Core runtime + UI libraries (minified IIFE)
 *   dist/effects/{namespace}/{effectName}.js - Per-effect mini-bundles
 *
 * Usage:
 *   node scripts/bundle-shaders.js [--minify-shaders]
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { build } from 'esbuild'
import { execFileSync } from 'child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const shadersDir = path.join(repoRoot, 'shaders')
const srcDir = path.join(shadersDir, 'src')
const demoDir = path.join(repoRoot, 'demo', 'shaders', 'lib')
const distDir = path.join(repoRoot, 'dist', 'shaders')

/**
 * Get git hash (first 8 chars) with dirty indicator
 */
function getGitBuildInfo() {
    try {
        const hash = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim().slice(0, 8)
        const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim() !== ''
        return hash + (dirty ? ' (dirty)' : '')
    } catch {
        return 'unknown'
    }
}

/**
 * Calculate relative path from temp dir to target
 */
function relPath(target) {
    const tempDir = path.join(distDir, '.temp')
    return path.relative(tempDir, target).replace(/\\/g, '/')
}

/**
 * Generate the core runtime entry point (includes CanvasRenderer and UI libraries)
 * @param {Function} [pathOf] - The import path of a source file, from where the
 *   module is written; relative to the build's temp directory by default
 */
function hasControlChars(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i)
        if (code <= 0x1f || code === 0x7f) return true
    }
    return false
}

export function generateCoreModule(pathOf = relPath) {
    if (typeof pathOf !== 'function') {
        throw new TypeError('generateCoreModule requires a pathOf function')
    }
    const resolveImport = (target) => {
        const resolved = pathOf(target)
        if (typeof resolved !== 'string' || !resolved.trim() || hasControlChars(resolved)) {
            throw new TypeError('pathOf must return a non-empty import path string without control characters')
        }
        return JSON.stringify(resolved)
    }
    const srcPath = resolveImport(path.join(srcDir, 'index.js'))
    const demoUiPath = resolveImport(path.join(demoDir, 'demo-ui.js'))
    const programStatePath = resolveImport(path.join(demoDir, 'program-state.js'))
    const emitterPath = resolveImport(path.join(demoDir, 'emitter.js'))
    const dslUtilsPath = resolveImport(path.join(demoDir, 'dsl-utils.js'))
    const effectSelectPath = resolveImport(path.join(demoDir, 'effect-select.js'))
    const toggleSwitchPath = resolveImport(path.join(demoDir, 'toggle-switch.js'))
    return `
// Noisemaker Shader Runtime - Core Module
// Includes: Core runtime + CanvasRenderer + UIController + ProgramState + EffectSelect + ToggleSwitch

// Core runtime exports
export * from ${srcPath};

// Demo UI exports
export * from ${demoUiPath};

// ProgramState and supporting utilities
export { ProgramState } from ${programStatePath};
export { Emitter } from ${emitterPath};
export { extractEffectsFromDsl } from ${dslUtilsPath};

// UI components
export { EffectSelect } from ${effectSelectPath};
export { ToggleSwitch } from ${toggleSwitchPath};
`
}

/**
 * Build the core runtime bundle (includes all UI libraries)
 */
async function buildCoreBundle() {
    const tempDir = path.join(distDir, '.temp')
    fs.mkdirSync(tempDir, { recursive: true })

    const tempFile = path.join(tempDir, 'core.js')
    fs.writeFileSync(tempFile, generateCoreModule())

    const banner = `/**
 * Noisemaker Shaders - Core Runtime
 * Includes: CanvasRenderer + UIController + EffectSelect
 * Copyright (c) 2017-${new Date().getFullYear()} Noise Factor LLC. https://noisefactor.io/
 * SPDX-License-Identifier: MIT
 * Build: ${getGitBuildInfo()}
 * Date: ${new Date().toISOString()}
 */`

    const sharedOptions = {
        entryPoints: [tempFile],
        bundle: true,
        platform: 'browser',
        target: ['es2020'],
        legalComments: 'none',
        logLevel: 'warning',
    }

    // ESM build
    await build({
        ...sharedOptions,
        format: 'esm',
        outfile: path.join(distDir, 'noisemaker-shaders-core.esm.js'),
        minify: false,
        banner: { js: banner },
    })

    // Minified ESM build
    await build({
        ...sharedOptions,
        format: 'esm',
        outfile: path.join(distDir, 'noisemaker-shaders-core.esm.min.js'),
        minify: true,
        banner: { js: banner },
    })

    // Minified IIFE build
    await build({
        ...sharedOptions,
        format: 'iife',
        globalName: 'NoisemakerShadersCore',
        outfile: path.join(distDir, 'noisemaker-shaders-core.min.js'),
        minify: true,
        banner: { js: banner },
    })

    console.log('  ✓ core (runtime + CanvasRenderer + UIController + ProgramState + EffectSelect)')
}

/**
 * Clean up temp files
 */
function cleanup() {
    const tempDir = path.join(distDir, '.temp')
    if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true })
    }
}

export function parseBundleShadersArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseBundleShadersArgs requires an argument array')
    }
    let minifyShaders = false
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseBundleShadersArgs entries must be strings')
        }
        const arg = args[i]
        if (arg === '--minify-shaders') {
            if (minifyShaders) {
                throw new Error('Duplicate argument: --minify-shaders')
            }
            minifyShaders = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return { minifyShaders }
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

/**
 * Main entry point
 */
async function main() {
    let minifyShaders
    try {
        ;({ minifyShaders } = parseBundleShadersArgs(process.argv.slice(2)))
    } catch (err) {
        console.error(err?.message || String(err))
        process.exit(2)
    }

    console.log('Bundling Noisemaker Shaders with esbuild...')

    // Ensure output directory exists
    fs.mkdirSync(distDir, { recursive: true })

    try {
        // Build core runtime (includes all UI libraries)
        console.log('\nBuilding core runtime...')
        await buildCoreBundle()

        // Copy manifest to dist/shaders/effects/ for bundle mode, omitting build-time
        // `includes` because effect mini-bundles already inline expanded shared shaders.
        const manifestSrc = path.join(shadersDir, 'effects', 'manifest.json')
        const manifestDestDir = path.join(distDir, 'effects')
        const manifestDest = path.join(manifestDestDir, 'manifest.json')
        if (assertManifestCopyPaths(manifestSrc, manifestDest)) {
            fs.mkdirSync(manifestDestDir, { recursive: true })
            const manifest = JSON.parse(fs.readFileSync(manifestSrc, 'utf8'))
            if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
                throw new Error('manifest.json root must be a JSON object')
            }
            for (const entry of Object.values(manifest)) {
                if (entry && typeof entry === 'object' && !Array.isArray(entry)) delete entry.includes
            }
            fs.writeFileSync(manifestDest, `${JSON.stringify(manifest, null, 2)}\n`)
            console.log('  ✓ manifest.json copied to dist/shaders/effects/')
        }

        // Copy effect-string catalogs (strings.<locale>.json) alongside the manifest
        // so consumers can fetch them from the same CDN path via renderer.setLocale().
        const stringCatalogs = fs.readdirSync(path.join(shadersDir, 'effects'))
            .filter(f => /^strings\.[\w-]+\.json$/.test(f))
        if (stringCatalogs.length) {
            fs.mkdirSync(manifestDestDir, { recursive: true })
            for (const f of stringCatalogs) {
                fs.copyFileSync(path.join(shadersDir, 'effects', f), path.join(manifestDestDir, f))
            }
            console.log(`  ✓ ${stringCatalogs.length} effect-string catalog(s) copied to dist/shaders/effects/`)
        }

        // Copy mesh OBJ files into dist/shaders/ so they deploy with the existing rsync
        const meshSrcDir = path.join(repoRoot, 'share', 'meshes')
        const meshDestDir = path.join(distDir, 'share', 'meshes')
        if (fs.existsSync(meshSrcDir)) {
            fs.mkdirSync(meshDestDir, { recursive: true })
            const objFiles = fs.readdirSync(meshSrcDir).filter(f => f.endsWith('.obj'))
            for (const f of objFiles) {
                fs.copyFileSync(path.join(meshSrcDir, f), path.join(meshDestDir, f))
            }
            console.log(`  ✓ ${objFiles.length} mesh OBJ files copied to dist/share/meshes/`)
        }

        console.log('\n✓ Shader bundle written to dist/shaders/')

        // List output files
        const outputs = fs.readdirSync(distDir)
            .filter(f => f.endsWith('.js'))
            .sort()
        for (const f of outputs) {
            const stats = fs.statSync(path.join(distDir, f))
            const sizeKb = (stats.size / 1024).toFixed(1)
            console.log(`  - ${f} (${sizeKb} KB)`)
        }

        // Build effect mini-bundles
        console.log('\nBuilding effect mini-bundles...')
        const bundleEffectsPath = path.join(__dirname, 'bundle-effects.js')
        execFileSync(
            process.execPath,
            [bundleEffectsPath, ...(minifyShaders ? ['--minify-shaders'] : [])],
            { stdio: 'inherit' }
        )

    } finally {
        cleanup()
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

// Build only when run as a script, so that a test can read the core module.
if (isDirectEntry()) {
    main().catch((err) => {
        console.error(err)
        cleanup()
        process.exit(1)
    })
}
