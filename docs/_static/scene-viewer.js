/**
 * Embedded Scene Viewer for Scene Graph docs.
 * Uses CanvasRenderer from the shader core bundle to compile and render
 * live scene() DSL programs inline on docs.noisemaker.graphics.
 */

(function() {
    'use strict';

    // Resolve base paths relative to the current page, matching shader-viewer.js.
    // Handle both root-hosted dirhtml builds (/_static) and ReadTheDocs versioned paths.
    function getBasePath() {
        // A published build can substitute the effects release URL here.
        function publishedBase() { return '/_static'; }
        const base = publishedBase();
        if (base.startsWith('https://')) return base;
        const path = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
        if (/^\/2\.x(?:\/|$)/.test(path)) return '/2.x/_static';
        const version = path.match(/^\/[a-z]{2}\/(?:latest|stable|v?\d[\w.-]*)(?=\/|$)/);
        return (version?.[0] ?? '') + base;
    }

    function getBundlePath() {
        return getBasePath() + '/effects';
    }

    const BASE_PATH = getBasePath();
    const BUNDLE_PATH = getBundlePath();

    // Existing scene examples from docs/shaders/scene.rst,
    // docs/shaders/deferred-rendering.rst, and demo/shaders/scenes/.
    const SCENE_EXAMPLES = [
        {
            id: 'materials-lab',
            label: 'Materials lab',
            description: 'Animated spinning group with surface texture, environment lighting, mirror floor, emissive glow, and bloom',
            dsl: [
                'search filter, synth',
                '',
                'noise(scaleX: 5, scaleY: 5, octaves: 4, colorMode: 1, speed: 0).write(o2)',
                '',
                'gradient(color1: [0.5, 0.65, 0.95], color2: [0.14, 0.1, 0.2], colorCount: 2).write(o3)',
                '',
                'scene(',
                '  background: [0.015, 0.02, 0.04],',
                '  exposure: 1.25,',
                '  ssaoRadius: 0.6,',
                '  reflections: 0.65,',
                '  reflectionProbe: [0, 2.5, 3.5],',
                '  reflectionProbeSize: 128,',
                '',
                '  camera(fov: 52, pos: [0, 3.2, 8.5], target: [0, 0.6, 0]),',
                '',
                '  environment(o3, intensity: 0.55),',
                '',
                '  light(type: "directional", dir: [-0.6, -1, -0.4], color: [1, 0.96, 0.88], intensity: 1.6),',
                '  light(type: "point", pos: [0, 4, 6], color: [0.25, 0.35, 0.6], intensity: 0.25, falloff: 0),',
                '  light(type: "spot", pos: [3, 6, 2], dir: [-0.35, -1, -0.25], angle: 24, penumbra: 0.35,',
                '        color: [1, 0.85, 0.6], intensity: 30),',
                '',
                '  mesh("plane", width: 22, height: 22, pos: [0, -0.6, 0])',
                '    .reflector()',
                '    .material(solid(color: [0.62, 0.64, 0.7]).pbr(metallic: 0.9, roughness: 0.2)),',
                '',
                '  group(id: "spinner", rot: [0, osc(type: oscKind.saw), 0],',
                '    mesh("sphere", radius: 1.3, segments: 64, pos: [0, 0.7, 0]),',
                '    mesh("box", size: [1.1, 1.1, 1.1], pos: [3, -0.05, 0])',
                '      .material(solid(color: [0.85, 0.2, 0.12]).pbr(metallic: 0.3, roughness: 0.35)),',
                '    mesh("torus", radius: 1, tube: 0.32, pos: [-3, -0.28, 0])',
                '      .material(solid(color: [0.95, 0.75, 0.25]).pbr(metallic: 0.95, roughness: 0.15)),',
                '',
                '    mesh("sphere", radius: 0.55, pos: [-1.6, 0.05, 2.2])',
                '      .material(solid(color: [0.4, 0.9, 1.0]).emit(strength: 1.5)),',
                '',
                '    mesh("sphere", radius: 0.7, pos: [1.6, 0.1, 2.2])',
                '      .material(solid(color: [0.75, 0.55, 0.3]).pbr(metallic: 0.95, roughness: 0.78))',
                '  ).material(surface(o2, tint: [0.8, 0.95, 1], uvScale: [2.5, 1.5], uvOffset: [0.15, 0])',
                '      .pbr(metallic: 0.05, roughness: 0.65))',
                ').write(o0)',
                '',
                'read(o0).bloom(threshold: 0.75, radius: 15, taps: 45).vignette(brightness: 0.15).write(o1)',
                '',
                'render(o1)'
            ].join('\n')
        },
        {
            id: 'quick-start',
            label: 'Quick start',
            description: 'Pale sphere lit by a directional light on a dark blue background with bloom and vignette',
            dsl: [
                'search filter, synth',
                '',
                'scene(',
                '  ambient: 0.15,',
                '  background: [0.05, 0.05, 0.1],',
                '',
                '  camera(fov: 60, pos: [0, 3, 8], target: [0, 0, 0]),',
                '  light(type: "directional", dir: [-1, -1, -1], intensity: 2),',
                '',
                '  mesh("sphere", radius: 1.5, pos: [0, 1, 0])',
                '    .material(solid(color: [0.9, 0.9, 0.95]).pbr(metallic: 0.1, roughness: 0.6))',
                ').write(o0)',
                '',
                'read(o0).bloom(threshold: 0.7, radius: 15, taps: 45).vignette(brightness: 0.2).write(o1)',
                '',
                'render(o1)'
            ].join('\n')
        },
        {
            id: 'hello-engine',
            label: 'Hello scene',
            description: 'Sphere, metallic box, and blue torus lit by directional and point lights with bloom',
            dsl: [
                'search filter, synth',
                '',
                'scene(',
                '  ambient: 0.15,',
                '  background: [0.05, 0.05, 0.1],',
                '',
                '  camera(fov: 60, pos: [0, 3, 8], target: [0, 0, 0]),',
                '',
                '  light(type: "directional", dir: [-1, -1, -1], color: [1, 0.95, 0.9], intensity: 2),',
                '  light(type: "point", pos: [3, 4, 2], color: [0.3, 0.5, 1], intensity: 3, falloff: 1),',
                '',
                '  group(id: "main",',
                '    mesh("sphere", radius: 1.5, segments: 64, pos: [0, 1, 0])',
                '      .material(solid(color: [0.9, 0.9, 0.95]).pbr(metallic: 0.1, roughness: 0.6))',
                '  ),',
                '',
                '  mesh("box", size: [0.8, 0.8, 0.8], pos: [3, 0, 0])',
                '    .material(solid(color: [0.8, 0.2, 0.1]).pbr(metallic: 0.95, roughness: 0.05)),',
                '',
                '  mesh("torus", pos: [-3, 1, 0])',
                '    .material(solid(color: [0.1, 0.3, 0.8]).pbr(metallic: 0.8, roughness: 0.2))',
                ').write(o0)',
                '',
                'read(o0).bloom(threshold: 0.7, radius: 15, taps: 45).vignette(brightness: 0.2).write(o1)',
                '',
                'render(o1)'
            ].join('\n')
        },
        {
            id: 'planar-reflection',
            label: 'Planar reflection',
            description: 'Lit red sphere reflected in a metallic mirror plane',
            dsl: [
                'search synth',
                '',
                'scene(',
                '  ambient: 0.15,',
                '  camera(fov: 50, pos: [0, 2.5, 7], target: [0, 0.6, 0]),',
                '  light(type: "directional", dir: [-0.6, -1, -0.4], intensity: 2),',
                '',
                '  mesh("sphere", radius: 1, pos: [0, 1, 0])',
                '    .material(solid(color: [0.9, 0.2, 0.12]).pbr(metallic: 0.2, roughness: 0.35)),',
                '  mesh("plane", width: 14, height: 14)',
                '    .reflector()',
                '    .material(solid(color: [0.6, 0.62, 0.7]).pbr(metallic: 0.9, roughness: 0.2))',
                ').write(o0)',
                '',
                'render(o0)'
            ].join('\n')
        },
        {
            id: 'animation',
            label: 'Animation',
            description: 'Spinning box group and bobbing sphere driven by osc() descriptors',
            dsl: [
                'search synth',
                '',
                'scene(',
                '  camera(fov: 60, pos: [0, 3, 8], target: [0, 0, 0]),',
                '  light(type: "directional", dir: [-1, -1, -1], intensity: 2),',
                '',
                '  group(id: "spinner", rot: [0, osc(type: oscKind.saw), 0],',
                '    mesh("box", pos: [-3, 0, 0])),',
                '  mesh("sphere", pos: [0, osc(type: oscKind.sine), 0]),',
                '  light(type: "point", intensity: midi(channel: 1, mode: midiMode.velocity)),',
                '  mesh("box", pos: [3, 0, 0], scale: [1, audio(band: audioBand.low, min: 0.5), 1])',
                ').write(o0)',
                '',
                'render(o0)'
            ].join('\n')
        },
        {
            id: 'volume-smooth',
            label: 'Volume (smooth)',
            description: '3D noise density atlas raymarched as a smooth isosurface above a floor plane',
            dsl: [
                'search synth3d',
                '',
                'noise3d().write3d(vol0, geo0)',
                '',
                'scene(',
                '  camera(fov: 60, pos: [0, 2, 6]),',
                '  light(type: "directional", dir: [-1, -1, -1]),',
                '  volume(vol0, threshold: 0.5, pos: [0, 1, 0], scale: [2, 2, 2])',
                '    .material(solid(color: [0.9, 0.4, 0.2]).pbr(roughness: 0.7)),',
                '  mesh("plane", width: 10, height: 10)',
                ').write(o0)',
                '',
                'render(o0)'
            ].join('\n')
        },
        {
            id: 'volume-voxel',
            label: 'Volume (voxel)',
            description: '3D noise density atlas raymarched as axis-aligned voxels above a floor plane',
            dsl: [
                'search synth3d',
                '',
                'noise3d().write3d(vol0, geo0)',
                '',
                'scene(',
                '  camera(fov: 60, pos: [0, 2, 6]),',
                '  light(type: "directional", dir: [-1, -1, -1]),',
                '  volume(vol0, threshold: 0.5, mode: "voxel", pos: [0, 1, 0], scale: [2, 2, 2])',
                '    .material(solid(color: [0.9, 0.4, 0.2]).pbr(roughness: 0.7)),',
                '  mesh("plane", width: 10, height: 10)',
                ').write(o0)',
                '',
                'render(o0)'
            ].join('\n')
        }
    ];

    function delay(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    async function ensureCoreBundleLoaded() {
        let attempts = 0;
        while (!window.NoisemakerShadersCore && attempts < 50) {
            await delay(100);
            attempts++;
        }

        if (!window.NoisemakerShadersCore) {
            throw new Error('Noisemaker Shaders core not loaded');
        }

        return window.NoisemakerShadersCore;
    }

    function safeString(value) {
        if (value == null) return 'Unknown error';
        if (typeof value === 'string') return value;
        if (typeof value === 'symbol') return value.toString();
        try {
            return String(value);
        } catch {
            try {
                return Object.prototype.toString.call(value);
            } catch {
                return '[unformattable error]';
            }
        }
    }

    function formatError(err) {
        if (!err) return 'Unknown error';
        if (typeof err === 'object') {
            let diagnostics = null;
            try {
                if (Object.hasOwn(err, 'diagnostics') && Array.isArray(err.diagnostics) && err.diagnostics.length > 0) {
                    diagnostics = err.diagnostics;
                }
            } catch {
                // Fall through on throwing diagnostics getter.
            }
            if (diagnostics) {
                const lines = [];
                let len = 0;
                try { len = diagnostics.length >>> 0; } catch { len = 0; }
                for (let i = 0; i < len; i++) {
                    let d;
                    try {
                        if (!Object.hasOwn(diagnostics, i)) {
                            lines.push(safeString(undefined));
                            continue;
                        }
                        d = diagnostics[i];
                    } catch {
                        lines.push('[unformattable error]');
                        continue;
                    }
                    if (!d || typeof d !== 'object' || Array.isArray(d)) {
                        lines.push(safeString(d));
                        continue;
                    }
                    try {
                        const fmtField = (v) => v == null ? String(v) : safeString(v);
                        const rawLoc = Object.hasOwn(d, 'location') ? d.location : null;
                        const where = rawLoc && typeof rawLoc === 'object' && !Array.isArray(rawLoc)
                            ? ` (line ${fmtField(Object.hasOwn(rawLoc, 'line') ? rawLoc.line : undefined)}, col ${fmtField(Object.hasOwn(rawLoc, 'column') ? rawLoc.column : undefined)})`
                            : '';
                        const rawSeverity = Object.hasOwn(d, 'severity') ? d.severity : undefined;
                        const severity = rawSeverity ? safeString(rawSeverity) : 'error';
                        const rawCode = Object.hasOwn(d, 'code') ? d.code : undefined;
                        const code = rawCode ? safeString(rawCode) : '';
                        const prefix = [severity, code].filter(Boolean).join(' ');
                        const rawMessage = Object.hasOwn(d, 'message') ? d.message : undefined;
                        lines.push(`${prefix}: ${safeString(rawMessage)}${where}`);
                    } catch {
                        lines.push(safeString(d));
                    }
                }
                if (lines.length > 0) return lines.join('\n');
            }
            let errors = null;
            try {
                if (Object.hasOwn(err, 'errors') && Array.isArray(err.errors) && err.errors.length > 0) {
                    errors = err.errors;
                }
            } catch {
                // Fall through on throwing errors getter.
            }
            if (errors) {
                const lines = [];
                let len = 0;
                try { len = errors.length >>> 0; } catch { len = 0; }
                for (let i = 0; i < len; i++) {
                    let e;
                    try {
                        if (!Object.hasOwn(errors, i)) {
                            lines.push(safeString(undefined));
                            continue;
                        }
                        e = errors[i];
                    } catch {
                        lines.push('[unformattable error]');
                        continue;
                    }
                    try {
                        if (e && typeof e === 'object') {
                            const hasOwnMsg = Object.hasOwn(e, 'message');
                            let isNativeErr = false;
                            if (!hasOwnMsg) {
                                const tag = Object.prototype.toString.call(e);
                                isNativeErr = tag === '[object Error]' || tag === '[object DOMException]';
                            }
                            if ((hasOwnMsg || isNativeErr) && typeof e.message === 'string' && e.message) {
                                lines.push(e.message);
                                continue;
                            }
                        }
                        lines.push(safeString(e));
                    } catch {
                        lines.push(safeString(e));
                    }
                }
                if (lines.length > 0) return lines.join('\n');
            }
            try {
                const hasOwnMessage = Object.hasOwn(err, 'message');
                let isNativeError = false;
                if (!hasOwnMessage) {
                    const tag = Object.prototype.toString.call(err);
                    isNativeError = tag === '[object Error]' || tag === '[object DOMException]';
                }
                if ((hasOwnMessage || isNativeError) && typeof err.message === 'string' && err.message) return err.message;
            } catch {
                // Fall through on throwing message getter.
            }
            try {
                if (Object.hasOwn(err, 'detail') && typeof err.detail === 'string' && err.detail) return err.detail;
            } catch {
                // Fall through on throwing detail getter.
            }
        }
        return safeString(err);
    }

    function fallbackExtractEffectNamesFromDsl(dsl, manifest) {
        const effects = [];
        if (!dsl || typeof dsl !== 'string' || !manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return effects;

        const lines = dsl.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ').split('\n');
        let searchNamespaces = [];
        const seen = new Set();

        for (const line of lines) {
            const trimmed = line.trim();
            if (/^search\s/.test(trimmed)) {
                searchNamespaces = trimmed.slice(6).split(',').map((s) => s.trim()).filter(Boolean);
                continue;
            }
            if (!trimmed || trimmed.startsWith('//')) continue;

            const callPattern = /\b(?:from\s*\(\s*(\w+)\s*,\s*)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g;
            let match;
            while ((match = callPattern.exec(trimmed)) !== null) {
                const [, namespace, name] = match;
                for (const ns of namespace ? [namespace] : searchNamespaces) {
                    const effectId = `${ns}/${name}`;
                    if (Object.hasOwn(manifest, effectId) && manifest[effectId]) {
                        if (!seen.has(effectId)) {
                            seen.add(effectId);
                            effects.push({ effectId, namespace: ns, name });
                        }
                        break;
                    }
                }
            }
        }

        return effects;
    }

    async function initSceneViewer(container) {
        const canvas = container.querySelector('.scene-viewer-canvas');
        const select = container.querySelector('.scene-viewer-select');
        const codeInput = container.querySelector('.scene-viewer-code');
        const runButton = container.querySelector('.scene-viewer-run');
        const resetButton = container.querySelector('.scene-viewer-reset');
        const statusEl = container.querySelector('.scene-viewer-status');
        const loadingIndicator = container.querySelector('.scene-viewer-loading');

        if (!canvas || !select || !codeInput) {
            console.error('Scene viewer: missing required elements');
            return;
        }

        const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
        const runHint = isMac ? 'Cmd+Enter to run' : 'Ctrl+Enter to run';

        function setLoading(text) {
            if (!loadingIndicator) return;
            if (text) {
                loadingIndicator.textContent = text;
                if (loadingIndicator.style) loadingIndicator.style.display = 'block';
            } else {
                if (loadingIndicator.style) loadingIndicator.style.display = 'none';
            }
        }

        function setStatus(message, isError) {
            if (!statusEl) return;
            statusEl.textContent = message;
            if (typeof statusEl.classList?.toggle === 'function') {
                statusEl.classList.toggle('scene-viewer-status--error', !!isError);
            }
            if (isError) {
                if (typeof codeInput.setAttribute === 'function') codeInput.setAttribute('aria-invalid', 'true');
            } else {
                if (typeof codeInput.removeAttribute === 'function') codeInput.removeAttribute('aria-invalid');
            }
        }

        // Populate example selector immediately so the control is readable while bundles load.
        select.innerHTML = '';
        for (const example of SCENE_EXAMPLES) {
            const option = document.createElement('option');
            option.value = example.id;
            option.textContent = example.label;
            select.appendChild(option);
        }

        const requestedDefault = typeof container.dataset?.defaultScene === 'string' ? container.dataset.defaultScene : '';
        const initialExample = SCENE_EXAMPLES.find((ex) => ex.id === requestedDefault) || SCENE_EXAMPLES[0];
        select.value = initialExample.id;
        codeInput.value = initialExample.dsl;
        if (typeof canvas.setAttribute === 'function') {
            canvas.setAttribute('aria-label', `Live 3D scene: ${initialExample.label} — ${initialExample.description}`);
        }

        setLoading('Loading scene renderer...');

        let core;
        try {
            core = await ensureCoreBundleLoaded();
        } catch (err) {
            console.error('Failed to load shader core:', err);
            setStatus(`Failed to load shader library: ${formatError(err)}`, true);
            setLoading(null);
            return;
        }

        const CanvasRenderer = core?.CanvasRenderer;
        if (typeof CanvasRenderer !== 'function') {
            setStatus('CanvasRenderer not available in core bundle', true);
            setLoading(null);
            return;
        }

        const extractEffects = typeof core.extractEffectNamesFromDsl === 'function'
            ? core.extractEffectNamesFromDsl
            : fallbackExtractEffectNamesFromDsl;

        let renderer = null;
        let isCompiled = false;
        let isVisible = true;
        let runSequence = 0;

        function pauseRendering() {
            isVisible = false;
            if (renderer && typeof renderer.stop === 'function') {
                renderer.stop();
            }
        }

        function resumeRendering() {
            isVisible = true;
            if (renderer && isCompiled && typeof renderer.start === 'function') {
                renderer.start();
            }
        }

        // Pause WebGL scene rendering when the viewer is scrolled offscreen.
        if (document.documentElement?.style && 'contentVisibility' in document.documentElement.style) {
            container.addEventListener('contentvisibilityautostatechange', (event) => {
                if (!event) return;
                if (event.skipped) {
                    pauseRendering();
                } else {
                    resumeRendering();
                }
            });
        } else if (typeof IntersectionObserver !== 'undefined') {
            const observer = new IntersectionObserver((entries) => {
                if (!Array.isArray(entries)) return;
                for (let i = 0; i < entries.length; i++) {
                    if (!Object.hasOwn(entries, i)) continue;
                    const entry = entries[i];
                    if (!entry) continue;
                    if (entry.isIntersecting) {
                        resumeRendering();
                    } else {
                        pauseRendering();
                    }
                }
            }, { rootMargin: '200px' });
            observer.observe(container);
        }

        if (typeof window.addEventListener === 'function') {
            window.addEventListener('pagehide', () => {
                if (renderer && typeof renderer.stop === 'function') {
                    renderer.stop();
                }
            });
        }

        try {
            renderer = new CanvasRenderer({
                canvas: canvas,
                width: canvas.width,
                height: canvas.height,
                basePath: BASE_PATH,
                preferWebGPU: false,
                useBundles: true,
                bundlePath: BUNDLE_PATH,
                onError: (err) => {
                    console.error('Scene render error:', err);
                    setStatus(`Render error: ${formatError(err)}`, true);
                }
            });
        } catch (err) {
            console.error('Failed to create CanvasRenderer:', err);
            setStatus(`Failed to create renderer: ${formatError(err)}`, true);
            setLoading(null);
            return;
        }

        try {
            await renderer.loadManifest();
        } catch (err) {
            console.error('Failed to load manifest:', err);
            setStatus(`Failed to load effects manifest: ${formatError(err)}`, true);
            setLoading(null);
            return;
        }

        async function runProgram(dsl, sceneLabel) {
            const currentRun = ++runSequence;
            setLoading('Compiling scene...');
            if (canvas.style) canvas.style.opacity = '0.5';

            try {
                const rawEffects = extractEffects.call(core, dsl, renderer.manifest || {});
                const effectsInDsl = Array.isArray(rawEffects) ? rawEffects : [];
                const loadedSet = renderer.loadedEffects;
                const manifest = renderer.manifest && typeof renderer.manifest === 'object' && !Array.isArray(renderer.manifest) ? renderer.manifest : null;
                const needed = [];
                for (let i = 0; i < effectsInDsl.length; i++) {
                    if (!Object.hasOwn(effectsInDsl, i)) continue;
                    const e = effectsInDsl[i];
                    const id = e && typeof e === 'object' && !Array.isArray(e) && Object.hasOwn(e, 'effectId') ? e.effectId : null;
                    if (typeof id === 'string' && !(loadedSet && typeof loadedSet.has === 'function' && loadedSet.has(id)) && manifest && Object.hasOwn(manifest, id) && manifest[id]) {
                        needed.push(id);
                    }
                }

                if (needed.length > 0 && typeof renderer.loadEffects === 'function') {
                    setLoading('Loading effects...');
                    await renderer.loadEffects(needed);
                    if (currentRun !== runSequence) return;
                }

                setLoading('Compiling scene...');
                if (typeof renderer.compile === 'function') {
                    await renderer.compile(dsl);
                }
                if (currentRun !== runSequence) return;

                isCompiled = true;
                if (isVisible) {
                    if (typeof renderer.start === 'function') renderer.start();
                } else if (typeof renderer.render === 'function') {
                    await renderer.render(0);
                    if (currentRun !== runSequence) return;
                }

                if (canvas.style) canvas.style.opacity = '1';
                setLoading(null);
                setStatus(sceneLabel ? `${sceneLabel} — ${runHint}` : `Compiled — ${runHint}`, false);
                if (container.dataset) {
                    container.dataset.ready = 'true';
                }
            } catch (err) {
                if (currentRun !== runSequence) return;
                console.error('Scene compile failed:', err);
                if (canvas.style) canvas.style.opacity = '1';
                setLoading(null);
                setStatus(`Compilation failed: ${formatError(err)}`, true);
            }
        }

        function getSelectedExample() {
            return SCENE_EXAMPLES.find((ex) => ex.id === select.value) || SCENE_EXAMPLES[0];
        }

        function loadExample(example) {
            codeInput.value = example.dsl;
            if (typeof canvas.setAttribute === 'function') {
                canvas.setAttribute('aria-label', `Live 3D scene: ${example.label} — ${example.description}`);
            }
            runProgram(example.dsl, example.label);
        }

        select.addEventListener('change', () => {
            loadExample(getSelectedExample());
        });

        if (runButton) {
            runButton.addEventListener('click', () => {
                runProgram(codeInput.value, null);
            });
        }

        if (resetButton) {
            resetButton.addEventListener('click', () => {
                loadExample(getSelectedExample());
            });
        }

        codeInput.addEventListener('keydown', (event) => {
            if (!event) return;
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault?.();
                runProgram(codeInput.value, null);
            }
        });

        await runProgram(initialExample.dsl, initialExample.label);
    }

    function initAll() {
        const viewers = document.querySelectorAll('.scene-viewer-container');
        viewers.forEach((viewer) => {
            initSceneViewer(viewer);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initAll);
    } else {
        initAll();
    }
})();
