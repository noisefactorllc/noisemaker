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

// Signed profile of a rounded band with a moving reflection and two cut edges.
fn enamel(d: f32, width: f32, tint: f32, light: f32) -> vec3f {
    var v: f32 = d / width;
    var aa: f32 = max(fwidth(v), 0.001);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    var sheen: f32 = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    var metal: vec3f = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3f(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

// Smooth lattice field. Integer corner products stay inside exact f32 range.
fn grit(p: vec2f) -> f32 {
    var base: vec2f = floor(p);
    var f: vec2f = fract(p);
    f = f * f * (vec2f(3.0) - 2.0 * f);
    var u: vec4f = vec4f(base.x) + vec4f(0.0, 1.0, 0.0, 1.0);
    var v: vec4f = vec4f(base.y) + vec4f(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    var z: vec4f = (u + vec4f(57.0)) * (v + vec4f(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

fn relief(p: vec2f) -> f32 {
    var q: vec2f = vec2f(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var moon: vec2f = p - vec2f(0.211 * cos(2.0 * t), 0.229 + 0.067 * sin(3.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.53 + 0.066 * bass;
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var stars: vec2f = rot(p, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    // A descending veil repeats inside the deeper arch. Hits spread across the water.
    var h: f32 = -p.y - 0.162 + 0.063 * bass;
    var z: f32 = 1.0 / (0.201 + max(0.0, h));
    var water: f32 = smoothstep(-0.005, 0.004, h);
    var wave: f32 = (0.012 + 0.014 * treble) * sin(22.0 * p.x * z + 7.0 * z + 5.0 * t);
    wave += 0.039 * sin(8.0 * p.x * z + 21.0 * z + 8.0 * t);
    var mirror: vec2f = moon + water * vec2f(wave * 1.67, 1.85 * h + 1.27 * wave);
    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = mirror + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(2.1 * windPos.x - 0.55 * windPos.y, 6.2 * windPos.y + 0.14 * sin(3.2 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(-0.55 * sin(t), 0.14 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.33);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.159), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.489), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    // The bases of the distant silhouettes disappear into the reflected mist.
    for (var bankIndex: i32 = 0; bankIndex < 3; bankIndex++) {
        var rank: f32 = f32(bankIndex);
        var bankUV: vec2f = mirror;
        var bankX: f32 = bankUV.x + (0.101 + 0.12 * rank) * sin(t + 0.14 * rank);
        var sideWall: f32 = smoothstep(0.44, 1.71, abs(bankUV.x));
        var peakUV: f32 = relief(vec2f(bankX * 3.141 + rank, 10.81 * rank + 3.16));
        var detail: f32 = relief(vec2f(bankX * 14.1, bankUV.y * 25.16 + 7.31 * rank));
        var bankY: f32 = abs(h) + rank * 0.091 - (0.241 + sideWall * 0.149) * (peakUV + detail * 0.164) + 0.087;
        var density: f32 = (0.66 + 0.31 * lightReach) / (1.16 + rank * rank * 1.63);
        var cliff: vec3f = coldSky * (0.076 + 0.141 * detail + density) + sunlit * (0.33 + detail) * density;
        cliff += sunlit * (0.24 + 0.79 * detail) * bell(71.0 * bankY);
        var pierTick: f32 = (3.1 + rank * 0.91) * bankX;
        var column: f32 = abs(cell(pierTick));
        var vault: f32 = length(vec2f(0.5 - column, 1.97 * max(0.0, bankY - 0.063)));
        var crenel: f32 = max(0.391 - vault, bankY - 0.336 - 0.163 * sideWall);
        var heightBit: f32 = grit(vec2f(floor(pierTick + 0.5), rank * 18.1));
        var battlement: f32 = max(column - 0.196, bankY - 0.327 - 0.298 * heightBit);
        var ruin: f32 = max(min(crenel, battlement), 0.719 - abs(mirror.x));
        cliff += sunlit * (0.346 * bell(49.3 * (vault - 0.396)) + 0.81 * bell(31.4 * column)) * relief(20.3 * mirror);
        bankY = min(bankY, ruin);
        col = mix(col, cliff, 1.0 - smoothstep(-0.011, 0.004, bankY));
    }
    var arch: f32 = length(vec2f(mirror.x, max(0.0, mirror.y))) - radius;
    var pathRadius: f32 = length(vec2f(mirror.x, max(0.0, mirror.y)));
    var current: f32 = cell(3.19 * pathRadius + 3.0 * t / TAU);
    var distanceGate: f32 = bell(7.6 * current) * (1.0 - smoothstep(-0.137, 0.007, arch));
    col *= 0.27 + 0.73 * smoothstep(-0.191, 0.037, arch);
    col += sunlit * 0.38 * distanceGate;
    var shade: f32 = 1.0 - smoothstep(-0.037, 0.0, arch);
    var stoneUV: f32 = cell(5.48 * angleOf(vec2f(mirror.x, max(0.0, mirror.y))) + mirror.y * 5.7);
    var voussoir: f32 = cell(11.0 * angleOf(vec2f(mirror.x, max(0.0, mirror.y))) / 3.14159265 + min(0.0, mirror.y) * 7.0);
    var lintel: f32 = abs(arch - 0.083) - 0.107 + 0.019 * bell(26.2 * (abs(voussoir) - 0.483));
    var basalt: f32 = relief(22.14 * mirror);
    var portal: vec3f = coldSky * (0.17 + 0.58 * basalt) * (0.37 + 0.74 * bell(6.83 * stoneUV));
    portal += sunlit * (0.29 + basalt) * (bell(96.27 * lintel) + 0.47 * bell(137.1 * (arch - 0.078)));
    var bezel: f32 = max(abs(arch - 0.131) - 0.041, 0.117 * (abs(voussoir) - 0.376));
    portal += sunlit * (0.19 + 0.91 * basalt) * bell(124.71 * bezel);
    portal *= 0.36 + 0.463 * smoothstep(-0.37, 0.49, voussoir);
    col = mix(col, portal, 1.0 - smoothstep(-0.006, 0.001, lintel));
    col += pigment(0.076) * bell(3.7 * arch) * 0.41;
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var gate: f32 = arch + 0.073 * k * k + 0.028 * sin(k + 4.0 * t);
        var arc: f32 = angleOf(mirror);
        var lane: f32 = (21.0 + 7.0 * k) * mirror.x + 0.31 * sin(5.0 * mirror.y - 2.0 * t + k);
        var id: f32 = floor(lane + 0.5);
        var head: f32 = 10.0 * mirror.y + 6.9 * sin(id * 2.39) + (11.0 + k) * t;
        var drop: f32 = ridge(cos(head)) + 0.241 * pulse(head - 1.2);
        var tint: f32 = -0.097 + 0.045 * k;
        col += enamel(gate, 0.022 - 0.005 * k, 0.18 - 0.071 * k, 4.0 * arc + 6.0 * t) * (0.92 - 0.29 * k);
        col += neon(cell(lane), 0.073, tint) * (0.471 + 0.81 * mid) * drop * shade;
    }
    var pool: f32 = length(vec2f(mirror.x, (h - 0.24) * 4.6));
    var splash: f32 = cell(3.7 * pool - 6.0 * t / TAU);
    var sea: vec3f = pigment(0.01) * (0.12 + 0.81 * bell(12.0 * splash)) * bell(1.43 * pool);
    sea += pigment(-0.067) * bell(8.0 * h) * (0.67 + 0.41 * pulse(22.0 * mirror.x - 2.0 * t));
    col = mix(col, sea + col * (0.39 + 0.25 * sin(23.0 * z + 7.0 * t)), water);
    col += neon(h, 0.004, 0.121) * 0.48;
    var spray: f32 = relief(vec2f(8.36 * p.x * z + 0.43 * sin(t), 27.14 * z + 1.19 * cos(3.0 * t)));
    col += water * (coldSky * 0.41 + sunlit * ridge(cos(3.19 * p.x - 2.0 * t))) * bell(19.7 * (spray - 0.689)) * bell(1.07 * pool);
    // Wet stairs disappear into the water, lit along their broken risers.
    var stairUV: f32 = (h + 0.221) * 6.71;
    var row: f32 = floor(stairUV);
    var width: f32 = 0.191 + 0.039 * row;
    var streamX: f32 = (moon.x + 0.061 * wave) * (1.0 - 0.34 * h);
    var riser: f32 = abs(streamX) - width + (spray - 0.517) * 0.011;
    var grout: f32 = abs(cell(streamX * 5.81 + 0.491 * row));
    var faceY: f32 = fract(stairUV);
    var top: f32 = smoothstep(0.21, 0.29, faceY);
    var salt: f32 = grit(vec2f(streamX * 27.3, faceY * 3.14 + row));
    var stairs: vec3f = coldSky * (0.041 + 0.68 * top * salt) + sunlit * (0.341 + 0.51 * spray) * bell(13.07 * (faceY - 0.23));
    stairs *= 0.58 + 0.42 * smoothstep(0.007, 0.061, grout);
    stairs += pigment(0.411) * 0.87 * bell(143.3 * (riser + 0.039)) * top;
    var landing: f32 = 1.0 - smoothstep(0.17, 0.23, abs(mirror.x));
    col = mix(col, stairs, water * (1.0 - smoothstep(-0.011, 0.009, riser)) * (0.91 - 0.46 * landing * bell(4.61 * h)));
    // Worn stone balusters anchor the gate and carry the lights down to the viewer.
    var depthTick: f32 = floor((h + 0.16) * 3.01);
    var breadth: f32 = 0.371 + 0.104 * depthTick;
    var postX: f32 = abs(moon.x) - breadth;
    var postY: f32 = h - depthTick / 3.01;
    var postD: f32 = max(abs(postX) - 0.034 - 0.007 * depthTick, abs(postY) - 0.113);
    var ledge: f32 = max(abs(postX) - 0.067, abs(postY + 0.094) - 0.021);
    var column: f32 = min(ledge, postD);
    var rock: vec3f = coldSky * (0.061 + 0.21 * basalt) * (0.31 + 0.43 * smoothstep(-0.013, 0.011, postX));
    rock += sunlit * 0.76 * bell(101.0 * ledge) * (0.21 + basalt);
    var cap: f32 = length(vec2f(postX, postY + 0.066));
    var enabled: f32 = smoothstep(0.19, 0.29, h);
    col = mix(col, rock, enabled * (1.0 - smoothstep(-0.004, 0.007, column)));
    col += enabled * sunlit * (0.491 + 1.26 * pulse(4.0 * t - depthTick)) * bell(44.3 * cap);
    var foamY: f32 = bell(31.27 * (h - 0.067));
    col += sunlit * (0.11 + 0.73 * ridge(cos(27.1 * mirror.x + 4.0 * t))) * foamY * bell(7.23 * (abs(mirror.x) - 0.479));
    var fineRain: f32 = p.x * 43.71 + p.y * 4.31;
    var drops: f32 = ridge(cos(p.y * 11.21 + 17.0 * t + 25.3 * sin(18.73 * floor(fineRain + 0.5))));
    col += coldSky * bell(15.46 * cell(fineRain)) * drops * (0.39 + 0.73 * treble) * (0.26 + 0.41 * lightReach);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
