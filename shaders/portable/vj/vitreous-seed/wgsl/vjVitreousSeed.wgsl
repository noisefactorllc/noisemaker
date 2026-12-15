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

    var r: f32 = length(p);
    var a: f32 = angleOf(p);
    col = pigment(0.63) * (0.085 + 0.09 * pulse(14.0 * a - 4.0 * r - t)) * bell(1.65 * r);
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        var size: f32 = 0.79 - 0.126 * k;
        var u: vec2f = rot(p, 0.37 * k + 0.44 * sin(t - k * 0.7) + (0.4 + mid) * r) / size;
        var q: vec2f = fold(u, 7.0 + k);
        var b: f32 = length((q - vec2f(0.81, 0.0)) * vec2f(1.0, (2.9 - bass) * (1.18 - 0.33 * q.x))) - 0.35;
        var lit: f32 = t + k + q.x * 5.0 + 9.0 * q.y;
        var shell: vec3f = enamel(b, 0.058 + 0.022 * bass, 0.071 * k, lit);
        var vein: f32 = min(q.y, abs(q.y - 0.054 * sin(11.0 * q.x - t)));
        var under: f32 = 1.0 - smoothstep(-0.12, 0.0, b);
        shell += under * (0.16 + 0.46 * ridge(cos(q.x * 13.0 - t))) * neon(vein, 0.008, 0.04 * k + 0.41);
        shell += under * pigment(0.073 * k + 0.085 * sin(3.0 * lit)) * (0.16 + 0.35 * pulse(lit));
        shell += neon(b + 0.19, 0.008 + treble * 0.012, 0.5 + 0.03 * k);
        col = mix(col, shell, 1.0 - smoothstep(0.07, 0.19, b));
    }
    var seed: f32 = 0.072 + 0.016 * bass;
    col *= smoothstep(seed - 0.01, seed + 0.01, r);
    col += enamel(r - seed, 0.013, 0.28, 6.0 * a - t);
    col += pigment(0.22) * 1.4 * bell(r * 25.0) + vec3f(2.0 * bell(length(p - vec2f(-0.012, 0.021)) * 110.0));

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
