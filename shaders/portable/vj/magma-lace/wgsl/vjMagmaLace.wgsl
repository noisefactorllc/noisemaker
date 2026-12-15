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

    var horizon: f32 = 0.093 + 0.068 * cos(2.0 * t);
    var ground: f32 = max(0.05, horizon - p.y);
    var floorUV: vec2f = vec2f(p.x * 0.81, 1.28 + 0.31 * sin(2.0 * t)) / (ground + 0.24);
    var eye: vec2f = rot(floorUV, -0.12 * sin(2.0 * t));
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

    // Ash sky behind a river of molten plates and tilted black basalt spires.
    var coarse: f32 = smoothstep(0.23, 0.71, length(fwidth(grid)));
    col = mix(col, pigment(0.057) * (0.34 + 0.16 * fire), 0.75 * coarse);
    col *= 0.46 + 0.47 * smoothstep(0.0, 0.53, ground);
    var sun: vec2f = p - vec2f(0.34 * cos(t), horizon + 0.297);
    var disc: f32 = length(sun);
    var cinder: f32 = sin(p.y * 33.0 + 0.48 * cos(7.0 * p.x + 2.0 * t));
    var cloud: f32 = 1.06 * sin(9.1 * p.x + 4.62 * sun.y - t) + 0.27 * cos(19.0 * p.x + 3.0 * t);
    var haze: f32 = pulse(25.0 * sun.y + 1.11 * cloud + 0.28 * sin(71.0 * sun.y + 5.0 * p.x));
    var sky: vec3f = pigment(0.011) * (0.086 + 0.16 * pulse(7.0 * p.y) + 0.082 * haze + 0.043 * cinder);
    sky += pigment(0.103) * (0.81 * bell(3.46 * disc) + 0.49 * bell(4.0 * (p.y - horizon)));
    sky += (pigment(0.084) + vec3f(0.57, 0.337, 0.138)) * (1.0 - smoothstep(0.182, 0.189, disc));
    sky *= 0.81 + 0.184 * haze;
    for (var j: i32 = 0; j < 4; j++) {
        var row: f32 = f32(j);
        var xRange: f32 = p.x + 0.081 * row * sin(t);
        var mountain: f32 = 0.074 * sin(5.74 * xRange + row) + 0.026 * sin(17.3 * xRange - row * 3.16);
        mountain += 0.021 * sin(31.0 * xRange + row) * cos(47.1 * xRange) + 0.008 * cos(113.0 * xRange);
        var crest: f32 = p.y - horizon - mountain - 0.193 + 0.071 * row;
        var rangeLight: vec3f = pigment(0.006 + 0.029 * cloud) * (0.42 - 0.107 * row);
        rangeLight += pigment(0.094) * (0.42 - 0.114 * row) * bell(1.97 * disc);
        sky = mix(rangeLight, sky, smoothstep(-0.007, 0.009, crest));
    }
    col = mix(col, sky, smoothstep(horizon - 0.217, horizon - 0.013, p.y));
    for (var j: i32 = 0; j < 9; j++) {
        var row: f32 = f32(j);
        var side: f32 = cos(0.5 * TAU * row);
        var phaseRock: f32 = 4.17 * row + 1.11;
        var base: f32 = -0.139 - 0.095 * row + 0.086 * sin(phaseRock);
        var h: f32 = 0.267 + 0.162 * cos(phaseRock) + 0.046 * row;
        var up: f32 = (p.y - base) / h;
        var width: f32 = 0.139 + 0.027 * row;
        var x: f32 = side * p.x - 0.352 - 0.154 * row - (p.y - base) * (0.38 + 0.31 * sin(phaseRock)) + 0.149 * sin(t + 0.26 * row);
        var angle: f32 = x / width;
        var grit: f32 = 0.027 * cos(angle * 24.0 + phaseRock) + 0.011 * sin(57.0 * angle + 4.66 * up);
        var facet: f32 = abs(angle - 0.22 * up) + 0.316 * angle + 0.066 * sin(11.8 * angle + phaseRock);
        var silhouette: f32 = max(abs(angle) - 1.0 + 0.58 * up, up + 0.64 * facet - 1.0);
        var rockD: f32 = max(silhouette + grit, -up + 0.139 * sin(angle * 3.74 + phaseRock) + grit);
        var seamLight: f32 = bell(26.0 * cell(2.12 * up + 0.53 * angle + 0.34 * row + 1.45 * grit));
        var hotFace: f32 = smoothstep(-0.96, 0.77, -angle) * pulse(13.0 * angle + 3.61 * up + 0.11 * cloud);
        var basalt: vec3f = pigment(0.629) * (0.018 + 0.047 * pulse(41.0 * angle + 6.0 * grit));
        basalt += pigment(0.056) * (0.39 * seamLight + 0.27 * bell(9.1 * up) + 0.47 * hotFace);
        col *= 1.0 - bell(1.12 * angle) * bell(3.8 * up) * 0.79;
        col = mix(basalt, col, smoothstep(-0.052, 0.017, rockD));
        col += pigment(0.049) * (0.14 + 0.49 * hotFace) * bell(27.0 * rockD);
    }
    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = p + vec2f(0.111 * sin(2.0 * t + depth + p.y), 0.104 * cos(t + depth) + 0.09 * sin(p.x * 4.68 + t));
        var dustGrid: vec2f = stream * (3.17 * depth) - vec2f(0.0, 8.0 * t / TAU);
        var dustTile: vec3f = vec3f(floor(dustGrid.x), floor(fract(dustGrid.y / 8.0) * 8.0), depth);
        var seed: vec3f = fract(dustTile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var dustFleck: vec2f = fract(dustGrid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.008 + 0.021 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(dustGrid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(dustFleck * vec2f(1.04, 0.61)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.101) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.45;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
