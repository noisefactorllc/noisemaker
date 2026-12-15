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
    var id: f32 = floor(p.x * 8.0);
    var height: f32 = 0.21 + 0.287 * sin(id * 5.5 + t) + mid * 0.275 * cos(2.7 * id - t);
    height *= smoothstep(0.15, 0.55, abs((id + 0.5) / 8.0));
    var facade: f32 = abs(fract(p.x * 8.0) - 0.5) - 0.42 - 0.065 * sin(id * 8.16);
    var building: f32 = max(max(facade, p.y - height), 0.143 - abs(p.x));
    var pane: f32 = floor(p.y * 21.0) + floor(p.x * 24.0) * 7.77;
    var lit: f32 = smoothstep(0.18 - treble, 0.79, cos(pane * 2.26 + t));
    var win: f32 = min(abs(cell(p.x * 24.0)), abs(cell(p.y * 21.0)));
    col *= smoothstep(-0.015, 0.0, building);
    col += neon(building, 0.009, 0.03 * id) * 0.69;
    col += pigment(0.2 + id * 0.014) * (0.06 + smoothstep(0.08, 0.26, win) * (0.13 + 1.48 * lit)) * (1.0 - smoothstep(-0.012, 0.0, building));
    var h: f32 = -p.y - 0.15 + 0.09 * bass;
    var z: f32 = 1.0 / (0.084 + max(0.0, h));
    var x: f32 = p.x * z + 0.28 * cos(0.72 * z + t);
    var grid: f32 = min(abs(cell(x * 0.92)), abs(cell(1.5 * z - t / TAU)));
    var floorLight: vec3f = neon(grid, 0.017 + 0.014 * treble, 0.12 + 0.02 * z);
    floorLight += neon(abs(x) - 1.63, 0.027, 0.51);
    floorLight += pigment(0.03 * id) * (0.51 + lit) * bell(6.7 * h) * (1.0 - smoothstep(0.6, 0.94, abs(facade)));
    var distant: f32 = 1.0 - smoothstep(0.21, 0.64, fwidth(z));
    floorLight *= (0.13 + 0.87 * distant) * smoothstep(0.0, 0.127, h);
    col = mix(col, floorLight, smoothstep(-0.003, 0.012, h));
    col += pigment(0.23) * 0.21 * bell(h * 26.0);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
