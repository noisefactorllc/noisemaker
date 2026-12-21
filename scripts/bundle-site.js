#!/usr/bin/env node
/**
 * Bundle the Noisemaker demo site for deployment.
 *
 * Creates a self-contained site in dist/site/ with:
 * - llms.txt, llms-full.txt
 * - demo/common.css, demo/common-colors.css, demo/common-layout.css
 * - demo/font/Nunito/ (fonts)
 * - demo/js/ (JS demo, pointing at bundled noisemaker.min.js)
 * - demo/shaders/ (Shaders demo, pointing at bundled shader libs with ?bundles=1 default)
 * - lib/ (bundled JS and shader libraries)
 * - effects/ (mini-bundled shader effects)
 *
 * Usage:
 *   node scripts/bundle-site.js
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { execFileSync } from 'child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const distDir = path.join(repoRoot, 'dist')
const siteDir = path.join(distDir, 'site')

/**
 * Copy a file, creating directories as needed
 */
function copyFile(src, dest) {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
}

/**
 * Copy a directory recursively, excluding .DS_Store files
 */
function copyDir(src, dest) {
    fs.mkdirSync(dest, { recursive: true })
    const entries = fs.readdirSync(src, { withFileTypes: true })
    for (const entry of entries) {
        // Skip .DS_Store files
        if (entry.name === '.DS_Store') continue

        const srcPath = path.join(src, entry.name)
        const destPath = path.join(dest, entry.name)
        if (entry.isDirectory()) {
            copyDir(srcPath, destPath)
        } else {
            copyFile(srcPath, destPath)
        }
    }
}

/**
 * Transform JS demo index.html for bundled site
 */
