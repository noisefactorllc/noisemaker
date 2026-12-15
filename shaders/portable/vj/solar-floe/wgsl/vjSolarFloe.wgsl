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
    var line: f32 = cell(8.5 * moon.y + sin(t) * 0.35);
    var d: f32 = max(r - radius, (abs(line) - 0.41 + mid * 0.19) * 0.117);
    col *= smoothstep(-0.01, 0.0, d);
    col += pigment(0.27 * moon.y) * (1.0 - smoothstep(-0.01, 0.0, d)) + neon(d, 0.003, 0.14);
    var h: f32 = -p.y - 0.17 + 0.06 * bass;
    var z: f32 = 1.0 / (0.19 + max(0.0, h));
    var seaX: f32 = p.x * z;
    var wave: f32 = (0.004 + 0.013 * treble) * sin(24.0 * seaX + 6.0 * z + t) + 0.03 * sin(6.0 * seaX + z - t);
    var ripple: f32 = cell((z + wave) * 4.43 - 2.0 * t / TAU);
    var mask: f32 = bell((moon.x + wave) * (2.1 + 0.51 * z));
    var sea: vec3f = (0.08 + mask * 0.71) * neon(ripple, 0.057 + 0.05 * treble, 0.043 * sin(z + t));
    sea += pigment(0.043) * mask * 0.21 * bell(h * 2.0);
    var imageY: f32 = h * 1.19 + 0.11 * wave + wave - 0.54 + 0.06 * bass - 0.09 * cos(t);
    var reflected: f32 = length(vec2f(moon.x + 2.4 * wave, imageY)) - radius;
    var stripe: f32 = cell(8.5 * imageY + sin(t) * 0.35);
    sea += (0.26 + 0.81 * pulse(TAU * stripe)) * pigment(0.27 * imageY) * (1.0 - smoothstep(-0.096, 0.12, reflected));
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.002, 0.1) * 0.48;

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
