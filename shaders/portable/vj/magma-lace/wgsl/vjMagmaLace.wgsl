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

    var eye: vec2f = rot(p, -0.37 * sin(2.0 * t) - t);
    var q: vec2f = eye * (1.2 + 0.24 * cos(2.0 * t)) + vec2f(0.43 * cos(2.0 * t), 0.2 * sin(t));
    var amp: f32 = 0.163 + 0.061 * mid;
    for (var i: i32 = 0; i < 5; i++) {
        var f: f32 = f32(i) + 1.0;
        var clock: f32 = 2.0 * t - 0.643 * f;
        q += amp * sin(q.yx * (2.32 * f) + vec2f(clock, -clock));
        q = rot(q, 0.486);
        amp *= 0.57;
    }
    // The two nearest pieces of crust leave a branching channel between them.
    var grid: vec2f = q * 2.1;
    var first: f32 = 6.0;
    var second: f32 = 6.0;
    for (var j: i32 = 0; j < 3; j++) {
        for (var i: i32 = 0; i < 3; i++) {
            var tile: vec2f = floor(grid) + vec2f(f32(i) - 1.0, f32(j) - 1.0);
            var jitter: vec2f = fract(tile * vec2f(0.161, 0.291) + vec2f(0.29, 0.52));
            jitter = fract((jitter + jitter.yx) * (jitter + vec2f(5.67, 7.97)));
            var center: vec2f = tile + vec2f(0.177) + 0.646 * jitter;
            var d: f32 = length(grid - center);
            second = min(second, max(first, d));
            first = min(first, d);
        }
    }
    var fire: f32 = sin(3.23 * q.x + 2.0 * t) * cos(4.17 * q.y - 3.0 * t);
    var grain: f32 = sin(16.1 * q.x + 1.48 * sin(12.0 * q.y)) * cos(23.1 * q.y + 2.0 * t);
    var vein: f32 = second - first - 0.059 - 0.084 * bass + 0.039 * fire;
    var seam: f32 = smoothstep(-0.001, 0.048, vein);
    var crack: f32 = cell(0.64 * q.x + 1.59 * q.y + 0.039 * grain + 0.14 * fire);
    var split: f32 = bell(39.0 * crack) * smoothstep(0.12, 0.47, first);
    var flare: f32 = ridge(cos(7.4 * q.x + 5.3 * q.y - 6.0 * t + fire));
    var glaze: f32 = ridge(cos(first * 9.4 + 1.7 * q.x + 0.67 * grain));
    var rock: vec3f = pigment(0.591) * (0.042 + 0.124 * glaze + 0.046 * grain);
    rock += pigment(0.019) * (0.17 + 0.48 * bell(6.9 * vein)) * (0.56 + 0.34 * fire);
    rock += vec3f(0.094, 0.084, 0.099) * glaze;
    rock += pigment(0.094) * split * (0.29 + 0.43 * flare);
    var lava: vec3f = pigment(0.073 + 0.061 * fire) * (1.28 + 0.76 * flare) + vec3f(0.28, 0.067, 0.01);
    lava += vec3f(0.82, 0.47, 0.19) * flare * (0.54 + treble);
    col = mix(lava, rock, seam);
    col += neon(vein - 0.028, 0.011, 0.085) * (0.19 + 0.43 * flare);
    col += pigment(-0.018) * 0.38 * bell(9.7 * vein) * pulse(5.47 * q.x - 3.0 * t);

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = p + vec2f(0.111 * sin(2.0 * t + depth + p.y), 0.45 * cos(t + depth));
        var dustGrid: vec2f = stream * (3.17 * depth) - vec2f(0.0, 8.0 * t / TAU);
        var dustTile: vec3f = vec3f(floor(dustGrid.x), floor(fract(dustGrid.y / 8.0) * 8.0), depth);
        var seed: vec3f = fract(dustTile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var dustFleck: vec2f = fract(dustGrid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(dustGrid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(dustFleck * vec2f(1.04, 0.61)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.101) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 2.07;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
