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

    // Amber strata shear above the slower, dark bed of the fissure.
    var shear: f32 = 0.18 * sin(2.0 * t);
    var eye: vec2f = vec2f(p.x, p.y + shear * p.x - 0.152 * sin(2.46 * p.x - 2.0 * t));
    var vein: f32 = 0.04 * sin(7.2 * eye.x + 2.0 * t) + 0.017 * cos(16.0 * eye.x - 3.0 * t);
    var y: f32 = eye.y - vein;
    var side: f32 = 2.0 * smoothstep(-0.04, 0.04, y) - 1.0;
    var fault: f32 = abs(y) - 0.102 - 0.139 * bass - 0.046 * cos(5.1 * eye.x - 3.0 * t);
    col = pigment(0.636) * (0.026 + 0.072 * bell(8.0 * y));
    col += pigment(0.065) * 0.35 * bell(32.0 * (fault + 0.043));
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var z: f32 = 0.33333 * k;
        var drift: f32 = 2.0 * t + 1.318 * k;
        var x: f32 = p.x + side * (0.21 + 0.31 * z) * sin(drift) + 0.122 * mid;
        var bank: f32 = fault - 0.49 * z - 0.124 * z * cos(3.9 * x + drift);
        var crackle: f32 = sin(8.8 * x + drift) * cos(17.4 * x - 2.0 * t);
        bank += 0.053 * crackle + 0.013 * sin(49.0 * x + 3.0 * drift);
        var cap: f32 = 1.0 - smoothstep(-0.012, 0.012, -bank);
        var strata: f32 = 8.0 * bank + 0.47 * sin(7.1 * x + 1.51 * bank - 2.0 * t);
        var film: f32 = 0.43 + 0.57 * pulse(strata + 1.16 * crackle);
        var fleck: f32 = ridge(cos(17.37 * x - 3.0 * t + 4.0 * bank));
        var scratch: f32 = cell(4.1 * strata + 0.16 * cos(9.9 * x + drift));
        var line: f32 = bell(26.0 * scratch) * (1.0 - smoothstep(0.21, 0.51, fwidth(strata)));
        var flare: f32 = ridge(cos(2.4 * x + 4.0 * bank - 3.0 * t));
        var stone: vec3f = pigment(0.061 + 0.05 * film) * (0.123 + 0.37 * film + 0.19 * fleck);
        stone += pigment(0.712) * 0.102 * (1.0 - film);
        stone *= 0.53 + 0.51 * line + 0.23 * pulse(11.0 * strata);
        stone += pigment(0.133) * bell(16.0 * bank) * (0.28 + 0.66 * flare + 0.43 * fleck);
        stone += vec3f(0.69, 0.43, 0.184) * bell(11.0 * (bank - 0.122)) * (0.23 + flare);
        col = mix(col, stone, cap * (0.83 + 0.14 * z));
        col += neon(bank, 0.005 + 0.003 * treble, 0.149) * (0.22 + 0.47 * flare + 0.38 * fleck);
    }

    // A winged inclusion drifts under the resin surface. Veins meet the leading edges.
    var center: vec2f = vec2f(0.324 * cos(t), 0.067 + 0.143 * sin(2.0 * t));
    var local: vec2f = eye - center;
    var roll: f32 = 0.391 * cos(2.0 * t) + 0.21 * mid;
    var bug: vec2f = local * cos(roll) + vec2f(-local.y, local.x) * sin(roll);
    var wingBeat: f32 = 0.96 + 0.15 * sin(4.0 * t);
    var xWing: f32 = abs(bug.x) / wingBeat;
    var yWing: f32 = bug.y - 0.283 * xWing + 0.014 * sin(17.0 * xWing - 2.0 * t);
    var fore: f32 = length(vec2f((xWing - 0.392) * 0.292, yWing - 0.041)) - 0.113;
    var hind: f32 = length(vec2f((xWing - 0.316) * 0.328, (yWing + 0.149 + 0.148 * xWing) * 0.946)) - 0.104;
    var wings: f32 = min(fore, hind);
    var venation: f32 = bell(28.0 * cell(xWing * 9.0 - yWing * 3.1 + 0.43 * sin(7.8 * xWing)));
    var membrane: f32 = smoothstep(-0.004, 0.005, -wings);
    var lace: f32 = cell(23.0 * xWing + 8.4 * yWing) + 0.13 * sin(41.7 * yWing);
    var cellWall: f32 = bell(17.0 * lace) + bell(29.0 * cell(13.0 * yWing - 0.48 * abs(lace)));
    var wingFilm: f32 = pulse(23.0 * yWing + 0.43 * sin(18.0 * xWing) - 2.0 * t);
    var resin: vec3f = pigment(0.137) * (0.11 + 0.34 * wingFilm);
    col = mix(col, (0.37 * col + resin * (1.0 - 0.28 * cellWall)) * (1.0 - 0.74 * venation), membrane);
    col *= 1.0 - 0.81 * bell(132.0 * wings);
    col += pigment(0.187) * 0.37 * bell(114.0 * (wings - 0.011));
    var crossVein: f32 = min(abs(fore + 0.084), abs(hind + 0.073));
    col += pigment(0.126) * membrane * 0.36 * bell(181.0 * crossVein);
    var tip: f32 = length(vec2f(xWing - 0.683, yWing - 0.059));
    col += vec3f(0.71, 0.48, 0.29) * bell(64.0 * tip);
    var abdomen: f32 = length(vec2f(bug.x, 0.143 * (bug.y + 0.202))) - 0.049;
    var head: f32 = length(bug - vec2f(0.0, 0.183)) - 0.074;
    var body: f32 = min(head, min(abdomen, length(bug - vec2f(0.0, 0.044)) - 0.084));
    var segment: f32 = bell(16.0 * cell(22.0 * bug.y + 8.1 * bug.x * bug.x));
    var fossil: vec3f = pigment(0.076) * (0.034 + 0.137 * segment);
    fossil += pigment(0.132) * (0.11 + 0.24 * wingFilm) * bell(68.0 * (bug.x + 0.021));
    fossil += vec3f(0.83, 0.52, 0.18) * bell(72.0 * length(vec2f(abs(bug.x) - 0.042, bug.y - 0.207)));
    col = mix(fossil, col, smoothstep(-0.006, 0.002, body));
    col += neon(body, 0.004, 0.142) * 0.36;
    var filmLight: f32 = bell(21.0 * (bug.y + 0.57 * xWing * xWing + 0.16 * sin(2.0 * t)));
    col += vec3f(0.54, 0.31, 0.131) * filmLight * bell(2.58 * length(bug));

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = eye + vec2f(0.36 * side * sin(t + depth), 0.27 * sin(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck * vec2f(1.4, 0.66)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.122) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.31;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