function transformJsDemoHtml() {
    const srcPath = path.join(repoRoot, 'demo', 'js', 'index.html')
    const destPath = path.join(siteDir, 'demo', 'js', 'index.html')

    let html = fs.readFileSync(srcPath, 'utf8')

    // Replace module imports with bundled version
    // The bundled version exposes everything on the Noisemaker global
    // Wrap in async IIFE since the original uses top-level await
    const importPattern = /<script type="module">[\s\S]*?import \{ Context \} from '[^']+context\.js';\s*import \{ render, Preset \} from '[^']+composer\.js';\s*import \{ ColorSpace \} from '[^']+constants\.js';\s*import PRESETS from '[^']+presets\.js';\s*import \{ random, setSeed \} from '[^']+util\.js';\s*import \{ yieldToMain \} from '[^']+asyncHelpers\.js';/

    if (importPattern.test(html)) {
        html = html.replace(
            importPattern,
            `<script src="../../lib/noisemaker.min.js"></script>
    <script>
    (async () => {
    await import('https://handfish.noisefactor.io/0/handfish.esm.js');
    const { Context, render, Preset, ColorSpace, PRESETS, random, setSeed, yieldToMain, getPresetsSource } = Noisemaker;`
        )

        // Replace the fetch for presets.dsl with getPresetsSource()
        html = html.replace(
            /const dslSource = await fetch\('[^']+presets\.dsl'\)\.then\(\(r\) => r\.text\(\)\);/,
            `const dslSource = getPresetsSource();`
        )

        // Close the async IIFE before the final </script>
        html = html.replace(
            /(\s*<\/script>\s*<\/body>)/,
            `
  })();
  </script>

</body>`
        )
    } else {
        console.warn('  ⚠ Could not transform JS demo imports - pattern not found')
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    fs.writeFileSync(destPath, html)
    console.log('  ✓ demo/js/index.html')
}

/**
 * Transform Shaders demo index.html for bundled site
 */
function transformShadersDemoHtml() {
    const srcPath = path.join(repoRoot, 'demo', 'shaders', 'index.html')
    const destPath = path.join(siteDir, 'demo', 'shaders', 'index.html')

    let html = fs.readFileSync(srcPath, 'utf8')

    // Replace importmap to point at bundled core
    html = html.replace(
        /<script type="importmap">[\s\S]*?<\/script>/,
        `<script type="importmap">
    {
        "imports": {
            "noisemaker/shader-effects": "../../lib/shaders/noisemaker-shaders-core.esm.min.js",
            "handfish": "https://handfish.noisefactor.io/0/handfish.esm.js"
        }
    }
    </script>`
    )

    // Replace the dynamic import pattern with static imports from bundled core
    // The source now uses dynamic imports based on useBundles, but for the bundled
    // site we always use static imports from the bundled library
    const dynamicImportPattern = /\/\/ Check for bundles mode BEFORE importing\s*\n\s*const params = new URLSearchParams\(window\.location\.search\);\s*\n\s*const useBundles = params\.get\('bundles'\) === '1' \|\| params\.get\('bundles'\) === 'true';\s*\n\s*\n\s*\/\/ Dynamic imports based on bundles mode\s*\n\s*const corePath = useBundles[\s\S]*?const \{ MidiInputManager, AudioInputManager \} = externalInputModule;\s*\n\s*const \{[\s\S]*?\} = demoUiModule;/

    html = html.replace(
        dynamicImportPattern,
        `// Bundled site - use static imports from bundled core
        import { CanvasRenderer, getEffect } from '../../lib/shaders/noisemaker-shaders-core.esm.min.js';
        import { EffectSelect } from '../../lib/shaders/noisemaker-shaders-core.esm.min.js';
        import { ToggleSwitch } from '../../lib/shaders/noisemaker-shaders-core.esm.min.js';
        import { MidiInputManager, AudioInputManager } from '../../lib/shaders/noisemaker-shaders-core.esm.min.js';
        import {
            UIController,
            extractEffectNamesFromDsl,
            getBackendFromURL,
            getUseBundlesFromURL,
            getEffectFromURL,
            setToastProvider
        } from '../../lib/shaders/noisemaker-shaders-core.esm.min.js';
        import { HandfishControlFactory } from './lib/handfish-control-factory.js';
        const handfishModule = await import('handfish');

        // Always use bundles in deployed site (can be disabled with ?bundles=0)
        const params = new URLSearchParams(window.location.search);
        const useBundles = params.get('bundles') !== '0' && params.get('bundles') !== 'false';`
    )

    // Update basePath references to use bundled paths.
    // The site serves manifest.json and strings.<locale>.json under /effects/,
    // while core bundles and built-in meshes live under /lib/shaders/.
    const shaderBasePathPattern = /const shaderBasePath = useBundles\s*\n?\s*\? new URL\('\.\.\/\.\.\/dist', import\.meta\.url\)\.href\s*\n?\s*: new URL\('\.\.\/\.\.\/shaders', import\.meta\.url\)\.href;/
    if (!shaderBasePathPattern.test(html)) {
        throw new Error('demo/shaders/index.html: shaderBasePath declaration not found')
    }
    html = html.replace(
        shaderBasePathPattern,
        `const shaderBasePath = new URL('../..', import.meta.url).href.replace(/\\/$/, '');`
    )

    // Handle bundleBasePath
    html = html.replace(
        /const bundleBasePath = new URL\('\.\.\/\.\.\/dist\/effects', import\.meta\.url\)\.href;/,
        `const bundleBasePath = new URL('../../effects', import.meta.url).href;`
    )

    // Built-in meshes are copied under lib/shaders/share/meshes, so they
    // resolve there in every site mode. A missed rewrite would point them
    // at dist/shaders or the site root, where no meshes exist.
    const meshBasePathPattern = /const meshBasePath = useBundles\s*\n?\s*\? new URL\('\.\.\/\.\.\/dist\/shaders', import\.meta\.url\)\.href\s*\n?\s*: new URL\('\.\.\/\.\.', import\.meta\.url\)\.href\.replace\(\/\\\/\$\/, ''\);/
    if (!meshBasePathPattern.test(html)) {
        throw new Error('demo/shaders/index.html: meshBasePath declaration not found')
    }
    html = html.replace(meshBasePathPattern, `const meshBasePath = new URL('../../lib/shaders', import.meta.url).href;`)

    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    fs.writeFileSync(destPath, html)
    console.log('  ✓ demo/shaders/index.html')
}

/**
 * Copy CSS files
 */
function copyCssFiles() {
    const cssFiles = [
        'demo/common.css',
        'demo/common-colors.css',
        'demo/common-layout.css',
        'demo/js/colors.css',
        'demo/js/layout.css',
        'demo/shaders/colors.css',
        'demo/shaders/layout.css'
    ]

    for (const cssFile of cssFiles) {
        const src = path.join(repoRoot, cssFile)
        const dest = path.join(siteDir, cssFile)
        if (fs.existsSync(src)) {
            copyFile(src, dest)
            console.log(`  ✓ ${cssFile}`)
        }
    }
}

/**
 * Copy the root-level agent context files.
 */
function copyRootSiteFiles() {
    const files = [
        'llms.txt',
        'llms-full.txt'
    ]

    for (const file of files) {
        const src = path.join(repoRoot, file)
        const dest = path.join(siteDir, file)
        if (fs.existsSync(src)) {
            copyFile(src, dest)
            console.log(`  ✓ ${file}`)
        }
    }
}

/**
 * Copy font files
 */
function copyFonts() {
    const fontDir = path.join(repoRoot, 'demo', 'font')
    const destFontDir = path.join(siteDir, 'demo', 'font')

    if (fs.existsSync(fontDir)) {
        copyDir(fontDir, destFontDir)
        console.log('  ✓ demo/font/')
    }
}

/**
 * Copy and transform shader demo lib files (demo-ui.js, effect-select.js, toggle-switch.js)
 * Transforms imports to use bundled core library
 */
function copyShaderDemoLib() {
    const libDir = path.join(repoRoot, 'demo', 'shaders', 'lib')
    const destLibDir = path.join(siteDir, 'demo', 'shaders', 'lib')

    fs.mkdirSync(destLibDir, { recursive: true })

    // Copy effect-select.js as-is (no imports)
    const effectSelectSrc = path.join(libDir, 'effect-select.js')
    if (fs.existsSync(effectSelectSrc)) {
        copyFile(effectSelectSrc, path.join(destLibDir, 'effect-select.js'))
    }

    // Copy toggle-switch.js as-is (no imports)
    const toggleSwitchSrc = path.join(libDir, 'toggle-switch.js')
    if (fs.existsSync(toggleSwitchSrc)) {
        copyFile(toggleSwitchSrc, path.join(destLibDir, 'toggle-switch.js'))
    }

    // Copy handfish-control-factory.js (demo-only, imports from control-factory.js)
    const hcfSrc = path.join(libDir, 'handfish-control-factory.js')
    if (fs.existsSync(hcfSrc)) {
        copyFile(hcfSrc, path.join(destLibDir, 'handfish-control-factory.js'))
    }

    // Copy control-factory.js as-is (no external imports)
    const controlFactorySrc = path.join(libDir, 'control-factory.js')
    if (fs.existsSync(controlFactorySrc)) {
        copyFile(controlFactorySrc, path.join(destLibDir, 'control-factory.js'))
    }

    // Transform demo-ui.js to use bundled imports
    const demoUiSrc = path.join(libDir, 'demo-ui.js')
    if (fs.existsSync(demoUiSrc)) {
        let content = fs.readFileSync(demoUiSrc, 'utf8')

        // Replace the lang import (match any named imports from lang/index.js)
        content = content.replace(
            /import \{[^}]+\} from '\.\.\/\.\.\/\.\.\/shaders\/src\/lang\/index\.js'/g,
            (match) => {
                // Extract the import names and rewrite to bundled path
                const names = match.match(/import \{([^}]+)\}/)[1]
                return `import {${names}} from '../../../lib/shaders/noisemaker-shaders-core.esm.min.js'`
            }
        )

        // Replace the canvas.js imports (match any named imports from canvas.js)
        content = content.replace(
            /import \{[^}]+\} from '\.\.\/\.\.\/\.\.\/shaders\/src\/renderer\/canvas\.js'/g,
            (match) => {
                const names = match.match(/import \{([^}]+)\}/)[1]
                return `import {${names}} from '../../../lib/shaders/noisemaker-shaders-core.esm.min.js'`
            }
        )

        // Replace the effect.js import (match any named imports from effect.js)
        content = content.replace(
            /import \{[^}]+\} from '\.\.\/\.\.\/\.\.\/shaders\/src\/runtime\/effect\.js'/g,
            (match) => {
                const names = match.match(/import \{([^}]+)\}/)[1]
                return `import {${names}} from '../../../lib/shaders/noisemaker-shaders-core.esm.min.js'`
            }
        )

        fs.writeFileSync(path.join(destLibDir, 'demo-ui.js'), content)
    }

    console.log('  ✓ demo/shaders/lib/')
}

