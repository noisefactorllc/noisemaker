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

    // Hot gilded smoke inside a field of broken, counterturning temple rings.
    var sun: f32 = length(p);
    var theta: f32 = angleOf(p);
    var sigil: f32 = cell(sun * 4.2 - 2.0 * t / TAU + 0.14 * sin(9.0 * theta + t));
    var occult: f32 = ridge(sin(12.0 * theta + 5.0 * t + 3.0 * sin(3.0 * theta - t)));
    col = (pigment(0.54) * (0.3 + 0.61 * occult) * bell(3.0 * (sun - 0.81)) + pigment(0.68) * (0.08 + 0.88 * occult) * bell(25.0 * sigil));
    // The far vault refracts the central light through successive layers of vapour.
    var radial: f32 = length(p);
    var bearing: f32 = angleOf(p);
    var spiralFlow: f32 = 0.43 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    var sootUV: vec2f = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2f(-p.y, p.x));
    var soot: f32 = relief(sootUV);
    var patina: f32 = relief(4.86 * sootUV + vec2f(1.29 * soot));
    var fume: f32 = bell(13.5 * (soot + 0.26 * patina - 0.71));
    var beam: f32 = ridge(cos(7.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    var bronze: vec3f = mix(pigment(0.583), vec3f(1.0, 0.95, 0.66), 0.18);
    var indigo: vec3f = mix(pigment(0.129), vec3f(0.86, 0.91, 1.0), 0.083);
    var descent: f32 = bell(1.79 * (radial - 1.123));
    var vault: vec3f = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.21 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Fluted basalt pillars and hammered gold across the receding halls.
    for (var wall: i32 = 0; wall < 3; wall++) {
        var plane: f32 = f32(wall);
        var run: f32 = 0.91 + plane * 0.33 + 0.089 * sin(t + plane);
        var faceX: f32 = abs(p.x + 0.127 * cos(t + plane)) - run;
        var slopeX: f32 = faceX - (0.09) * p.y * p.y;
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
    var face: vec2f = rot(p - vec2f(0.103 * sin(2.0 * t), 0.062 * sin(3.0 * t)), 0.09 * sin(2.0 * t + 2.0));
    face += vec2f(0.137 * sin(2.0 * t) * face.y, 0.0);
    var q: vec2f = vec2f(abs(face.x), face.y);
    // Articulated shoulder scales slide over the lower colonnade.
    var mantle: vec2f = q - vec2f(0.19, -0.119 + 0.044 * sin(3.0 * t));
    var armour: f32 = length(mantle * vec2f(0.72, 1.0));
    var sweep: f32 = angleOf(vec2f(-mantle.y, mantle.x));
    var lamella: f32 = cell(4.21 * sweep + 0.61 * armour);
    var tier: f32 = 4.81 * armour + 0.17 * sin(2.0 * t + sweep) + 0.29 * abs(lamella);
    var lamina: f32 = cell(tier);
    var guard: f32 = max(max(mantle.y + 0.116 + 0.22 * mantle.x, armour - 1.29), abs(sweep) - 1.03);
    var lip: f32 = min(0.5 - abs(lamella), 0.5 - abs(lamina));
    var polish: f32 = ridge(cos(6.43 * sweep + 1.27 * lamina - t));
    var armourColor: vec3f = indigo * (0.054 + 0.53 * polish) * (0.261 + patina);
    armourColor += bronze * (0.19 + 0.86 * polish) * (bell(18.1 * lip) + 1.23 * bell(13.07 * length(vec2f(lamella, lamina + 0.29))));
    col = mix(col, armourColor, 1.0 - smoothstep(-0.02, 0.013, guard));
    col += bronze * bell(116.0 * guard) * (0.213 + 0.89 * polish);
    var beat: f32 = 0.19 * cos(4.0 * t) + 0.29 * bass;
    var hinge: f32 = 0.123 * sin(4.0 * t) + 0.103 * bass;
    var horn: vec2f = rot(q - vec2f(0.49, 0.35), -hinge) - vec2f(0.38, 0.534);
    var hook: f32 = length(horn * vec2f(1.07, 1.0)) - 0.59;
    var reach: f32 = smoothstep(-0.41, 0.55, horn.x);
    var spread: f32 = 0.021 + 0.121 * (1.0 - reach);
    var hornEdge: f32 = max(abs(hook) - spread, max(-0.409 - horn.x, horn.y + 0.113 + 0.44 * abs(hook)));
    var rings: f32 = 39.0 * angleOf(horn) - 5.0 * t;
    col *= smoothstep(-0.023, 0.0, hornEdge);
    col += enamel(hornEdge, 0.009, 0.55, 11.0 * q.x - 4.0 * t);
    col += pigment(0.56 + 0.043 * cos(rings)) * (0.18 + 0.97 * pulse(rings)) * (1.0 - smoothstep(-0.016, 0.0, hornEdge));
    var v: vec2f = vec2f(q.x - 0.37 - q.y * 0.25 - 0.32 * q.y * q.y, q.y + 0.09);
    var shell: f32 = max(abs(v.x) + 0.39 * abs(v.y) - 0.444 - 0.09 * beat, abs(v.y) - 0.574 - beat * 0.14);
    var inside: f32 = 1.0 - smoothstep(-0.021, 0.0, shell);
    var cut: f32 = abs(v.x + 0.21 * sin(3.0 * v.y)) - 0.65 * abs(v.y);
    var spec: f32 = ridge(cos(7.0 * cut + 4.0 * v.y - 3.0 * t));
    var lacquer: vec3f = pigment(0.154 + 0.1 * sin(10.0 * cut + 2.0 * t)) * (0.12 + 0.75 * spec);
    lacquer += pigment(0.59) * bell(18.0 * cell(cut * 4.6 + 0.18 * sin(7.0 * q.y - t))) * (0.12 + 0.62 * treble);
    var maskUV: vec2f = v * vec2f(0.76, 1.21);
    var hammered: f32 = relief(maskUV * 26.73);
    var cheek: f32 = q.x - 0.361 - 0.46 * v.y - 0.19 * sin(5.1 * v.y);
    var inset: f32 = length(vec2f(cheek, 0.75 * (v.y + 0.163))) + 0.06 * hammered;
    var wire: f32 = cell(7.81 * inset + 0.215 * cos(16.0 * v.y - 2.0 * t));
    lacquer *= 0.53 + hammered;
    lacquer += bronze * (0.174 + 0.64 * spec) * bell(12.0 * wire);
    lacquer += pigment(0.486) * (0.17 + 0.78 * hammered * hammered) * bell(23.0 * (inset - 0.211));
    lacquer += bronze * smoothstep(0.53, 0.89, hammered) * bell(18.3 * (shell + 0.11));
    var brow: f32 = abs(v.y - 0.231 - 0.39 * v.x) - 0.073 + 0.57 * v.x * v.x;
    var cheekPlate: f32 = abs(v.y + 0.23 - 0.211 * v.x) - 0.057 + v.x * v.x * 0.31;
    var reliefEdge: f32 = min(cheekPlate, brow);
    lacquer *= 0.69 + 0.37 * smoothstep(-0.031, 0.092, reliefEdge);
    lacquer += bronze * (bell(74.0 * reliefEdge) + 0.31 * bell(39.3 * (reliefEdge + 0.041))) * (0.29 + 1.19 * hammered);
    lacquer += pigment(0.422) * bell(21.0 * (v.y + 0.131 - 0.45 * v.x)) * (0.36 + 0.39 * hammered);
    col = mix(col, lacquer, inside);
    col += enamel(shell, 0.021, 0.58, t + 9.0 * v.x);
    col += enamel(segment(q, vec2f(0.0, 0.185), vec2f(0.0, -0.48)) - 0.052, 0.029, 0.59, 4.0 * t + 6.0 * q.y);
    var featherY: f32 = -q.y - 0.393 - 0.036 * sin(4.0 * t + q.x * 8.3);
    var featherX: f32 = q.x + 0.093 * featherY * sin(3.0 * t);
    var tusk: f32 = max(abs(cell(featherX * 11.0)) - 0.398 + 1.06 * featherY, max(-featherY, featherY - 0.36 + 0.31 * featherX));
    var frill: f32 = smoothstep(0.056, 0.129, featherX) * (1.0 - smoothstep(0.351, 0.47, featherX));
    col += bronze * frill * (0.27 + ridge(cos(37.0 * featherY - 4.0 * t))) * (1.0 - smoothstep(0.0, 0.05, tusk));
    var gem: f32 = length(vec2f(q.x * 1.27, q.y - 0.347));
    col *= smoothstep(0.052, 0.098, gem);
    col += enamel(gem - 0.087, 0.016, 0.587, t + q.y * 12.0) + pigment(0.482) * 1.44 * bell(26.1 * gem);
    var blink: f32 = 1.0 - 0.963 * ridge(ridge(cos(3.0 * t - 2.13)));
    var lens: vec2f = rot(v, -0.41) - vec2f(0.0, 0.112);
    var opening: f32 = abs(lens.y) + 2.85 * lens.x * lens.x - 0.116 * blink;
    lens -= vec2f(sign(face.x) * (0.057 + 0.056 * mid) * sin(2.0 * t + 0.67 * sin(5.0 * t) + mid), 0.0);
    var iris: f32 = length(lens);
    var spokes: f32 = ridge(cos(32.0 * angleOf(lens) + 17.0 * iris - 3.0 * t));
    var pupil: f32 = length(lens * vec2f(1.66, 0.74)) - 0.049 - 0.022 * bass;
    var gaze: vec3f = pigment(0.49) * (0.34 + 2.1 * spokes) * bell(13.0 * iris) * smoothstep(-0.003, 0.003, pupil);
    gaze += neon(iris - 0.106, 0.008, 0.09) + vec3f(4.0 * bell(84.0 * length(lens - vec2f(0.026, 0.047))));
    col = mix(col, gaze, 1.0 - smoothstep(-0.011, 0.002, opening));
    col += neon(opening, 0.009, 0.42);

    // Temple incense curls around two wavering braziers.
    var coal: vec2f = vec2f(abs(p.x + 0.07 * sin(t)) - 1.36, p.y + 0.61);
    var flame: f32 = relief(vec2f(4.8 * coal.x + 0.7 * cos(2.0 * t), 4.3 * coal.y + 0.81 * sin(5.0 * t)));
    var smoke: f32 = coal.x + 0.22 * coal.y * sin(4.0 * t - 9.1 * coal.y) + 0.18 * (flame - 0.57);
    var torch: f32 = bell((10.71 + 10.32 * flame) * smoke) * smoothstep(-0.039, 0.034, coal.y);
    col += bronze * torch * (4.31 * flame * bell(5.43 * coal.y) + 0.59 * fume);
    var bowl: f32 = max(length(coal * vec2f(0.79, 1.21)) - 0.12, coal.y);
    var stand: f32 = min(bowl, max(abs(coal.x) - 0.033, coal.y + 0.041));
    col = mix(col, indigo * 0.081 + bronze * 0.76 * bell(113.1 * stand), 1.0 - smoothstep(-0.007, 0.006, stand));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
