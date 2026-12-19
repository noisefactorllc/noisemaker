/**
 * Embedded Shader Viewer for Shaders docs
 * Uses CanvasRenderer from the core bundle for proper effect handling
 * Matches demo/shaders/index.html patterns exactly
 */

(function() {
    'use strict';

    // Resolve base paths relative to the current page
    // basePath must point to the directory containing effects/ folder
    // bundlePath must point to the effects/ folder itself
    function getBasePath() {
        const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
        
        // Find the _static directory relative to current page
        // Handle both local builds and ReadTheDocs versioned paths
        // ReadTheDocs paths: /en/latest/shaders/smrticles.html -> /en/latest/_static
        // Local paths: /shaders/smrticles.html -> /_static
        
        // Try to detect ReadTheDocs versioned path pattern (e.g., /en/latest/)
        const rtdMatch = pathname.match(/^(\/[a-z]{2}\/[^\/]+\/)/);
        if (rtdMatch) {
            // ReadTheDocs: base is the versioned root
            return rtdMatch[1] + '_static';
        }
        
        // Local or simple hosting: use absolute path to _static
        // This avoids issues with relative path resolution from within _static/
        return '/_static';
    }
    
    function getBundlePath() {
        return getBasePath() + '/effects';
    }
    
    const BASE_PATH = getBasePath();
    const BUNDLE_PATH = getBundlePath();
    
    // Default namespace order - matches demo/shaders/index.html loadEffects() exactly
    const DEFAULT_EFFECT_DIRS = [
        { namespace: 'filter' },
        { namespace: 'mixer' },
        { namespace: 'synth' },
        { namespace: 'render' },
        { namespace: 'points' },
        { namespace: 'synth3d' },
        { namespace: 'filter3d' },
        { namespace: 'classicNoisedeck' }
    ];
    
    let NoisemakerShaders = null;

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
        
        NoisemakerShaders = window.NoisemakerShadersCore;
        return NoisemakerShaders;
    }

    function escapeHtml(str) {
        let text;
        if (str == null) {
            text = '';
        } else if (typeof str === 'string') {
            text = str;
        } else if (typeof str === 'symbol') {
            text = str.toString();
        } else {
            try {
                text = String(str);
            } catch {
                try {
                    text = Object.prototype.toString.call(str);
                } catch {
                    text = '[unformattable]';
                }
            }
        }
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function safeErrorText(err) {
        if (err && typeof err === 'object') {
            try {
                if (typeof err.message === 'string' && err.message) return err.message;
            } catch {
                // Fall through on throwing message getter.
            }
            try {
                const json = JSON.stringify(err);
                if (typeof json === 'string') return json;
            } catch {
                // Cyclic structure, BigInt, or throwing toJSON.
            }
        }
        if (typeof err === 'symbol') return err.toString();
        try {
            return String(err);
        } catch {
            try {
                return Object.prototype.toString.call(err);
            } catch {
                return '[unformattable error]';
            }
        }
    }

    function camelToSpaceCase(str) {
        if (typeof str !== 'string') return '';
        return str
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
            .toLowerCase();
    }

    function createControl(container, key, spec, currentValue, onChange) {
        const wrapper = document.createElement('div');
        wrapper.className = 'shader-live-control';

        const label = document.createElement('label');
        label.textContent = camelToSpaceCase(key);
        wrapper.appendChild(label);

        let input;
        const type = spec.type || 'float';

        if (spec.choices && typeof spec.choices === 'object') {
            const choiceEntries = Object.entries(spec.choices);
            input = document.createElement('select');
            choiceEntries.forEach(([name, value], index) => {
                const option = document.createElement('option');
                option.value = String(index);
                option.textContent = name;
                if (value === currentValue) option.selected = true;
                input.appendChild(option);
            });
            input.addEventListener('change', () => {
                const raw = input.value;
                const idx = typeof raw === 'number'
                    ? Math.trunc(raw)
                    : (typeof raw === 'string' ? parseInt(raw, 10) : NaN);
                if (Number.isInteger(idx) && idx >= 0 && idx < choiceEntries.length) {
                    onChange(key, choiceEntries[idx][1]);
                }
            });
            wrapper.appendChild(input);
        } else if (type === 'boolean') {
            input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = !!currentValue;
            input.addEventListener('change', () => onChange(key, input.checked));
            wrapper.appendChild(input);
        } else if (type === 'int' || type === 'float') {
            const rangeWrapper = document.createElement('div');
            rangeWrapper.style.display = 'flex';
            rangeWrapper.style.alignItems = 'center';
            rangeWrapper.style.gap = '8px';
            rangeWrapper.style.flex = '1';

            const min = typeof spec.min === 'number' && Number.isFinite(spec.min) ? spec.min : 0;
            const defaultMax = type === 'int' ? 10 : 1;
            const rawMax = typeof spec.max === 'number' && Number.isFinite(spec.max) ? spec.max : defaultMax;
            const max = rawMax >= min ? rawMax : min;
            const rawStep = type === 'int' ? 1 : (max - min) / 100;
            const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : (type === 'int' ? 1 : 0.01);
            const rawInitial = currentValue ?? spec.default ?? min;
            const initialNum = typeof rawInitial === 'number' && Number.isFinite(rawInitial)
                ? rawInitial
                : (typeof rawInitial === 'string' && rawInitial.trim() !== '' && Number.isFinite(Number(rawInitial))
                    ? Number(rawInitial)
                    : min);

            input = document.createElement('input');
            input.type = 'range';
            input.min = min;
            input.max = max;
            input.step = step;
            input.value = initialNum;
            input.style.flex = '1';

            const valueDisplay = document.createElement('span');
            valueDisplay.className = 'control-value';
            const parsedInitial = parseFloat(input.value);
            const initialDisplay = Number.isFinite(parsedInitial) ? parsedInitial : initialNum;
            valueDisplay.textContent = type === 'int' ? Math.round(initialDisplay) : initialDisplay.toFixed(2);

            input.addEventListener('input', () => {
                const raw = input.value;
                const val = typeof raw === 'number'
                    ? (type === 'int' ? Math.trunc(raw) : raw)
                    : (typeof raw === 'string'
                        ? (type === 'int' ? parseInt(raw, 10) : parseFloat(raw))
                        : NaN);
                if (!Number.isFinite(val)) return;
                valueDisplay.textContent = type === 'int' ? val : val.toFixed(2);
                onChange(key, val);
            });

            rangeWrapper.appendChild(input);
            rangeWrapper.appendChild(valueDisplay);
            wrapper.appendChild(rangeWrapper);
        } else {
            return null;
        }

        container.appendChild(wrapper);
        return wrapper;
    }

    function buildControlsForEffect(container, effect, onChange) {
        if (!container) return { values: Object.create(null), uniformMap: Object.create(null) };
        container.innerHTML = '';

        if (!effect || !effect.globals || typeof effect.globals !== 'object') {
            const msg = document.createElement('div');
            msg.className = 'no-params-message';
            msg.textContent = 'No adjustable parameters';
            container.appendChild(msg);
            return { values: Object.create(null), uniformMap: Object.create(null) };
        }

        const values = Object.create(null);
        const uniformMap = Object.create(null);  // Maps control key to uniform name
        const globals = effect.globals;

        for (const [key, spec] of Object.entries(globals)) {
            if (!spec || typeof spec !== 'object') continue;
            if (spec.ui && spec.ui.control === false) continue;
            if (spec.type === 'surface') continue;

            values[key] = spec.default;
            uniformMap[key] = spec.uniform || key;  // Use spec.uniform if available

            createControl(container, key, spec, values[key], (k, v) => {
                values[k] = v;
                onChange(values, uniformMap);
            });
        }

        if (Object.keys(values).length === 0) {
            const msg = document.createElement('div');
            msg.className = 'no-params-message';
            msg.textContent = 'No adjustable parameters';
            container.appendChild(msg);
        }

        return { values, uniformMap };
    }

    async function initShaderViewer(container) {
        const canvas = container.querySelector('.shader-viewer-canvas');
        const select = container.querySelector('.shader-viewer-select');
        const paramsContainer = container.querySelector('.shader-viewer-params');
        const loadingIndicator = container.querySelector('.shader-viewer-loading');
        const randomButton = container.querySelector('.shader-viewer-random');
        const dslOverlay = container.querySelector('.shader-viewer-dsl-overlay');

        // Allow filtering namespaces via data-namespaces attribute (comma-separated)
        const namespacesAttr = container.dataset?.namespaces;
        let EFFECT_DIRS;
        if (namespacesAttr) {
            const parsed = namespacesAttr.split(',').map(ns => ns.trim()).filter(Boolean).map(ns => ({ namespace: ns }));
            EFFECT_DIRS = parsed.length > 0 ? parsed : DEFAULT_EFFECT_DIRS;
        } else {
            EFFECT_DIRS = DEFAULT_EFFECT_DIRS;
        }

        if (!canvas || !select || !paramsContainer) {
            console.error('Shader viewer: missing required elements');
            return;
        }

        if (loadingIndicator) {
            loadingIndicator.textContent = 'Loading shaders...';
            loadingIndicator.style.display = 'block';
        }

        try {
            await ensureCoreBundleLoaded();
        } catch (e) {
            console.error('Failed to load shader core:', e);
            paramsContainer.innerHTML = `<div class="shader-viewer-error">Failed to load shader library: ${escapeHtml(safeErrorText(e))}</div>`;
            if (loadingIndicator) loadingIndicator.style.display = 'none';
            return;
        }

        // Create CanvasRenderer - matches demo/shaders/index.html exactly
        const CanvasRenderer = NoisemakerShaders.CanvasRenderer;
        if (!CanvasRenderer) {
            paramsContainer.innerHTML = '<div class="shader-viewer-error">CanvasRenderer not available</div>';
            if (loadingIndicator) loadingIndicator.style.display = 'none';
            return;
        }

        let renderer = null;
        let currentEffect = null;
        let currentUniforms = {};
        let selectSequence = 0;

        try {
            // Matches demo: basePath for manifest, bundlePath for effect bundles
            renderer = new CanvasRenderer({
                canvas: canvas,
                width: canvas.width,
                height: canvas.height,
                basePath: BASE_PATH,
                preferWebGPU: false,
                useBundles: true,
                bundlePath: BUNDLE_PATH
            });
        } catch (e) {
            console.error('Failed to create renderer:', e);
            paramsContainer.innerHTML = `<div class="shader-viewer-error">Failed to create renderer: ${escapeHtml(safeErrorText(e))}</div>`;
            if (loadingIndicator) loadingIndicator.style.display = 'none';
            return;
        }

        // Load manifest using renderer.loadManifest() - matches demo exactly
        try {
            await renderer.loadManifest();
        } catch (e) {
            console.error('Failed to load manifest:', e);
            paramsContainer.innerHTML = `<div class="shader-viewer-error">Failed to load effects manifest: ${escapeHtml(safeErrorText(e))}</div>`;
            if (loadingIndicator) loadingIndicator.style.display = 'none';
            return;
        }

        // Build effects list - matches demo/shaders/index.html loadEffects() exactly
        const effects = [];
        for (const dir of EFFECT_DIRS) {
            const effectNames = typeof renderer.getEffectsFromManifest === 'function'
                ? renderer.getEffectsFromManifest(dir.namespace)
                : [];
            if (!Array.isArray(effectNames)) continue;
            for (const effectName of effectNames) {
                if (typeof effectName !== 'string' || !effectName) continue;
                const effectId = `${dir.namespace}/${effectName}`;
                effects.push({
                    namespace: dir.namespace,
                    name: effectName,
                    description: typeof renderer.getEffectDescription === 'function'
                        ? renderer.getEffectDescription(effectId)
                        : '',
                    instance: null,
                    loaded: false
                });
            }
        }

        // Populate effect selector - matches demo-ui.js populateEffectSelector() exactly
        select.innerHTML = '';
        
        const grouped = Object.create(null);
        effects.forEach(effect => {
            if (!grouped[effect.namespace]) {
                grouped[effect.namespace] = [];
            }
            grouped[effect.namespace].push(effect);
        });

        // Sort namespaces: non-classic first, then classic - matches demo-ui.js exactly
        const sortedNamespaces = Object.keys(grouped).sort((a, b) => {
            const aIsClassic = a.startsWith('classic');
            const bIsClassic = b.startsWith('classic');
            if (aIsClassic && !bIsClassic) return 1;
            if (!aIsClassic && bIsClassic) return -1;
            return a.localeCompare(b);
        });

        sortedNamespaces.forEach(namespace => {
            const effectList = grouped[namespace];
            const optgroup = document.createElement('optgroup');
            optgroup.label = camelToSpaceCase(namespace);
            
            effectList.sort((a, b) => a.name.localeCompare(b.name)).forEach(effect => {
                const option = document.createElement('option');
                option.value = `${namespace}/${effect.name}`;
                option.textContent = camelToSpaceCase(effect.name);
                if (effect.description) {
                    option.classList.add('tooltip');
                    if (option.dataset) {
                        option.dataset.title = effect.description;
                    }
                }
                optgroup.appendChild(option);
            });
            
            select.appendChild(optgroup);
        });

        // Reuse the core bundle's DSL builder and effect extractor so docs
        // examples stay aligned with the 2.x demo UI and effect catalog.
        const dslBuilder = NoisemakerShaders?.UIController?.prototype
            ? Object.create(NoisemakerShaders.UIController.prototype)
            : null;
        if (dslBuilder) dslBuilder._parameterValues = {};

        function buildDslSource(effect) {
            if (!dslBuilder || !effect || !effect.instance || typeof dslBuilder.buildDslSource !== 'function') return '';
            return dslBuilder.buildDslSource(effect);
        }

        function extractEffectNamesFromDsl(dsl, manifest) {
            if (typeof NoisemakerShaders?.extractEffectNamesFromDsl !== 'function') return [];
            const result = NoisemakerShaders.extractEffectNamesFromDsl(dsl, manifest || {});
            return Array.isArray(result) ? result : [];
        }

        async function selectEffect(effectPath) {
            const currentSelect = ++selectSequence;
            const pathStr = typeof effectPath === 'string' ? effectPath : '';
            const [namespace, name] = pathStr.split('/');
            
            const placeholderEntry = effects.find(e => e.namespace === namespace && e.name === name);
            
            if (!placeholderEntry) {
                paramsContainer.innerHTML = `<div class="shader-viewer-error">Effect ${escapeHtml(safeErrorText(effectPath))} not found</div>`;
                return;
            }

            if (loadingIndicator) {
                loadingIndicator.textContent = `Loading ${name}...`;
                loadingIndicator.style.display = 'block';
            }
            canvas.style.opacity = '0.5';

            try {
                // Load the effect using CanvasRenderer
                const effectId = `${namespace}/${name}`;
                const loadedEffect = await renderer.loadEffect(effectId);
                if (currentSelect !== selectSequence) return;
                if (!loadedEffect || !loadedEffect.instance) {
                    throw new Error(`Effect ${effectId} failed to load`);
                }
                
                placeholderEntry.instance = loadedEffect.instance;
                placeholderEntry.loaded = true;
                currentEffect = placeholderEntry;

                // Build DSL and discover dependencies so points controls match
                // the renderer effect used by the program (pointsRender vs
                // pointsBillboardRender).
                const dsl = buildDslSource(currentEffect);
                const effectsInDsl = extractEffectNamesFromDsl(dsl, renderer.manifest);

                // Build controls - for points namespace, show controls for entire chain
                paramsContainer.innerHTML = '';
                const allUniforms = Object.create(null);
                const allUniformMaps = Object.create(null);
                
                if (namespace === 'points') {
                    // Load pointsEmit and the active points renderer effect
                    const pointsRenderId = effectsInDsl.some(e => e?.effectId === 'render/pointsBillboardRender')
                        ? 'render/pointsBillboardRender'
                        : 'render/pointsRender';
                    const pointsEmitEffect = await renderer.loadEffect('render/pointsEmit');
                    if (currentSelect !== selectSequence) return;
                    if (!pointsEmitEffect || !pointsEmitEffect.instance) {
                        throw new Error('Effect render/pointsEmit failed to load');
                    }
                    const pointsRenderEffect = await renderer.loadEffect(pointsRenderId);
                    if (currentSelect !== selectSequence) return;
                    if (!pointsRenderEffect || !pointsRenderEffect.instance) {
                        throw new Error(`Effect ${pointsRenderId} failed to load`);
                    }
                    
                    // Build controls for pointsEmit
                    const emitSection = document.createElement('div');
                    emitSection.className = 'shader-viewer-section';
                    const emitHeader = document.createElement('h4');
                    emitHeader.textContent = 'Agent Initialization';
                    emitSection.appendChild(emitHeader);
                    paramsContainer.appendChild(emitSection);
                    
                    const emitResult = buildControlsForEffect(emitSection, pointsEmitEffect.instance, (newValues, uniformMap) => {
                        Object.assign(allUniforms, newValues);
                        Object.assign(allUniformMaps, uniformMap);
                        if (renderer?._pipeline && typeof renderer._pipeline.setUniform === 'function') {
                            for (const [k, v] of Object.entries(newValues)) {
                                const uniformName = Object.hasOwn(uniformMap, k) ? uniformMap[k] : k;
                                renderer._pipeline.setUniform(uniformName, v);
                            }
                        }
                    });
                    Object.assign(allUniforms, emitResult.values);
                    Object.assign(allUniformMaps, emitResult.uniformMap);
                    
                    // Build controls for behavior effect
                    const behaviorSection = document.createElement('div');
                    behaviorSection.className = 'shader-viewer-section';
                    const behaviorHeader = document.createElement('h4');
                    behaviorHeader.textContent = 'Behavior';
                    behaviorSection.appendChild(behaviorHeader);
                    paramsContainer.appendChild(behaviorSection);
                    
                    const behaviorResult = buildControlsForEffect(behaviorSection, currentEffect.instance, (newValues, uniformMap) => {
                        Object.assign(allUniforms, newValues);
                        Object.assign(allUniformMaps, uniformMap);
                        if (renderer?._pipeline && typeof renderer._pipeline.setUniform === 'function') {
                            for (const [k, v] of Object.entries(newValues)) {
                                const uniformName = Object.hasOwn(uniformMap, k) ? uniformMap[k] : k;
                                renderer._pipeline.setUniform(uniformName, v);
                            }
                        }
                    });
                    Object.assign(allUniforms, behaviorResult.values);
                    Object.assign(allUniformMaps, behaviorResult.uniformMap);
                    
                    // Build controls for points renderer without mutating the
                    // shared effect definition's default viewMode.
                    const behaviorViewMode = currentEffect.instance.globals?.viewMode;
                    let pointsRenderInstance = pointsRenderEffect.instance;
                    if (behaviorViewMode && pointsRenderInstance.globals?.viewMode) {
                        pointsRenderInstance = {
                            ...pointsRenderInstance,
                            globals: {
                                ...pointsRenderInstance.globals,
                                viewMode: {
                                    ...pointsRenderInstance.globals.viewMode,
                                    default: behaviorViewMode.default
                                }
                            }
                        };
                    }
                    
                    const renderSection = document.createElement('div');
                    renderSection.className = 'shader-viewer-section';
                    const renderHeader = document.createElement('h4');
                    renderHeader.textContent = 'Rendering';
                    renderSection.appendChild(renderHeader);
                    paramsContainer.appendChild(renderSection);
                    
                    const renderResult = buildControlsForEffect(renderSection, pointsRenderInstance, (newValues, uniformMap) => {
                        Object.assign(allUniforms, newValues);
                        Object.assign(allUniformMaps, uniformMap);
                        if (renderer?._pipeline && typeof renderer._pipeline.setUniform === 'function') {
                            for (const [k, v] of Object.entries(newValues)) {
                                const uniformName = Object.hasOwn(uniformMap, k) ? uniformMap[k] : k;
                                renderer._pipeline.setUniform(uniformName, v);
                            }
                        }
                    });
                    Object.assign(allUniforms, renderResult.values);
                    Object.assign(allUniformMaps, renderResult.uniformMap);
                    
                    currentUniforms = allUniforms;
                } else {
                    // Regular effect - just build controls for the selected effect
                    const controlResult = buildControlsForEffect(paramsContainer, currentEffect.instance, (newValues, uniformMap) => {
                        currentUniforms = newValues;
                        if (renderer?._pipeline && typeof renderer._pipeline.setUniform === 'function') {
                            for (const [k, v] of Object.entries(newValues)) {
                                const uniformName = Object.hasOwn(uniformMap, k) ? uniformMap[k] : k;
                                renderer._pipeline.setUniform(uniformName, v);
                            }
                        }
                    });
                    currentUniforms = controlResult.values;
                }

                // Dispose old pipeline before building new one - matches demo exactly
                await renderer.dispose({ loseContext: false, resetCanvas: false });
                if (currentSelect !== selectSequence) return;

                // Update DSL overlay - wrap each line in a span for per-line background
                if (dslOverlay) {
                    const lines = typeof dsl === 'string' ? dsl.split('\n').filter(l => l.trim()) : [];
                    dslOverlay.innerHTML = lines.map(line => `<span>${escapeHtml(line)}</span>`).join('<br>');
                }

                // Load any dependencies in the DSL - matches demo exactly
                const loadedSet = renderer.loadedEffects;
                const manifest = renderer.manifest && typeof renderer.manifest === 'object' ? renderer.manifest : null;
                const effectIdsToLoad = effectsInDsl
                    .map(e => e?.effectId)
                    .filter(id => typeof id === 'string' && !(loadedSet && typeof loadedSet.has === 'function' && loadedSet.has(id)) && manifest && Object.hasOwn(manifest, id) && manifest[id]);
                
                if (effectIdsToLoad.length > 0) {
                    if (loadingIndicator) {
                        loadingIndicator.textContent = `Loading dependencies...`;
                    }
                    await renderer.loadEffects(effectIdsToLoad);
                    if (currentSelect !== selectSequence) return;
                }

                if (loadingIndicator) {
                    loadingIndicator.textContent = `Compiling shaders...`;
                }
                
                await renderer.compile(dsl);
                if (currentSelect !== selectSequence) return;
                renderer.start();

                canvas.style.opacity = '1';
                if (loadingIndicator) {
                    loadingIndicator.style.display = 'none';
                }

            } catch (e) {
                if (currentSelect !== selectSequence) return;
                console.error('Failed to load effect:', e);
                paramsContainer.innerHTML = `<div class="shader-viewer-error">Error: ${escapeHtml(safeErrorText(e))}</div>`;
                canvas.style.opacity = '1';
                if (loadingIndicator) {
                    loadingIndicator.style.display = 'none';
                }
            }
        }

        select.addEventListener('change', () => {
            selectEffect(select.value);
        });

        if (randomButton) {
            randomButton.addEventListener('click', () => {
                const newSeed = Math.floor(Math.random() * 100) + 1;
                if (renderer?._pipeline && typeof renderer._pipeline.setUniform === 'function') {
                    renderer._pipeline.setUniform('seed', newSeed);
                }
            });
        }

        if (loadingIndicator) {
            loadingIndicator.style.display = 'none';
        }
        
        // Check for explicit default effect via data-default-effect attribute
        const defaultEffectAttr = container.dataset?.defaultEffect;
        let defaultEffect = null;
        
        if (defaultEffectAttr) {
            // Use specified default if it exists in the effects list
            const exists = effects.some(e => `${e.namespace}/${e.name}` === defaultEffectAttr);
            if (exists) {
                defaultEffect = defaultEffectAttr;
            }
        }
        
        // Fall back to first effect if no explicit default or it doesn't exist
        if (!defaultEffect && effects.length > 0) {
            defaultEffect = `${effects[0].namespace}/${effects[0].name}`;
        }
        
        if (defaultEffect) {
            await selectEffect(defaultEffect);
        }
    }

    function initAll() {
        const viewers = document.querySelectorAll('.shader-viewer-container');
        viewers.forEach(viewer => {
            initShaderViewer(viewer);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initAll);
    } else {
        initAll();
    }

})();