/**
 * Copy shader demo images
 */
function copyShaderDemoImages() {
    const imgDir = path.join(repoRoot, 'demo', 'shaders', 'img')
    const destImgDir = path.join(siteDir, 'demo', 'shaders', 'img')

    if (fs.existsSync(imgDir)) {
        copyDir(imgDir, destImgDir)
        console.log('  ✓ demo/shaders/img/')
    }
}

/**
 * Copy the site-wide favicons.
 */
function copyFavicons() {
    // Copy the raster favicon used by the site pages.
    copyFile(path.join(repoRoot, 'favicon.png'), path.join(siteDir, 'favicon.png'))

    // Copy favicon
    const faviconSrc = path.join(repoRoot, 'favicon.ico')
    const faviconDest = path.join(siteDir, 'favicon.ico')
    if (fs.existsSync(faviconSrc)) {
        copyFile(faviconSrc, faviconDest)
        console.log('  ✓ favicon.ico')
    }
}

/**
 * Copy bundled libraries
 */
function copyBundledLibs() {
    // Copy JS bundle
    const jsBundle = path.join(distDir, 'noisemaker.min.js')
    if (fs.existsSync(jsBundle)) {
        copyFile(jsBundle, path.join(siteDir, 'lib', 'noisemaker.min.js'))
        console.log('  ✓ lib/noisemaker.min.js')
    } else {
        console.warn('  ⚠ noisemaker.min.js not found - run "npm run build" first')
    }

    // Copy shader core bundles
    const shaderDir = path.join(distDir, 'shaders')
    if (fs.existsSync(shaderDir)) {
        copyDir(shaderDir, path.join(siteDir, 'lib', 'shaders'))
        console.log('  ✓ lib/shaders/')
    } else {
        console.warn('  ⚠ dist/shaders not found - run "npm run build:shaders" first')
    }
}

