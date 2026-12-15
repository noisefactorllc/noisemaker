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

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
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

    var theta: f32 = angleOf(p);
    var sun: f32 = length(p);
    var star: f32 = sun - 0.315 - 0.28 * ridge(cos(6.0 * theta + 6.0 * t));
    var dark: f32 = ridge(cos(11.0 * sun - 6.0 * theta - 8.0 * t));
    col = pigment(0.872) * (0.186 + 0.49 * dark) * bell(2.21 * (sun - 1.07));
    // The far vault refracts the central light through successive layers of vapour.
    var radial: f32 = length(p);
    var bearing: f32 = angleOf(p);
    var spiralFlow: f32 = -2.49 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    var sootUV: vec2f = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2f(-p.y, p.x));
    var soot: f32 = relief(sootUV);
    var patina: f32 = relief(4.86 * sootUV + vec2f(1.29 * soot));
    var fume: f32 = bell(13.5 * (soot + 0.26 * patina - 0.71));
    var beam: f32 = ridge(cos(3.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    var bronze: vec3f = mix(pigment(0.183), vec3f(1.0, 0.95, 0.66), 0.18);
    var indigo: vec3f = mix(pigment(0.681), vec3f(0.86, 0.91, 1.0), 0.083);
    var descent: f32 = bell(1.79 * (radial - 1.123));
    var vault: vec3f = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.35 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Feathered eddies and a train of down mark the wake of each orbit.
    var gyre: f32 = 3.0 * (theta + t) - 3.76 * radial + 0.27 * sin(6.0 * theta + 3.0 * t);
    var vane: f32 = ridge(cos(gyre));
    var spray: f32 = cell(8.0 * radial + 0.54 * sin(gyre + 0.871 * soot) - 6.0 * t / TAU);
    var wake: f32 = smoothstep(0.53, 1.39, sun);
    col *= 1.0 - 0.57 * wake;
    col += indigo * (vane + 0.17) * (0.137 + 0.86 * bell(11.7 * spray)) * wake * (0.41 + patina);
    for (var featherIndex: i32 = 0; featherIndex < 2; featherIndex++) {
        var row: f32 = f32(featherIndex);
        var u: f32 = 2.24 * sun - (2.0 + row) * t / TAU;
        var flutter: f32 = sin(4.0 * t + row * 1.44 + sun * 11.21);
        var downUV: vec2f = vec2f(cell(u), cell((gyre + row * 2.71) / TAU + 0.051 * flutter));
        downUV = rot(downUV, 0.063 * flutter + 0.13 * row);
        var feather: f32 = length(downUV * vec2f(0.24, 1.23)) - 0.068;
        var quill: f32 = bell(114.21 * downUV.y);
        var barbs: f32 = pulse(73.17 * downUV.x + 127.32 * abs(downUV.y));
        var down: vec3f = mix(indigo, bronze, 0.31 + 0.31 * flutter) * (0.344 + 0.94 * barbs + 1.24 * quill);
        col = mix(col, down, wake * (1.0 - smoothstep(-0.019, 0.002, feather)));
    }

    var divide: f32 = pulse(3.0 * t + 2.67);
    col += neon(star, 0.016, 0.21) * (1.0 - divide);
    col += pigment(0.134) * (0.38 + 1.65 * divide) * bell(5.9 * sun);
    var beat: f32 = 0.47 * sin(2.0 * t) + 0.74 * mid;
    var breath: f32 = sin(4.0 * t) * 0.06 + 0.107 * bass;
    var orbit: vec2f = rot(p, t + 0.63 * beat) * (1.038 + 0.093 * divide);
    var sector: vec2f = fold(orbit, 3.0);
    var wave: f32 = 0.207 * divide + 0.064 * bass;
    // The three creatures pull separate tails of glitter through the chamber.
    var trail: vec2f = fold(rot(orbit, -0.81 * sun + 0.227 * sin(3.0 * t)), 3.0);
    var filament: f32 = cell(8.17 * trail.y + 0.11 * sin(27.0 * sun - 8.0 * t));
    var auric: f32 = bell(15.0 * filament) * (0.14 + 0.89 * patina);
    var braid: f32 = bell(5.74 * (trail.y - 0.124 - 0.48 * (sun - 0.68)));
    col += (bronze * auric + indigo * (0.19 + 0.68 * fume)) * braid * smoothstep(0.49, 0.96, sun);
    var dart: f32 = length(vec2f(cell(trail.x * 3.2 - 5.0 * t / TAU), 2.3 * (trail.y - 0.28)));
    col += bronze * 1.47 * bell(27.0 * dart);
    var v: vec2f = sector - vec2f(0.347 + wave, 0.093 + 0.078 * breath);
    var wing: vec2f = rot(sector - vec2f(0.45 + wave, 0.197), -0.719 - 0.411 * sin(7.0 * t));
    var span: f32 = length((wing - vec2f(0.145, 0.0)) * vec2f(0.53, 1.0)) - 0.126;
    var plume: f32 = cell(17.0 * wing.x - 5.18 * wing.y + 0.31 * sin(11.0 * wing.x - 4.0 * t));
    col += (neon(span, 0.008, 0.63) + pigment(0.59) * (0.46 + bell(7.0 * plume)) * (1.0 - smoothstep(-0.012, 0.0, span))) * smoothstep(0.06, 0.43, divide);
    var pinion: vec2f = rot(wing - vec2f(0.127, -0.076), 0.42 + 0.14 * sin(7.0 * t));
    var blade: f32 = length((pinion - vec2f(0.134, 0.0)) * vec2f(0.47, 1.0)) - 0.086;
    var flutes: f32 = cell(11.74 * pinion.x + 5.39 * abs(pinion.y) - 2.0 * t / TAU);
    col += (0.39 + divide * 0.61) * (indigo * (0.19 + bell(9.3 * flutes)) * (1.0 - smoothstep(-0.014, 0.002, blade)) + bronze * bell(147.0 * blade));
    // Primary feather tips emerge as the paired wings unfold.
    var featherUV: f32 = wing.y * 17.3 + 0.71 * wing.x + 0.263 * sin(8.63 * wing.x + 4.0 * t);
    var lengthUV: f32 = wing.x - 0.397 + 3.17 * wing.y * wing.y + 0.11 * abs(cell(featherUV));
    var fletching: f32 = max(abs(cell(featherUV)) - 0.371, max(lengthUV, 0.161 - wing.x));
    var plumeLight: f32 = smoothstep(0.014, 0.117, wing.x) * (1.0 - smoothstep(0.093, 0.166, abs(wing.y)));
    col += bronze * (0.41 + 0.73 * pulse(11.73 * wing.x + 3.0 * t)) * plumeLight * (1.0 - smoothstep(-0.014, 0.001, fletching));
    var shell: f32 = max(length(v) - 0.291 - 0.23 * breath, 0.069 - length(v - vec2f(0.093, 0.149)));
    var a: f32 = angleOf(v);
    var r: f32 = length(v);
    var texturePhase: f32 = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    var lace: f32 = cell(6.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    var lit: f32 = pulse(9.0 * a + t + 3.0 * r);
    var skin: vec3f = pigment(0.09 * cos(texturePhase)) * (0.15 + 0.33 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    var jewel: f32 = relief(23.2 * v);
    var rimLight: f32 = smoothstep(0.18, 0.93, jewel) * ridge(cos(3.0 * a - 2.0 * t + 8.3 * r));
    skin += bronze * (0.123 + 1.39 * rimLight) * (0.41 + jewel);
    skin += indigo * (0.083 + 0.53 * jewel) * bell(43.0 * (shell + 0.066));
    col *= smoothstep(-0.013, 0.0, shell);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    var edge: f32 = length(v) - 0.291 - 0.23 * breath;
    col += 0.43 * neon(edge - 0.054, 0.008, 0.35) * pulse(3.0 * a + t);
    col += neon(segment(sector, vec2f(0.171, 0.0), vec2f(0.38, 0.08)), 0.012, 0.19);
    var cheek: f32 = length(vec2f(v.x + 0.084, v.y * 1.13));
    var fluffy: f32 = bell(11.7 * cell(7.1 * cheek + 0.136 * sin(41.0 * a)));
    col += bronze * (0.19 + 0.71 * fluffy) * bell(43.6 * (cheek - 0.163)) * (1.0 - smoothstep(-0.019, 0.003, shell));
    var pupilOrb: f32 = length(v - vec2f(0.093, 0.149));
    col += pigment(0.62) * 1.34 * bell(19.1 * pupilOrb);
    col += vec3f(1.61 * bell(67.0 * length(v - vec2f(0.101, 0.138))));
    var tear: f32 = length(vec2f(v.x - 0.117, v.y + 0.141));
    col += enamel(tear - 0.047, 0.009, 0.19, 2.0 * t) + indigo * bell(29.3 * tear);
    var lens: vec2f = v + vec2f(0.092, 0.008);
    var iris: f32 = length(lens) * 1.31;
    var spoke: f32 = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    var pupil: f32 = 0.033 + 0.029 * bass;
    var eyelid: f32 = ridge(ridge(cos(4.0 * t + 3.0 * theta + 3.0 * t)));
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col *= 1.0 - 0.71 * eyelid * (1.0 - smoothstep(0.065, 0.097, iris));
    col += vec3f(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2f(0.016, 0.033)));
    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
