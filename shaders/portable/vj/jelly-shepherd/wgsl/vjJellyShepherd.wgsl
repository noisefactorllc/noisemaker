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
    var veil: f32 = p.x + 0.26 * p.y + 0.21 * sin(3.7 * p.y + 2.0 * t);
    var ray: f32 = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    var shaft: f32 = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    var dust: vec2f = p * 5.0 + vec2f(0.34 * sin(2.0 * t + p.y), -8.0 * t / TAU);
    var tile: vec2f = floor(dust);
    var grain: vec2f = fract(vec2f(tile.x, fract(tile.y * 0.125) * 8.0) * vec2f(0.1977, 0.1643));
    grain += vec2f(dot(grain, grain.yx + vec2f(15.19)));
    var scatter: f32 = 18.0 * fract((grain.x + grain.y) * grain.y);
    var mote: vec2f = fract(dust) - vec2f(0.5) - 0.26 * sin(vec2f(scatter, 2.3 * scatter));
    var sparks: f32 = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.847) * (0.125 + 0.14 * shaft) * bell(1.6 * (p.y - 0.76));
    col += pigment(0.054) * (0.16 * bell(1.57 * length(p)) + (0.34 + 0.37 * treble) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    var driftUV: vec2f = p + vec2f(0.21 * sin(t), -0.073 * cos(2.0 * t));
    var depthUV: f32 = max(0.15, 1.47 - p.y);
    var beamUV: f32 = (p.x - 0.79 + 0.28 * cos(t)) / depthUV;
    var mist: f32 = relief(3.7 * driftUV + 0.47 * vec2f(cos(t), sin(t)));
    var shaftField: f32 = relief(vec2f(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    var lensLight: f32 = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    var surface: vec2f = vec2f(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    var caustics: f32 = relief(surface + vec2f(mist, shaftField));
    var laceLight: f32 = bell(16.4 * (caustics - 0.528));
    var sunlight: vec3f = mix(pigment(0.771), vec3f(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, p.y);
    col += pigment(0.847) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * p.y);

    var reefMask: f32 = 1.0;
    // Suspended particles, eroded shelves and backlit coral in receding layers.
    for (var bankIndex: i32 = 0; bankIndex < 3; bankIndex++) {
        var z: f32 = f32(bankIndex);
        var u: f32 = p.x + (0.051 + 0.08 * z) * sin(t + z * 0.17);
        var edge: f32 = smoothstep(0.31, 1.89, abs(u + 0.15 * cos(z * 5.0)));
        var height: f32 = relief(vec2f((2.65 + z) * u, 37.1 * z + 8.9));
        var ledge: f32 = p.y + 0.23 + z * 0.284 - 0.71 * edge + (0.94 * (0.58 - height));
        var reefUV: vec2f = vec2f(u * (24.0 - 4.0 * z), p.y * 12.0 + 18.7 * z);
        var gritLight: f32 = relief(reefUV);
        var outcrop: f32 = ledge + 0.157 * (0.51 - gritLight);
        var haze: f32 = (0.37 + lensLight * 0.41) / (1.37 + z * z * 2.8);
        var ridgeLight: f32 = bell(outcrop * 23.0) * (0.14 + gritLight * gritLight);
        var rocks: vec3f = pigment(0.847) * (0.19 * gritLight * gritLight + haze);
        rocks += sunlight * (ridgeLight + 0.46 * haze) * (height + lensLight);
        var polyps: f32 = smoothstep(0.69, 0.83, grit(reefUV * 3.41)) * ridgeLight;
        rocks += pigment(0.295) * (2.85 + treble) * polyps;
        reefMask *= smoothstep(-0.109, 0.011, outcrop + 0.081 * (2.0 - z));
        col = mix(col, rocks, 1.0 - smoothstep(-0.023, 0.016, outcrop));
    }

    // A nursery of smaller medusae follows different currents up the canyon.
    for (var school: i32 = 0; school < 2; school++) {
        var row: f32 = f32(school);
        var eddy: vec2f = p * vec2f(2.27 - 1.06 * row, 1.52 - 0.71 * row);
        eddy += vec2f(0.16 * cos(t + row + p.y), -2.0 * t / TAU);
        var floatID: vec2f = floor(eddy + vec2f(0.5));
        var key: f32 = sin(4.71 * floatID.x + 3.14159265 * floatID.y + row);
        var surge: f32 = (3.0 + row) * t + 8.4 * key;
        var bud: vec2f = vec2f(cell(eddy.x), cell(eddy.y)) - vec2f(0.146 * key, 0.156 * cos(key * 7.0) + 0.05 * sin(surge));
        var size: f32 = 0.119 + 0.039 * key + 0.031 * cos(surge);
        var hood: vec2f = bud / vec2f(size, 0.116 - size * 0.221);
        var edgeBud: f32 = max(length(hood) - 1.0, -hood.y - 0.11 * cos(7.0 * hood.x));
        var tendril: f32 = cell(2.09 * hood.x + 0.66 * sin(24.0 * bud.y + surge + hood.x));
        var fall: f32 = (1.0 - smoothstep(0.04, 0.21, -bud.y)) * (1.0 - smoothstep(0.49, 0.77, abs(hood.x))) * smoothstep(0.0, 0.02, -bud.y);
        var dim: f32 = reefMask * smoothstep(0.43, 1.29, abs(p.x)) * (0.29 + row * 0.59) * smoothstep(-0.76, -0.14, key);
        col += dim * (sunlight * (0.41 * bell(5.7 * edgeBud) + 0.49 * bell(length(hood) * 2.47)) + pigment(0.15) * (0.58 * bell(3.1 * edgeBud) + 0.67 * fall * bell(7.9 * tendril)));
    }

    // A short power stroke and longer recovery travel from the rim down the arms.
    var stroke: f32 = 5.0 * t + 0.48 * sin(5.0 * t);
    var squeeze: f32 = pulse(stroke - 0.43);
    var pos: vec2f = vec2f(0.48 * sin(t) - 0.094 * cos(3.0 * t), 0.084 + 0.116 * sin(stroke) + 0.081 * cos(2.0 * t));
    var q: vec2f = rot(p - pos, -0.26 * cos(t) + 0.123 * sin(3.0 * t));
    var span: f32 = 0.755 - 0.25 * squeeze + 0.115 * bass;
    var crest: f32 = 0.428 + 0.161 * squeeze;
    var depth: f32 = max(0.0, -q.y);
    var drift: f32 = depth * (0.19 + 0.19 * mid) * sin(6.2 * depth - 3.0 * t);
    var delay: f32 = pulse(stroke - 5.0 * depth - 0.43);
    var reach: f32 = 0.755 - 0.25 * delay + 0.115 * bass;
    var hem: f32 = 0.047 * cos(7.8 * q.x / span) + 0.027 * cos(20.0 * q.x / span - 4.0 * t);
    var axis: vec2f = vec2f(q.x / span, q.y / crest);
    var r: f32 = length(axis);
    var shell: f32 = max(r - 1.0, (hem - q.y) * 1.9);
    for (var i: i32 = 0; i < 11; i++) {
        var k: f32 = f32(i) - 5.0;
        var pin: f32 = 0.169 * k * reach;
        var along: f32 = -q.y + hem;
        var tip: f32 = 0.798 + 0.18 * cos(2.4 * k + t) + 0.13 * cos(k + 5.0 * t);
        var twist: f32 = sin(11.0 * depth - 5.0 * t + 2.41 * k) + 0.43 * cos(19.0 * depth - 7.0 * t + k);
        var tail: f32 = q.x - drift - pin * (1.0 - 0.34 * depth) - depth * (0.13 + 0.11 * mid) * twist;
        var width: f32 = 0.002 + (0.011 + 0.006 * cos(k * 3.1)) * (1.0 - smoothstep(0.0, tip, depth));
        var flare: f32 = ridge(cos(15.0 * depth - 6.0 * t + k));
        var strandWeight: f32 = smoothstep(-0.032, 0.02, along) * (1.0 - smoothstep(tip - 0.23, tip, depth));
        col += neon(tail, width, 0.153 * sin(k * 1.2) - 0.061 * twist) * (0.34 + (1.15 + treble) * flare) * strandWeight;
        var ribbon: f32 = tail + 0.026 * sin(47.0 * depth - 4.0 * t + k);
        col += pigment(0.189) * (0.75 + flare) * bell(137.0 * ribbon) * strandWeight * bell(k * 0.86);
    }
    // Pleated oral arms deform behind the transparent bell.
    var frillY: f32 = 19.0 * depth - 4.0 * t;
    var frillX: f32 = abs(q.x - drift) - 0.119 * reach - 0.071 * sin(frillY * 0.5);
    var foldArm: f32 = frillX - (0.012 + 0.071 * depth) * cos(2.0 * frillY + 10.1 * frillX);
    var frillWeight: f32 = smoothstep(-0.074, 0.069, -q.y) * (1.0 - smoothstep(0.33, 0.797, depth));
    col += frillWeight * (pigment(0.27) * (0.32 + 1.73 * pulse(frillY)) * bell(foldArm * 27.3) + sunlight * bell(142.0 * (abs(foldArm) - 0.042)));
    var film: f32 = 1.0 - smoothstep(-0.041, 0.0, shell);
    var fibre: f32 = cell(6.4 * asin(clamp(axis.x / max(0.18, sqrt(max(0.0, 1.0 - axis.y * axis.y))), -1.0, 1.0)) / 3.14159);
    var caustic: f32 = ridge(cos(14.0 * r - 4.0 * t + 0.94 * sin(8.0 * axis.x + 2.0 * t)));
    col += film * (pigment(-0.133 + 0.23 * r) * (0.14 + 0.64 * caustic + 0.57 * bell((r - 0.8) * 7.0)) + neon(fibre, 0.042, -0.216) * 0.52);
    // Backlit gonads sit behind a fluted translucent mantle.
    var medusa: vec2f = vec2f(axis.x, axis.y - 0.32);
    var lobe: f32 = length(vec2f(abs(medusa.x) - 0.157, abs(medusa.y) - 0.115) * vec2f(0.96, 1.33));
    var stain: f32 = relief(axis * vec2f(13.0, 5.8) + vec2f(0.23 * cos(t), sin(stroke)));
    var globule: f32 = bell(14.0 * (stain - 0.68)) * bell(3.1 * (r - 0.65));
    var fringe: f32 = bell(48.0 * (q.y - hem - 0.038)) * ridge(cos(81.0 * axis.x + 4.0 * t));
    col += film * (pigment(0.282) * 1.75 * bell(37.0 * (lobe - 0.101)) + sunlight * (globule + 4.21 * fringe));
    col += film * pigment(-0.095) * bell(34.0 * (r - 0.881 + 0.15 * stain));
    col += enamel(shell, 0.025, 0.11, 13.0 * axis.x + 4.0 * t);
    col += pigment(0.21) * (0.85 + squeeze) * bell(4.9 * length(axis - vec2f(0.0, 0.26)));
    col += vec3f(0.81 * bell(8.7 * length(axis - vec2f(-0.29, 0.78))));

    // Close sea fans sway across the drifting edge of the reef.
    var fanUV: f32 = p.x + 0.33 * sin(t) + 0.089 * sin(p.y * 6.6 - 2.0 * t);
    var fanEdge: f32 = smoothstep(0.81, 1.86, abs(p.x));
    for (var fanIndex: i32 = 0; fanIndex < 2; fanIndex++) {
        var zFan: f32 = f32(fanIndex);
        var fanGrid: f32 = fanUV * (4.16 + zFan * 3.1) + 0.08 * sin(5.0 * p.y + 3.0 * t + zFan * 3.2);
        var fanSeed: f32 = sin(29.83 * floor(fanGrid + 0.5) + 3.14 * zFan);
        var fanHeight: f32 = (p.y + 1.18) / (0.27 + fanEdge * (0.72 + 0.36 * fanSeed) + 0.124 * fanSeed + 0.094 * zFan);
        var fanStem: f32 = abs(cell(fanGrid));
        var blade: f32 = cell(fanHeight * 10.3 - fanStem * 0.87 + 0.117 * sin(fanSeed + t * 3.0));
        var twig: f32 = min(fanStem - 0.043, max(abs(blade) - 0.119, fanStem - 0.346 * (1.0 - fanHeight * fanHeight)));
        var fanCover: f32 = (1.0 - smoothstep(-0.035, 0.044, twig)) * (1.0 - smoothstep(0.86, 1.013, fanHeight));
        var fanColor: vec3f = pigment(0.771) * (0.088 + 0.074 * zFan) * (0.24 + fanStem + 0.4 * blade);
        fanColor += pigment(0.295) * (1.47 + treble) * bell(51.0 * (fanHeight - 0.903)) * bell(7.0 * fanStem);
        col = mix(col, fanColor, fanCover);
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
