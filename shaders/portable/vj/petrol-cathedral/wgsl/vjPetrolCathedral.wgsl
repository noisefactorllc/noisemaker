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

    // A glossy pool folds the lower part of the nave into a rippled reflection.
    var eye: vec2f = p - vec2f(0.23 * sin(2.0 * t), 0.09 * cos(3.0 * t) - 0.11);
    var water: f32 = smoothstep(0.038, 0.19, -eye.y);
    var depthWater: f32 = 1.0 / (0.16 + abs(eye.y));
    var wave: f32 = sin(6.8 * eye.x + 22.0 * depthWater - 4.0 * t) + 0.46 * cos(7.2 * eye.x - 11.0 * depthWater + 3.0 * t);
    var mirror: vec2f = vec2f(eye.x + 0.038 * water * wave, abs(eye.y) + 0.014 * wave * water);
    var center: f32 = bell(8.0 * eye.x) * bell(3.9 * eye.y);
    col = pigment(-0.167) * (0.043 + 0.63 * center);
    col += (pigment(0.391) + vec3f(0.39)) * 0.97 * bell(29.0 * eye.x) * bell(5.4 * eye.y);
    // Chandelier and rosette at the end of the nave, mirrored below its waterline.
    var window: vec2f = mirror - vec2f(0.0, 0.33 + 0.045 * sin(2.0 * t));
    var a: f32 = angleOf(window);
    var radius: f32 = length(window);
    var rose: f32 = 0.21 + 0.033 * cos(12.0 * a + 2.0 * t);
    var panes: f32 = pulse(12.0 * a + 2.0 * t);
    var glass: f32 = 1.0 - smoothstep(0.222, 0.239, radius);
    var pane: vec3f = pigment(0.312 + 0.196 * panes) * (0.19 + 0.36 * pulse(31.0 * radius + t));
    col = mix(col, pane, glass);
    col += neon(radius - rose, 0.004, 0.358) * 0.63;
    col += neon(radius - 0.114 - 0.052 * cos(6.0 * a - t), 0.005, -0.134) * 0.67;
    col += pigment(0.363) * 0.68 * bell(12.0 * radius);
    var advance: f32 = (9.0 * t + 0.8 * sin(3.0 * t)) / TAU;
    for (var i: i32 = 0; i < 7; i++) {
        var z: f32 = (6.0 - f32(i) + fract(-advance)) / 7.0;
        var gate: f32 = smoothstep(0.0, 0.18, z) * (1.0 - smoothstep(0.75, 1.0, z));
        var q: vec2f = mirror * exp(3.96 * z - 1.294);
        var curve: f32 = 2.0 * t + 6.4 * z;
        var x: f32 = abs(q.x + 0.19 * sin(curve) + 0.082 * mid * sin(4.7 * q.y - curve));
        var tide: f32 = 0.073 * cos(q.y * 7.2 - 3.0 * t + 9.0 * z);
        var bend: f32 = (0.101 + 0.059 * bass) * sin(4.19 * q.y - curve) + tide;
        var arch: f32 = length(vec2f(x + 0.16 + bend, max(0.0, q.y - 0.377))) - 0.914;
        var beam: f32 = abs(arch) - 0.111 - 0.029 * cos(6.69 * q.y + curve);
        var rib: f32 = cell(6.0 * arch + 0.164 * sin(5.0 * q.y - 2.0 * t));
        var film: f32 = 13.0 * arch + 1.66 * sin(4.0 * q.y + curve) + 0.43 * cos(9.42 * x - 2.0 * t);
        var tint: f32 = 0.191 * sin(film + t) + 0.043 * z;
        var sheen: f32 = bell(3.26 * sin(film + 0.42));
        var spark: f32 = ridge(cos(6.1 * q.y + 11.0 * z - 4.0 * t));
        var oil: vec3f = pigment(tint) * (0.136 + 0.71 * sheen + 0.46 * spark);
        oil += pigment(-0.239) * (0.22 + 0.43 * spark) * bell(11.0 * rib);
        oil += vec3f(0.83, 0.79, 0.91) * (0.53 + 0.54 * treble) * sheen * spark;
        // Paired flutes and suspended lamps mark each arch.
        var flute: f32 = bell(7.7 * sin(69.0 * arch + 0.45 * film));
        oil += pigment(-0.182) * (0.29 + 0.43 * spark) * flute;
        var candle: vec2f = vec2f(x - 0.573 - bend * 0.25, q.y - 0.517 - 0.048 * cos(curve));
        var chain: f32 = max(abs(candle.x), abs(candle.y - 0.163) - 0.155);
        var flame: f32 = length(candle * vec2f(1.48, 0.84));
        var lights: vec3f = neon(chain, 0.003, 0.359) * 0.39;
        lights += neon(flame - 0.057, 0.004, 0.403) * 0.69;
        lights += (pigment(0.385) + vec3f(0.416)) * (0.93 + 0.64 * spark) * bell(29.0 * flame);
        col += gate * lights * (1.0 - z);
        var cover: f32 = gate * (1.0 - smoothstep(-0.015, 0.012, beam));
        col = mix(col, oil * (1.02 - z), cover);
        col += gate * neon(beam, 0.006, tint - 0.1) * (0.31 + 0.25 * spark);
        col += gate * neon(arch + 0.208, 0.005, 0.349) * (0.17 + 0.14 * pulse(film));
    }
    col *= 1.0 - water * (0.51 - 0.13 * wave);
    col += pigment(-0.173) * 0.27 * water * ridge(cos(wave * 1.89)) * bell(2.69 * eye.x);

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = eye + vec2f(0.16 * sin(t + depth), 0.25 * cos(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck * vec2f(1.09, 0.61)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.185) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.29 * (1.0 - 0.74 * water);
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
