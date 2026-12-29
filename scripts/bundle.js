#!/usr/bin/env node
/**
 * Build single-file Noisemaker bundles with esbuild.
 * Produces IIFE, minified, and ESM outputs with presets inlined.
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { build } from 'esbuild'
import { execFileSync } from 'child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const entryPoint = path.join(repoRoot, 'js', 'noisemaker', 'index.js')
const distDir = path.join(repoRoot, 'dist')
const presetsDslPath = path.join(repoRoot, 'share', 'dsl', 'presets.dsl')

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

export function parseBundleArgs(args = []) {
  if (!Array.isArray(args)) {
    throw new TypeError('parseBundleArgs requires an argument array')
  }
  for (let i = 0; i < args.length; i++) {
    if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
      throw new TypeError('parseBundleArgs entries must be strings')
    }
    if (args[i].includes('\0')) {
      throw new Error('CLI arguments must not contain NUL bytes')
    }
  }
  if (args.length > 0) {
    throw new Error(`Unknown argument: ${args[0]}`)
  }
  return {}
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

function assertPathOption(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new TypeError(`buildBundle ${label} must be a non-empty string without NUL bytes`)
  }
  return value
}

export async function buildBundle(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('buildBundle options must be an object')
  }
  const targetEntryPoint = assertPathOption(
    Object.hasOwn(options, 'entryPoint') ? options.entryPoint : entryPoint,
    'entryPoint',
  )
  const targetDistDir = assertPathOption(
    Object.hasOwn(options, 'distDir') ? options.distDir : distDir,
    'distDir',
  )
  const targetPresetsDslPath = assertPathOption(
    Object.hasOwn(options, 'presetsDslPath') ? options.presetsDslPath : presetsDslPath,
    'presetsDslPath',
  )

  const entryStat = statOrNull(targetEntryPoint)
  if (!entryStat) {
    throw new Error(`Bundle entry point not found: ${targetEntryPoint}`)
  }
  if (!entryStat.isFile()) {
    throw new Error(`Bundle entry point must be a regular file: ${targetEntryPoint}`)
  }
  const presetsStat = statOrNull(targetPresetsDslPath)
  if (!presetsStat) {
    throw new Error(`Preset DSL source not found: ${targetPresetsDslPath}`)
  }
  if (!presetsStat.isFile()) {
    throw new Error(`Preset DSL source must be a regular file: ${targetPresetsDslPath}`)
  }
  const distStat = statOrNull(targetDistDir)
  if (distStat && !distStat.isDirectory()) {
    throw new Error(`buildBundle distDir exists and is not a directory: ${targetDistDir}`)
  }

  const outputNames = [
    'noisemaker.bundle.js',
    'noisemaker.min.js',
    'noisemaker.esm.js',
    'noisemaker.cjs',
  ]
  const outputFiles = outputNames.map((name) => path.join(targetDistDir, name))
  const resolvedEntry = canonicalPath(targetEntryPoint)
  const resolvedPresets = canonicalPath(targetPresetsDslPath)
  for (const outPath of outputFiles) {
    const resolvedOut = canonicalPath(outPath)
    if (resolvedOut === resolvedEntry || resolvedOut === resolvedPresets) {
      throw new Error(`buildBundle output path must not match input path: ${outPath}`)
    }
    const outStat = statOrNull(outPath)
    if (outStat && outStat.isDirectory()) {
      throw new Error(`buildBundle output path must not be a directory: ${outPath}`)
    }
  }

  const presetsSource = fs.readFileSync(targetPresetsDslPath, 'utf8')
  fs.mkdirSync(targetDistDir, { recursive: true })

  const banner = `/**
 * Noisemaker.js - Procedural Noise Generation
 * Copyright (c) 2017-${new Date().getFullYear()} Noise Factor LLC. https://noisefactor.io/
 * SPDX-License-Identifier: MIT
 * Build: ${getGitBuildInfo()}
 * Date: ${new Date().toISOString()}
 */`

  const sharedOptions = {
    entryPoints: [targetEntryPoint],
    bundle: true,
    platform: 'browser',
    target: ['es2020'],
    define: {
      NOISEMAKER_PRESETS_DSL: JSON.stringify(presetsSource),
      __NOISEMAKER_DISABLE_EFFECT_VALIDATION__: 'true',
    },
    // Mark Node.js built-ins as external so dynamic imports in setPresetsPath
    // don't break browser bundling (the function is Node-only anyway)
    external: ['node:fs', 'node:path'],
    legalComments: 'none',
    logLevel: 'warning',
    logOverride: {
      'empty-import-meta': 'silent',  // Expected: import.meta is replaced by define
    },
  }

  console.log('Bundling Noisemaker with esbuild...')

  await build({
    ...sharedOptions,
    format: 'iife',
    globalName: 'Noisemaker',
    outfile: outputFiles[0],
    minify: false,
    banner: { js: banner },
  })

  await build({
    ...sharedOptions,
    format: 'iife',
    globalName: 'Noisemaker',
    outfile: outputFiles[1],
    minify: true,
    banner: { js: banner },
  })

  await build({
    ...sharedOptions,
    format: 'esm',
    outfile: outputFiles[2],
    minify: false,
    banner: { js: banner },
  })

  await build({
    ...sharedOptions,
    format: 'cjs',
    outfile: outputFiles[3],
    minify: false,
    banner: { js: banner },
  })

  console.log('✓ Bundles written to dist/')
  console.log('  - noisemaker.bundle.js')
  console.log('  - noisemaker.min.js')
  console.log('  - noisemaker.esm.js')
  console.log('  - noisemaker.cjs')
}

export function isDirectEntry(argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isDirectEntry()) {
  try {
    parseBundleArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err?.message || String(err))
    process.exit(2)
  }
  buildBundle().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
