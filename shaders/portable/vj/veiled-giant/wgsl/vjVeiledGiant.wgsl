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
    var moon: vec2f = p - vec2f(-0.228 + 0.354 * sin(t), 0.17 + 0.119 * cos(2.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.613 + 0.066 * bass;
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
    var stratus: vec2f = vec2f(1.43 * windPos.x + 0.32 * windPos.y, 9.2 * windPos.y + 0.52 * sin(2.5 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(0.32 * sin(t), 0.52 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.34);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.539), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.026), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    var q: vec2f = rot(moon, 0.219 + 0.19 * mid + 0.115 * sin(2.0 * t));
    var disc: f32 = 1.0 - smoothstep(-0.005, 0.0, r - radius);
    col *= 1.0 - disc;
    var limb: f32 = sqrt(max(0.0, 1.0 - r * r / (radius * radius)));
    var longitude: f32 = angleOf(vec2f(limb + 0.003, q.x / radius));
    var cloud: f32 = 3.0 * longitude + 5.0 * t + 6.9 * q.y;
    var latitude: f32 = q.y + 0.031 * sin(cloud) + 0.058 * limb + 0.009 * sin(4.0 * cloud + 31.0 * q.y);
    var band: f32 = 17.0 * latitude + 1.21 * sin(7.4 * latitude + 0.38 * sin(cloud));
    var lit: f32 = smoothstep(-0.06, 0.631, q.x + 0.346 * limb);
    // Curl the cloud belts into the eye of a long-lived anticyclone.
    var vortex: vec2f = vec2f(sin(longitude + t) * 0.72, 2.11 * (latitude - 0.148));
    var vortexR: f32 = length(vortex);
    var cloudUV: vec2f = rot(vortex, 3.27 * bell(4.13 * vortexR));
    var stormField: f32 = relief(cloudUV * vec2f(6.2, 17.1));
    var vortices: f32 = relief(vec2f(14.71 * cloudUV.x + stormField, 42.13 * cloudUV.y + 1.74 * stormField));
    band += 0.74 * stormField + 0.58 * vortices;
    col += pigment(0.024 + 0.088 * cos(band)) * disc * (0.136 + 0.87 * lit) * (0.28 + 0.89 * pulse(band) + 0.19 * pulse(6.0 * band));
    col += pigment(0.471) * (0.091 + 0.67 * bell(16.2 * (r - radius))) * (1.0 - disc);
    col += neon(r - radius, 0.0062, 0.132) * (0.39 + lit);
    col += sunlit * disc * lit * ((0.26 + stormField) * vortices + 0.82 * bell((vortexR - 0.171) * 24.0));
    col += coldSky * disc * (0.18 + 0.41 * lit) * bell(15.47 * (vortices - 0.694));
    var ellipse: vec2f = q * vec2f(1.0, 4.1 - mid + 0.91 * sin(2.0 * t));
    var orbit: f32 = length(ellipse) - 1.228;
    var path: f32 = angleOf(ellipse);
    var debris: f32 = 0.14 + 0.67 * pulse(71.0 * path - 19.0 * t + 4.0 * mid) + 0.42 * pulse(37.0 * path - 11.0 * t);
    var cover: f32 = 1.0 - disc * smoothstep(-0.04, 0.04, q.y);
    var umbra: f32 = bell(21.0 * (q.y + 0.116 + 0.18 * limb));
    col *= 1.0 - 0.71 * disc * umbra;
    var glacier: f32 = grit(rot(ellipse, 2.0 * t) * 26.9);
    var ice: f32 = bell(7.81 * orbit) * (0.35 + 0.58 * cos(70.0 * orbit)) * (0.42 + glacier);
    col += sunlit * cover * max(0.0, ice) * (0.57 + 0.67 * debris);
    col += debris * cover * enamel(orbit, 0.137, 0.114, 3.0 * path - 5.0 * t);
    col += cover * neon(orbit - 0.21, 0.007, 0.436) * (0.23 + 0.77 * pulse(6.0 * path + 5.0 * t));
    // Tumbled ice and silicate fragments share the ring plane.
    // The half orbit and the full ring both repeat the same facet sequence.
    var shardTick: f32 = path * 48.0 / TAU - 24.0 * t / TAU;
    var shardID: f32 = floor(shardTick + 0.5);
    var facetSeed: f32 = sin(TAU * fract(0.375 * shardID));
    var axial: f32 = fract(shardTick + 0.5) - 0.5;
    var fragmentUV: vec2f = rot(vec2f(axial * 0.197, orbit - 0.29 - 0.116 * facetSeed), 2.0 * t + 1.97 * facetSeed);
    var rockD: f32 = max(abs(fragmentUV.x), 0.31 * abs(fragmentUV.y) + 0.37 * abs(fragmentUV.x)) - 0.021 - 0.011 * facetSeed;
    var dustLight: vec3f = sunlit * (0.078 + 0.331 * step(fragmentUV.x, 0.0)) + coldSky * bell(174.2 * rockD);
    col = mix(col, dustLight, cover * (1.0 - smoothstep(-0.007, 0.007, rockD)));
    var satellite: vec2f = ellipse - 1.41 * vec2f(cos(3.0 * t), sin(3.0 * t));
    var rock: f32 = length(satellite * vec2f(1.0, 1.0 / (4.1 - mid + 0.91 * sin(2.0 * t)))) - 0.079;
    col *= 1.0 - cover * (1.0 - smoothstep(-0.012, 0.0, rock));
    col += neon(rock, 0.009, 0.448) * cover;

    // Progressively faster ridges pass in front of one another.
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var x: f32 = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
        var torus: vec2f = vec2f(cos(x), sin(x));
        var rockPos: vec2f = (2.21 + 0.32 * k) * torus + vec2f(13.73 * k, 7.31 * k);
        var slope: f32 = relief(rockPos) - 0.564;
        var chips: f32 = grit(rockPos * 11.67);
        var bluff: f32 = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
        var hill: f32 = (0.56 + 0.103 * bass) * slope + 0.153 * bluff + (chips - 0.5) * 0.034;
        var d: f32 = p.y + 0.426 + k * 0.157 - 0.84 * hill - 0.118 * bluff;
        var faceUV: vec2f = rockPos * 3.07 + vec2f(5.3, -11.4) * p.y;
        var rock: f32 = relief(faceUV);
        var facetsLit: f32 = grit(rockPos * 19.07 + vec2f(p.y * 27.4));
        var facet: f32 = smoothstep(0.248, 0.79, rock + (facetsLit - 0.55) * 0.47);
        var density: f32 = 1.0 / (1.0 + k * k * 0.81);
        var slopeFacing: f32 = max(0.0, (grit(rockPos + 0.161 * clamp(moon.x * 3.7, -1.0, 1.0) * vec2f(torus.y, -torus.x)) - grit(rockPos)) * 3.94);
        var litRock: f32 = (0.087 + slopeFacing) * (0.27 + 1.51 * facet) * (0.21 + 0.467 * lightReach);
        var crust: vec3f = coldSky * (0.055 * rock + 0.35 * density) + sunlit * (litRock * (0.16 + bell(13.3 * d)) + 0.139 * density);
        crust += mix(coldSky, sunlit, 0.44) * bell(11.3 * (d + 0.182)) * (0.51 + wisps) * density;
        // Broken basalt fins interrupt the advancing ridge.
        var basaltGrid: f32 = x * 11.0 / TAU + p.y * 0.42;
        var basaltID: f32 = floor(basaltGrid + 0.5);
        var shard: f32 = fract(basaltGrid + 0.5) - 0.5;
        var column: f32 = 0.023 + (k * 0.034 + 0.081) * pulse(basaltID * TAU * 4.0 / 11.0 + k);
        var basalt: f32 = max(abs(shard) - 0.27 + 0.66 * d, d - column + abs(shard + 0.07) * 0.53);
        var veins: f32 = bell(93.0 * (shard + 0.076 + 0.04 * rock));
        var facets: vec3f = crust * (0.37 + 0.62 * step(shard, -0.07)) + sunlit * (0.91 * veins + 0.489 * bell(113.0 * basalt)) * facet;
        col = mix(col, facets, 1.0 - smoothstep(-0.007, 0.003, basalt));
        col = mix(crust, col, smoothstep(-0.009, 0.006, d));
        col += sunlit * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
        col += coldSky * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
    }

    // Sulphur pools separate the terraces. Reflections break against the cooling crust.
    var coast: f32 = p.y + 0.651 - 0.033 * sin(3.17 * p.x + t) - 0.073 * wisps;
    var poolDepth: f32 = 1.0 / (0.29 + max(-coast, 0.0));
    var sulphur: vec2f = vec2f(3.57 * p.x * poolDepth + 0.81 * cos(t), 5.73 * poolDepth + 0.49 * sin(t));
    var lava: f32 = relief(sulphur);
    var cooling: f32 = relief(sulphur * vec2f(2.71, 1.73) + vec2f(lava * 2.7));
    var split: f32 = bell(21.11 * (0.71 * lava + 0.29 * cooling - 0.51));
    var reflected: f32 = bell(3.06 * (moon.x + 0.41 * lava - 0.19));
    var mirage: vec3f = coldSky * (0.063 + 0.26 * cooling) + sunlit * (0.047 + 1.16 * reflected) * (0.24 + 0.78 * lava);
    mirage += pigment(0.961) * split * (0.41 + 1.07 * reflected);
    var slag: f32 = smoothstep(0.19, 0.43, -coast) * smoothstep(0.36, 0.58, lava);
    mirage = mix(mirage, coldSky * (0.021 + 0.074 * cooling) + sunlit * split, slag);
    col = mix(col, mirage, 1.0 - smoothstep(-0.021, 0.01, coast));
    col += sunlit * bell(39.1 * coast) * (0.156 + 0.56 * lava);

    // The cool side of each broken plate falls into silhouette above the lava.
    var travel: f32 = 0.31 * sin(t) + 0.046 * sin(2.0 * t);
    var plateUV: vec2f = vec2f((p.x + travel) * 3.17 + 2.71 * p.y, 5.73 * p.y);
    var stoneGrain: f32 = relief(4.1 * plateUV);
    var vent: f32 = fract(plateUV.x + 0.14 * stoneGrain + 0.5) - 0.5;
    var capY: f32 = p.y + 1.083 - 0.207 * smoothstep(0.41, 1.79, abs(p.x)) + 0.11 * vent + 0.191 * (stoneGrain - 0.51);
    var ledge: f32 = max(capY, 0.083 * (abs(vent) - 0.487));
    var basalt: vec3f = coldSky * (0.013 + 0.076 * stoneGrain) * (0.48 + 0.49 * step(0.0, vent));
    basalt += pigment(0.969) * (0.19 + 0.861 * cooling) * bell(112.17 * capY);
    col = mix(col, basalt, 1.0 - smoothstep(-0.006, 0.003, ledge));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
