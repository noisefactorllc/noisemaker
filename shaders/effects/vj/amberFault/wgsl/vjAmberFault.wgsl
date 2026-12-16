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
        var profile: f32 = clamp(bank * 9.3,0.0,1.0);
        var bevel: f32 = sqrt(max(0.0,profile * (2.0 - profile)));
        stone *= 0.36 + 0.64 * bevel;
        stone += pigment(0.137) * bell(11.0 * (bevel - 0.81)) * (0.41 + flare) * cap;
        col = mix(col, stone, cap * (0.83 + 0.14 * z));
        col += neon(bank, 0.005 + 0.003 * treble, 0.149) * (0.22 + 0.47 * flare + 0.38 * fleck);
    }

    // Unproject each membrane onto its own banked spar. The rear pair lags the forewings.
    var center: vec2f = vec2f(0.29 * cos(t),0.061 + 0.18 * sin(2.0 * t));
    var local: vec2f = (p - center) * (0.94 + 0.19 * sin(t - 0.48));
    var roll: f32 = 0.391 * cos(2.0 * t) + 0.21 * mid;
    var bug: vec2f = local * cos(roll) + vec2f(-local.y, local.x) * sin(roll);
    var bank: f32 = 0.38 * cos(t + 0.1);
    var pitch: f32 = 0.47 * sin(t - 0.66);
    var wingSide: f32 = sign(bug.x);
    var shaft: f32 = abs(bug.x);
    var light: vec3f = normalize(vec3f(-0.63 + 0.43 * sin(t),0.62,0.68));
    col *= 1.0 - 0.78 * bell(6.4 * length(vec2f(bug.x - 0.045,0.38 * bug.y + 0.06)));
    for (var wing: i32 = 0; wing < 2; wing++) {
        var pairIndex: f32 = f32(wing);
        var beat: f32 = 4.0 * t - 0.83 * pairIndex;
        var hinge: f32 = bank * wingSide + 0.26 + (0.49 + 0.13 * bass) * sin(beat);
        var along: f32 = shaft / max(0.23,cos(hinge) + 0.38 * shaft * sin(hinge));
        var elevation: f32 = along * sin(hinge);
        var sag: f32 = 0.053 * along * along * sin(beat + 2.0 * along);
        var localY: f32 = (bug.y * (1.0 - 0.38 * elevation) + sin(pitch) * (elevation + sag)) / cos(pitch);
        var span: f32 = 0.337 + 0.052 * pairIndex;
        var slope: f32 = mix(-0.18,0.26,pairIndex) + 0.073 * sin(beat + 1.94);
        var chord: f32 = localY - slope * along + 0.077 - 0.139 * pairIndex;
        var wingUV: vec2f = vec2f((along - span) / span,chord / 0.117);
        var outline: f32 = length(wingUV) - 1.0;
        var arch: f32 = sqrt(max(0.0,1.0 - dot(wingUV,wingUV)));
        var tissue: f32 = chord + 0.023 * arch;
        var veinU: f32 = cell(10.2 * along - 3.8 * tissue + 0.43 * sin(7.8 * along));
        var veinV: f32 = cell(19.0 * tissue - 0.47 * abs(veinU) + 0.17 * sin(14.1 * along));
        var lattice: f32 = bell(21.0 * veinU) + 0.52 * bell(19.0 * veinV);
        var corrugation: f32 = 0.09 * sin(veinU * TAU);
        var normal: vec3f = normalize(vec3f(wingSide * (-sin(hinge) + 0.14 * wingUV.x + corrugation),-sin(pitch) + 0.42 * wingUV.y,cos(hinge) * cos(pitch)));
        var shine: f32 = ridge(clamp(dot(normal, light),0.0,1.0));
        var membrane: f32 = 1.0 - smoothstep(-0.034,0.038,outline);
        var film: f32 = pulse(24.0 * tissue + 9.3 * elevation - 3.9 * normal.z - beat);
        var lead: f32 = bell(14.0 * (outline + 0.114));
        var resin: vec3f = pigment(0.079 + 0.16 * film) * (0.12 + 0.19 * arch + 0.53 * film + 0.38 * lead);
        resin += (pigment(0.157) + vec3f(0.3)) * (1.84 + treble) * shine * shine;
        var shadow: f32 = bell(18.0 * (outline - 0.32 - elevation));
        col *= 1.0 - 0.34 * shadow;
        col = mix(col,(0.41 * col + resin) * (1.0 - 0.58 * lattice),membrane);
        col += vec3f(0.82,0.57,0.33) * (0.19 + 0.75 * shine) * bell(21.0 * outline);
    }
    // The abdomen flexes from the thorax. The eye facets take the same light as the wings.
    var v: f32 = bug.y / cos(pitch);
    var u: f32 = bug.x + 0.23 * v * v * sin(3.0 * t - 6.0 * v);
    var bestZ: f32 = -1.0;
    var lacquer: vec3f = vec3f(0.0);
    var body: f32 = 1.0;
    for (var part: i32 = 0; part < 4; part++) {
        var uv: vec2f = vec2f(u / 0.049,(v + 0.218) / 0.349);
        var radius: f32 = 0.049;
        var offset: f32 = 0.0;
        if (part == 1) {
            uv = vec2f(u,v - 0.04) / vec2f(0.089,0.126);
            radius = 0.092;
        }
        if (part == 2) {
            uv = vec2f(u,v - 0.181) / 0.073;
            radius = 0.073;
        }
        if (part == 3) {
            uv = vec2f(abs(u) - 0.051,v - 0.209) / 0.043;
            radius = 0.043;
            offset = 0.046;
        }
        var r2: f32 = dot(uv,uv);
        var z: f32 = sqrt(max(0.0,1.0 - r2));
        var depth: f32 = radius * z + offset;
        body = min(body,(sqrt(r2) - 1.0) * radius);
        if (r2 < 1.28 && depth > bestZ) {
            bestZ = depth;
            var n: vec3f = vec3f(uv,z);
            var reflectance: f32 = ridge(dot(n,light));
            var band: f32 = bell(12.0 * cell(19.0 * (v + depth * sin(pitch)) + 0.38 * z));
            lacquer = pigment(0.049) * (0.027 + 0.21 * z + 0.28 * band);
            if (part == 3) {
            lacquer = pigment(0.169) * (0.21 + z * 0.62 + 0.16 * cos(19.0 * uv.x) * cos(23.0 * uv.y));
        }
            lacquer += vec3f(1.61,1.08,0.59) * reflectance * reflectance;
        }
    }
    col = mix(lacquer,col,smoothstep(-0.006,0.002,body));
    col += neon(body,0.003,0.142) * 0.19;
    var filmLight: f32 = bell(21.0 * (bug.y + 0.57 * shaft * shaft + 0.16 * sin(2.0 * t)));
    col += vec3f(0.54,0.31,0.131) * filmLight * bell(2.58 * length(bug));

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
