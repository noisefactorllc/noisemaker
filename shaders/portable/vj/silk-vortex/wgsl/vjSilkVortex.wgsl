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

    // The vortices pull the upper and lower faces of the weave in opposite directions.
    var pole: vec2f = vec2f(0.634 * cos(t), 0.464 * sin(t));
    var warp: f32 = 3.78 + 1.24 * bass + 0.49 * cos(3.0 * t);
    var eye: vec2f = rot(p, 0.14 * cos(2.0 * t));
    col = pigment(-0.209) * (0.043 + 0.28 * bell(3.9 * length(p + pole)));
    col += pigment(0.113) * 0.262 * bell(3.6 * length(p - pole));
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var depth: f32 = 0.33333 * k;
        var clock: f32 = 2.0 * t + k * 1.52;
        var drag: f32 = warp * (0.69 + 0.31 * depth);
        var q: vec2f = rot(eye, 0.12 * sin(clock) + 0.18 * mid) * (1.28 - 0.29 * depth);
        q = rot(q - pole, drag * bell(2.42 * length(q - pole))) + pole;
        q = rot(q + pole, -drag * bell(2.19 * length(q + pole))) - pole;
        var ripple: f32 = sin(3.85 * q.x + clock) + 0.23 * sin(8.32 * q.x - 3.0 * t);
        var width: f32 = 0.277 + 0.117 * cos(3.8 * q.x - clock) + 0.039 * bass;
        var along: f32 = (q.y + 0.198 * ripple + 0.33 * cos(clock)) / width;
        var d: f32 = abs(along) - 1.0;
        var turn: f32 = 2.9 * along + 1.64 * sin(4.72 * q.x - clock);
        var lobe: f32 = ridge(cos(turn + 0.69 * cos(clock + q.x)));
        var sheen: f32 = ridge(cos(2.2 * q.x - 3.0 * t + turn * 0.24));
        var yarn: f32 = cell(8.6 * along + 0.079 * sin(9.5 * q.x - 2.0 * t));
        var weave: f32 = bell(6.81 * yarn) * (1.0 - smoothstep(0.02, 0.084, fwidth(along)));
        var dye: f32 = 0.126 * sin(2.88 * depth + q.x + clock) - 0.054;
        var fabric: vec3f = pigment(dye) * (0.19 + 0.29 * pulse(turn) + 0.53 * lobe);
        fabric *= 0.71 + 0.47 * weave;
        fabric += pigment(0.222) * (0.073 + 0.56 * lobe + 0.32 * weave) * sheen;
        fabric += vec3f(0.67, 0.45, 0.48) * (0.82 * lobe * sheen + 0.14 * weave);
        var cover: f32 = 1.0 - smoothstep(-0.021, 0.023, d);
        col *= 0.47 + 0.53 * smoothstep(0.0, 0.36, d);
        col = mix(col, fabric * (0.6 + 0.41 * depth), cover);
        col += neon(d, 0.018, 0.161) * (0.19 + 0.31 * treble + 0.25 * sheen);
        col += neon(d - 0.143 - 0.041 * ripple, 0.007, -0.338) * (0.16 + 0.41 * sheen);
    }

    // Twin koi rise through the countercurrents. The curling cloth carries their wakes.
    for (var j: i32 = 0; j < 2; j++) {
        var side: f32 = 1.0 - 2.0 * f32(j);
        var fish: vec2f = rot(eye - side * pole, -t - 1.37 + 0.187 * sin(3.0 * t)) * side;
        var lengthwise: f32 = fish.x;
        var curve: f32 = fish.y + 0.24 * lengthwise * sin(5.11 * lengthwise + 4.0 * t) + 0.39 * lengthwise * lengthwise;
        var u: f32 = (lengthwise - 0.059) * 2.74;
        var breadth: f32 = 0.112 + 0.047 * clamp(u, -1.0, 1.0);
        var y: f32 = curve / breadth;
        var body: f32 = (length(vec2f(u, y)) - 1.0) * breadth;
        var twin: f32 = abs(curve) + 0.59 * (lengthwise + 0.297);
        var tail: f32 = length(vec2f((lengthwise + 0.371) * 0.411, twin)) - 0.066;
        var fin: f32 = length(vec2f((lengthwise - 0.03) * 0.345, abs(curve) + 0.41 * lengthwise - 0.149)) - 0.041;
        var web: f32 = min(fin, tail);
        var ray: f32 = ridge(cos(78.0 * twin - 31.0 * lengthwise));
        var tint: f32 = 0.092 + 0.128 * side;
        col = mix(col, 0.41 * col + pigment(tint) * (0.26 + 0.72 * ray), 1.0 - smoothstep(-0.007, 0.004, web));
        col += neon(web, 0.003, tint) * 0.17;
        var scale: f32 = pulse(114.0 * lengthwise + 1.16 * cos(19.0 * y));
        var silver: f32 = smoothstep(-0.27, 0.26, sin(19.7 * lengthwise + 0.53 * y + 0.62 * sin(22.0 * lengthwise - 3.16 * y)) + 0.46 * sin(3.0 * y));
        var carp: vec3f = mix(pigment(tint), vec3f(0.75, 0.54, 0.467), silver);
        carp *= (0.146 + 0.68 * bell(1.37 * y)) * (0.81 + 0.17 * scale);
        var dorsal: f32 = bell(9.7 * (y - 0.04 * sin(7.0 * lengthwise + 2.0 * t)));
        var caustic: f32 = ridge(cos(23.0 * lengthwise + 0.693 * y + 2.0 * t));
        carp += (pigment(0.183) + vec3f(0.36)) * dorsal * (0.21 + 0.51 * caustic);
        var wake: f32 = bell(28.0 * (body - 0.056)) * (1.0 - smoothstep(-0.13, 0.23, lengthwise));
        col += pigment(-0.152) * wake * (0.17 + 0.28 * caustic);
        var pupil: f32 = length(vec2f(lengthwise - 0.296, abs(curve) - 0.061));
        carp *= smoothstep(0.009, 0.026, pupil);
        col *= 0.41 + 0.59 * smoothstep(0.0, 0.051, body);
        col = mix(carp, col, smoothstep(-0.004, 0.005, body));
        col += neon(body, 0.002, tint + 0.119) * 0.147;
        col += vec3f(0.83 * bell(163.0 * pupil));
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = eye + 0.16 * vec2f(sin(2.0 * t + depth), cos(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck * vec2f(0.62, 1.18)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.203) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.07;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
