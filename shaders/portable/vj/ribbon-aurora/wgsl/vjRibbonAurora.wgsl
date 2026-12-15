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

    // Curtains slide at different rates. Capillary rays lean with the folds.
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var drift: f32 = 3.1 * p.x + 1.85 * k - (1.0 + k) * t;
        var arc: f32 = 0.141 * p.x * p.x + 0.134 * sin(3.3 * p.x + t);
        var x: f32 = p.x + 0.14 * p.y * sin(drift) + 0.072 * sin(2.0 * drift - t);
        var billow: f32 = sin(drift + x) + 0.38 * cos(7.64 * x + k - 3.0 * t);
        var front: f32 = p.y - 0.024 - arc - 0.068 * k - (0.174 + 0.094 * mid) * billow;
        var rays: f32 = 0.13 + 0.42 * pulse(31.0 * x - 7.0 * t) + (0.64 + 1.24 * treble) * ridge(cos(x * (73.0 + 4.0 * k) + 3.1 * sin(5.0 * x - t)));
        var ribbon: f32 = (0.22 + 0.83 * pulse(drift - 4.0 * t)) * (0.46 + 1.17 * relief(vec2f(x * 10.9 + 0.547 * cos(t), 3.7 * front + k * 7.29))) * exp(-abs(front) * (3.41 + 0.68 * k - 1.53 * bass));
        col += pigment(0.081 * k + 0.38 * front) * ribbon * rays * smoothstep(-0.063, 0.0, front);
        col += neon(front, 0.0071, 0.038 * k) * (0.49 - 0.08 * k) * ribbon;
    }

    // Progressively faster ridges pass in front of one another.
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        var x: f32 = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
        var torus: vec2f = vec2f(cos(x), sin(x));
        var rockPos: vec2f = (2.21 + 0.32 * k) * torus + vec2f(13.73 * k, 7.31 * k);
        var slope: f32 = relief(rockPos) - 0.564;
        var chips: f32 = grit(rockPos * 11.67);
        var bluff: f32 = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
        var hill: f32 = (0.41 + 0.103 * bass) * slope + 0.092 * bluff + (chips - 0.5) * 0.034;
        var d: f32 = p.y + 0.319 + k * 0.175 - hill;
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
        var heightTree: f32 = (0.115 + k * 0.068) * (0.63 + 0.36 * cos(pineID * TAU * 11.0 / 25.0 + k));
        var frond: f32 = d / heightTree;
        var canopy: f32 = abs(pine) + 0.39 * frond + 0.063 * sin(36.0 * frond + 2.3 * pine) - 0.377;
        var conifer: f32 = max(min(canopy, abs(pine) - 0.029), frond - 1.0);
        var needles: vec3f = crust * (0.328 + 0.24 * cos(45.0 * frond)) + sunlit * 0.19 * bell(11.2 * canopy) * facet;
        var edgeWidth: f32 = clamp(0.6 * fwidth(conifer), 0.03, 0.16);
        col = mix(col, needles, 1.0 - smoothstep(-edgeWidth, edgeWidth, conifer));
        col = mix(crust, col, smoothstep(-0.009, 0.006, d));
        col += sunlit * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
        col += coldSky * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
