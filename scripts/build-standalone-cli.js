#!/usr/bin/env node
/**
 * Build standalone Noisemaker CLI executables using Node.js SEA (Single Executable Apps).
 * Produces true native binaries for the current platform.
 */

import { readFile, writeFile, mkdir, chmod, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
  return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function resolvePostjectCliPath() {
  const pkgPath = require.resolve('postject/package.json')
  const pkgDir = dirname(pkgPath)
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const bin = ownProp(pkg, 'bin')
  const binRel = typeof bin === 'string' ? bin : ownProp(bin, 'postject')
  if (typeof binRel !== 'string' || !binRel.trim() || binRel.includes('\0')) {
    throw new Error('postject package.json does not declare a CLI entry')
  }
  const resolved = resolve(pkgDir, binRel)
  const rel = relative(pkgDir, resolved)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error('postject CLI entry escapes package directory')
  }
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    throw new Error(`postject CLI entry is not a regular file: ${resolved}`)
  }
  return resolved
}

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const repoRoot = join(__dirname, '..')

const PLATFORMS = [
  { os: 'linux', arch: 'x64', ext: '' },
  { os: 'linux', arch: 'arm64', ext: '' },
  { os: 'darwin', arch: 'x64', ext: '' },
  { os: 'darwin', arch: 'arm64', ext: '' },
  { os: 'win32', arch: 'x64', ext: '.exe' },
]

export function stripShebang(code) {
  if (typeof code !== 'string') return ''
  if (!code.startsWith('#!')) return code
  const firstNewline = code.indexOf('\n')
  return firstNewline === -1 ? '' : code.substring(firstNewline + 1)
}

export function parseBuildStandaloneCliArgs(args = []) {
  if (!Array.isArray(args)) {
    throw new TypeError('parseBuildStandaloneCliArgs requires an argument array')
  }
  for (let i = 0; i < args.length; i++) {
    if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
      throw new TypeError('parseBuildStandaloneCliArgs entries must be strings')
    }
  }
  if (args.length > 0) {
    throw new Error(`Unknown argument: ${args[0]}`)
  }
  return {}
}

export async function createSEAConfig(entryPath, blobPath, configPath = join(repoRoot, 'dist', 'cli', 'sea-config.json')) {
  if (typeof entryPath !== 'string' || !entryPath.trim() || entryPath.includes('\0')) {
    throw new TypeError('createSEAConfig requires a non-empty entryPath string without NUL bytes')
  }
  if (typeof blobPath !== 'string' || !blobPath.trim() || blobPath.includes('\0')) {
    throw new TypeError('createSEAConfig requires a non-empty blobPath string without NUL bytes')
  }
  if (typeof configPath !== 'string' || !configPath.trim() || configPath.includes('\0')) {
    throw new TypeError('createSEAConfig requires a non-empty configPath string without NUL bytes')
  }
  const resolvedEntry = resolve(entryPath)
  const resolvedBlob = resolve(blobPath)
  const resolvedConfig = resolve(configPath)
  if (resolvedEntry === resolvedConfig) {
    throw new Error(`createSEAConfig configPath must not match entryPath: ${configPath}`)
  }
  if (resolvedEntry === resolvedBlob) {
    throw new Error(`createSEAConfig blobPath must not match entryPath: ${blobPath}`)
  }
  if (resolvedBlob === resolvedConfig) {
    throw new Error(`createSEAConfig blobPath must not match configPath: ${blobPath}`)
  }
  const entryStat = await stat(entryPath)
  if (typeof entryStat?.isFile === 'function' && !entryStat.isFile()) {
    throw new Error(`createSEAConfig entryPath must be a regular file: ${entryPath}`)
  }
  for (const [label, targetPath] of [['blobPath', blobPath], ['configPath', configPath]]) {
    let targetStat = null
    try {
      targetStat = await stat(targetPath)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    if (targetStat && typeof targetStat.isFile === 'function' && !targetStat.isFile()) {
      throw new Error(`createSEAConfig ${label} must be a regular file: ${targetPath}`)
    }
  }
  // Strip shebang from bundle - it's invalid in SEA context
  const originalCode = await readFile(entryPath, 'utf-8')
  const bundleCode = stripShebang(originalCode)
  if (bundleCode !== originalCode) {
    await writeFile(entryPath, bundleCode, 'utf-8')
    console.log('  Stripped shebang from bundle for SEA compatibility')
  }

  const config = {
    main: entryPath,
    output: blobPath,
    disableExperimentalSEAWarning: true,
  }

  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, JSON.stringify(config, null, 2))
  return configPath
}

