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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // A separate horizon and foreground let the low band lift the terrain.
    var moon: vec2f = p - vec2f(0.25 * sin(t), 0.32 + 0.09 * cos(t));
    var r: f32 = length(moon);
    var radius: f32 = 0.36 + 0.066 * bass;
    var a: f32 = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var stars: vec2f = rot(p, 0.08 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - t)) * (0.27 + 0.72 * treble));
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        var x: f32 = p.x + 0.34 * k + 0.056 * cos(6.0 * p.x - t + k);
        var front: f32 = p.y - 0.13 - 0.066 * k - (0.11 + 0.19 * mid) * sin(2.9 * x + t) - 0.065 * sin(7.0 * x - t);
        var rays: f32 = 0.35 + (0.42 + 1.4 * treble) * ridge(cos(x * (36.0 + 5.0 * k) + 2.2 * sin(3.0 * x + t)));
        col += pigment(0.081 * k + 0.18 * front) * rays * exp(-abs(front) * (4.6 + 1.7 * k - 2.7 * bass)) * smoothstep(-0.035, 0.05, front);
        col += neon(front, 0.011 - 0.0018 * k, 0.044 * k) * (0.49 - 0.08 * k);
    }
    for (var i: i32 = 0; i < 6; i++) {
        var k: f32 = f32(i);
        var x: f32 = p.x * (1.6 + k * 0.35) + 0.37 * k * sin(t);
        var hill: f32 = 0.1 * sin(x + 2.2 * k) + (0.063 + 0.082 * bass) * cos(2.7 * x + k + t)
            + 0.047 * cos(7.0 * x + t) + 0.018 * sin(19.0 * x - t);
        var d: f32 = p.y + 0.18 + k * 0.145 - hill;
        col *= smoothstep(-0.014, 0.0, d);
        col += pigment(0.07 * k) * (0.105 - k * 0.016) * (1.0 - smoothstep(-0.014, 0.0, d));
        col += (0.14 + 0.66 * ridge(sin(x - t))) * neon(d, 0.004 + 0.006 * treble, 0.069 * k);
        col += pigment(0.07 * k) * bell(17.0 * d) * 0.1;
    }

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
