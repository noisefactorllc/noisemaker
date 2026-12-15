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

    var x: f32 = abs(p.x) + 0.16 * sin(4.0 * p.y - 3.0 * t);
    var wave: f32 = cell(2.3 * x - 0.17 * cos(6.0 * x - 4.0 * p.y + 3.0 * t) + t / TAU);
    col = pigment(0.68) * (0.056 + 0.45 * bell(2.9 * (x - 0.87))) * (0.49 + 0.88 * bell(13.0 * wave));
    // The far vault refracts the central light through successive layers of vapour.
    var radial: f32 = length(p);
    var bearing: f32 = atan2(p.y, p.x + 0.000001);
    var spiralFlow: f32 = 0.43 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    var sootUV: vec2f = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2f(-p.y, p.x));
    var soot: f32 = relief(sootUV);
    var patina: f32 = relief(4.86 * sootUV + vec2f(1.29 * soot));
    var fume: f32 = bell(13.5 * (soot + 0.26 * patina - 0.71));
    var beam: f32 = ridge(cos(7.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    var bronze: vec3f = mix(pigment(0.688), vec3f(1.0, 0.95, 0.66), 0.18);
    var indigo: vec3f = mix(pigment(0.123), vec3f(0.86, 0.91, 1.0), 0.083);
    var descent: f32 = bell(1.79 * (radial - 1.123));
    var vault: vec3f = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.21 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Fluted basalt pillars and hammered gold across the receding halls.
    for (var wall: i32 = 0; wall < 3; wall++) {
        var plane: f32 = f32(wall);
        var run: f32 = 0.91 + plane * 0.33 + 0.089 * sin(t + plane);
        var faceX: f32 = abs(p.x + 0.127 * cos(t + plane)) - run;
        var slopeX: f32 = faceX - (0.161) * p.y * p.y;
        var halfWidth: f32 = 0.083 + 0.036 * plane;
        var surface: f32 = slopeX / halfWidth;
        var level: f32 = p.y * (1.91 - plane * 0.239) + 0.622 * plane + 0.037 * cos(2.0 * t + plane);
        var carving: f32 = relief(vec2f(surface * 2.47, 16.09 * level));
        var cut: f32 = abs(cell(level)) + 0.066 * abs(surface);
        var escarpment: f32 = abs(surface) - 0.81 - 0.271 * bell(6.9 * cut) + 0.089 * carving;
        var flute: f32 = ridge(cos(13.04 * surface + 0.547 * carving));
        var low: f32 = 1.0 / (1.0 + 2.6 * plane);
        var stone: vec3f = indigo * (0.053 + low * 0.13 + flute * 0.15) * (0.38 + carving);
        stone += bronze * (0.26 + beam + 0.51 * low) * (0.35 * bell(13.7 * (surface + 0.77)) + 0.81 * bell(57.0 * (cut - 0.161))) * carving;
        var crack: f32 = bell(26.1 * (carving - 0.69)) * (0.34 + 0.61 * flute);
        stone += bronze * crack * (0.271 + 1.16 * beam) * bell(3.21 * surface);
        col = mix(col, stone, (1.0 - smoothstep(-0.031, 0.047, escarpment)));
    }
    var breath: f32 = 0.067 * sin(5.0 * t) + 0.124 * bass;
    var beat: f32 = 0.36 * sin(2.0 * t) + 0.276 * mid;
    var braidPoint: vec2f = p - vec2f(0.127 * sin(3.0 * t + 3.8 * min(p.y, 0.31)), 0.103 * cos(3.0 * t));
    var q: vec2f = vec2f(abs(braidPoint.x), braidPoint.y);
    var wind: f32 = smoothstep(-0.42, 0.169, q.y);
    var braid: f32 = 0.34 * sin(7.6 * q.y - 4.0 * t);
    var neckY: f32 = min(q.y, 0.31);
    var axis: f32 = mix(braid, 0.702 - 0.26 * neckY + (0.219 + mid * 0.116) * sin(3.0 * neckY + 3.0 * t + beat), wind);
    var taper: f32 = smoothstep(-1.01, -0.31, q.y);
    var v: vec2f = vec2f(q.x - abs(axis), q.y - 0.423);
    var hood: f32 = 0.093 * taper + (0.174 + 0.51 * breath) * bell(v.y * 4.4);
    var shell: f32 = max(abs(v.x) - hood, max(-0.887 - q.y, v.y - 0.338 + 0.83 * abs(v.x)));
    var a: f32 = angleOf(v);
    var r: f32 = length(v);
    var texturePhase: f32 = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    var lace: f32 = cell(4.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    var lit: f32 = pulse(9.0 * a + t + 3.0 * r);
    var skin: vec3f = pigment(0.09 * cos(texturePhase)) * (0.26 + 0.52 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    col *= smoothstep(-0.013, 0.0, shell);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    var inside: f32 = 1.0 - smoothstep(-0.033, 0.0, shell);
    var scales: f32 = cell(13.0 * v.y + 0.17 * cos(48.0 * v.x) - 2.0 * t / TAU);
    var across: f32 = v.x / max(0.033, hood);
    var plates: f32 = cell(3.13 * across + 0.47 * cos(39.07 * q.y - t));
    var bevel: f32 = bell(9.7 * (abs(plates) + 0.53 * abs(scales) - 0.441));
    var emerald: f32 = relief(vec2f(5.41 * across, 38.1 * q.y));
    col += inside * (bronze * bevel * (0.076 + 0.73 * emerald) + indigo * (0.33 + 0.73 * treble) * bell(5.11 * (across - 0.48)));
    var mane: f32 = smoothstep(0.21, 0.37, q.y) * (1.0 - smoothstep(0.48, 0.73, q.y));
    var feather: f32 = abs(v.x) - hood + 0.063 - 0.131 * mane * pulse(69.0 * q.y - 5.0 * t);
    col += neon(feather, 0.009, 0.63) * mane;
    col += neon(scales, 0.058, 0.263) * inside;
    // Shade each ribbon on its own continuous coordinate. Change which one
    // passes in front while they are apart, before the next overlap.
    var front: f32 = smoothstep(-0.62, 0.62, cos(7.6 * q.y - 4.0 * t));
    var crossing: f32 = (1.0 - smoothstep(-0.402, -0.066, q.y)) * smoothstep(-0.98, -0.644, q.y);
    var right: f32 = braidPoint.x - axis;
    var left: f32 = braidPoint.x + axis;
    var rightCover: f32 = 1.0 - smoothstep(hood, hood + 0.034, abs(right));
    var leftCover: f32 = 1.0 - smoothstep(hood, hood + 0.034, abs(left));
    var width: f32 = max(0.006, hood);
    var rightSkin: vec3f = enamel(right, width, 0.144, t + 9.0 * q.y);
    var leftSkin: vec3f = enamel(left, width, 0.144, t + 9.0 * q.y);
    var nearSkin: vec3f = mix(leftSkin * leftCover, rightSkin * rightCover, front);
    col = col * (1.0 - crossing * mix(leftCover, rightCover, front)) + crossing * nearSkin;
    var lens: vec2f = v - vec2f(0.054 * cos(3.0 * t), 0.093);
    var iris: f32 = length(lens) * 1.11;
    var spoke: f32 = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    var pupil: f32 = 0.033 + 0.029 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3f(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2f(0.016, 0.033)));

    var fork: f32 = abs(v.x - 0.021 * cos(9.0 * t)) - 0.29 * (v.y - 0.31);
    col += neon(fork, 0.006, 0.72) * smoothstep(0.312, 0.361, v.y) * (1.0 - smoothstep(0.412, 0.47, v.y)) * pulse(9.0 * t);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