async function buildPlatform(platform) {
  const distDir = join(repoRoot, 'dist', 'cli')
  const platformDir = join(distDir, `${platform.os}-${platform.arch}`)
  await mkdir(platformDir, { recursive: true })

  const bundlePath = join(distDir, 'noisemaker-bundle.cjs')
  const blobPath = join(distDir, 'sea-prep.blob')
  const outputPath = join(platformDir, `noisemaker${platform.ext}`)

  console.log(`Building SEA for ${platform.os}-${platform.arch}...`)

  // Create SEA config
  const configPath = await createSEAConfig(bundlePath, blobPath)

  // Generate SEA blob
  execFileSync(process.execPath, ['--experimental-sea-config', configPath], {
    cwd: repoRoot,
    stdio: 'inherit',
  })

  // Copy appropriate Node binary
  let nodeBinaryPath
  if (platform.os === process.platform && platform.arch === process.arch) {
    // Current platform - use runtime Node
    nodeBinaryPath = process.execPath
  } else {
    // Cross-platform build would require pre-downloaded Node binaries
    throw new Error(
      `Cross-platform builds not yet supported. ` +
      `Build on ${platform.os}-${platform.arch} to create that binary.`
    )
  }

  // Use cp command to preserve permissions and avoid EACCES
  const cpResult = spawnSync('cp', [nodeBinaryPath, outputPath], { stdio: 'inherit' })
  if (cpResult.status !== 0) {
    throw new Error(`Failed to copy Node binary: exit code ${cpResult.status}`)
  }

  // Ensure output is writable for postject
  await chmod(outputPath, 0o755)

  // On macOS, remove signature before injection
  if (platform.os === 'darwin') {
    try {
      execFileSync('codesign', ['--remove-signature', outputPath], { cwd: repoRoot, stdio: 'pipe' })
    } catch {
      // Signature removal may fail if binary is unsigned; that's fine
    }
  }

  // Inject SEA blob using postject directly via the current Node binary so
  // Windows does not require a shell to launch npx.cmd.
  const sentinelFuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
  const postjectArgs = [
    resolvePostjectCliPath(),
    outputPath,
    'NODE_SEA_BLOB',
    blobPath,
    '--sentinel-fuse',
    sentinelFuse,
    ...(platform.os === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : []),
  ]

  execFileSync(process.execPath, postjectArgs, { cwd: repoRoot, stdio: 'inherit' })

  // Sign binary on macOS
  if (platform.os === 'darwin') {
    try {
      execFileSync('codesign', ['--sign', '-', outputPath], { cwd: repoRoot, stdio: 'inherit' })
    } catch {
      console.warn('Warning: codesign failed (this is expected in CI)')
    }
  }

  // Make executable on Unix
  if (platform.ext === '') {
    await chmod(outputPath, 0o755)
  }

  console.log(`✓ ${platform.os}-${platform.arch} build complete`)
}

async function buildStandalone() {
  console.log('Building standalone executables with Node SEA...')

  const distDir = join(repoRoot, 'dist', 'cli')
  const bundlePath = join(distDir, 'noisemaker-bundle.cjs')

  if (!existsSync(bundlePath) || !statSync(bundlePath).isFile()) {
    throw new Error('Run npm run build:cli first to generate the bundle')
  }

  // Build for current platform only (SEA doesn't easily cross-compile)
  const currentPlatform = PLATFORMS.find(
    p => p.os === process.platform && p.arch === process.arch
  )

  if (!currentPlatform) {
    throw new Error(
      `Current platform ${process.platform}-${process.arch} not in build targets`
    )
  }

  await buildPlatform(currentPlatform)

  console.log('\n✓ Standalone executable created')
  console.log('Note: SEA builds are platform-specific.')
  console.log('Run this build on each target platform to create all binaries.')
}

export function isDirectEntry(argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return resolve(argv1) === fileURLToPath(import.meta.url)
  }
}

if (isDirectEntry()) {
  try {
    parseBuildStandaloneCliArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err?.message || String(err))
    process.exit(2)
  }
  buildStandalone().catch(err => {
    console.error('Build failed:', err)
    process.exit(1)
  })
}
