const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var inputSampler: sampler;
@group(0) @binding(11) var inputTex: texture_2d<f32>;

const TAU: f32 = 6.28318530718;

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    if (nmExtendedColor) { return nmP3Linear(dye * dye + vec3f(0.016, 0.008, 0.028)); }
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Separate the plates at a fixed ink precision, independent of source coverage.
fn inkColor(source: vec4f) -> vec3f {
    let straight: vec3f = source.rgb / max(source.a, 0.000001);
    return floor(straight * 255.0 + 0.5) / 255.0;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Mirror at the source edges before shading in straight color.
    var original: vec4f = textureSample(inputTex, inputSampler, position.xy / resolution);
    var tone: f32 = dot(inkColor(original), vec3f(0.2126, 0.7152, 0.0722));
    var offset: f32 = tone - 0.5;
    var plate: f32 = smoothstep(0.12, 0.18, offset) + smoothstep(-0.16, -0.1, offset) - 1.0;
    var drift: vec2f = vec2f(cos(2.0 * t + mid * 1.1), sin(2.0 * t + mid * 1.1));
    var q: vec2f = p + drift * (0.22 + 0.26 * bass) * (0.68 * plate + 0.32 * offset);
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = inkColor(sampleColor);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = abs(offset) - 0.138;
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    var layer: f32 = smoothstep(0.25, 0.332, luma) + smoothstep(0.637, 0.724, luma);
    var shadow: f32 = max(0.0, dot(vec2f(dpdx(tone), abs(dpdy(tone))) * (resolution.y / 270.0), drift));
    col = col * 0.57 + pigment(-0.21 + 0.318 * layer) * (0.083 + 0.49 * layer);
    col *= bell(13.0 * shadow);
    col += (0.21 + 0.59 * treble) * neon(boundary, 0.014, 0.284);

    // The registration shadow moves with the light and stays within source alpha.
    var delayUV: vec2f = vec2f(0.5) + (q - 0.074 * drift) * ratio * 0.5;
    var prior: vec4f = textureSample(inputTex, inputSampler, vec2f(1.0) - abs(fract(delayUV * 0.5) * 2.0 - vec2f(1.0)));
    var delay: f32 = dot(inkColor(prior), vec3f(0.2126, 0.7152, 0.0722));
    var support: f32 = min(1.0, prior.a / max(0.000001, sampleColor.a));
    col *= 1.0 - 0.58 * smoothstep(0.03, 0.17, delay - luma) * support;
    col += pigment(0.49) * 0.71 * smoothstep(0.04, 0.32, luma - delay) * support;

    var press: vec2f = vec2f(dot(p, drift), dot(p, vec2f(-drift.y, drift.x)));
    var etch: f32 = 19.0 * (press.x + 0.39 * press.y) + 0.34 * plate;
    var lines: f32 = cos(TAU * etch);
    var halftone: f32 = smoothstep(0.53, 0.94, lines * cos(press.y * TAU * 22.0));
    var darkInk: f32 = 1.0 - smoothstep(0.17, 0.59, luma);
    var registration: f32 = max(0.0, tone - delay) * support;
    col *= 1.0 - darkInk * (0.24 + 0.56 * halftone);
    col += pigment(0.085) * registration * (0.14 + 1.19 * halftone) * (0.29 + 0.67 * treble);
    col += pigment(0.19) * bell(56.0 * (boundary - 0.039)) * (0.066 + 0.27 * lines * lines);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
