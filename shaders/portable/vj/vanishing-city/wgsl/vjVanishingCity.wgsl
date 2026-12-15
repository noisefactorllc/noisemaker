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
    var moon: vec2f = p - vec2f(0.25 * sin(t), 0.32 + 0.09 * cos(t));
    var r: f32 = length(moon);
    var a: f32 = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var stars: vec2f = rot(p, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(1.3 * windPos.x - 0.57 * windPos.y, 6.4 * windPos.y + 0.43 * sin(2.8 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(-0.57 * sin(t), 0.43 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.51);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.788), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.278), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // Two planes of architecture close around a moving causeway.
    var street: f32 = 0.172 * cos(2.0 * t);
    var h: f32 = -p.y - 0.16 + 0.061 * bass;
    var z: f32 = 1.0 / (0.078 + max(0.0, h));
    var side: f32 = p.x - street;
    col += pigment(0.209) * (0.49 + 0.3 * sin(5.0 * p.x + 2.0 * t)) * bell(4.31 * h);
    // The far canyon holds the stacks of a second city silhouetted against a copper moon.
    var sunDisc: f32 = length(moon - vec2f(0.219, 0.051)) - 0.246;
    var refraction: f32 = relief(moon * vec2f(5.67, 36.2) + vec2f(0.49 * sin(2.0 * t), 0.19 * cos(t)));
    col += sunlit * (0.846 + 0.97 * refraction) * (1.0 - smoothstep(-0.037, 0.004, sunDisc));
    col += sunlit * (0.31 + 0.58 * threadLight) * bell(4.11 * sunDisc);
    for (var row: i32 = 0; row < 2; row++) {
        var rank: f32 = f32(row);
        var block: f32 = (side + 0.03 * cos(t + rank)) * (29.3 - 8.67 * rank);
        var offset: f32 = floor(block + 0.5);
        var seedBlock: f32 = grit(vec2f(offset, rank * 7.11));
        var height: f32 = 0.23 + 0.36 * seedBlock + 0.17 * rank;
        var tower: f32 = max(abs(cell(block)) - 0.463, -h - height * smoothstep(0.017, 1.07, abs(side)));
        var strip: f32 = smoothstep(0.19, 0.47, abs(cell(p.y * 58.63)));
        var grain: f32 = grit(vec2f(offset, floor(p.y * 56.01)));
        var skyline: vec3f = coldSky * (0.26 + 0.31 * grain) + sunlit * (0.31 + 0.75 * strip * grain) * (0.31 + 0.71 * wisps);
        col = mix(col, skyline, 1.0 - smoothstep(-0.023, 0.009, tower));
    }
    for (var i: i32 = 0; i < 2; i++) {
        var layer: f32 = f32(i);
        var block: f32 = side * (11.0 - 5.8 * layer) + 0.62 * sin(2.0 * t + layer);
        var id: f32 = floor(block);
        var wave: f32 = id * 5.5 + (3.0 + layer) * t;
        var height: f32 = 0.19 + 0.31 * pulse(wave) + layer * (0.162 + 0.221 * cos(2.71 * id + t)) + 0.16 * mid;
        height *= smoothstep(0.13, 1.29, abs((id + 0.5) / (11.0 - 5.8 * layer)));
        var facade: f32 = abs(fract(block) - 0.5) - 0.372 - 0.075 * sin(id * 8.16);
        var building: f32 = max(max(facade, p.y - height), 0.145 + 0.214 * layer - abs(side));
        var pane: f32 = floor(p.y * 23.0) + floor(block * 4.0) * 7.77;
        var lit: f32 = smoothstep(0.24 - treble, 0.86, cos(pane * 2.26 + 3.0 * t));
        var win: f32 = min(abs(cell(block * 4.0)), abs(cell(p.y * 23.0)));
        var tint: f32 = 0.134 * sin(id * 5.1) + 0.218 * layer;
        col *= smoothstep(-0.012, 0.0, building);
        var margin: f32 = fract(block) - 0.5;
        var vane: f32 = max(abs(margin - 0.164) - 0.011, abs(p.y - height) - 0.134);
        var crown: f32 = max(abs(margin + 0.007) - 0.231, p.y - height - 0.057);
        var antenna: f32 = min(crown, vane);
        var radio: f32 = bell(33.8 * (margin - 0.164)) * bell(138.6 * (p.y - height - 0.129));
        var facadeUV: vec2f = vec2f(block * 4.3, 34.1 * p.y);
        var streak: f32 = relief(facadeUV);
        var edge: f32 = bell(5.3 * (margin + 0.29 * sign(side)));
        var skin: vec3f = mix(coldSky, sunlit, edge) * (0.058 + 0.24 * streak);
        skin += sunlit * (0.083 + 0.51 * edge) * bell(77.0 * (p.y - height - 0.02));
        var occupied: f32 = (1.0 - smoothstep(-0.003, 0.001, antenna)) * smoothstep(0.21 + 0.25 * layer, 0.39 + 0.25 * layer, abs(side));
        col = mix(col, skin, max(occupied, 1.0 - smoothstep(-0.011, 0.004, building)));
        col += sunlit * 3.61 * radio * pulse(wave) * occupied;
        col += neon(building, 0.007, tint) * (0.33 + 0.3 * layer);
        col += pigment(tint - 0.112) * (0.082 + smoothstep(0.08, 0.26, win) * (0.13 + 1.63 * lit)) * (1.0 - smoothstep(-0.01, 0.0, building));
    }
    // Commuter barges cross the skyline above the elevated highway.
    for (var ship: i32 = 0; ship < 3; ship++) {
        var rowShip: f32 = f32(ship);
        var way: f32 = side - 1.97 * sin(t + rowShip * 1.97);
        var elevation: f32 = p.y - 0.34 - 0.217 * rowShip - 0.054 * sin(3.0 * t + way + rowShip);
        var barge: f32 = max(abs(way) - 0.181, abs(elevation) + 0.083 * abs(way) - 0.034);
        var blade: f32 = max(abs(way + 0.039) - 0.066, abs(elevation - 0.041) - 0.018);
        var porthole: f32 = bell(9.1 * cell(21.0 * way)) * bell(176.4 * elevation);
        var hull: vec3f = coldSky * 0.136 + sunlit * 1.72 * porthole;
        col = mix(col, hull, 1.0 - smoothstep(-0.004, 0.004, min(barge, blade)));
        var wake: f32 = elevation + 0.017;
        var engine: f32 = way + 0.169 * cos(t + rowShip * 1.97);
        col += coldSky * (0.39 + 1.41 * pulse(6.0 * t + rowShip)) * bell(78.31 * wake) * bell(12.6 * engine);
    }
    var transit: f32 = p.y - 0.117 - 0.064 * cos(side * 3.17 + t);
    var abutment: f32 = max(abs(cell(2.47 * side)) - 0.048, transit);
    var duct: f32 = min(abs(transit) - 0.027, abutment);
    var station: f32 = smoothstep(0.089, 0.317, abs(side));
    col = mix(col, 0.079 * coldSky, station * (1.0 - smoothstep(-0.009, 0.0, duct)));
    var car: f32 = smoothstep(0.15, 0.37, abs(cell(side * 14.1 - 16.0 * t / TAU)));
    col += sunlit * station * bell(111.0 * (transit - 0.014)) * (0.17 + 1.26 * car);
    col += coldSky * bell(7.43 * h) * (0.13 + 0.39 * wisps);
    var x: f32 = side * z;
    var lane: f32 = cell(abs(x) * 3.3);
    var reflectX: f32 = side + 0.011 * sin(56.0 * z + 8.0 * t);
    var road: vec3f = pigment(0.154 * sin(floor(reflectX * 7.0))) * bell(4.61 * h) * (0.26 + 0.68 * pulse(57.0 * reflectX));
    road += neon(abs(x) - 1.28, 0.019, 0.269);
    road += neon(abs(x) - 0.86, 0.009, 0.018);
    var rush: f32 = ridge(cos(4.2 * z + 15.0 * t + 2.9 * floor(abs(x) * 3.3 + 0.5)));
    road += neon(lane, 0.042, -0.195) * rush * smoothstep(0.41, 1.3, abs(x));
    var asphalt: f32 = relief(vec2f(x * 6.3, z * 18.2 + 1.09 * sin(t)));
    var puddle: f32 = smoothstep(0.27, 0.72, asphalt);
    var reflection: f32 = pulse(49.3 * reflectX + 0.81 * asphalt);
    road *= 0.44 + 0.91 * asphalt;
    road += mix(sunlit, coldSky, reflection) * puddle * (0.177 + 0.43 * reflection) * bell(1.19 * h);
    var dash: f32 = smoothstep(0.19, 0.36, abs(cell(2.37 * z + 9.0 * t / TAU)));
    road += vec3f(0.69, 0.58, 0.41) * bell(44.4 * (abs(x) - 0.53)) * dash;
    col = mix(col, road, smoothstep(-0.003, 0.014, h));
    col += pigment(0.222) * 0.67 * bell(h * 27.0);

    // Close bridge trusses and the lights racing down the rail.
    var depth: f32 = max(0.051, abs(side));
    var railY: f32 = (p.y + 0.161 - 0.061 * bass) / depth;
    var girder: f32 = 1.33 / depth + 5.0 * t / TAU;
    var joist: f32 = abs(cell(girder));
    var girderD: f32 = max(joist - 0.057, abs(railY + 0.06) - 0.204);
    var railD: f32 = min(abs(railY + 0.236) - 0.039, abs(railY - 0.111) - 0.019);
    var brace: f32 = max(abs(joist + 1.31 * railY - 0.17) - 0.026, abs(railY + 0.061) - 0.174);
    var scaffold: f32 = min(railD, min(girderD, brace));
    var railFade: f32 = smoothstep(0.18, 0.64, depth);
    var iron: vec3f = coldSky * (0.046 + 0.21 * bell(83.1 * scaffold)) + sunlit * bell(117.1 * (railY - 0.124)) * (0.31 + wisps);
    col = mix(col, iron, railFade * (1.0 - smoothstep(-0.006, 0.004, scaffold)));
    var runner: f32 = bell(83.1 * (railY + 0.231)) * ridge(cos(11.63 / depth + 17.0 * t));
    col += railFade * (2.71 * sunlit * runner + coldSky * bell(139.4 * (railY + 0.191)));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
