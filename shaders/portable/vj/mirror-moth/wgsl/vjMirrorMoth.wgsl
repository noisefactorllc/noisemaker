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

    // Drift through a field of silk. Wing coordinates follow the projected hinge.
    var stream: f32 = p.y + 0.23 * sin(2.9 * p.x - 2.0 * t) + 0.2 * cos(4.1 * p.x + t);
    var silk: f32 = cell(4.2 * stream + 0.16 * sin(3.5 * stream + p.x - t));
    col = (pigment(0.22) * (0.023 + 0.14 * bell(2.6 * stream)) + pigment(0.73) * bell(4.4 * (stream - 0.43)) * (0.249 + 0.58 * bell(11.0 * silk)));
    var pollenUV: vec2f = p * vec2f(2.41, 1.69) + vec2f(0.38 * sin(t), 0.29 * cos(t));
    var pollen: f32 = relief(pollenUV);
    var sunSpot: f32 = relief(vec2f(6.37 * p.x + 1.59 * p.y + 0.67 * cos(t), 0.77 * p.y + pollen));
    var leafDust: f32 = grit(pollenUV * 13.7 + vec2f(0.47 * sin(t), 1.33 * cos(t)));
    var honey: vec3f = mix(pigment(0.137), vec3f(1.0, 0.91, 0.79), 0.147);
    var forest: vec3f = mix(pigment(0.648), vec3f(0.83, 0.94, 1.0), 0.093);
    var canopy: vec3f = forest * (0.076 + 0.58 * pollen * pollen);
    canopy += honey * (sunSpot * sunSpot + 1.86 * smoothstep(0.84, 0.97, leafDust)) * (0.117 + pollen);
    // Swelling leaves overlap in the backlit canopy.
    for (var leafIndex: i32 = 0; leafIndex < 3; leafIndex++) {
        var rank: f32 = f32(leafIndex);
        var bank: f32 = 0.071 + 0.058 * rank;
        var swivel: f32 = -0.291 + 0.169 * sin(rank * 4.29 + t) + 0.079 * sin(t + rank);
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
    // Moonlit honesty pods turn translucent along the screen edges.
    for (var bough: i32 = 0; bough < 3; bough++) {
        var m: f32 = f32(bough);
        var petal: vec2f = p - vec2f(0.19 * sin(t) + 1.36 * cos(3.51 * m + 0.41), 0.62 * cos(4.19 * m) - 0.11 * sin(t + m));
        var turn: f32 = angleOf(petal) + 0.147 * cos(t + m);
        var cycle: f32 = 5.0 * turn + 0.69 * sin(3.0 * turn - 2.0 * t);
        var size: f32 = length(petal);
        var radius: f32 = 0.213 + 0.169 * pulse(cycle) - 0.016 * m;
        var veinsLeaf: f32 = ridge(cos(17.0 * cycle + 2.17 * sin(13.0 * size)));
        var petalShell: f32 = size - radius + 0.031 * leafDust;
        var flesh: f32 = smoothstep(-0.24, -0.016, petalShell);
        var flower: vec3f = mix(forest, honey, 0.41 * flesh) * (0.17 + 0.35 * flesh + 0.37 * veinsLeaf);
        flower += honey * (0.39 * bell(27.0 * (size - 0.092)) + 1.61 * bell(83.1 * size));
        col = mix(col, flower, 0.81 * (1.0 - smoothstep(-0.01, 0.011, petalShell)));
        col += honey * bell(144.0 * petalShell) * (0.31 + 0.42 * sunSpot);
    }
    col *= 0.74 + 0.22 * sunSpot;
    var stroke: f32 = 9.0 * t + 0.57 * sin(3.0 * t);
    var bodySpace: vec2f = rot(p - vec2f(0.23 * sin(2.0 * t), 0.11 * cos(3.0 * t) - 0.042 * sin(stroke)), 0.14 * sin(2.0 * t + 1.4));
    var q: vec2f = vec2f(abs(bodySpace.x), bodySpace.y);
    var spread: f32 = 0.26 + 0.67 * pulse(stroke - 0.62 * q.x) + 0.12 * bass;
    var flap: f32 = 0.16 + (1.03 - 0.17 * bass) * (1.0 - spread);
    var wing: vec2f = rot(q - vec2f(0.054, 0.032), -0.17 - 0.21 * sin(stroke - 0.72 * q.x) - 0.11 * mid);
    wing = vec2f(wing.x / (cos(flap) * (0.76 + 0.28 * spread)), wing.y);
    wing -= vec2f(0.0, 0.13 * wing.x * sin(stroke + 0.43 - wing.x));
    var v: vec2f = wing - vec2f(0.625, 0.033);
    var a: f32 = angleOf(v);
    var fore: f32 = length(vec2f(v.x, 1.58 * (v.y - 0.21 * v.x))) - 0.634 - 0.062 * cos(3.0 * a) - 0.029 * sin(7.0 * a);
    var lower: vec2f = wing - vec2f(0.45, -0.37 + 0.082 * sin(stroke - 1.26));
    var hind: f32 = length(lower * vec2f(1.0, 1.24)) - 0.42 + 0.032 * cos(8.0 * angleOf(lower));
    var shell: f32 = max(min(fore, hind), -wing.x);
    var inside: f32 = 1.0 - smoothstep(-0.012, 0.0, shell);
    var veins: f32 = cell(2.74 * angleOf(wing) + 0.26 * sin(7.0 * wing.x + 3.2 * wing.y));
    var scales: f32 = cell(31.0 * length(wing) + 0.42 * cos(TAU * veins));
    var shine: f32 = ridge(cos(4.9 * wing.x + 3.0 * wing.y - 2.4 * spread + 3.0 * t));
    var wingColor: vec3f = pigment(0.08 + 0.12 * sin(2.0 * a) + 0.22 * shine) * (0.21 + 0.89 * spread + 0.82 * shine);
    wingColor *= (1.0 - 0.93 * bell(18.0 * veins)) * (0.64 + (0.47 + 0.62 * treble) * bell(6.0 * scales));
    wingColor += pigment(0.63) * (0.15 + 0.5 * spread) * bell((shell + 0.077) * 33.0);
    var powder: f32 = relief(wing * vec2f(38.63, 24.17));
    var stripe: f32 = bell(18.6 * cell(length(v) * 4.7 + 0.66 * veins + 0.12 * powder));
    var brilliant: f32 = smoothstep(0.66, 0.876, powder) * (0.31 + 1.16 * shine);
    wingColor *= 0.49 + 0.87 * powder;
    wingColor += honey * (brilliant + stripe * (0.23 + 0.64 * spread));
    wingColor += pigment(0.421) * 0.82 * bell(21.36 * (hind + 0.123));
    col *= 1.0 - 0.41 * bell(7.61 * shell);
    // Rust and charcoal bands separate scales from the pale pearl spots.
    var rimChord: f32 = cell(angleOf(wing) * 6.37 + 0.31 * length(wing));
    var spot: f32 = length(vec2f(rimChord * 0.144, shell + 0.058));
    var fleck: f32 = 1.0 - smoothstep(0.013, 0.024, spot);
    wingColor *= 0.19 + 0.81 * smoothstep(0.068, 0.143, -shell);
    wingColor += (honey + vec3f(0.94, 0.83, 0.63)) * fleck * (0.36 + 0.77 * spread);
    var subEye: f32 = length((lower + vec2f(0.064, 0.061)) * vec2f(1.21, 0.91));
    wingColor *= smoothstep(0.057, 0.102, subEye);
    wingColor += forest * 1.31 * bell(83.2 * (subEye - 0.089)) + honey * bell(127.1 * (subEye - 0.133));
    col = mix(col, wingColor, inside);
    col += enamel(shell, 0.012, 0.16, 5.0 * a - 4.0 * t);
    var lens: vec2f = (v - vec2f(0.14, 0.055)) * vec2f(0.83, 1.0);
    var iris: f32 = length(lens);
    col *= smoothstep(0.123, 0.18, iris);
    col += pigment(0.48) * bell((iris - 0.116) * 34.0) * (0.59 + 1.63 * pulse(18.0 * angleOf(lens) - 2.0 * t));
    col += neon(iris - 0.168, 0.006, 0.17) + vec3f(1.68 * bell(62.0 * length(lens - vec2f(0.023, 0.044))));
    var body: f32 = length(vec2f(q.x, 0.194 * q.y)) - 0.097 + 0.009 * sin(48.0 * q.y);
    col *= smoothstep(-0.023, 0.0, body);
    col += enamel(body, 0.012, 0.08, t + 8.0 * q.y) + pigment(0.35) * bell(34.0 * q.x) * bell(3.6 * q.y);
    var velvet: f32 = grit(q * vec2f(38.6, 62.1));
    var fur: f32 = bell(31.47 * (q.x - 0.053 + 0.017 * velvet));
    col += honey * (0.12 + 0.96 * velvet) * fur * (1.0 - smoothstep(-0.018, 0.006, body));
    var head: f32 = length(q - vec2f(0.0, 0.401));
    col += enamel(head - 0.071, 0.027, 0.111, stroke);
    col += vec3f(1.31 * bell(73.24 * length(q - vec2f(0.052, 0.432))));
    var feeler: vec2f = vec2f(q.x, q.y + 1.24 * q.x * q.x);
    var tip: vec2f = vec2f(0.35 + 0.068 * sin(5.0 * t), 0.81 + 0.033 * sin(stroke));
    col += neon(segment(feeler, vec2f(0.0, 0.402), tip), 0.006, 0.18) + neon(length(feeler - tip), 0.018, 0.28);

    // Close leaves drift in front of the subject.
    for (var leafIndex: i32 = 3; leafIndex < 5; leafIndex++) {
        var rank: f32 = f32(leafIndex);
        var bank: f32 = 0.071 + 0.058 * rank;
        var swivel: f32 = -0.291 + 0.169 * sin(rank * 4.29 + t) + 0.847 * sin(t + rank);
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
