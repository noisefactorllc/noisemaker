/**
 * Effect Reference Page - Interactive shader effect documentation
 *
 * Displays effect description, help documentation, and live demo.
 * Uses the bundled effect versions which include help.md content.
 */

(function() {
    'use strict';

    // Resolve base paths relative to the current page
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
    
    // Namespace order for effect selection
    const EFFECT_DIRS = [
        { namespace: 'synth', label: 'Synth (Generators)' },
        { namespace: 'filter', label: 'Filter (Processors)' },
        { namespace: 'mixer', label: 'Mixer (Blend/Composite)' },
        { namespace: 'render', label: 'Render (Utilities)' },
        { namespace: 'points', label: 'Points (Particle/Agent)' },
        { namespace: 'synth3d', label: 'Synth 3D (Volumetric)' },
        { namespace: 'filter3d', label: 'Filter 3D (Volumetric)' },
        { namespace: 'classicNoisedeck', label: 'Classic Noisedeck' }
    ];
    
    let NoisemakerShaders = null;
    let renderer = null;
    let effects = [];
    let currentEffect = null;
    let currentUniforms = {};
    let selectSequence = 0;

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

    function isPlainRecord(value) {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    function ownProp(obj, key) {
        return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined;
    }

    function safeErrorText(err) {
        if (err && typeof err === 'object') {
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

    function camelToTitleCase(str) {
        const spaced = camelToSpaceCase(str);
        return spaced.charAt(0).toUpperCase() + spaced.slice(1);
    }

    /**
     * Create a control element for an effect parameter
     */
    function createControl(container, key, spec, currentValue, onChange) {
        if (!container || !isPlainRecord(spec)) return null;
        const wrapper = document.createElement('div');
        wrapper.className = 'shader-live-control';

        const label = document.createElement('label');
        label.textContent = camelToSpaceCase(key);
        wrapper.appendChild(label);

        let input;
        const rawType = ownProp(spec, 'type');
        const type = typeof rawType === 'string' && rawType ? rawType : 'float';
        const rawChoices = ownProp(spec, 'choices');

        if (isPlainRecord(rawChoices)) {
            const choiceEntries = Object.entries(rawChoices);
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
                let idx = NaN;
                if (typeof raw === 'number') {
                    if (Number.isInteger(raw)) idx = raw;
                } else if (typeof raw === 'string') {
                    const trimmed = raw.trim();
                    if (/^\d+$/.test(trimmed)) idx = Number(trimmed);
                }
                if (Number.isInteger(idx) && idx >= 0 && idx < choiceEntries.length && typeof onChange === 'function') {
                    onChange(key, choiceEntries[idx][1]);
                }
            });
            wrapper.appendChild(input);
        } else if (type === 'boolean') {
            input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = !!currentValue;
            input.addEventListener('change', () => {
                if (typeof onChange === 'function') onChange(key, input.checked);
            });
            wrapper.appendChild(input);
        } else if (type === 'int' || type === 'float') {
            const rangeWrapper = document.createElement('div');
            rangeWrapper.style.display = 'flex';
            rangeWrapper.style.alignItems = 'center';
            rangeWrapper.style.gap = '8px';
            rangeWrapper.style.flex = '1';

            const rawMin = ownProp(spec, 'min');
            const min = typeof rawMin === 'number' && Number.isFinite(rawMin) ? rawMin : 0;
            const defaultMax = type === 'int' ? 10 : 1;
            const rawMaxProp = ownProp(spec, 'max');
            const rawMax = typeof rawMaxProp === 'number' && Number.isFinite(rawMaxProp) ? rawMaxProp : defaultMax;
            const max = rawMax >= min ? rawMax : min;
            const rawStep = type === 'int' ? 1 : (max - min) / 100;
            const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : (type === 'int' ? 1 : 0.01);
            const rawInitial = currentValue ?? ownProp(spec, 'default') ?? min;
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
                let val = NaN;
                if (typeof raw === 'number') {
                    val = raw;
                } else if (typeof raw === 'string') {
                    const trimmed = raw.trim();
                    if (trimmed !== '') val = Number(trimmed);
                }
                if (!Number.isFinite(val)) return;
                if (type === 'int' && !Number.isInteger(val)) return;
                valueDisplay.textContent = type === 'int' ? val : val.toFixed(2);
                if (typeof onChange === 'function') onChange(key, val);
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

    /**
     * Build controls for an effect
     */
    function buildControlsForEffect(container, effect, onChange) {
        if (!container) return { values: Object.create(null), uniformMap: Object.create(null) };
        container.innerHTML = '';

        if (!effect || !Object.hasOwn(effect, 'globals') || !effect.globals || typeof effect.globals !== 'object' || Array.isArray(effect.globals)) {
            const msg = document.createElement('div');
            msg.className = 'no-params-message';
            msg.textContent = 'No adjustable parameters';
            container.appendChild(msg);
            return { values: Object.create(null), uniformMap: Object.create(null) };
        }

        const values = Object.create(null);
        const uniformMap = Object.create(null);
        const globals = effect.globals;

        for (const [key, spec] of Object.entries(globals)) {
            if (!isPlainRecord(spec)) continue;
            const ui = ownProp(spec, 'ui');
            if (isPlainRecord(ui) && ownProp(ui, 'control') === false) continue;
            if (ownProp(spec, 'type') === 'surface') continue;

            const initial = ownProp(spec, 'default');
            const control = createControl(container, key, spec, initial, (k, v) => {
                values[k] = v;
                if (typeof onChange === 'function') onChange(values, uniformMap);
            });
            if (!control) continue;
            values[key] = initial;
            const rawUniform = ownProp(spec, 'uniform');
            uniformMap[key] = typeof rawUniform === 'string' && rawUniform ? rawUniform : key;
        }

        if (Object.keys(values).length === 0) {
            const msg = document.createElement('div');
            msg.className = 'no-params-message';
            msg.textContent = 'No adjustable parameters';
            container.appendChild(msg);
        }

        return { values, uniformMap };
    }

    /**
     * Build DSL source for an effect using the core bundle's UIController logic
     */
    function buildDslSource(effect) {
        if (!effect || !effect.instance || !NoisemakerShaders?.UIController?.prototype) return '';
        const dslBuilder = Object.create(NoisemakerShaders.UIController.prototype);
        if (typeof dslBuilder.buildDslSource !== 'function') return '';
        dslBuilder._parameterValues = {};
        return dslBuilder.buildDslSource(effect);
    }

    /**
     * Extract effect names from DSL for loading dependencies
     */
    function extractEffectNamesFromDsl(dsl, manifest) {
        if (typeof NoisemakerShaders?.extractEffectNamesFromDsl !== 'function') return [];
        const result = NoisemakerShaders.extractEffectNamesFromDsl(dsl, manifest || {});
        return Array.isArray(result) ? result : [];
    }

    /**
     * Render markdown help content to HTML
     */
    function renderHelp(markdown) {
        if (typeof markdown !== 'string' || !markdown) return '<p><em>No documentation available for this effect.</em></p>';
        
        // Use marked.js if available
        if (window.marked && typeof window.marked.parse === 'function') {
            try {
                const rendered = window.marked.parse(markdown);
                if (typeof rendered === 'string') {
                    const content = document.createElement('div');
                    if (typeof content.setHTML === 'function') {
                        content.setHTML(rendered);
                        return content.innerHTML;
                    }
                }
            } catch {
                // Fall through to escaped preformatted fallback.
            }
        }
        
        // Fallback: very basic markdown rendering
        return '<pre>' + escapeHtml(markdown) + '</pre>';
    }

    /**
     * Select and display an effect
     */
    async function selectEffect(effectPath) {
        const currentSelect = ++selectSequence;
        const select = document.getElementById('effect-ref-select');
        const titleEl = document.getElementById('effect-ref-title');
        const descriptionEl = document.getElementById('effect-ref-description');
        const helpContentEl = document.getElementById('effect-ref-help-content');
        const paramsContainer = document.getElementById('effect-ref-params');
        const canvas = document.getElementById('effect-ref-canvas');
        const loadingEl = document.getElementById('effect-ref-loading');

        const pathStr = typeof effectPath === 'string' ? effectPath : '';
        const [namespace, name] = pathStr.split('/');
        
        const placeholderEntry = effects.find(e => e.namespace === namespace && e.name === name);
        
        if (!placeholderEntry) {
            if (helpContentEl) {
                helpContentEl.innerHTML = `<p class="error">Effect ${escapeHtml(safeErrorText(effectPath))} not found</p>`;
            }
            return;
        }

        // Show loading state
        if (loadingEl) {
            loadingEl.style.display = 'block';
            loadingEl.textContent = `Loading ${name}...`;
        }
        if (canvas) canvas.style.opacity = '0.5';

        try {
            // Load the effect using CanvasRenderer
            const effectId = `${namespace}/${name}`;
            const loadedEffect = await renderer.loadEffect(effectId);
            if (currentSelect !== selectSequence) return;
            const loadedInstance = isPlainRecord(loadedEffect) ? ownProp(loadedEffect, 'instance') : null;
            if (!loadedInstance || typeof loadedInstance !== 'object' || Array.isArray(loadedInstance)) {
                throw new Error(`Effect ${effectId} failed to load`);
            }
            
            placeholderEntry.instance = loadedInstance;
            placeholderEntry.loaded = true;
            // Help is attached to the instance by the bundle loader
            placeholderEntry.help = Object.hasOwn(loadedInstance, 'help') && typeof loadedInstance.help === 'string'
                ? loadedInstance.help
                : null;
            currentEffect = placeholderEntry;

            // Update title
            if (titleEl) titleEl.textContent = camelToTitleCase(name);
            
            // Update description from effect definition
            const ownDescription = Object.hasOwn(currentEffect.instance, 'description') && typeof currentEffect.instance.description === 'string'
                ? currentEffect.instance.description
                : '';
            const manifestDescription = typeof renderer.getEffectDescription === 'function'
                ? renderer.getEffectDescription(effectId)
                : '';
            const description = ownDescription ||
                               (typeof manifestDescription === 'string' ? manifestDescription : '') ||
                               `${camelToTitleCase(namespace)} effect`;
            if (descriptionEl) descriptionEl.textContent = description;
            
            // Render help documentation
            if (helpContentEl) {
                const program = Object.hasOwn(loadedInstance, 'defaultProgram') && loadedInstance.defaultProgram;
                helpContentEl.innerHTML = !placeholderEntry.help && typeof program === 'string' && program.trim()
                    ? `<h3>Default program</h3><pre>${escapeHtml(program)}</pre>`
                    : renderHelp(placeholderEntry.help);
            }

            // Build DSL for demo
            const dsl = buildDslSource(currentEffect);

            // Build controls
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

            // Dispose old pipeline and build new one
            if (typeof renderer.dispose === 'function') {
                await renderer.dispose({ loseContext: false, resetCanvas: false });
            }
            if (currentSelect !== selectSequence) return;

            // Load dependencies
            const effectsInDsl = extractEffectNamesFromDsl(dsl, renderer.manifest);
            const loadedSet = renderer.loadedEffects;
            const manifest = isPlainRecord(renderer.manifest) ? renderer.manifest : null;
            const effectIdsToLoad = [];
            for (let i = 0; i < effectsInDsl.length; i++) {
                if (!Object.hasOwn(effectsInDsl, i)) continue;
                const entry = effectsInDsl[i];
                const id = isPlainRecord(entry) ? ownProp(entry, 'effectId') : null;
                if (typeof id === 'string' && !(loadedSet && typeof loadedSet.has === 'function' && loadedSet.has(id)) && manifest && Object.hasOwn(manifest, id) && manifest[id]) {
                    effectIdsToLoad.push(id);
                }
            }
            
            if (effectIdsToLoad.length > 0 && typeof renderer.loadEffects === 'function') {
                if (loadingEl) loadingEl.textContent = 'Loading dependencies...';
                await renderer.loadEffects(effectIdsToLoad);
                if (currentSelect !== selectSequence) return;
            }

            if (loadingEl) loadingEl.textContent = 'Compiling shaders...';
            if (typeof renderer.compile === 'function') {
                await renderer.compile(dsl);
            }
            if (currentSelect !== selectSequence) return;
            if (typeof renderer.start === 'function') {
                renderer.start();
            }

            if (canvas) canvas.style.opacity = '1';
            if (loadingEl) loadingEl.style.display = 'none';

        } catch (e) {
            if (currentSelect !== selectSequence) return;
            console.error('Failed to load effect:', e);
            if (helpContentEl) {
                helpContentEl.innerHTML = `<p class="error">Error loading effect: ${escapeHtml(safeErrorText(e))}</p>`;
            }
            if (canvas) canvas.style.opacity = '1';
            if (loadingEl) loadingEl.style.display = 'none';
        }
    }

    /**
     * Initialize the effect reference page
     */
    async function init() {
        const select = document.getElementById('effect-ref-select');
        const canvas = document.getElementById('effect-ref-canvas');
        const loadingEl = document.getElementById('effect-ref-loading');
        const randomBtn = document.getElementById('effect-ref-random');

        if (!select || !canvas) {
            console.error('Effect reference: missing required elements');
            return;
        }

        const setHelpError = (html) => {
            const helpEl = document.getElementById('effect-ref-help-content');
            if (helpEl) helpEl.innerHTML = html;
        };

        if (loadingEl) {
            loadingEl.style.display = 'block';
            loadingEl.textContent = 'Loading shader library...';
        }

        try {
            await ensureCoreBundleLoaded();
        } catch (e) {
            console.error('Failed to load shader core:', e);
            setHelpError(`<p class="error">Failed to load shader library: ${escapeHtml(safeErrorText(e))}</p>`);
            if (loadingEl) loadingEl.style.display = 'none';
            return;
        }

        // Create renderer
        const CanvasRenderer = NoisemakerShaders?.CanvasRenderer;
        if (typeof CanvasRenderer !== 'function') {
            setHelpError('<p class="error">CanvasRenderer not available</p>');
            if (loadingEl) loadingEl.style.display = 'none';
            return;
        }

        try {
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
            setHelpError(`<p class="error">Failed to create renderer: ${escapeHtml(safeErrorText(e))}</p>`);
            if (loadingEl) loadingEl.style.display = 'none';
            return;
        }

        // Load manifest
        try {
            await renderer.loadManifest();
        } catch (e) {
            console.error('Failed to load manifest:', e);
            setHelpError(`<p class="error">Failed to load effects manifest: ${escapeHtml(safeErrorText(e))}</p>`);
            if (loadingEl) loadingEl.style.display = 'none';
            return;
        }

        // Build effects list
        effects = [];
        const namespaces = new Set(EFFECT_DIRS.map(dir => dir.namespace));
        for (const id of Object.keys(renderer.manifest || {})) {
            if (id.includes('/')) namespaces.add(id.split('/')[0]);
        }
        for (const namespace of namespaces) {
            const effectNames = typeof renderer.getEffectsFromManifest === 'function'
                ? renderer.getEffectsFromManifest(namespace)
                : [];
            if (!Array.isArray(effectNames)) continue;
            for (let i = 0; i < effectNames.length; i++) {
                if (!Object.hasOwn(effectNames, i)) continue;
                const effectName = effectNames[i];
                if (typeof effectName !== 'string' || !effectName) continue;
                const effectId = `${namespace}/${effectName}`;
                const rawDescription = typeof renderer.getEffectDescription === 'function'
                    ? renderer.getEffectDescription(effectId)
                    : '';
                effects.push({
                    namespace,
                    name: effectName,
                    description: typeof rawDescription === 'string' ? rawDescription : '',
                    instance: null,
                    loaded: false,
                    help: null
                });
            }
        }

        // Populate select dropdown with optgroups
        select.innerHTML = '';
        
        const grouped = Object.create(null);
        effects.forEach(effect => {
            if (!grouped[effect.namespace]) {
                grouped[effect.namespace] = [];
            }
            grouped[effect.namespace].push(effect);
        });

        // Sort: non-classic first, then classic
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
            
            // Find display label for namespace
            const dirInfo = EFFECT_DIRS.find(d => d.namespace === namespace);
            optgroup.label = dirInfo ? dirInfo.label : camelToTitleCase(namespace);
            
            effectList.sort((a, b) => a.name.localeCompare(b.name)).forEach(effect => {
                const option = document.createElement('option');
                option.value = `${namespace}/${effect.name}`;
                option.textContent = camelToTitleCase(effect.name);
                if (effect.description) {
                    option.title = effect.description;
                }
                optgroup.appendChild(option);
            });
            
            select.appendChild(optgroup);
        });

        // Event listeners
        select.addEventListener('change', () => {
            selectEffect(select.value);
        });

        if (randomBtn) {
            randomBtn.addEventListener('click', () => {
                const newSeed = Math.floor(Math.random() * 100) + 1;
                if (renderer?._pipeline && typeof renderer._pipeline.setUniform === 'function') {
                    renderer._pipeline.setUniform('seed', newSeed);
                }
            });
        }

        if (loadingEl) loadingEl.style.display = 'none';

        // Load default effect (noise is a good starting point)
        const defaultEffect = effects.find(e => e.namespace === 'synth' && e.name === 'noise') 
                           || effects[0];
        if (defaultEffect) {
            select.value = `${defaultEffect.namespace}/${defaultEffect.name}`;
            await selectEffect(`${defaultEffect.namespace}/${defaultEffect.name}`);
        }
    }

    // Initialize on DOM ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();
