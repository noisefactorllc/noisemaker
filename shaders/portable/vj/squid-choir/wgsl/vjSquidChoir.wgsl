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
    var veil: f32 = p.x - 0.26 * p.y + 0.21 * sin(3.7 * p.y + 2.0 * t);
    var ray: f32 = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    var shaft: f32 = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    var dust: vec2f = p * 5.0 + vec2f(0.34 * sin(2.0 * t + p.y), 8.0 * t / TAU);
    var tile: vec2f = floor(dust);
    var grain: vec2f = fract(vec2f(tile.x, fract(tile.y * 0.125) * 8.0) * vec2f(0.1977, 0.1643));
    grain += vec2f(dot(grain, grain.yx + vec2f(15.19)));
    var scatter: f32 = 18.0 * fract((grain.x + grain.y) * grain.y);
    var mote: vec2f = fract(dust) - vec2f(0.5) - 0.26 * sin(vec2f(scatter, 2.3 * scatter));
    var sparks: f32 = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.935) * (0.14 + 0.14 * shaft) * bell(1.6 * (p.y - 0.76));
    col += pigment(0.138) * (0.16 * bell(1.57 * length(p)) + (0.34 + 0.37 * treble) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    var driftUV: vec2f = p + vec2f(0.21 * sin(t), -0.073 * cos(2.0 * t));
    var depthUV: f32 = max(0.15, 1.47 - p.y);
    var beamUV: f32 = (p.x + 1.13 + 0.28 * cos(t)) / depthUV;
    var mist: f32 = relief(3.7 * driftUV + 0.47 * vec2f(cos(t), sin(t)));
    var shaftField: f32 = relief(vec2f(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    var lensLight: f32 = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    var surface: vec2f = vec2f(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    var caustics: f32 = relief(surface + vec2f(mist, shaftField));
    var laceLight: f32 = bell(16.4 * (caustics - 0.528));
    var sunlight: vec3f = mix(pigment(0.867), vec3f(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, p.y);
    col += pigment(0.935) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * p.y);

    var reefMask: f32 = 1.0;
    // Tube coral forms a receding pipe organ. Light rises through each tube.
    for (var shelf: i32 = 0; shelf < 3; shelf++) {
        var tier: f32 = f32(shelf);
        var tube: f32 = p.x * (11.13 - 3.23 * tier) + 0.41 * cos(t + tier) + 0.27 * sin(3.4 * p.y + t);
        var stalk: f32 = floor(tube + 0.5);
        var tone: f32 = grit(vec2f(stalk, 17.21 * tier + 2.8));
        var swale: f32 = 0.271 + 0.178 * tier + 0.137 * cos(0.73 * stalk + tier);
        var rimY: f32 = (p.y + swale + 0.29 - 0.433 * tone - 0.057 * cos(4.0 * t + 1.47 * stalk)) * (14.17 - tier * 2.77);
        var rimX: f32 = cell(tube) / (0.63 + tone * 0.31);
        var aperture: f32 = length(vec2f(rimX, rimY));
        var coral: f32 = min(aperture, max(abs(rimX) + 0.043 * sin(rimY * 2.71), rimY)) - 0.418;
        var ripple: f32 = ridge(cos(rimY * 2.07 - 5.0 * t + 3.1 * stalk));
        var bladders: f32 = grit(vec2f(13.9 * rimX, rimY * 1.49));
        var light: f32 = (0.37 + 1.81 * ripple) * (0.24 + 0.74 * tone);
        var shellColor: vec3f = pigment(0.871 - 0.071 * tone) * (0.043 + 0.31 * bladders + 0.41 * bell(12.7 * (rimX + 0.23)));
        shellColor += sunlight * (0.23 + 0.43 * lensLight) / (0.91 + tier * tier);
        shellColor *= (0.16 + 0.84 * smoothstep(0.29, 0.41, aperture)) * (0.52 + 0.24 * cos(6.0 * rimX));
        shellColor += pigment(0.731 + tone * 0.29) * light * (0.84 * bell(21.0 * (aperture - 0.381)) + 0.39 * bell(24.2 * coral));
        reefMask *= smoothstep(-0.114, 0.037, coral + 0.11 * (2.0 - tier));
        shellColor += sunlight * bell(18.3 * (aperture - 0.337)) * (0.17 + 0.63 * bladders);
        col = mix(col, shellColor, 1.0 - smoothstep(-0.05, 0.02, coral));
        var bubble: f32 = length(vec2f(rimX, cell(0.29 * rimY - 4.0 * t / TAU + tone)));
        col += sunlight * 0.67 * bell(32.1 * (bubble - 0.081)) * bell(0.86 * rimY) * smoothstep(0.38, 0.71, rimY);
    }

    // Stagger the swim and fin beats between depths. Track the stroke down each arm.
    for (var i: i32 = 0; i < 2; i++) {
        var layer: f32 = f32(i);
        var lane: f32 = p.x * (2.0 - 0.91 * layer) + 0.47 * sin(t + 0.37 * layer) + 0.46 * layer;
        var id: f32 = floor(lane + 0.5);
        var cycle: f32 = (4.0 + layer) * t + 2.21 * id + 1.7 * layer;
        var kick: f32 = pulse(cycle);
        var tide: f32 = 0.48 * cos(t + id + layer) * (1.0 - layer) + 0.221 * sin(2.0 * t + 1.4 * id);
        var size: f32 = 0.62 + 0.47 * layer + 0.13 * cos(3.17 * id + t);
        var v: vec2f = vec2f(cell(lane), (p.y - 0.126 - tide - 0.102 * sin(cycle)) / size);
        v += vec2f(0.145 * v.y * cos(t + layer), 0.0);
        var shell: f32 = length(vec2f(v.x * (1.39 + 0.57 * kick), (v.y - 0.133) * (0.96 - 0.16 * kick))) - 0.274;
        var down: f32 = max(0.0, -v.y - 0.079);
        var tint: f32 = 0.071 * cos(1.9 * id) + 0.111 * layer;
        var fade: f32 = (0.189 * reefMask * (1.0 - layer) + layer) * (1.0 - smoothstep(0.398, 0.499, abs(cell(lane))));
        var skin: vec3f = pigment(tint) * (0.21 + 0.91 * ridge(cos(v.x * 19.0 + 3.0 * sin(v.y * 7.0 + cycle))));
        skin += pigment(tint - 0.22) * bell(v.x * 21.0) * pulse(v.y * 36.0 - cycle);
        // A wave of chromatophores fans away from each glowing organ.
        var mantle: vec2f = vec2f(v.x * (1.39 + 0.57 * kick), (v.y - 0.133) * (0.96 - 0.16 * kick));
        var fleck: f32 = relief(mantle * 31.0);
        var freckle: f32 = smoothstep(0.58, 0.81, fleck) * pulse(length(mantle) * 25.0 - cycle);
        skin *= 0.48 + fleck;
        skin += sunlight * (2.21 * freckle + 0.47 * bell(12.8 * (mantle.x + 0.126)));
        skin += pigment(0.351) * bell(58.0 * (length(mantle) + 0.034 * fleck - 0.208));
        col = mix(col, skin, fade * (1.0 - smoothstep(-0.013, 0.004, shell)));
        col += neon(shell, 0.009, tint) * fade;
        var fin: f32 = segment(vec2f(abs(v.x), v.y), vec2f(0.079, 0.313), vec2f(0.161 + 0.104 * kick + 0.06 * bass, 0.082 + 0.122 * sin(cycle)));
        col += enamel(fin, 0.022 + 0.018 * bass, tint + 0.12, cycle) * fade;
        var web: f32 = max(abs(v.x) - 0.261 - 0.037 * sin(13.41 * v.y + cycle), abs(v.y - 0.194) - 0.137);
        var feather: f32 = cell(16.37 * v.y + 5.07 * abs(v.x) + 0.34 * cos(cycle + 6.0 * v.y));
        col += fade * sunlight * smoothstep(0.01, 0.059, shell) * bell(8.1 * feather) * (1.0 - smoothstep(-0.047, 0.004, web));
        var whip: f32 = v.x + (0.143 + 0.09 * mid) * down * cos(7.0 * down - cycle);
        for (var j: i32 = 0; j < 3; j++) {
            var k: f32 = f32(j);
            var arm: f32 = abs(whip) - 0.033 * k - 0.126 * down * sin(13.0 * down - cycle + 1.7 * k);
            col += neon(arm, 0.005, 0.082 * k + tint) * smoothstep(0.0, 0.043, down) * (1.0 - smoothstep(0.27, 0.593 + 0.076 * sin(id + k), down)) * fade;
        }
        var iris: f32 = length(v - vec2f(0.0, 0.028));
        col *= 1.0 - fade * (1.0 - smoothstep(0.042, 0.054, iris));
        col += neon(iris - 0.055, 0.008 + 0.005 * treble, 0.48) * fade;
        col += vec3f(1.74 * fade * bell(116.0 * length(v - vec2f(-0.015, 0.046))));
    }

    // Close sea fans sway across the drifting edge of the reef.
    var fanUV: f32 = p.x + 0.33 * sin(t) + 0.089 * sin(p.y * 6.6 - 2.0 * t);
    var fanEdge: f32 = smoothstep(1.29, 2.04, abs(p.x));
    for (var fanIndex: i32 = 0; fanIndex < 2; fanIndex++) {
        var zFan: f32 = f32(fanIndex);
        var fanGrid: f32 = fanUV * (4.16 + zFan * 3.1) + 0.08 * sin(5.0 * p.y + 3.0 * t + zFan * 3.2);
        var fanSeed: f32 = sin(29.83 * floor(fanGrid + 0.5) + 3.14 * zFan);
        var fanHeight: f32 = (p.y + 1.18) / (0.27 + fanEdge * (0.72 + 0.36 * fanSeed) + 0.124 * fanSeed + 0.094 * zFan);
        var fanStem: f32 = abs(cell(fanGrid));
        var blade: f32 = cell(fanHeight * 10.3 - fanStem * 0.87 + 0.117 * sin(fanSeed + t * 3.0));
        var twig: f32 = min(fanStem - 0.043, max(abs(blade) - 0.29, fanStem - 0.346 * (1.0 - fanHeight * fanHeight)));
        var fanCover: f32 = (1.0 - smoothstep(-0.035, 0.044, twig)) * (1.0 - smoothstep(0.86, 1.013, fanHeight));
        var fanColor: vec3f = pigment(0.867) * (0.088 + 0.074 * zFan) * (0.24 + fanStem + 0.4 * blade);
        fanColor += pigment(0.715) * (1.47 + treble) * bell(51.0 * (fanHeight - 0.903)) * bell(7.0 * fanStem);
        col = mix(col, fanColor, fanCover);
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
