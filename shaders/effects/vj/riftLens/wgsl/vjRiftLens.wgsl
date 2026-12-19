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
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var inputSampler: sampler;
@group(0) @binding(11) var inputTex: texture_2d<f32>;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Mirror at the source edges before shading in straight color.
    var center: vec2f = vec2f(0.17 * cos(t + 0.46 * sin(2.0 * t)), 0.031 * sin(2.0 * t));
    var v: vec2f = p - center;
    var r: f32 = length(v);
    // Carry the same wave through the lens, bezel and reflected arc.
    var bearing: f32 = angleOf(v);
    var swell: f32 = 0.113 * cos(3.0 * bearing + 0.71 * sin(2.0 * t)) * sin(t + 0.72 * sin(2.0 * t - 2.0 * bearing));
    swell += 0.066 * sin(5.0 * bearing + 0.42 * cos(t)) * cos(2.0 * t);
    swell *= smoothstep(0.06, 0.32, r);
    var radius: f32 = 0.585 + 0.058 * cos(3.0 * t) + 0.31 * 0.18f + swell;
    var mask: f32 = 1.0 - smoothstep(radius - 0.146, radius, r);
    var q: vec2f = center + rot(v, mask * (1.4 + 1.12 * sin(2.0 * t - 3.13 * r + 1.89 * swell) + 1.57 * 0.24f)) * (1.0 + 0.7 * mask * cos(5.0 * r + 2.0 * t + 0.89 * sin(t - 3.27 * v.x)));
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = sampleColor.rgb / max(sampleColor.a, 0.000001);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = r - radius;
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * 0.16f);
    col += pigment(0.237) * 0.14 * mask;
    col += neon(boundary, 0.011 + 0.007 * 0.16f, 0.052) + neon(boundary + 0.057, 0.006, 0.24);
    var glint: f32 = bearing + 0.18 * sin(t - 2.0 * bearing);
    col += vec3f(1.11 * ridge(cos(glint)) * bell((boundary + 0.086) * 39.0));

    var facet: f32 = 0.62 + 0.38 * cos(16.0 * glint + 2.0 * t);
    var edge: f32 = bell((boundary + 0.03) * 14.0);
    col += pigment(0.46 + 0.19 * cos(glint)) * (0.12 + 0.82 * facet) * edge;
    col += vec3f(0.82 * ridge(cos(glint + 2.47)) * bell(14.0 * (boundary + 0.22)));

    var bezel: f32 = abs(boundary - 0.045) - 0.038;
    var groove: f32 = abs(cell(54.0 * glint / TAU)) - 0.24;
    var knurl: f32 = max(0.066 * groove, abs(boundary - 0.041) - 0.018);
    var sweep: f32 = ridge(cos(2.0 * glint + t));
    col *= 0.071 + 0.929 * smoothstep(-0.004, 0.017, bezel);
    col += pigment(0.12) * bell(173.0 * knurl) * (0.09 + 0.94 * sweep);
    col += (vec3f(0.22) + pigment(0.38)) * bell(124.0 * bezel) * (0.16 + 1.49 * sweep);
    var dome: f32 = sqrt(max(0.0, 1.0 - dot(v,v) / (radius * radius)));
    var arc: f32 = v.y / radius - 0.51 * dome - 0.127 * cos(t) + v.x * 0.17;
    col += vec3f(0.57 * bell(29.0 * arc) * mask * sweep);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
