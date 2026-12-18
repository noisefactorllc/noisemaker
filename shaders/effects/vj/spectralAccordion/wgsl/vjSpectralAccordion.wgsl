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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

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

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Mirror at the source edges before shading in straight color.
    var foldX: f32 = cell(2.22 * p.x + 0.39 * sin(2.3 * p.y + 2.0 * t) - 3.0 * t / TAU);
    var tilt: f32 = sin(3.1 * p.x + 1.54 * p.y + 3.0 * t);
    var q: vec2f = p + vec2f((abs(foldX) - 0.25) * (0.34 + 0.41 * bass), (0.15 + mid * 0.29) * tilt);
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = sampleColor.rgb / max(sampleColor.a, 0.000001);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = abs(foldX) - 0.47;
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.06 + 0.21 * treble);
    col *= 0.76 + 0.254 * sin(TAU * foldX) + 0.264 * cos(TAU * foldX);
    col += neon(boundary, 0.017 + 0.021 * treble, 0.29 + 0.19 * tilt) * (0.14 + 0.81 * luma);
    col += pigment(-0.019) * 0.31 * bell(11.0 * (foldX - 0.09));

    var sheen: f32 = bell(14.0 * (foldX + 0.26 * tilt));
    col += pigment(0.52) * (0.13 + 0.67 * luma) * sheen;

    var rib: f32 = cos(13.0 * TAU * foldX + 1.2 * tilt);
    var foldShade: f32 = smoothstep(-0.394, -0.126, foldX) * (1.0 - smoothstep(0.36, 0.498, foldX));
    var crest: f32 = abs(foldX) - 0.439;
    var glint: f32 = ridge(cos(5.1 * p.y + 2.7 * tilt + 3.0 * t));
    col *= 0.16 + (0.77 + 0.22 * rib) * foldShade;
    col += (pigment(0.43 + 0.07 * tilt) + vec3f(0.13)) * bell(118.0 * crest) * (0.21 + 1.77 * glint);
    col += pigment(0.14) * foldShade * ridge(rib) * glint * (0.14 + 0.67 * luma);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
