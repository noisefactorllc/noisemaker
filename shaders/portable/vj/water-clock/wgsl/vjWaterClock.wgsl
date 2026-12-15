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

    var eye: vec2f = rot(p * 1.12, t + 0.29 * sin(2.0 * t));
    var swing: f32 = 0.57 * cos(3.0 * t);
    var bob: vec2f = vec2f(swing, 0.13 * cos(6.0 * t));
    var v: vec2f = eye - bob;
    var distanceToBob: f32 = length(v);
    var wave: f32 = 17.2 * distanceToBob - 5.0 * t;
    var ripple: f32 = (0.077 + 0.039 * bass) * sin(wave) * bell(1.52 * distanceToBob);
    var lens: vec2f = eye + v * ripple;
    var flow: vec2f = lens + vec2f(0.098 * cos(4.7 * lens.y + 2.0 * t), 0.105 * sin(4.8 * lens.x - 2.0 * t));
    var caustic: f32 = sin(4.1 * flow.x) + cos(4.3 * flow.y) + 0.48 * sin(flow.x * 8.0 - t);
    col = pigment(0.177) * (0.14 + 0.39 * bell(5.1 * caustic));
    col += pigment(0.039) * (0.11 + 0.17 * pulse(5.4 * flow.y + t));
    // A tilted astrolabe is visible through the liquid. The two rings counterturn.
    var dial: vec2f = rot(p, 0.21 * sin(2.0 * t)) * vec2f(0.757, 1.154 + 0.112 * sin(3.0 * t));
    var a: f32 = angleOf(dial);
    var dialRadius: f32 = length(dial);
    var dialPhase: f32 = a / TAU - t / TAU;
    var bronze: f32 = 0.31 + 0.69 * pulse(4.0 * a + 2.0 * t);
    var caseD: f32 = abs(dialRadius - 0.852) - 0.078;
    var tickLength: f32 = 0.021 + 0.036 * ridge(cos(12.0 * a - 12.0 * t));
    var indexMark: f32 = max(abs(cell(60.0 * dialPhase)) * 0.088 - 0.003, abs(dialRadius - 0.862) - tickLength);
    var cap: f32 = length(vec2f(dialRadius - 0.693, cell((a + t) * 12.0 / TAU) * 0.418));
    var brass: vec3f = pigment(0.652) + vec3f(0.12, 0.064, 0.031);
    var casing: vec3f = brass * (0.17 + bronze * 0.58) * (0.51 + 0.49 * pulse(71.0 * dialRadius + t));
    col = mix(casing, col, smoothstep(-0.006, 0.004, caseD));
    col += neon(caseD, 0.004, 0.683) * 0.51 + neon(indexMark, 0.004, 0.71) * bronze;
    col += brass * bell(cap * 27.0) * (0.38 + 0.86 * bronze);
    col += neon(cap - 0.031, 0.004, 0.604) * (0.25 + 0.38 * bronze);
    var spoke: f32 = max(abs(cell(12.0 * dialPhase)) * dialRadius, abs(dialRadius - 0.505) - 0.239);
    col += neon(spoke, 0.008, 0.66) * 0.21;
    for (var i: i32 = 0; i < 2; i++) {
        var side: f32 = 1.0 - 2.0 * f32(i);
        var q: vec2f = flow - vec2f(side * (0.49 + 0.167 * sin(2.0 * t)), 0.071 * side * cos(3.0 * t));
        q = rot(q, 0.21 * sin(4.0 * length(q) - t)) + vec2f(q.y * 0.144 * mid, 0.0);
        var r: f32 = length(q) / (0.744 + 0.061 * bass);
        var dome: f32 = sqrt(max(0.0, 1.0 - r * r));
        var mask: f32 = 1.0 - smoothstep(0.983, 1.016, r);
        var reflected: f32 = 2.0 * dome * (0.63 * q.x + side * 0.74 * q.y);
        var highlight: f32 = bell(23.0 * (reflected - 0.36 + 0.12 * sin(2.0 * t)));
        var rings: f32 = cell(3.24 * dome - 3.0 * t / TAU);
        var tick: f32 = cell(16.0 * dot(q, vec2f(sin(t), cos(t))));
        var pool: vec3f = pigment(0.128 + 0.075 * side + 0.068 * dome) * (0.21 + 0.34 * pulse(8.0 * r - 3.0 * t));
        pool += vec3f(0.42, 0.74, 0.99) * (0.75 * highlight + 0.25 * bell(9.1 * rings));
        pool += pigment(0.646) * bell(24.0 * (r - 0.91)) * bell(11.0 * tick) * (0.71 + treble);
        col = mix(col, 0.67 * col + 0.73 * pool, mask);
        col += neon(r - 1.0, 0.008, 0.037) * (0.37 + 0.32 * highlight);
        col += neon(r - 0.687, 0.004, 0.694) * (0.26 + 0.27 * treble);
    }
    col += pigment(0.091) * ridge(cos(wave)) * bell(2.3 * distanceToBob) * 0.69;
    var trail: vec2f = vec2f(0.57 * cos(3.0 * t - 0.259), 0.13 * cos(6.0 * t - 0.518));
    var beadTrail: f32 = length(eye - trail);
    col += neon(beadTrail - 0.076, 0.004, 0.638) * 0.41;
    col += brass * 0.36 * bell(22.0 * distanceToBob);
    var unit: f32 = distanceToBob / (0.102 + 0.019 * bass);
    var glint: f32 = bell(49.0 * length(v - vec2f(-0.031, 0.033)));
    var bead: vec3f = pigment(0.662) * (0.39 + 0.87 * bell(1.84 * unit)) + vec3f(glint * 1.89);
    col = mix(bead, col, smoothstep(0.944, 1.046, unit));
    col += neon(unit - 1.0, 0.037, 0.695) * 0.66;

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = eye + 0.17 * vec2f(cos(t + depth), sin(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.024 + 0.043 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var hull: f32 = bell(6.8 * (distanceToFleck - 0.813));
        var internalGlint: f32 = bell(4.9 * length(fleck / (size + blur) - vec2f(-0.31, 0.49)));
        dust *= 0.22 + 0.64 * hull + 1.28 * internalGlint;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.068) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 0.94;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
