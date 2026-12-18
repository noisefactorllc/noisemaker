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

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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
    var id: vec2f = floor((p + vec2f(0.24 * sin(t + p.y), 0.14 * cos(2.0 * t))) * 1.89);
    var v: vec2f = fract((p + vec2f(0.24 * sin(t + p.y), 0.14 * cos(2.0 * t))) * 1.89) - vec2f(0.5);
    var roll: f32 = (0.73 * mid + 1.06) * cos(3.0 * t + id.x + id.y * 0.86);
    var q: vec2f = (id + vec2f(0.5)) / 1.89 + rot(v, roll) * (0.44 + 0.17 * bass);
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = sampleColor.rgb / max(sampleColor.a, 0.000001);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = box(v, vec2f(0.452 - 0.065 * abs(roll) - bass * 0.048)) - 0.011;
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    var face: f32 = 1.0 - smoothstep(-0.017, 0.0, boundary);
    col *= face * (0.83 + 0.33 * cos(roll * 2.71));
    col += (0.21 + 0.32 * treble) * neon(boundary, 0.012, 0.24 * roll);
    col += pigment(0.21) * face * 0.91 * bell((v.y - roll * 0.14 - 0.29) * 16.0);

    var edge: f32 = box(v, vec2f(0.493)) - 0.003;
    col += pigment(0.5) * 0.32 * bell(34.0 * edge) * (1.0 - face);

    var shade: f32 = max(0.0, 0.66 * roll + 0.11);
    var pin: f32 = length(vec2f(abs(v.x) - 0.449, v.y));
    var glint: f32 = ridge(cos(4.2 * (v.x + v.y) - 3.61 * roll));
    var bevel: f32 = abs(boundary - 0.037) - 0.027;
    var wall: f32 = step(abs(v.y), abs(v.x)) * step(0.0, roll * v.x);
    col += pigment(0.43 + 0.1 * roll) * (1.0 - smoothstep(-0.011, 0.013, bevel)) * (0.043 + wall * (0.19 + 0.3 * shade));
    col += (pigment(0.15) + vec3f(0.18)) * (0.12 + 0.71 * glint) * bell(139.0 * bevel);
    col += vec3f(0.53, 0.64, 0.75) * bell(152.0 * (pin - 0.023));
    col += pigment(-0.046) * glint * face * (0.043 + 0.21 * luma);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
