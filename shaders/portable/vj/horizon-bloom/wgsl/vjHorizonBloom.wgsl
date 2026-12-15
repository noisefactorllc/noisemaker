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
    var moon: vec2f = p - vec2f(0.686 * sin(2.0 * t), 0.056 + 0.147 * cos(3.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.36 + 0.066 * bass;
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
    var stratus: vec2f = vec2f(1.26 * windPos.x + 0.23 * windPos.y, 11.3 * windPos.y + 0.16 * sin(6.3 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(0.23 * sin(t), 0.16 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.34);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.121), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.417), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    var spoke: f32 = cell(a * 21.0 / TAU + 0.42 * mid + 4.0 * t / TAU + 0.075 * sin(3.0 * t + 3.0 * a));
    var edge: f32 = abs(spoke) - 0.154 * treble;
    var fan: f32 = bell(edge * 11.0) * (0.27 + 0.96 * pulse(5.0 * a - 4.0 * t)) * (0.39 + 1.54 * pulse(2.0 * a + t));
    var haze: f32 = 0.149 * cos(5.3 * p.x - 11.0 * p.y + 2.0 * t) + 0.091 * sin(7.5 * p.x + 19.0 * p.y + 5.0 * t);
    col += pigment(0.248 - 0.168 * r + 0.061 * sin(4.0 * a)) * (fan * (0.61 + wisps) + 0.314 + haze) * bell(r * 1.21);
    col += vec3f(2.71 * bell(6.9 * r));
    col += neon(r - radius * 0.36, 0.005, 0.29);
    col += pigment(0.43) * bell(27.0 * moon.y) * bell(1.84 * moon.x);
    var flare: f32 = length(p + 0.75 * moon) - 0.18;
    col += pigment(0.87) * bell(49.0 * flare) * 0.207;
    col += sunlit * (0.47 + 1.37 * lightReach) * (0.18 + threadLight) * thinAir;
    col += vec3f(0.43 * bell(46.2 * moon.y) * bell(0.91 * moon.x));

    // Progressively faster ridges pass in front of one another.
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var x: f32 = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
        var torus: vec2f = vec2f(cos(x), sin(x));
        var rockPos: vec2f = (2.21 + 0.32 * k) * torus + vec2f(13.73 * k, 7.31 * k);
        var slope: f32 = relief(rockPos) - 0.564;
        var chips: f32 = grit(rockPos * 11.67);
        var bluff: f32 = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
        var hill: f32 = (0.39 + 0.103 * bass) * slope + 0.127 * bluff + (chips - 0.5) * 0.034;
        var d: f32 = p.y + 0.232 + k * 0.218 - hill;
        var faceUV: vec2f = rockPos * 3.07 + vec2f(5.3, -11.4) * p.y;
        var rock: f32 = relief(faceUV);
        var facetsLit: f32 = grit(rockPos * 19.07 + vec2f(p.y * 27.4));
        var facet: f32 = smoothstep(0.248, 0.79, rock + (facetsLit - 0.55) * 0.47);
        var density: f32 = 1.0 / (1.0 + k * k * 0.81);
        var slopeFacing: f32 = max(0.0, (grit(rockPos + 0.161 * clamp(moon.x * 3.7, -1.0, 1.0) * vec2f(torus.y, -torus.x)) - grit(rockPos)) * 3.94);
        var litRock: f32 = (0.087 + slopeFacing) * (0.27 + 1.51 * facet) * (0.21 + 0.467 * lightReach);
        var crust: vec3f = coldSky * (0.055 * rock + 0.35 * density) + sunlit * (litRock * (0.16 + bell(13.3 * d)) + 0.139 * density);
        crust += mix(coldSky, sunlit, 0.44) * bell(11.3 * (d + 0.182)) * (0.51 + wisps) * density;
        // Suspended railways, thin viaducts and amber windows across the lower valleys.
        var rail: f32 = p.y + 0.141 + 0.192 * k + 0.083 * cos(x);
        var pillar: f32 = abs(fract(x * 8.0 / TAU + 0.5) - 0.5);
        var spanRail: f32 = max(pillar - 0.034 - 0.072 * bell(26.0 * rail), rail);
        var bridge: f32 = min(spanRail, abs(rail) - 0.012);
        var train: f32 = ridge(cos(12.0 * x - 7.0 * t + k)) * bell(100.0 * (rail - 0.019));
        col = mix(col, crust * 0.69, 1.0 - smoothstep(-0.006, 0.003, bridge));
        col += sunlit * (2.1 * train + 0.51 * bell(162.0 * rail)) * pulse(x + 4.17 * k);
        col = mix(crust, col, smoothstep(-0.009, 0.006, d));
        col += sunlit * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
        col += coldSky * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
    }
    // The express curves across a stone viaduct on the near slope.
    var dust: f32 = relief(vec2f(5.79 * p.x + 0.61 * cos(t), 14.27 * p.y + 0.21 * sin(t)));
    var bridgeX: f32 = p.x + 0.43 * cos(t);
    var deckY: f32 = p.y + 0.664 + 0.136 * sin(2.21 * bridgeX);
    var bay: f32 = cell(1.92 * bridgeX);
    var masonry: f32 = length(vec2f(bay, 2.91 * max(deckY + 0.249, 0.0))) - 0.423;
    var wall: f32 = min(max(-masonry, deckY + 0.057), abs(deckY) - 0.061);
    var bricks: f32 = min(abs(cell(18.11 * deckY)), abs(cell(14.91 * bridgeX + 0.47 * floor(18.11 * deckY))));
    var pier: vec3f = coldSky * (0.034 + 0.107 * dust) * (0.67 + 0.37 * smoothstep(0.007, 0.084, bricks));
    pier += sunlit * (0.17 + 0.48 * dust) * bell(119.19 * wall);
    var stone: f32 = relief(vec2f(31.7 * bridgeX, 26.19 * p.y));
    var rib: f32 = max(abs(masonry - 0.036) - 0.024, deckY + 0.089);
    var bridgeEdge: f32 = max(abs(deckY + 0.033) - 0.009, abs(bay) - 0.437);
    pier += coldSky * stone * (0.19 + 0.731 * bell(57.17 * rib)) * (0.33 + 0.49 * smoothstep(0.013, 0.129, bricks));
    pier += sunlit * (0.28 + 0.33 * stone) * (bell(141.9 * bridgeEdge) + 0.43 * bell(163.2 * (deckY - 0.051)));
    col = mix(col, pier, 1.0 - smoothstep(-0.009, 0.006, wall));
    var express: f32 = 4.51 * cell(bridgeX / 4.51 - 2.0 * t / TAU);
    var trainY: f32 = deckY - 0.111;
    var coach: f32 = max(abs(trainY) - 0.057, abs(express) + 0.71 * abs(trainY) - 0.919);
    var joint: f32 = abs(cell(3.19 * express));
    var panes: f32 = max(0.026 - joint, abs(trainY - 0.011) - 0.021);
    var trainColor: vec3f = pigment(0.231) * (0.147 + 0.38 * dust) * smoothstep(0.0, 0.07, joint);
    trainColor += sunlit * (1.41 + treble) * (1.0 - smoothstep(-0.009, 0.003, panes)) * smoothstep(0.04, 0.21, abs(cell(17.74 * express)));
    col = mix(col, trainColor, 1.0 - smoothstep(-0.007, 0.004, coach));
    col += vec3f(2.61, 1.79, 0.97) * bell(31.8 * length(vec2f(express - 0.892, trainY)));
    col += sunlit * (0.21 + 0.71 * dust) * bell(17.7 * (trainY - 0.039)) * bell(4.21 * (express + 0.917));

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
