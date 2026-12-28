/**
 * Docs version switcher.
 *
 * docs.noisemaker.graphics serves the Noisemaker 1.x docs at the site root and the
 * 2.x docs under /2.x/. This script adds a version select to the sidebar. A
 * change of version opens the same page in the other version. If that page
 * does not exist there, it opens the home page of that version.
 */

(function() {
    'use strict';

    const VERSIONS = [
        { label: '1.x', major: '1', root: '/' },
        { label: '2.x', major: '2', root: '/2.x/' },
    ];

    // documentation_options.js declares DOCUMENTATION_OPTIONS with const, so it
    // is a global binding but not a property of window.
    function currentVersion() {
        const options = typeof DOCUMENTATION_OPTIONS === 'object' && DOCUMENTATION_OPTIONS !== null && !Array.isArray(DOCUMENTATION_OPTIONS)
            ? DOCUMENTATION_OPTIONS
            : null;
        let rawVersion = '';
        if (options && Object.hasOwn(options, 'VERSION')) {
            try {
                const value = options.VERSION;
                if (typeof value === 'string') {
                    rawVersion = value;
                } else if (typeof value === 'number' && Number.isFinite(value)) {
                    rawVersion = String(value);
                }
            } catch {
                rawVersion = '';
            }
        }
        const major = rawVersion.trim().replace(/^v/i, '').split('.')[0];
        return VERSIONS.find((version) => version.major === major) || VERSIONS[0];
    }

    // The page path below the root of the version that serves this page.
    // Sphinx writes that root, relative to the page, into data-content_root.
    function pagePath() {
        const contentRoot = typeof document.documentElement?.dataset?.content_root === 'string' && document.documentElement.dataset.content_root
            ? document.documentElement.dataset.content_root
            : './';
        let root;
        try {
            const base = new URL(window.location?.href);
            const resolved = new URL(contentRoot, base);
            if (resolved.origin !== base.origin) return '';
            root = resolved.pathname;
        } catch {
            return '';
        }
        const path = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
        if (path === '/2.x') return '';
        if (path.startsWith('/2.x/')) return path.slice('/2.x/'.length).replace(/^\/+/, '');
        const normalizedRoot = root.endsWith('/') ? root : root + '/';
        return path.startsWith(normalizedRoot) ? path.slice(normalizedRoot.length).replace(/^\/+/, '') : '';
    }

    let openSequence = 0;

    async function open(version) {
        if (!window.location || !version || typeof version.root !== 'string') return;
        const currentOpen = ++openSequence;
        if (typeof fetch !== 'function') {
            window.location.href = version.root;
            return;
        }
        const target = version.root + pagePath();
        const hash = typeof window.location.hash === 'string' ? window.location.hash : '';
        try {
            const response = await fetch(target, { method: 'HEAD' });
            if (currentOpen !== openSequence) return;
            window.location.href = response?.ok ? target + hash : version.root;
        } catch (error) {
            if (currentOpen !== openSequence) return;
            window.location.href = version.root;
        }
    }

    function build() {
        const brand = document.querySelector('.sidebar-brand');
        if (!brand) return;
        const current = currentVersion();

        const label = document.createElement('label');
        label.className = 'nm-version-switcher';
        label.append('Version');

        const select = document.createElement('select');
        for (const version of VERSIONS) {
            select.add(new Option(version.label, version.label, false, version === current));
        }
        select.addEventListener('change', () => {
            const version = VERSIONS.find((candidate) => candidate.label === select.value);
            if (version && version !== current) open(version);
            else openSequence++;
        });

        label.append(select);
        if (typeof brand.insertAdjacentElement === 'function') {
            brand.insertAdjacentElement('afterend', label);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', build);
    } else {
        build();
    }
})();
