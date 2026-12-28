"""
Sphinx extension for embedding live Noisemaker.js examples.

This extension provides the `.. noisemaker-live::` directive which generates
interactive canvas elements that render Noisemaker presets in the browser.

Usage:
    .. noisemaker-live::
       :preset: acid
       :seed: 12345
       :width: 512
       :height: 512
       :caption: An acid preset example

The directive generates a canvas element with data attributes that the
JavaScript runtime (noisemaker-live.js) uses to render the example.
"""

import html
import re

from docutils import nodes
from docutils.parsers.rst import Directive, directives
from sphinx.application import Sphinx


def _escape_attr(value) -> str:
    return html.escape(str(value), quote=True)


def _sanitize_data_key(key: str) -> str:
    sanitized = re.sub(r'[^a-z0-9-]', '-', str(key).replace('_', '-').lower())
    return re.sub(r'-+', '-', sanitized).strip('-')


class _LiveOptions(dict):
    """Pass effect parameters through docutils while keeping typed options."""

    def __missing__(self, name):
        if re.fullmatch(r'[a-z][a-z0-9_-]*', name):
            return directives.unchanged
        raise KeyError(name)


class NoisemakerLiveDirective(Directive):
    """
    Directive for embedding live Noisemaker canvas examples.
    
    Options:
        preset: Name of the preset to render
        effect: Name of the effect to render
        generator: Name of the generator to render
        input: Input generator for effect (default: basic, only used with effect)
        seed: Random seed (default: 42)
        width: Canvas width in pixels (default: 384)
        height: Canvas height in pixels (default: 384)
        caption: Optional caption text
        time: Time parameter for animated presets (default: 0.0)
        frame: Frame parameter for animated presets (default: 0.0)
    """
    
    has_content = False
    required_arguments = 0
    optional_arguments = 0
    option_spec = _LiveOptions({
        'preset': directives.unchanged,
        'effect': directives.unchanged,
        'generator': directives.unchanged,
        'input': directives.unchanged,
        'seed': directives.nonnegative_int,
        'width': directives.nonnegative_int,
        'height': directives.nonnegative_int,
        'caption': directives.unchanged,
        'time': directives.unchanged,
        'frame': directives.unchanged,
        'lazy': directives.flag,  # Enable lazy loading
        'octaves': directives.nonnegative_int,
        'ridges': directives.unchanged,
    })
    
    def run(self):
        preset = self.options.get('preset')
        effect = self.options.get('effect')
        generator = self.options.get('generator')
        input_gen = self.options.get('input', 'basic')
        seed = self.options.get('seed', 42)
        width = self.options.get('width', 384)  # Square default
        height = self.options.get('height', 384)  # Square default
        caption = self.options.get('caption', '')
        time = self.options.get('time', '0.0')
        frame = self.options.get('frame', '0.0')
        lazy = 'lazy' in self.options
        
        # Build data attributes based on mode
        base_options = {
            'preset',
            'effect',
            'generator',
            'input',
            'seed',
            'width',
            'height',
            'caption',
            'time',
            'frame',
            'lazy',
        }

        modes = [name for name in ('preset', 'effect', 'generator') if name in self.options]
        if len(modes) != 1 or not self.options[modes[0]]:
            raise self.error('Specify exactly one of :preset:, :effect:, or :generator:')
        if preset:
            data_attrs = f'data-preset="{_escape_attr(preset)}"'
        elif effect:
            data_attrs = f'data-effect="{_escape_attr(effect)}" data-input="{_escape_attr(input_gen)}"'
        else:
            data_attrs = f'data-generator="{_escape_attr(generator)}"'
        
        # Collect additional data attributes for custom parameters
        extra_data_attrs = []
        for key, value in self.options.items():
            if key in base_options:
                continue
            if value is None:
                value_str = 'true'
            else:
                value_str = str(value)
                lowered = value_str.lower()
                if lowered in ('true', 'false'):
                    value_str = lowered
            data_key = _sanitize_data_key(key)
            if not data_key:
                continue
            extra_data_attrs.append(f'                    data-{data_key}="{_escape_attr(value_str)}"')

        extra_attrs_block = ''
        if extra_data_attrs:
            extra_attrs_block = '\n' + '\n'.join(extra_data_attrs)

        # Add data-lazy attribute if lazy loading is enabled
        lazy_attr = ' data-lazy="true"' if lazy else ''
        seed_attr = _escape_attr(seed)
        width_attr = _escape_attr(width)
        height_attr = _escape_attr(height)
        time_attr = _escape_attr(time)
        frame_attr = _escape_attr(frame)
        caption_html = f'<p class="noisemaker-live-caption">{_escape_attr(caption)}</p>' if caption else ''
        
        # Create canvas element with data attributes
        canvas_html = f'''
    <div class="noisemaker-live-example">
        <div class="noisemaker-live-canvas-wrapper">
            <canvas class="noisemaker-live-canvas"
                    {data_attrs}
                    data-seed="{seed_attr}"
                    data-width="{width_attr}"
                    data-height="{height_attr}"
{extra_attrs_block}
                    data-time="{time_attr}"
                    data-frame="{frame_attr}"{lazy_attr}
                    width="{width_attr}"
                    height="{height_attr}">
            </canvas>
            <div class="noisemaker-live-loading">Rendering...</div>
            <div class="noisemaker-live-error" style="display: none;"></div>
            <button class="noisemaker-live-random" title="Generate with random seed">Random</button>
        </div>
        <div class="noisemaker-live-controls">
            <!-- Controls will be dynamically generated by JavaScript -->
        </div>
    </div>
    {caption_html}
'''
        
        # Add raw HTML node
        raw = nodes.raw('', canvas_html, format='html')
        
        container = nodes.container(classes=['noisemaker-live-container'])
        container += raw
        
        return [container]


def setup(app: Sphinx):
    """Register the directive with Sphinx."""
    app.add_directive('noisemaker-live', NoisemakerLiveDirective)
    
    return {
        'version': '0.1',
        'parallel_read_safe': True,
        'parallel_write_safe': True,
    }
