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
    var moon: vec2f = p - vec2f(0.19 * sin(t), 0.387 + 0.059 * cos(3.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.31 + 0.066 * bass;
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
    var stratus: vec2f = vec2f(3.2 * windPos.x - 0.86 * windPos.y, 3.1 * windPos.y + 0.23 * sin(6.1 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(-0.86 * sin(t), 0.23 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.51);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.913), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.359), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // The moons eclipse one another at conjunction. Smaller orbits pass behind.
    for (var k: i32 = 0; k < 3; k++) {
        var s: f32 = f32(k);
        var turn: f32 = 2.0 * t + 0.61 + 3.14159 * s;
        var mainBody: f32 = smoothstep(1.0, 2.0, s);
        var depth: f32 = 0.87 + 0.192 * cos(turn);
        var orbit: vec2f = vec2f((1.096 + 0.244 * mid) * sin(turn), 0.241 * cos(turn) + 0.124 * sin(turn));
        var q: vec2f = moon - orbit * (1.0 - mainBody);
        var size: f32 = radius * mix(0.613 * depth, 1.118 + 0.11 * sin(3.0 * t), mainBody);
        var d: f32 = length(q) - size;
        var rim: f32 = angleOf(q) + 3.0 * t + s;
        var tint: f32 = 0.183 * s - 0.194;
        col *= smoothstep(-0.012, 0.003, d);
        // Pitted basalt catches a different crescent of light on each body.
        var limb: f32 = sqrt(max(0.0, 1.0 - dot(q, q) / (size * size)));
        var basin: vec2f = rot(q / size, t + s) * 3.16 + vec2f(limb * 2.43, s * 7.13);
        var craters: f32 = relief(basin);
        var craterWall: f32 = bell(21.3 * (craters - 0.621));
        var impact: f32 = grit(basin * 5.21);
        var waxing: f32 = smoothstep(0.14, 1.0, cos(rim) * length(q) / size - 0.429 * limb);
        var planet: vec3f = pigment(tint + 0.121 * craters) * (craters + 0.39 * impact) * (0.088 + 1.1 * waxing);
        planet += sunlit * (0.076 + 0.58 * waxing) * craterWall;
        planet += coldSky * 0.27 * impact * bell(13.17 * d);
        col += planet * (1.0 - smoothstep(-0.014, 0.0, d));
        col += pigment(tint) * (0.53 + 0.98 * ridge(cos(rim))) * bell(33.0 * (d + 0.032));
        col += enamel(d, 0.014, tint, q.x * 7.0 + 4.0 * t);
        col += pigment(tint) * 0.52 * bell(11.0 * d);
        col += vec3f(1.28 * ridge(cos(2.0 * rim)) * bell(76.0 * d));
    }
    var h: f32 = -p.y - 0.172 + 0.07 * bass;
    // Tilted glass fins cast shadows on one another at the rim of the road.
    for (var band: i32 = 0; band < 3; band++) {
        var rank: f32 = f32(band);
        var span: f32 = abs(p.x - 0.084 * sin(t));
        var lean: f32 = 0.27 * sin(1.94 * span + t + rank * 1.91);
        var finGrid: f32 = (span + (0.079 + 0.069 * rank) * cos(t + 0.17 * rank) - lean * p.y) * (10.1 - 3.16 * rank);
        var seedFin: f32 = grit(vec2f(floor(finGrid + 0.5), rank * 8.31));
        var facet: f32 = cell(finGrid);
        var crown: f32 = (0.23 + seedFin * 0.77) * smoothstep(0.09, 1.93, span);
        var edge: f32 = max(abs(facet) - 0.42 + 0.16 * p.y, -h - crown + rank * 0.13 + (0.179 + rank * 0.093) * abs(facet + 0.136));
        var chip: f32 = relief(vec2f(4.7 * finGrid, 12.13 * p.y));
        var face: f32 = 0.161 + 0.423 * step(facet, -0.136) + 0.26 * chip;
        var fog: f32 = 1.0 / (1.0 + rank * rank);
        var glass: vec3f = coldSky * face * (0.23 + 0.74 * fog);
        glass += sunlit * (0.33 * fog + 0.817 * bell(67.0 * (facet + 0.136))) * (0.33 + chip);
        glass += pigment(0.117 + 0.29 * seedFin) * (0.33 + 0.76 * chip) * bell(146.0 * edge);
        var fracture: f32 = bell(17.4 * cell(facet * 1.14 + 1.37 * p.y + chip * 0.247));
        var internalLight: f32 = sin(2.27 * finGrid + 21.71 * p.y - 3.0 * t);
        glass *= 0.59 + 0.64 * smoothstep(-0.67, 0.44, internalLight);
        glass += sunlit * 0.67 * fracture * (0.19 + chip);
        col = mix(col, glass, 1.0 - smoothstep(-0.013, 0.003, edge));
    }
    var z: f32 = 1.0 / (0.086 + max(0.0, h));
    var x: f32 = p.x * z + 0.66 * cos(1.32 * z + 4.0 * t);
    var grid: f32 = min(abs(cell(x * 0.88)), abs(cell(1.18 * z + 8.0 * t / TAU)));
    var floorLight: vec3f = neon(grid, 0.017 + 0.014 * treble, 0.12 + 0.02 * z);
    floorLight += neon(abs(x) - 1.64, 0.029, 0.25);
    floorLight += pigment(-0.164) * ridge(cos(2.44 * z + 7.0 * t)) * bell(2.71 * x);
    var distant: f32 = 1.0 - smoothstep(0.21, 0.64, fwidth(z));
    floorLight *= (0.13 + 0.87 * distant) * smoothstep(0.0, 0.127, h);
    var floorPos: vec2f = vec2f(x * 3.41 + 0.38 * sin(t), z * 8.17 + 1.36 * cos(t));
    var wet: f32 = relief(floorPos);
    var glassEdge: f32 = bell(17.81 * (grid - 0.076));
    var mirrored: vec3f = mix(coldSky, sunlit, (0.5 + 0.5 * cos(3.17 * x - 2.0 * t)));
    floorLight += mirrored * (0.131 + 0.61 * glassEdge) * (0.18 + 1.17 * wet) * distant;
    floorLight += (coldSky + 0.58 * sunlit) * bell(6.1 * h) * (0.22 + 0.39 * wisps);
    // The grid sits beneath broken obsidian sheets with bevelled seams.
    var plates: vec2f = vec2f(1.77 * x + 0.71 * z, 2.31 * z + 12.0 * t / TAU);
    var slate: vec2f = fract(plates) - vec2f(0.5);
    var stoneID: f32 = sin(11.2 * floor(plates.x) + TAU * 5.0 * floor(plates.y) / 12.0);
    var plane: f32 = abs(slate.x + stoneID * 0.71 * slate.y) - 0.124;
    var seam: f32 = max(abs(slate.x), abs(slate.y)) - 0.477;
    var shard: f32 = min(abs(plane), abs(seam));
    var surface: f32 = 0.19 + 0.34 * step(slate.x, stoneID * slate.y) + wet * 0.21;
    var border: f32 = smoothstep(0.49, 1.69, abs(x)) * distant;
    var plateLight: vec3f = mirrored * (surface * 0.47 + 0.51 * bell(33.7 * shard));
    plateLight += sunlit * 0.91 * ridge(cos(11.17 * z + 9.0 * t + stoneID)) * bell(12.1 * seam);
    floorLight = mix(floorLight, plateLight, border * smoothstep(-0.61, 0.41, stoneID) * 0.86);
    col = mix(col, floorLight, smoothstep(-0.003, 0.012, h));
    col += pigment(0.23) * 0.38 * bell(h * 14.0);

    // Suspended fragments orbit between the three bodies and their reflections.
    var band: vec2f = rot(moon, 0.21 * cos(t));
    var arc: f32 = length(band * vec2f(0.83, 2.23));
    var track: f32 = angleOf(band * vec2f(0.83, 2.23));
    // Both the angular seam and the distance traveled span whole runs of the facet pattern.
    var cycle: f32 = track * 32.0 / TAU - 16.0 * t / TAU;
    var scale: f32 = cos(TAU * fract(0.375 * floor(cycle + 0.5)));
    var gem: vec2f = rot(vec2f(cell(cycle) * 0.207, arc - 0.91 - 0.141 * scale), 4.0 * t + 2.67 * scale);
    var edge: f32 = abs(gem.x) + 0.381 * abs(gem.y) - 0.031 - 0.016 * scale;
    var inFront: f32 = 1.0 - smoothstep(-0.11, 0.037, band.y);
    var chipLight: vec3f = coldSky * (0.13 + 0.49 * step(0.0, gem.x)) + sunlit * (0.47 + 0.49 * scale);
    col = mix(col, chipLight, inFront * (1.0 - smoothstep(-0.013, 0.0, edge)));
    col += sunlit * inFront * bell(231.0 * edge) * (0.23 + 0.69 * scale * scale);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
