#!/usr/bin/env node
/**
 * Build a self-contained Noisemaker CLI bundle for Node environments.
 * Produces an executable script and Windows shim under dist/cli/.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const entryPoint = path.join(repoRoot, 'js', 'bin', 'noisemaker-js')
const cliDistDir = path.join(repoRoot, 'dist', 'cli')
const presetsDslPath = path.join(repoRoot, 'share', 'dsl', 'presets.dsl')

export function stripCliShebang(code) {
  if (typeof code !== 'string') return ''
  if (!code.startsWith('#!')) return code
  const firstNewline = code.indexOf('\n')
  return firstNewline === -1 ? '' : code.slice(firstNewline + 1)
}

export function parseBuildCliArgs(args = []) {
  if (!Array.isArray(args)) {
    throw new TypeError('parseBuildCliArgs requires an argument array')
  }
  for (let i = 0; i < args.length; i++) {
    if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
      throw new TypeError('parseBuildCliArgs entries must be strings')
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
    throw new TypeError(`buildCli ${label} must be a non-empty string without NUL bytes`)
  }
  return value
}

export async function buildCli(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('buildCli options must be an object')
  }
  const targetEntryPoint = assertPathOption(
    Object.hasOwn(options, 'entryPoint') ? options.entryPoint : entryPoint,
    'entryPoint',
  )
  const targetCliDistDir = assertPathOption(
    Object.hasOwn(options, 'cliDistDir') ? options.cliDistDir : cliDistDir,
    'cliDistDir',
  )
  const targetPresetsDslPath = assertPathOption(
    Object.hasOwn(options, 'presetsDslPath') ? options.presetsDslPath : presetsDslPath,
    'presetsDslPath',
  )

  const entryStat = statOrNull(targetEntryPoint)
  if (!entryStat) {
    throw new Error(`Noisemaker CLI entry not found at ${targetEntryPoint}`)
  }
  if (!entryStat.isFile()) {
    throw new Error(`Noisemaker CLI entry must be a regular file: ${targetEntryPoint}`)
  }

  const presetsStat = statOrNull(targetPresetsDslPath)
  if (!presetsStat) {
    throw new Error(`Preset DSL source missing at ${targetPresetsDslPath}`)
  }
  if (!presetsStat.isFile()) {
    throw new Error(`Preset DSL source must be a regular file: ${targetPresetsDslPath}`)
  }

  const distStat = statOrNull(targetCliDistDir)
  if (distStat && !distStat.isDirectory()) {
    throw new Error(`buildCli cliDistDir exists and is not a directory: ${targetCliDistDir}`)
  }

  const bundleOut = path.join(targetCliDistDir, 'noisemaker-bundle.cjs')
  const resolvedEntry = canonicalPath(targetEntryPoint)
  const resolvedPresets = canonicalPath(targetPresetsDslPath)
  const resolvedOut = canonicalPath(bundleOut)
  if (resolvedOut === resolvedEntry || resolvedOut === resolvedPresets) {
    throw new Error(`buildCli output path must not match input path: ${bundleOut}`)
  }
  const outStat = statOrNull(bundleOut)
  if (outStat && outStat.isDirectory()) {
    throw new Error(`buildCli output path must not be a directory: ${bundleOut}`)
  }

  const presetsSource = fs.readFileSync(targetPresetsDslPath, 'utf8')
  fs.mkdirSync(targetCliDistDir, { recursive: true })

  // Note: No shebang banner for SEA bundles - they don't execute as scripts
  const banner = [
    '/*',
    ' * Noisemaker CLI bundle',
    ` * Built on ${new Date().toISOString()}`,
    ' */',
  ].join('\n')

  await build({
    entryPoints: [targetEntryPoint],
    bundle: true,
    platform: 'node',
    target: ['node20'],
    format: 'cjs',
    outfile: bundleOut,
    banner: { js: banner },
    define: {
      __NOISEMAKER_DISABLE_EFFECT_VALIDATION__: 'true',
      // Define placeholder for DSL - will be replaced with actual embedded DSL after build
      NOISEMAKER_PRESETS_DSL: '"__PLACEHOLDER__"',
    },
    legalComments: 'none',
    logLevel: 'info',
    logOverride: {
      'empty-import-meta': 'silent',
    },
  })

  // Embed presets DSL into bundle for SEA
  let bundleCode = fs.readFileSync(bundleOut, 'utf-8')

  // Strip any shebang that esbuild might have preserved from entry point
  bundleCode = stripCliShebang(bundleCode)

  const encoded = Buffer.from(presetsSource).toString('base64')
  const wrappedCode = `process.env.NOISEMAKER_EMBEDDED_DSL = '${encoded}';\n${bundleCode}`
  fs.writeFileSync(bundleOut, wrappedCode, 'utf-8')

  console.log('✓ Built Noisemaker CLI bundle with embedded DSL in dist/cli/')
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
    parseBuildCliArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err?.message || String(err))
    process.exit(2)
  }
  buildCli().catch((err) => {
    console.error(err?.message || err)
    process.exit(1)
  })
}
