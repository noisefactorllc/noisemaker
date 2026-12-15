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

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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

    // Refracted light and suspended motes pass behind the silhouette.
    var veil: f32 = p.x - 0.46 * p.y + 0.21 * sin(3.7 * p.y + 2.0 * t);
    var ray: f32 = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    var shaft: f32 = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    var dust: vec2f = p * 3.0 + vec2f(0.34 * sin(2.0 * t + p.y), 8.0 * t / TAU);
    var tile: vec2f = floor(dust);
    var grain: vec2f = fract(vec2f(tile.x, fract(tile.y * 0.125) * 8.0) * vec2f(0.1977, 0.1643));
    grain += vec2f(dot(grain, grain.yx + vec2f(15.19)));
    var scatter: f32 = 18.0 * fract((grain.x + grain.y) * grain.y);
    var mote: vec2f = fract(dust) - vec2f(0.5) - 0.26 * sin(vec2f(scatter, 2.3 * scatter));
    var sparks: f32 = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.043) * (0.168 + 0.14 * shaft) * bell(1.6 * (p.y - 0.76));
    col += pigment(0.24) * (0.16 * bell(1.57 * length(p)) + (0.34 + 0.37 * treble) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    var driftUV: vec2f = p + vec2f(0.21 * sin(t), -0.073 * cos(2.0 * t));
    var depthUV: f32 = max(0.15, 1.47 - p.y);
    var beamUV: f32 = (p.x - 0.36 + 0.28 * cos(t)) / depthUV;
    var mist: f32 = relief(3.7 * driftUV + 0.47 * vec2f(cos(t), sin(t)));
    var shaftField: f32 = relief(vec2f(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    var lensLight: f32 = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    var surface: vec2f = vec2f(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    var caustics: f32 = relief(surface + vec2f(mist, shaftField));
    var laceLight: f32 = bell(16.4 * (caustics - 0.528));
    var sunlight: vec3f = mix(pigment(0.215), vec3f(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, p.y);
    col += pigment(0.043) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * p.y);

    // View from above. Project travelling sand ripples through the refracted light.
    var bottom: vec2f = vec2f(p.x + 0.21 * cos(t), p.y);
    var trench: f32 = length(vec2f(bottom.x + 0.46 * sin(3.01 * bottom.y - t), 0.46 * bottom.y));
    var swell: f32 = 8.1 * bottom.y + 2.0 * sin(1.73 * bottom.x + t) + 4.0 * t;
    var sandUV: vec2f = vec2f(cos(swell), sin(swell)) + vec2f(bottom.x * 2.16, 0.34 * sin(3.77 * p.x));
    var gritSand: f32 = relief(sandUV);
    var sand: f32 = bell(2.87 * (p.y + 0.633 - 0.21 * mist));
    var furrows: f32 = smoothstep(-0.77, 0.63, sin(4.0 * swell + 3.24 * gritSand + 2.78 * bottom.x));
    var web: f32 = bell(16.7 * (relief(bottom * 4.83 + sandUV * 0.41) - 0.57));
    var dunes: vec3f = mix(pigment(0.132), pigment(0.038), furrows * 0.77) * (0.171 + 0.79 * gritSand);
    dunes += sunlight * (0.79 * web + 0.47 * lensLight + 0.36 * laceLight) * (0.33 + 0.84 * furrows);
    col = mix(col, dunes, smoothstep(-0.17, 0.72, -p.y) * (0.47 + 0.43 * sand));
    var bank: f32 = smoothstep(0.91, 1.61, trench + gritSand * 0.47 - 0.73 * p.y);
    col *= 1.0 - 0.44 * bank;

    // A shoal of silversides crosses the sunbeams behind the ray.
    for (var shoal: i32 = 0; shoal < 2; shoal++) {
        var layer: f32 = f32(shoal);
        var course: f32 = p.x * (2.61 + 0.87 * layer) - 9.0 * t / TAU + layer;
        var phaseFish: f32 = floor(course + 0.5) * 4.0 * TAU / 9.0;
        var schoolY: f32 = p.y - 0.41 - 0.27 * sin(2.11 * p.x - 2.0 * t + 0.47 * layer);
        var spacing: f32 = 0.19 * cos(phaseFish * 2.0) + 0.071 * layer;
        var fish: vec2f = vec2f(cell(course), 4.61 * (schoolY - spacing) + 0.17 * sin(phaseFish + 3.0 * t));
        fish = rot(fish, 0.27 * sin(phaseFish + 5.0 * t));
        var finY: f32 = fish.y + 0.31 * fish.x * cos(phaseFish + 11.0 * t);
        var fishBody: f32 = length(fish * vec2f(0.49, 1.21)) - 0.109;
        var fork: f32 = max(abs(finY) + 0.91 * (fish.x + 0.14), -fish.x - 0.286);
        var fishD: f32 = min(fishBody, fork);
        var band: f32 = 0.076 + ridge(cos(3.0 * t + 1.67 * p.x + phaseFish));
        var scales: vec3f = pigment(0.064) * 0.14 + sunlight * (0.23 + 0.91 * band) * bell(14.13 * (fish.y - 0.041));
        col = mix(col, scales, (1.0 - smoothstep(-0.026, 0.023, fishD)) * (0.61 + 0.19 * layer));
    }

    // A travelling bend propagates from the shoulder out to each wing tip.
    var stroke: f32 = 4.0 * t + 0.31 * sin(2.0 * t);
    var rayPos: vec2f = vec2f(0.26 * sin(t), 0.081 + 0.097 * cos(stroke) + 0.096 * sin(2.0 * t));
    var uv: vec2f = rot(p - rayPos, -0.13 * cos(t) + 0.084 * sin(3.0 * t));
    var q: vec2f = vec2f(abs(uv.x), uv.y);
    var x: f32 = q.x / (0.896 + 0.116 * sin(stroke - 0.8));
    var fin: f32 = stroke - 2.81 * x - 0.41 * mid;
    var flight: f32 = (0.27 + 0.057 * mid) * x * sin(fin);
    var dy: f32 = q.y - flight - 0.21 * cos(3.1 * x) + 0.21;
    var down: f32 = -q.y - 0.17;
    var tail: f32 = uv.x - 0.26 * down * sin(5.8 * down - stroke) - 0.081 * down * cos(2.0 * t);
    col += neon(tail, 0.003 + 0.018 * bell(3.0 * down), 0.16) * smoothstep(-0.026, 0.04, down) * (1.0 - smoothstep(0.67, 1.03, down));
    var chord: f32 = 0.353 - 0.222 * x + 0.058 * bass + 0.023 * cos(8.0 * x);
    var shell: f32 = max(abs(dy) - chord, x - 1.469 + 0.86 * abs(dy));
    var inside: f32 = 1.0 - smoothstep(-0.016, 0.0, shell);
    var penumbra: f32 = max(abs(dy + 0.251 + 0.041 * sin(fin)) - chord, x - 1.47);
    col *= 0.31 + 0.69 * smoothstep(-0.17, 0.19, penumbra);
    var ribs: f32 = cell(6.1 * x + 3.42 * dy + 0.52 * cos(6.0 * dy + 2.8 * x));
    var gill: f32 = cell(10.3 * dy + 1.88 * x);
    var shine: f32 = ridge(cos(6.0 * x - stroke + 2.8 * dy));
    var skin: vec3f = pigment(0.14 * cos(fin) + 0.074 * sin(9.0 * dy)) * (0.162 + 0.77 * shine + 0.119 * pulse(66.0 * x + 19.0 * dy));
    skin += neon(ribs, 0.031, 0.13) * (0.23 + 0.51 * treble) * smoothstep(0.35, 0.86, x);
    skin += pigment(-0.071) * bell(15.0 * gill) * bell(5.7 * (x - 0.33));
    // The patterned skin stretches around the shoulders as the fins flex.
    var hideUV: vec2f = vec2f(x, dy / max(0.083, chord));
    var hide: f32 = relief(hideUV * vec2f(14.0, 5.1));
    var flecks: f32 = smoothstep(0.581, 0.81, hide);
    var dorsal: f32 = bell(6.6 * (x - 0.3 + 0.26 * dy)) + bell(7.7 * (hideUV.y - 0.62));
    var chevron: f32 = cell(7.3 * dy - 3.69 * x + hide * 0.21);
    skin *= (0.38 + 0.69 * hide) * (0.62 + 0.64 * dorsal);
    skin += sunlight * (1.51 * flecks + 0.37 * bell(18.0 * chevron)) * (0.44 + dorsal);
    skin += pigment(0.55) * ridge(cos(10.1 * x - 4.0 * t + 3.1 * dy)) * bell(16.3 * (hideUV.y - 0.784));
    var rayEdge: f32 = dy / max(0.082, chord);
    var stipple: f32 = bell(22.37 * (hide - 0.621)) * bell(4.1 * (rayEdge + 0.63));
    var dots: f32 = cell(10.8 * x + 0.17 * sin(7.01 * rayEdge));
    var ocelli: f32 = length(vec2f(dots, 1.49 * (rayEdge - 0.53)));
    skin += sunlight * (0.68 * stipple + 1.11 * bell(8.19 * (ocelli - 0.186))) * smoothstep(0.27, 0.43, x);
    skin += pigment(0.36) * bell(17.6 * (rayEdge + 0.79)) * (0.33 + shine);
    skin += pigment(0.149) * (0.16 + 0.59 * web) * (0.31 + 0.74 * hide);
    col = mix(col, skin, inside);
    col += enamel(shell, 0.013, 0.061, fin + 13.0 * x) + sunlight * 0.47 * bell(121.47 * shell);
    var nose: f32 = segment(vec2f(q.x + 0.43 * q.y * q.y, q.y), vec2f(0.226, 0.177), vec2f(0.201, 0.465 + 0.04 * sin(stroke)));
    col += enamel(nose, 0.021, 0.05, 3.0 * t + q.y);
    var lens: vec2f = vec2f(x - 0.247, dy - 0.073);
    var iris: f32 = length(lens);
    col *= smoothstep(0.055, 0.071, iris);
    col += neon(iris - 0.061, 0.007, 0.52) + vec3f(2.0 * bell(108.0 * length(lens - vec2f(0.012, 0.021))));

    // Close sea fans sway across the drifting edge of the reef.
    var fanUV: f32 = p.x + 0.33 * sin(t) + 0.089 * sin(p.y * 6.6 - 2.0 * t);
    var fanEdge: f32 = smoothstep(0.81, 1.86, abs(p.x));
    for (var fanIndex: i32 = 0; fanIndex < 2; fanIndex++) {
        var zFan: f32 = f32(fanIndex);
        var fanGrid: f32 = fanUV * (4.16 + zFan * 3.1) + 0.08 * sin(5.0 * p.y + 3.0 * t + zFan * 3.2);
        var fanSeed: f32 = sin(29.83 * floor(fanGrid + 0.5) + 3.14 * zFan);
        var fanHeight: f32 = (p.y + 1.18) / (0.27 + fanEdge * (0.72 + 0.36 * fanSeed) + 0.124 * fanSeed + 0.094 * zFan);
        var fanStem: f32 = abs(cell(fanGrid));
        var blade: f32 = cell(fanHeight * 5.8 - fanStem * 0.87 + 0.117 * sin(fanSeed + t * 3.0));
        var twig: f32 = min(fanStem - 0.043, max(abs(blade) - 0.119, fanStem - 0.346 * (1.0 - fanHeight * fanHeight)));
        var fanCover: f32 = (1.0 - smoothstep(-0.035, 0.044, twig)) * (1.0 - smoothstep(0.86, 1.013, fanHeight));
        var fanColor: vec3f = pigment(0.215) * (0.088 + 0.074 * zFan) * (0.24 + fanStem + 0.4 * blade);
        fanColor += pigment(0.133) * (1.47 + treble) * bell(51.0 * (fanHeight - 0.903)) * bell(7.0 * fanStem);
        col = mix(col, fanColor, fanCover * (1.0 - 0.76 * inside));
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
