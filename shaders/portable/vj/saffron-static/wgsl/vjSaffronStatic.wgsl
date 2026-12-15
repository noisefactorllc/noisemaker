@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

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

    // Gather the cloth toward a moving pinch. The outer hems peel back at different rates.
    var eye: vec2f = rot(p, 0.347 + 0.238 * sin(2.0 * t));
    var ray: f32 = bell(4.2 * (eye.y - 0.31 * sin(2.2 * eye.x - 2.0 * t)));
    col = pigment(-0.114) * (0.041 + 0.272 * ray);
    col += pigment(0.482) * 0.145 * bell(2.3 * length(p + vec2f(0.58, 0.0)));
    // A distant sun and terraces show through the parted cloth.
    var sunCenter: vec2f = vec2f(0.269 * cos(t), 0.151 + 0.082 * sin(2.0 * t));
    var sky: vec2f = eye - sunCenter;
    var sun: f32 = length(sky) - 0.274;
    var dustBand: f32 = cos(62.0 * sky.y + 0.71 * sin(4.8 * p.x + 2.0 * t));
    var gold: vec3f = pigment(0.047) + vec3f(0.36, 0.208, 0.056);
    col += gold * (0.23 + 0.47 * bell(2.1 * sky.y)) * (0.84 + 0.092 * dustBand);
    col += (gold + vec3f(0.85)) * (1.0 - smoothstep(-0.005, 0.006, sun));
    col += gold * 0.51 * bell(6.1 * sun);
    for (var j: i32 = 0; j < 4; j++) {
        var row: f32 = f32(j);
        var drift: f32 = 2.1 * p.x + 0.11 * row * cos(2.0 * t);
        var ridgeTop: f32 = -0.063 - 0.136 * row + 0.121 * sin(1.43 * drift + row) + 0.035 * cos(6.4 * drift + 2.94 * row);
        var slope: f32 = p.y - ridgeTop;
        var ripple: f32 = ridge(cos(76.0 * slope + 1.3 * sin(4.0 * drift)));
        var dune: vec3f = pigment(0.011 - 0.021 * row) * (0.38 - 0.089 * row + 0.082 * ripple);
        col = mix(dune, col, smoothstep(-0.014, 0.018, slope));
        col += gold * 0.176 * bell(37.0 * slope);
    }
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        var side: f32 = cos(k * TAU * 0.5);
        var z: f32 = k * 0.25;
        var clock: f32 = 2.0 * t + 1.53 * k;
        var q: vec2f = rot(eye, 0.21 * sin(clock) + 0.17 * mid * side);
        var x: f32 = q.x * (1.13 - 0.39 * z) + 0.33 * cos(clock - 0.4 * q.y);
        var pinch: f32 = bell(1.91 * (x - 0.61 * cos(2.0 * t - z)));
        var width: f32 = 0.338 - 0.14 * pinch + 0.133 * bass + 0.058 * sin(4.2 * x + clock);
        var arc: f32 = (0.138 + 0.29 * z) * sin(2.37 * x + clock) + 0.078 * cos(5.0 * x - 3.0 * t);
        var parting: f32 = 0.43 * bell(1.34 * (x - sunCenter.x));
        var y: f32 = (q.y - arc + side * (0.408 + 0.49 * z + parting)) / width;
        var d: f32 = abs(y) - 1.0;
        var pleat: f32 = 6.6 * y + 0.94 * sin(x * 2.77 - 3.0 * t + k) + 0.37 * cos(5.0 * y + clock);
        var trough: f32 = pulse(pleat);
        var foldLight: f32 = pulse(pleat + 0.71 * cos(clock + x));
        var sheen: f32 = ridge(cos(pleat - 0.74 + 0.44 * sin(3.0 * t + k + x)));
        var fiber: f32 = 94.0 * y + 2.3 * cos(4.0 * x - clock);
        var yarn: f32 = (0.5 + 0.5 * sin(fiber)) * (1.0 - smoothstep(1.1, 3.4, fwidth(fiber)));
        var shuttle: f32 = ridge(cos(3.74 * x + 0.19 * y - 4.0 * t));
        var stitch: f32 = bell(9.2 * cell(11.6 * x + 0.4 * y - 2.0 * t / TAU));
        var edge: f32 = bell(36.0 * (d + 0.087));
        var silk: vec3f = pigment(-0.089 + 0.101 * foldLight + 0.039 * z) * (0.25 + 1.08 * trough);
        silk *= 0.39 + 0.22 * yarn + 0.51 * foldLight;
        silk += (pigment(0.056) + vec3f(0.38, 0.27, 0.16)) * sheen * (0.24 + 0.91 * shuttle);
        silk += vec3f(0.72, 0.82, 0.91) * edge * (0.32 + (0.81 + treble) * stitch);
        var motif: f32 = abs(cell(2.6 * x)) + abs(abs(y) - 0.62) * 0.69;
        var embroidery: f32 = bell((motif - 0.227) * 57.0) + 0.48 * bell((motif - 0.143) * 43.0);
        silk += gold * embroidery * (0.29 + 0.41 * foldLight);
        silk *= 0.78 + 0.19 * z;
        var cover: f32 = 1.0 - smoothstep(-0.012, 0.012, d);
        col *= 0.38 + 0.62 * smoothstep(0.0, 0.25, d);
        col = mix(col, silk * (0.62 + 0.38 * z), cover);
        col += neon(d, 0.009, 0.476) * (0.117 + 0.44 * shuttle);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = eye + vec2f(0.39 * sin(t + depth), 0.16 * cos(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck * vec2f(0.53, 1.39)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.062) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.25;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
