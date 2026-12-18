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

    p -= vec2f(0.49 * sin(t), 0.24 * cos(2.0 * t));

    // Mirror at the source edges before shading in straight color.
    var r: f32 = max(0.003, length(p));
    var u: f32 = log(r) * 0.671 - 2.0 * t / TAU;
    var a: f32 = angleOf(p) + u * TAU + (mid + 0.3) * sin(2.46 * log(r) + t);
    var incline: f32 = 0.517 + 0.247 * cos(2.0 * t);
    var axis: vec2f = vec2f(cos(t), sin(t));
    var height: f32 = dot(p, axis);
    var depth: f32 = max(0.19, 1.0 + 0.47 * incline * height);
    var bank: vec2f = (p + axis * height * (1.0 / cos(incline) - 1.0)) / depth;
    var sweep: f32 = angleOf(bank);
    var coil: f32 = 0.671 * log(0.006 + length(bank)) - 2.0 * t / TAU - sweep / TAU;
    var roll: f32 = 0.981 * sin(3.0 * sweep - 2.0 * t + 0.27 * sin(5.0 * sweep));
    var strand: f32 = cell(coil);
    var crossSection: f32 = strand / (0.271 * cos(roll));
    var normalZ: f32 = sqrt(max(0.0, 1.0 - crossSection * crossSection));
    var offset: f32 = normalZ * (0.23 * sin(roll) + 0.156 * crossSection);
    var q: vec2f = vec2f(cos(a + offset), sin(a + offset)) * (0.96 + bass * 0.53) * (0.57 + 0.43 * cos(TAU * u));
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

    var glint: f32 = ridge(max(0.0, 0.629 * crossSection + normalZ * 0.78)) * normalZ;
    var rail: f32 = bell(31.0 * (abs(crossSection) - 0.821));
    var sheen: f32 = normalZ * (0.53 + 0.47 * cos(4.0 * roll - 3.0 * t));
    var gate: f32 = smoothstep(0.031, 0.168, eye);
    col *= 1.0 - 0.48 * gate * bell(4.9 * (abs(crossSection) - 1.1));
    col += gate * (pigment(0.351 + 0.217 * sin(roll)) * (0.26 * sheen + 0.66 * rail) + vec3f(0.49 * glint));

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
