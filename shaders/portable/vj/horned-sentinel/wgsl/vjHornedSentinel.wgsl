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

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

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
    var v: vec2f = vec2f(q.x - 0.37 - q.y * 0.29, q.y + 0.08);
    v.x -= 0.32 * q.y * q.y;
    var shell: f32 = max(abs(v.x) + 0.38 * abs(v.y) - 0.44 - 0.51 * breath, abs(v.y) - 0.581 - beat * 0.128);
    var a: f32 = angleOf(v);
    var r: f32 = length(v);
    var texturePhase: f32 = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    var lace: f32 = cell(3.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    var lit: f32 = pulse(9.0 * a + t + 3.0 * r);
    var skin: vec3f = pigment(0.09 * cos(texturePhase)) * (0.15 + 0.33 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    var inside: f32 = 1.0 - smoothstep(-0.033, 0.0, shell);
    var horn: vec2f = q - vec2f(0.855, 0.992);
    var reach: f32 = smoothstep(0.17, 0.997, q.y);
    var hook: f32 = length(horn * vec2f(1.16, 1.0)) - 0.63 - 0.093 * beat;
    var width: f32 = 0.021 + 0.093 * (1.0 - reach);
    var hornEdge: f32 = max(abs(hook) - width, max(0.27 - q.x + 0.23 * q.y, q.y - 0.894 + 0.56 * abs(hook) + 0.184 * (1.0 - smoothstep(0.41, 0.75, q.x))));
    col *= 1.0 - 0.89 * smoothstep(0.41, 0.68, q.y) * (1.0 - smoothstep(-0.01, 0.0, hornEdge));
    col += enamel(hornEdge, 0.019, 0.34, 8.0 * q.x + t);
    col += pigment(0.083) * (0.22 + 0.56 * pulse(47.0 * angleOf(horn) + t)) * (1.0 - smoothstep(-0.016, 0.0, hornEdge));
    var cheek: f32 = segment(v, vec2f(-0.17, -0.37), vec2f(0.26, 0.16));
    col += (neon(cheek, 0.017, 0.13) + pigment(0.29) * bell(v.x * 7.0)) * inside;
    col += enamel(segment(q, vec2f(0.0, 0.073), vec2f(0.0, -0.48)) - 0.053, 0.029, 0.19, t + q.y);
    var lens: vec2f = rot(v, -0.38) * vec2f(0.79, 1.26) - vec2f(0.071 * cos(t + beat), 0.08);
    var iris: f32 = length(lens) * 0.87;
    var spoke: f32 = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    var pupil: f32 = 0.033 + 0.029 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3f(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2f(0.016, 0.033)));

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
