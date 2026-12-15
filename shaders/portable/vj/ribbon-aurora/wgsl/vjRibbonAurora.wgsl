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
fn neon(d: f32, width: f32, tint: f32, footprint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * footprint);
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
    var pixelY: f32 = 2.0 / (resolution.y * zoom);
    var moon: vec2f = p - vec2f(0.25 * sin(t), 0.32 + 0.09 * cos(t));
    var r: f32 = length(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    if (p.y > -0.641) {
        var stars: vec2f = rot(p, 0.12 * sin(t)) * 13.0;
        var center: vec2f = floor(stars);
        var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
        seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
        var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
        var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
        col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));
    }
    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(5.1 * windPos.x + 0.37 * windPos.y, 4.4 * windPos.y + 0.33 * sin(4.3 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(0.37 * sin(t), 0.33 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.34);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.315), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.128), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // A thin lunar crescent is dimly visible through the upper veil.
    var lunar: vec2f = p - vec2f(-0.86 + 0.29 * sin(t), 0.64 + 0.087 * cos(t));
    if (p.y > -0.641) {
        var crescent: f32 = max(length(lunar) - 0.153, 0.161 - length(lunar - vec2f(0.066, 0.016)));
        col *= 0.42 + 0.39 * vapour;
        col += vec3f(1.23, 1.57, 1.66) * (1.0 - smoothstep(-0.006, 0.007, crescent));
        col += coldSky * 0.71 * bell(7.93 * length(lunar));
    }
    // Curtains slide at different rates. Capillary rays lean with the folds.
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var drift: f32 = 3.1 * p.x + 1.85 * k - (1.0 + k) * t;
        var arc: f32 = 0.141 * p.x * p.x + 0.134 * sin(3.3 * p.x + t);
        var x: f32 = p.x + 0.14 * p.y * sin(drift) + 0.072 * sin(2.0 * drift - t);
        var billow: f32 = sin(drift + x) + 0.38 * cos(7.64 * x + k - 3.0 * t);
        var front: f32 = p.y - 0.024 - arc - 0.068 * k - (0.174 + 0.094 * mid) * billow;
        var ribbonWidth: f32 = fwidth(front);
        if (front > -0.17) {
            var rays: f32 = 0.13 + 0.42 * pulse(31.0 * x - 7.0 * t) + (0.64 + 1.24 * treble) * ridge(cos(x * (73.0 + 4.0 * k) + 3.1 * sin(5.0 * x - t)));
            var ribbon: f32 = (0.22 + 0.83 * pulse(drift - 4.0 * t)) * (0.46 + 1.17 * relief(vec2f(x * 10.9 + 0.547 * cos(t), 3.7 * front + k * 7.29))) * exp(-abs(front) * (3.41 + 0.68 * k - 1.53 * bass));
            col += pigment(0.081 * k + 0.38 * front) * ribbon * rays * smoothstep(-0.063, 0.0, front);
            col += neon(front, 0.0071, 0.038 * k, ribbonWidth) * (0.49 - 0.08 * k) * ribbon * smoothstep(-0.17, -0.081, front);
        }
    }

    // A snow bank, a lone warm lodge, and its trail of wind-sheared smoke.
    var nearX: f32 = p.x + 0.69 * sin(t);
    var snowY: f32 = 1.0;
    if (p.y < -0.61) {
        var powder: f32 = relief(vec2f(nearX * 2.93, 4.71));
        snowY = p.y + 0.788 - 0.247 * (powder - 0.61);
    }
    // Cull ridges above their tallest trees and behind the opaque snow bank.
    // Evaluate the branch slope analytically so the pixel footprint is valid in a partial quad.
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        if (snowY > -0.009 && p.y < 0.483 - 0.108 * k) {
            var x: f32 = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
            var torus: vec2f = vec2f(cos(x), sin(x));
            var rockPos: vec2f = (2.21 + 0.32 * k) * torus + vec2f(13.73 * k, 7.31 * k);
            var slope: f32 = relief(rockPos) - 0.564;
            var chips: f32 = grit(rockPos * 11.67);
            var bluff: f32 = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
            var hill: f32 = (0.39 + 0.103 * bass) * slope + 0.236 * bluff + (chips - 0.5) * 0.034;
            var d: f32 = p.y + 0.319 + k * 0.175 - hill;
            if (d < max(0.327, 0.116 + 0.067 * k)) {
                var faceUV: vec2f = rockPos * 3.07 + vec2f(5.3, -11.4) * p.y;
                var rock: f32 = relief(faceUV);
                var facetsLit: f32 = grit(rockPos * 19.07 + vec2f(p.y * 27.4));
                var facet: f32 = smoothstep(0.248, 0.79, rock + (facetsLit - 0.55) * 0.47);
                var density: f32 = 1.0 / (1.0 + k * k * 0.81);
                var slopeFacing: f32 = max(0.0, (grit(rockPos + 0.161 * clamp(moon.x * 3.7, -1.0, 1.0) * vec2f(torus.y, -torus.x)) - grit(rockPos)) * 3.94);
                var litRock: f32 = (0.087 + slopeFacing) * (0.27 + 1.51 * facet) * (0.21 + 0.467 * lightReach);
                var crust: vec3f = coldSky * (0.055 * rock + 0.35 * density) + sunlit * (litRock * (0.16 + bell(13.3 * d)) + 0.139 * density);
                crust += mix(coldSky, sunlit, 0.44) * bell(11.3 * (d + 0.182)) * (0.51 + wisps) * density;
                // Sparse firs become tall split boughs as they pass into the foreground.
                var pineGrid: f32 = x * 25.0 / TAU;
                var pineID: f32 = floor(pineGrid + 0.5);
                var pine: f32 = fract(pineGrid + 0.5) - 0.5;
                var heightTree: f32 = (0.091 + k * 0.057) * (0.63 + 0.36 * cos(pineID * TAU * 11.0 / 25.0 + k));
                var frond: f32 = d / heightTree;
                var branch: f32 = 36.0 * frond + 2.3 * pine;
                var canopy: f32 = abs(pine) + 0.39 * frond + 0.063 * sin(branch) - 0.377;
                var conifer: f32 = max(min(canopy, abs(pine) - 0.029), frond - 1.0);
                var needles: vec3f = crust * (0.328 + 0.24 * cos(45.0 * frond)) + sunlit * 0.19 * bell(11.2 * canopy) * facet;
                var edgeSlope: f32 = abs(0.39 + 2.268 * cos(branch)) / heightTree;
                var edgeWidth: f32 = clamp(0.6 * pixelY * (edgeSlope + (1.81 + k * 0.337) * 25.0 / TAU), 0.03, 0.16);
                col = mix(col, needles, 1.0 - smoothstep(-edgeWidth, edgeWidth, conifer));
                col = mix(crust, col, smoothstep(-0.009, 0.006, d));
                var rimFade: f32 = 1.0 - smoothstep(0.207, 0.326, d);
                col += sunlit * rimFade * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
                col += coldSky * rimFade * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
            }
        }
    }

    var cabin: vec2f = vec2f(nearX - 0.413, p.y + 0.723);
    var chimney: f32 = max(abs(cabin.x - 0.117) - 0.021, cabin.y - 0.276);
    var smokeY: f32 = max(0.0, cabin.y - 0.25);
    var smokeX: f32 = cabin.x - 0.116 + 0.066 * (wisps - 0.5) - smokeY * (0.471 + 0.271 * sin(9.4 * cabin.y - 3.0 * t));
    var smoke: f32 = bell(smokeX / (0.019 + 0.206 * smokeY)) * bell(2.8 * smokeY) * smoothstep(0.0, 0.076, smokeY);
    col += vec3f(0.57, 0.69, 0.81) * smoke * (0.29 + 0.77 * wisps);
    var roof: f32 = cabin.y + 0.718 * abs(cabin.x) - 0.289;
    var lodge: f32 = max(abs(cabin.x) - 0.213, max(cabin.y - 0.133, -cabin.y - 0.17));
    var eaves: f32 = max(abs(roof) - 0.017, abs(cabin.x) - 0.262);
    var hut: f32 = min(max(chimney, -cabin.y), min(lodge, min(eaves, max(roof, -cabin.y + 0.051))));
    if (hut < 0.01) {
        var windows: f32 = max(abs(fract(11.31 * cabin.x + 0.5) - 0.5) - 0.288, 10.1 * abs(cabin.y - 0.072) - 0.287);
        var split: f32 = abs(fract(11.31 * cabin.x + 0.5) - 0.5);
        var frame: f32 = min(0.069 * split, abs(cabin.y - 0.072));
        var mullion: f32 = smoothstep(0.001, 0.006, frame) * (1.0 - smoothstep(0.161, 0.187, abs(cabin.x)));
        var boards: f32 = bell(6.1 * (fract(36.17 * cabin.y) - 0.5));
        var rafters: f32 = bell(7.17 * (fract(22.37 * cabin.x + 0.5) - 0.5));
        var shingle: f32 = relief(vec2f(21.61 * cabin.x, 31.17 * cabin.y));
        var cottage: vec3f = coldSky * (0.061 + 0.27 * boards) * (0.29 + shingle);
        cottage += pigment(0.757) * (0.13 + 0.41 * rafters) * bell(21.31 * (roof + 0.067));
        cottage += vec3f(0.49, 0.71, 1.0) * (0.31 + 0.57 * shingle) * bell(79.1 * (roof - 0.006));
        cottage += pigment(0.767) * mullion * (2.71 + 1.09 * pulse(7.0 * t + 13.17 * cabin.x)) * (1.0 - smoothstep(-0.061, 0.041, windows));
        var attic: f32 = length(vec2f(cabin.x, cabin.y - 0.191));
        cottage += pigment(0.761) * (1.07 * bell(83.1 * attic) + 0.71 * bell(161.1 * (attic - 0.029)));
        col = mix(col, cottage, 1.0 - smoothstep(-0.007, 0.009, hut));
    }
    if (snowY < 0.005) {
        var snowTex: f32 = relief(vec2f(12.4 * nearX, 41.1 * p.y));
        var snow: vec3f = coldSky * (0.11 + 0.49 * snowTex * snowTex + 0.32 * bell(61.43 * snowY));
        snow += pigment(0.763) * bell(8.9 * length(cabin)) * (0.71 + snowTex);
        col = mix(col, snow, 1.0 - smoothstep(-0.009, 0.004, snowY));
    }
    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
