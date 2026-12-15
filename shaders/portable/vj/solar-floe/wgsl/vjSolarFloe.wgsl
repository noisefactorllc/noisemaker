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
    var moon: vec2f = p - vec2f(0.471 * sin(t), 0.29 + 0.162 * cos(2.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.41 + 0.066 * bass;
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var stars: vec2f = rot(p, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    var tide: f32 = p.y + 0.17 - 0.06 * bass;
    var cirrus: f32 = sin(9.0 * tide + 2.0 * p.x + t) + 0.47 * sin(13.0 * p.x + 8.0 * tide - 3.0 * t);
    col += pigment(0.129) * (0.64 + 0.28 * cirrus) * bell(4.1 * (r - radius));
    var line: f32 = cell(8.5 * moon.y - 4.0 * t / TAU);
    var peel: f32 = (0.036 + 0.092 * mid) * sin(11.0 * moon.y + 4.0 * t);
    var d: f32 = max(length(moon + vec2f(peel, 0.0)) - radius, (abs(line) - 0.402 + mid * 0.193) * 0.117);
    col *= smoothstep(-0.01, 0.0, d);
    col += pigment(0.34 * moon.y + 0.064) * 2.07 * (1.0 - smoothstep(-0.01, 0.0, d)) + neon(d, 0.003, 0.14);
    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(1.8 * windPos.x + 0.42 * windPos.y, 14.1 * windPos.y + 0.12 * sin(4.3 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(0.42 * sin(t), 0.12 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.33);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.711), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.157), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    // The bases of the distant silhouettes disappear into the reflected mist.
    for (var bankIndex: i32 = 0; bankIndex < 3; bankIndex++) {
        var rank: f32 = f32(bankIndex);
        var bankUV: vec2f = p;
        var bankX: f32 = bankUV.x + (0.101 + 0.12 * rank) * sin(t + 0.14 * rank);
        var sideWall: f32 = smoothstep(0.44, 1.71, abs(bankUV.x));
        var peakUV: f32 = relief(vec2f(bankX * 3.141 + rank, 10.81 * rank + 3.16));
        var detail: f32 = relief(vec2f(bankX * 14.1, bankUV.y * 25.16 + 7.31 * rank));
        var bankY: f32 = tide + rank * 0.091 - (0.241 + sideWall * 0.66) * (peakUV + detail * 0.164) + 0.087;
        var density: f32 = (0.66 + 0.31 * lightReach) / (1.16 + rank * rank * 1.63);
        var cliff: vec3f = coldSky * (0.076 + 0.141 * detail + density) + sunlit * (0.33 + detail) * density;
        cliff += sunlit * (0.24 + 0.79 * detail) * bell(71.0 * bankY);
        var frost: f32 = abs(cell(bankX * 5.3 + p.y * 0.39));
        var snow: f32 = bell(11.73 * (bankY + frost * 0.221));
        var iceFault: f32 = cell(bankX * 13.1 - 1.38 * p.y + 0.16 * detail);
        var flake: f32 = bell(13.1 * iceFault) * smoothstep(0.38, 0.79, detail);
        cliff *= 0.53 + 0.49 * detail + 0.37 * smoothstep(-0.14, 0.23, iceFault);
        cliff += sunlit * (0.096 + 0.84 * flake) * bell(7.17 * bankY);
        var crease: f32 = smoothstep(0.1, 0.397, frost) * (detail + 0.17);
        cliff += coldSky * (0.63 * snow + 0.291 * crease) + sunlit * (0.171 + 0.39 * snow) * bell(61.42 * bankY);
        col = mix(col, cliff, 1.0 - smoothstep(-0.011, 0.004, bankY));
    }
    var h: f32 = -tide;
    var z: f32 = 1.0 / (0.21 + max(0.0, h));
    var seaX: f32 = p.x * z;
    var wave: f32 = (0.014 + 0.014 * treble) * sin(16.0 * seaX + 6.0 * z + 4.0 * t) + 0.041 * sin(5.0 * seaX + z - 4.0 * t);
    wave += 0.031 * sin(18.0 * z + 7.0 * t + 0.81 * sin(13.0 * seaX + 2.0 * t));
    var ripple: f32 = cell((z + wave) * 3.77 + 8.0 * t / TAU);
    var mask: f32 = bell((moon.x + wave) * (2.1 + 0.51 * z));
    var sea: vec3f = (0.047 + mask * 0.89) * neon(ripple, 0.048 + 0.017 * treble, 0.054 * sin(z + t));
    sea += pigment(-0.23) * (0.09 + 0.28 * pulse(12.0 * z + 7.0 * t)) * bell(h * 2.0);
    var imageY: f32 = h * 1.16 + wave - 0.46 + 0.06 * bass - 0.162 * cos(2.0 * t);
    var reflected: f32 = length(vec2f(moon.x + 3.1 * wave, imageY)) - radius;
    var stripe: f32 = cell(8.5 * imageY - 4.0 * t / TAU);
    sea += (0.26 + 1.18 * pulse(TAU * stripe)) * pigment(0.34 * imageY + 0.064) * (1.0 - smoothstep(-0.096, 0.12, reflected));
    var rippled: vec2f = vec2f(p.x * z, z * 2.51) + vec2f(0.24 * cos(t), 0.72 * sin(t));
    var surface: f32 = relief(rippled * vec2f(5.8, 9.1) + vec2f(wave * 4.93));
    var foam: f32 = bell(17.21 * (surface - 0.621)) * bell(3.83 * ripple);
    sea *= 0.37 + 1.13 * surface;
    sea += mix(coldSky, sunlit, mask) * (surface * 0.24 + foam * (0.71 + 1.31 * mask));
    sea += sunlit * (0.53 + 0.67 * mask) * bell(11.38 * h) * (0.261 + 1.08 * wisps);
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.002, 0.1) * 0.48;

    // Slabs drift over the rippled surface. A dark face separates each pair.
    var iceUV: vec2f = vec2f(2.81 * seaX + 0.211 * cos(t), 5.1 * z + 0.71 * sin(t));
    var iceID: vec2f = floor(iceUV);
    var ice: vec2f = fract(iceUV) - vec2f(0.5);
    var turn: f32 = grit(iceID);
    var slab: f32 = max(abs(ice.y) - 0.219, max(abs(ice.x) - 0.374, abs(ice.x + ice.y * (turn - 0.7)) - 0.289));
    var level: f32 = slab + 0.084 * surface - 0.036;
    var hairline: f32 = abs(ice.x + 0.211 * ice.y - 0.043 * sin(13.2 * ice.y + turn * 31.4)) - 0.007;
    var upper: f32 = smoothstep(-0.173, -0.116, ice.y);
    var floe: vec3f = coldSky * (0.087 + 0.39 * turn + 0.31 * surface) + sunlit * 0.41 * mask;
    floe = floe * (0.21 + 0.76 * upper) * (1.0 - 0.54 * bell(68.1 * hairline)) + sunlit * bell(47.0 * level) * (0.181 + 0.53 * mask);
    var visibility: f32 = smoothstep(0.133, 0.52, h) * smoothstep(0.33, 0.79, turn);
    col = mix(col, floe, visibility * (1.0 - smoothstep(-0.017, 0.034, level)));
    // Pressure ridges break the foreground floes into tilted, translucent facets.
    for (var bank: i32 = 0; bank < 2; bank++) {
        var layer: f32 = f32(bank);
        var travel: f32 = (0.341 + layer * 0.171) * sin(t + 0.37 * layer);
        var slant: f32 = p.x + travel + 0.31 * p.y * sign(p.x);
        var fracture: f32 = slant * (3.71 - 1.73 * layer);
        var face: f32 = cell(fracture);
        var id: f32 = floor(fracture + 0.5);
        var height: f32 = 0.37 + 0.37 * sin(4.81 * id + layer);
        var altitude: f32 = p.y + 0.931 + layer * 0.073 - height * smoothstep(0.46, 1.83, abs(p.x));
        var apex: f32 = altitude + 0.146 * face + 0.611 * abs(face + 0.067);
        var grain: f32 = relief(vec2f(12.13 * fracture + 9.41 * altitude, 23.15 * altitude));
        var cut: f32 = max(abs(face) - 0.45 + 0.48 * altitude, apex) + 0.029 * (grain - 0.47);
        var chill: f32 = grit(vec2f(7.31 * fracture, 28.7 * p.y));
        var lineUV: f32 = face + 0.067 + 0.11 * altitude;
        var shine: f32 = bell(41.21 * lineUV);
        var cleave: f32 = cell(6.41 * altitude - 1.273 * face + 0.217 * grain);
        var prism: f32 = smoothstep(-0.036, 0.061, lineUV) * bell(3.07 * face);
        var glacier: vec3f = coldSky * (0.116 + 0.27 * chill + 0.981 * prism) * (0.37 + height);
        glacier += sunlit * (0.19 + 0.47 * chill) * (shine + 1.41 * bell(97.2 * apex));
        glacier += pigment(0.589) * 0.77 * bell(44.16 * (cut + 0.036)) * (chill + 0.13);
        glacier += pigment(0.587) * (0.47 + prism) * (0.42 * bell(17.3 * cleave) + 0.76 * shine) * (chill + grain);
        glacier += vec3f(0.96, 0.91, 1.0) * bell(68.1 * (cut + 0.019)) * (0.11 + 0.66 * grain);
        col = mix(col, glacier, smoothstep(0.49, 0.84, abs(p.x)) * (1.0 - smoothstep(-0.011, 0.004, cut)));
    }

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
