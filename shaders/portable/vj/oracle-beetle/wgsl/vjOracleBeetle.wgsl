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

    // The elytra rise from the shoulders. Thin hindwings beat behind them.
    var trunk: f32 = p.y + 0.148 * sin(3.0 * p.x + t);
    var leaf: f32 = abs(p.x) + 0.33 * cos(2.0 * trunk - t) + 0.114 * sin(6.0 * trunk + 2.0 * t);
    var veins: f32 = cell(2.52 * trunk - 1.79 * leaf - 2.0 * t / TAU);
    col = pigment(0.217 + 0.067 * cos(4.0 * leaf)) * (0.24 + 0.33 * bell(13.0 * veins)) * bell(2.7 * (leaf - 1.19));
    var pollenUV: vec2f = p * vec2f(2.41, 1.69) + vec2f(0.38 * sin(t), 0.29 * cos(t));
    var pollen: f32 = relief(pollenUV);
    var sunSpot: f32 = relief(vec2f(6.37 * p.x + 1.59 * p.y + 0.67 * cos(t), 0.77 * p.y + pollen));
    var leafDust: f32 = grit(pollenUV * 13.7 + vec2f(0.47 * sin(t), 1.33 * cos(t)));
    var honey: vec3f = mix(pigment(0.944), vec3f(1.0, 0.91, 0.79), 0.147);
    var forest: vec3f = mix(pigment(0.364), vec3f(0.83, 0.94, 1.0), 0.093);
    var canopy: vec3f = forest * (0.076 + 0.58 * pollen * pollen);
    canopy += honey * (sunSpot * sunSpot + 1.86 * smoothstep(0.84, 0.97, leafDust)) * (0.117 + pollen);
    // Swelling leaves overlap in the backlit canopy.
    for (var leafIndex: i32 = 0; leafIndex < 3; leafIndex++) {
        var rank: f32 = f32(leafIndex);
        var bank: f32 = 0.071 + 0.058 * rank;
        var swivel: f32 = 0.538 + 0.169 * sin(rank * 4.29 + t) + 0.079 * sin(t + rank);
        var spray: vec2f = p + bank * vec2f(sin(t + rank), 0.44 * cos(t));
        spray = cos(swivel) * spray + sin(swivel) * vec2f(-spray.y, spray.x);
        var row: f32 = spray.x * (3.7 - 0.61 * rank) + 7.13 * rank + 0.13 * sin(3.74 * spray.y + t + rank);
        var stalk: f32 = cell(row);
        var variety: f32 = sin(floor(row + 0.5) * 13.91 + rank);
        var grow: f32 = (spray.y + 1.34) / (1.69 + 0.79 * variety + 0.34 * cos(2.0 * t + variety));
        var ear: f32 = cell(4.92 * grow - 0.59 * abs(stalk) + 0.19 * variety * sign(stalk));
        var blade: f32 = length(vec2f((abs(stalk) - 0.209) * 0.78, ear * 1.53)) - 0.176;
        var skinD: f32 = min(blade, abs(stalk) - 0.021);
        var skinCover: f32 = (1.0 - smoothstep(-0.019, 0.016, skinD)) * (1.0 - smoothstep(0.949, 1.04, grow));
        var venation: f32 = bell(17.5 * cell(34.0 * grow - 3.61 * abs(stalk) - 2.37 * abs(ear)));
        var glint: f32 = ridge(cos(9.73 * stalk + 4.23 * ear - 2.47 * variety + t));
        var frond: vec3f = forest * (0.133 + 0.24 * venation + 0.38 * glint + bell(43.2 * ear) * 0.16);
        frond += honey * bell(48.67 * skinD) * (0.137 + 0.78 * glint);
        var nectar: f32 = length(vec2f(stalk, 4.27 * (grow - 0.903)));
        frond += honey * (0.41 + 1.64 * glint) * bell(9.67 * nectar);
        var hazeLeaf: f32 = 1.0 / (1.0 + 0.28 * rank * rank);
        frond *= (0.57 + sunSpot) * (0.137 + 0.76 * hazeLeaf);
        canopy = mix(canopy, frond, 0.83 * skinCover);
    }
    var rayLight: f32 = bell(3.11 * (p.y - 0.667 - 0.26 * p.x)) * smoothstep(0.268, 0.801, sunSpot);
    canopy += honey * rayLight * (0.22 + pollen);
    col += canopy;
    var flight: f32 = pulse(3.0 * t - 1.83);
    var flutter: f32 = sin(16.0 * t + 0.48 * sin(3.0 * t));
    var frame: vec2f = rot(p - vec2f(0.18 * cos(t), 0.073 * sin(3.0 * t)), 0.136 * sin(2.0 * t));
    var q: vec2f = vec2f(abs(frame.x), frame.y);
    var breath: f32 = sin(4.0 * t) * 0.049 + 0.116 * bass;
    var beat: f32 = 0.082 + 0.927 * flight + 0.184 * mid;
    var wing: vec2f = rot(q - vec2f(0.142, 0.237), 0.43 - 0.33 * flutter);
    wing = vec2f(wing.x / (0.386 + 0.612 * flight), wing.y);
    var film: f32 = length((wing - vec2f(0.659, 0.0)) * vec2f(0.34, 1.06)) - 0.242;
    var fibre: f32 = cell(11.0 * wing.y - 1.48 * wing.x);
    col += flight * (neon(film, 0.011, 0.352) + (1.0 - smoothstep(-0.016, 0.0, film)) * pigment(0.37) * (0.35 + 0.88 * bell(13.0 * fibre)));
    var v: vec2f = rot(q - vec2f(0.166, 0.407), -1.13 * beat);
    v += vec2f(-0.096, 0.475);
    var shell: f32 = length(v * vec2f(1.83, 0.814)) - 0.467 - 0.274 * breath;
    var a: f32 = angleOf(v);
    var r: f32 = length(v);
    var texturePhase: f32 = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    var lace: f32 = cell(4.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    var lit: f32 = pulse(9.0 * a + t + 3.0 * r);
    var skin: vec3f = pigment(0.09 * cos(texturePhase)) * (0.15 + 0.33 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    var chitin: f32 = relief(v * vec2f(28.3, 12.7));
    var gleam: f32 = ridge(cos(13.0 * v.x + 7.8 * v.y + 2.3 * chitin - 2.0 * t));
    var sockets: f32 = bell(9.57 * cell(11.37 * v.y + 0.14 * sin(19.3 * v.x))) * bell(8.2 * cell(18.3 * v.x));
    skin *= 0.72 + 0.49 * chitin;
    skin += honey * (0.13 + 0.76 * gleam + 0.63 * sockets) * (chitin + 0.36);
    skin += forest * bell(21.62 * (shell + 0.153)) * (1.07 + 0.72 * sockets);
    col *= smoothstep(-0.011, 0.0, shell);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    var inside: f32 = 1.0 - smoothstep(-0.033, 0.0, shell);
    var abdomen: f32 = length((q + vec2f(0.0, 0.094)) * vec2f(1.95, 0.72)) - 0.405;
    var bead: f32 = length(vec2f(q.x, cell(q.y * 6.0) / 6.0));
    var scaleY: f32 = cell(q.y * 6.21 + q.x * q.x * 3.37);
    var groove: f32 = bell(13.1 * scaleY);
    var gloss: f32 = ridge(cos(17.8 * q.x + 1.23 * scaleY - 3.0 * t));
    var thorax: vec3f = forest * (0.087 + 0.51 * gloss) + honey * (0.43 * groove + 0.11 * sunSpot);
    col = mix(col, thorax, (1.0 - inside) * (1.0 - smoothstep(-0.017, 0.0, abdomen)));
    col += (enamel(abdomen, 0.024, 0.24, q.y + t) + enamel(bead - 0.052, 0.016, 0.29, t + q.y * 9.0) * (1.0 - smoothstep(0.47, 0.59, abs(q.y)))) * (1.0 - inside);
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i) - 1.0;
        var knee: vec2f = vec2f(0.747 + 0.147 * cos(5.0 * t + k * 2.1), 0.433 * k + 0.088 * sin(5.0 * t + k * 2.1));
        var leg: f32 = min(segment(q, vec2f(0.16, 0.12 * k), knee), segment(q, knee, vec2f(0.927 - k * 0.25 + 0.123 * cos(5.0 * t + 2.1 * k), k * 0.673 - 0.084 + 0.13 * sin(5.0 * t + 2.1 * k))));
        col += (neon(leg, 0.012, 0.084) + neon(length(q - knee), 0.032, 0.23)) * (1.0 - inside);
    }
    col += enamel(length((q - vec2f(0.0, 0.53)) * vec2f(0.82, 1.27)) - 0.251, 0.04, 0.083, t);
    col += neon(cell(v.x * 11.0 + 0.14 * sin(v.y * 7.0)), 0.043, 0.18) * inside * 0.42;
    var lens: vec2f = q - vec2f(0.146, 0.589);
    var iris: f32 = length(lens) * 1.37;
    var spoke: f32 = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    var pupil: f32 = 0.033 + 0.029 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3f(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2f(0.016, 0.033)));

    // Close leaves drift in front of the subject.
    for (var leafIndex: i32 = 3; leafIndex < 5; leafIndex++) {
        var rank: f32 = f32(leafIndex);
        var bank: f32 = 0.071 + 0.058 * rank;
        var swivel: f32 = 0.538 + 0.169 * sin(rank * 4.29 + t) + 0.847 * sin(t + rank);
        var spray: vec2f = p + bank * vec2f(sin(t + rank), 0.44 * cos(t));
        spray = cos(swivel) * spray + sin(swivel) * vec2f(-spray.y, spray.x);
        var row: f32 = spray.x * (3.7 - 0.61 * rank) + 7.13 * rank + 0.13 * sin(3.74 * spray.y + t + rank);
        var stalk: f32 = cell(row);
        var variety: f32 = sin(floor(row + 0.5) * 13.91 + rank);
        var grow: f32 = (spray.y + 1.34) / (1.69 + 0.79 * variety + 0.34 * cos(2.0 * t + variety));
        var ear: f32 = cell(4.92 * grow - 0.59 * abs(stalk) + 0.19 * variety * sign(stalk));
        var blade: f32 = length(vec2f((abs(stalk) - 0.209) * 0.78, ear * 1.53)) - 0.176;
        var skinD: f32 = min(blade, abs(stalk) - 0.021);
        var skinCover: f32 = (1.0 - smoothstep(-0.019, 0.016, skinD)) * (1.0 - smoothstep(0.949, 1.04, grow));
        var venation: f32 = bell(17.5 * cell(34.0 * grow - 3.61 * abs(stalk) - 2.37 * abs(ear)));
        var glint: f32 = ridge(cos(9.73 * stalk + 4.23 * ear - 2.47 * variety + t));
        var frond: vec3f = forest * (0.133 + 0.24 * venation + 0.38 * glint + bell(43.2 * ear) * 0.16);
        frond += honey * bell(48.67 * skinD) * (0.137 + 0.78 * glint);
        var nectar: f32 = length(vec2f(stalk, 4.27 * (grow - 0.903)));
        frond += honey * (0.41 + 1.64 * glint) * bell(9.67 * nectar);
        var hazeLeaf: f32 = 1.0 / (1.0 + 0.28 * rank * rank);
        frond *= (0.57 + sunSpot) * (0.137 + 0.76 * hazeLeaf);
        col = mix(col, frond, skinCover * smoothstep(0.74, 1.33, length(p * vec2f(0.82, 0.99))));
    }
    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
