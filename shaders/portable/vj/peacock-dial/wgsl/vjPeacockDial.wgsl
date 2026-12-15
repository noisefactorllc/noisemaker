@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> backdrop: f32;

const TAU: f32 = 6.28318530718;

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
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

// Signed profile of a rounded band with a moving reflection and two cut edges.
fn enamel(d: f32, width: f32, tint: f32, light: f32) -> vec3f {
    var v: f32 = d / width;
    var aa: f32 = max(fwidth(v), 0.001);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    var sheen: f32 = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    var metal: vec3f = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3f(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Work on one half of the figure. Tie both wings to the same root.
    var q: vec2f = vec2f(abs(p.x), p.y + 0.05 * cos(t));
    var breath: f32 = sin(t) * 0.07 + 0.17 * bass;
    var beat: f32 = cos(t) * 0.19 + 0.33 * mid;
    var origin: vec2f = p + vec2f(0.0, 0.495);
    var azimuth: f32 = angleOf(origin);
    var sector: f32 = floor(azimuth * 19.0 / TAU + 0.5);
    var fan: f32 = smoothstep(-0.26, 0.035, sin(azimuth));
    var plume: f32 = 0.873 + 0.101 * sin(t + sector * 1.37 + beat) + 0.087 * bass;
    var v: vec2f = fold(origin, 19.0) - vec2f(plume, 0.0);
    var shell: f32 = length((v + vec2f(0.087, 0.0)) * vec2f(0.427, 1.38)) - 0.161 - 0.139 * breath;
    var a: f32 = angleOf(v);
    var r: f32 = length(v);
    var texturePhase: f32 = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    var lace: f32 = cell(6.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    var lit: f32 = pulse(9.0 * a + t + 3.0 * r);
    var skin: vec3f = pigment(0.09 * cos(texturePhase)) * (0.15 + 0.33 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    var inside: f32 = 1.0 - smoothstep(-0.033, 0.0, shell);
    var shaft: f32 = segment(v, vec2f(-0.66, 0.0), vec2f(0.16, 0.0));
    var barb: f32 = cell(14.0 * v.x - 8.0 * v.y);
    col += neon(shaft, 0.006, 0.12) * 0.63 + neon(barb, 0.032, 0.19) * inside * (0.36 + treble);
    var lens: vec2f = v - vec2f(0.102, 0.0);
    var iris: f32 = length(lens) * 1.09;
    var spoke: f32 = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    var pupil: f32 = 0.033 + 0.029 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3f(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2f(0.016, 0.033)));
    col *= fan * smoothstep(0.28, 0.417, length(origin));
    col += enamel(length(origin) - 0.323, 0.066, 0.14, 4.0 * azimuth + t);
    col += neon(length(origin) - 0.167, 0.013, 0.26);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
