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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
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

    // Project the lantern fleet above and below the waterline in a common frame.
    var horizon: f32 = p.y + 0.19 - 0.096 * bass;
    var h: f32 = abs(horizon);
    var water: f32 = 1.0 - smoothstep(-0.004, 0.004, horizon);
    var wave: f32 = sin(52.0 * h - 3.0 * t + 4.0 * p.x) + 0.45 * cos(133.0 * h + t - 11.0 * p.x);
    var x: f32 = p.x + water * wave * (0.008 + 0.047 * h) * (1.0 + treble);
    var shore: f32 = 0.047 * sin(x * 3.6 + t) + 0.016 * sin(19.0 * x) + 0.095;
    col = pigment(0.01) * (0.46 * bell((h - shore) * 4.7) + 0.077) * smoothstep(shore - 0.006, shore + 0.002, h);
    col += pigment(0.11) * (0.16 * bell(h * 15.0) + 0.04 * bell(12.0 * (h - shore)));
    for (var i: i32 = 0; i < 8; i++) {
        var k: f32 = f32(i);
        var s: f32 = 0.11 + k * k * 0.0093;
        var drift: f32 = 0.13 * sin(t + 0.56 * k) + 0.17 * mid * cos(t + 0.91 * k);
        var q: vec2f = vec2f(x - (k - 4.0) * 0.417 - drift, h) / s;
        var height: f32 = 0.89 + 0.24 * sin(t + 1.41 * k);
        var lantern: vec2f = rot(q - vec2f(0.0, height), 0.12 * sin(t + k));
        var r: f32 = length(lantern * vec2f(1.24, 0.91));
        var d: f32 = max(r - 0.384, abs(lantern.y) - 0.32);
        var ribs: f32 = cell(lantern.x * 9.0 / max(0.32, 1.0 - 2.3 * lantern.y * lantern.y));
        var inside: f32 = 1.0 - smoothstep(-0.016, 0.005, d);
        var tint: f32 = 0.068 * k;
        var paper: vec3f = pigment(tint) * (0.37 + 1.42 * bell(4.7 * r)) * (1.0 - 0.4 * bell(ribs * 13.0));
        paper += vec3f(1.7 * bell(12.0 * r));
        col = mix(col, paper, inside);
        col += enamel(d, 0.018, tint + 0.074, q.y * 6.0 + t);
        col += pigment(tint) * bell(r * 2.4) * (0.84 + treble * 0.56);
        var hull: f32 = abs(q.y - 0.18 - 0.17 * q.x * q.x) + 0.11 * abs(q.x) - 0.068;
        col += neon(hull, 0.012, tint) * 0.64;
        col += neon(max(abs(q.y - height * 0.47) - height * 0.28, abs(q.x) - 0.008), 0.007, 0.38) * 0.4;
    }
    col *= 1.0 - water * (0.47 + 0.26 * wave);
    col += neon(horizon, 0.002, 0.01) * 0.18;

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