/**
 * Copy effect mini-bundles
 */
function copyEffectBundles() {
    const effectsDir = path.join(distDir, 'effects')
    if (fs.existsSync(effectsDir)) {
        copyDir(effectsDir, path.join(siteDir, 'effects'))
        console.log('  ✓ effects/')
    } else {
        console.warn('  ⚠ dist/effects not found - run "npm run build:shaders" first')
    }
}

/**
 * Return a copy of a shader manifest with build-time `includes` removed,
 * matching `scripts/bundle-shaders.js` (effect mini-bundles inline shared
 * shaders and `dist/site/` does not ship `shaders/shared/`).
 */
export function stripBundledManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return manifest
    const stripped = {}
    for (const [key, entry] of Object.entries(manifest)) {
        let value = entry
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            const rest = {}
            for (const [ek, ev] of Object.entries(entry)) {
                if (ek === 'includes') continue
                Object.defineProperty(rest, ek, {
                    value: ev,
                    enumerable: true,
                    writable: true,
                    configurable: true,
                })
            }
            value = rest
        }
        Object.defineProperty(stripped, key, {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
        })
    }
    return stripped
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

/**
 * Copy shader manifest (needed by CanvasRenderer), stripping build-time includes.
 */
export function copyShaderManifest(options) {
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('copyShaderManifest options must be a plain object')
    }
    const safeOptions = isRecord(options) ? options : {}
    const manifestSrc = ownOrDefault(safeOptions, 'manifestSrc', path.join(repoRoot, 'shaders', 'effects', 'manifest.json'))
    const manifestDest = ownOrDefault(safeOptions, 'manifestDest', path.join(siteDir, 'lib', 'shaders', 'effects', 'manifest.json'))
    if (typeof manifestSrc !== 'string' || !manifestSrc.trim() || manifestSrc.includes('\0')) {
        throw new TypeError('copyShaderManifest requires a non-empty manifestSrc path without NUL bytes')
    }
    if (typeof manifestDest !== 'string' || !manifestDest.trim() || manifestDest.includes('\0')) {
        throw new TypeError('copyShaderManifest requires a non-empty manifestDest path without NUL bytes')
    }
    let srcStat = null
    try {
        srcStat = fs.statSync(manifestSrc)
    } catch (err) {
        if (err?.code !== 'ENOENT') throw err
    }
    if (srcStat) {
        if (!srcStat.isFile()) {
            throw new TypeError('copyShaderManifest manifestSrc must be a regular file')
        }
        let destStat = null
        try {
            destStat = fs.statSync(manifestDest)
        } catch (err) {
            if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err
        }
        if (destStat && destStat.isDirectory()) {
            throw new TypeError('copyShaderManifest manifestDest must not be a directory')
        }
        if (destStat && fs.realpathSync(manifestSrc) === fs.realpathSync(manifestDest)) {
            throw new Error('copyShaderManifest manifestDest must not overwrite manifestSrc')
        }
        const manifest = JSON.parse(fs.readFileSync(manifestSrc, 'utf8'))
        if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
            throw new Error('manifest.json root must be a JSON object')
        }
        fs.mkdirSync(path.dirname(manifestDest), { recursive: true })
        const stripped = stripBundledManifest(manifest)
        fs.writeFileSync(manifestDest, `${JSON.stringify(stripped, null, 2)}\n`)
        console.log('  ✓ lib/shaders/effects/manifest.json')
    } else {
        console.warn('  ⚠ manifest.json not found - run "npm run build:shaders" first')
    }
}

