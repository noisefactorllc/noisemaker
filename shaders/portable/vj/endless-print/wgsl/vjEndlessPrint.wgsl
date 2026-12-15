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

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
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

    p -= vec2f(0.49 * sin(t), 0.24 * cos(2.0 * t));

    // Mirror at the source edges before shading in straight color.
    var r: f32 = max(0.003, length(p));
    var u: f32 = log(r) * 0.671 - 2.0 * t / TAU;
    var a: f32 = angleOf(p) + u * TAU + (mid + 0.3) * sin(2.46 * log(r) + t);
    var q: vec2f = vec2f(cos(a), sin(a)) * (0.96 + bass * 0.53) * (0.57 + 0.43 * cos(TAU * u));
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = sampleColor.rgb / max(sampleColor.a, 0.000001);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = cell(u);
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    var eye: f32 = r - 0.17 - 0.061 * sin(3.0 * t) - 0.048 * bass;
    col *= 0.71 + 0.29 * cos(3.0 * log(r) + t);
    col += neon(abs(boundary), 0.017 + 0.019 * treble, 0.21 * sin(a)) * (0.5 + luma);
    col *= smoothstep(0.0, 0.124, eye);
    col += 0.61 * neon(eye, 0.009, 0.18);

    var run: f32 = cell(3.0 * u + 0.082 * sin(12.0 * a + t));
    col += pigment(0.48) * smoothstep(0.0, 0.15, eye) * bell(23.0 * run) * (0.15 + 0.33 * luma);

    var spiral: f32 = cell(u - angleOf(p) / TAU);
    var strip: f32 = abs(spiral) - 0.398;
    var border: f32 = abs(strip) - 0.067;
    var holes: f32 = max(abs(cell(23.0 * angleOf(p) / TAU + 4.0 * t / TAU)) - 0.267, 6.0 * abs(strip) - 0.19);
    var show: f32 = smoothstep(0.03, 0.174, eye);
    var glint: f32 = ridge(cos(4.0 * a - t));
    col *= 1.0 - 0.89 * show * (1.0 - smoothstep(-0.019, 0.014, border));
    col += pigment(0.49 + 0.19 * cos(a)) * bell(96.0 * border) * show * (0.19 + glint);
    col += (vec3f(0.17) + pigment(0.124)) * (0.21 + 1.1 * glint) * (1.0 - smoothstep(-0.09, 0.076, holes)) * show;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
