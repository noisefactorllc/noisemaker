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
    throw new Error(`Unknown argument: ${args[i]}`)
  }
  return {}
}

export async function buildCli() {
  if (!fs.existsSync(entryPoint)) {
    throw new Error(`Noisemaker CLI entry not found at ${entryPoint}`)
  }

  if (!fs.existsSync(presetsDslPath)) {
    throw new Error(`Preset DSL source missing at ${presetsDslPath}`)
  }

  const presetsSource = fs.readFileSync(presetsDslPath, 'utf8')
  fs.mkdirSync(cliDistDir, { recursive: true })

  // Note: No shebang banner for SEA bundles - they don't execute as scripts
  const banner = [
    '/*',
    ' * Noisemaker CLI bundle',
    ` * Built on ${new Date().toISOString()}`,
    ' */',
  ].join('\n')

  const bundleOut = path.join(cliDistDir, 'noisemaker-bundle.cjs')

  await build({
    entryPoints: [entryPoint],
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

function isDirectEntry(argv1 = process.argv[1]) {
  if (!argv1) return false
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