/**
 * Copy mesh OBJ files
 */
function copyMeshFiles() {
    const meshSrcDir = path.join(repoRoot, 'share', 'meshes')
    const meshDestDir = path.join(siteDir, 'lib', 'shaders', 'share', 'meshes')

    if (fs.existsSync(meshSrcDir)) {
        fs.mkdirSync(meshDestDir, { recursive: true })
        const objFiles = fs.readdirSync(meshSrcDir).filter(f => f.endsWith('.obj'))
        for (const f of objFiles) {
            copyFile(path.join(meshSrcDir, f), path.join(meshDestDir, f))
        }
        console.log(`  ✓ share/meshes/ (${objFiles.length} OBJ files)`)
    }
}

export function parseBundleSiteArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseBundleSiteArgs requires an argument array')
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseBundleSiteArgs entries must be strings')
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

/**
 * Main entry point
 */
async function main() {
    try {
        parseBundleSiteArgs(process.argv.slice(2))
    } catch (err) {
        console.error(err?.message || String(err))
        process.exit(2)
    }

    console.log('Building Noisemaker site bundle...\n')

    // Ensure bundles exist
    const jsBundle = path.join(distDir, 'noisemaker.min.js')
    const shaderBundle = path.join(distDir, 'shaders', 'noisemaker-shaders-core.esm.min.js')
    const effectsBundle = path.join(distDir, 'effects')

    if (!fs.existsSync(jsBundle)) {
        console.log('Building JS bundle...')
        execFileSync(process.execPath, [path.join(__dirname, 'bundle.js')], { cwd: repoRoot, stdio: 'inherit' })
    }

    if (!fs.existsSync(shaderBundle)) {
        console.log('Building shader engine bundle...')
        execFileSync(process.execPath, [path.join(__dirname, 'bundle-shaders.js')], { cwd: repoRoot, stdio: 'inherit' })
    }

    if (!fs.existsSync(effectsBundle)) {
        console.log('Building effect bundles...')
        execFileSync(process.execPath, [path.join(__dirname, 'bundle-effects.js')], { cwd: repoRoot, stdio: 'inherit' })
    }

    // Clean and create site directory
    if (fs.existsSync(siteDir)) {
        fs.rmSync(siteDir, { recursive: true })
    }
    fs.mkdirSync(siteDir, { recursive: true })

    console.log('\nCopying and transforming files...')

    // Transform HTML files
    transformJsDemoHtml()
    transformShadersDemoHtml()

    // Copy CSS
    copyCssFiles()

    // Copy agent context files
    copyRootSiteFiles()

    // Copy fonts
    copyFonts()

    // Copy shader demo lib and images
    copyShaderDemoLib()
    copyShaderDemoImages()

    // Copy favicons
    copyFavicons()

    // Copy bundled libraries
    copyBundledLibs()

    // Copy effect bundles
    copyEffectBundles()

    // Copy shader manifest
    copyShaderManifest()

    // Copy mesh OBJ files
    copyMeshFiles()

    console.log('\n✓ Site bundle written to dist/site/')
    console.log('\nTo test locally:')
    console.log('  cd dist/site && python3 -m http.server 8080')
    console.log('  open http://localhost:8080/demo/shaders/')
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
    main().catch((err) => {
        console.error(err)
        process.exit(1)
    })
}
