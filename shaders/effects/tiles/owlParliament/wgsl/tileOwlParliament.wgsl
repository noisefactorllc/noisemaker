const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
fn nmP3ToWorking(c: vec3f) -> vec3f {
    var m: vec3f = abs(c);
    var decoded: vec3f = sign(c) * select(pow((m + vec3f(0.055)) / 1.055, vec3f(2.4)), m / 12.92, m <= vec3f(0.04045));
    var rgb: vec3f = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * select(1.055 * pow(m, vec3f(1.0 / 2.4)) - vec3f(0.055), m * 12.92, m <= vec3f(0.0031308));
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> relief: f32;
@group(0) @binding(7) var<uniform> motion: f32;
@group(0) @binding(8) var<uniform> hueRotation: f32;
@group(0) @binding(9) var<uniform> tileOffset: vec2f;

const TAU: f32 = 6.28318530718;

const PI: f32 = 3.14159265359;
fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn angleOf(p: vec2f) -> f32 {
    return atan2(p.y, p.x + 0.0000001);
}

fn aa(dist: f32, width: f32) -> f32 {
    var w: f32 = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn inlayEye(base: vec3f, pos: vec2f, size: f32, shell: vec3f, w: f32) -> vec3f {
    var r: f32 = length(pos);
    var ink: vec3f = vec3f(0.042, 0.053, 0.071);
    var iris: vec3f = mix(base, ink, aa(r - size * 1.14, w));
    iris = mix(iris, shell, aa(r - size * 0.94, w));
    iris = mix(iris, ink, aa(r - size * 0.55, w));
    var shine: f32 = length(pos - size * vec2f(-0.19, 0.31));
    var detail: vec3f = mix(iris, vec3f(1.0), aa(shine - 0.187 * size, w));
    return mix(base, detail, smoothstep(0.0, w, size));
}

fn owlVertex(id: f32, t: f32) -> f32 {
    return 0.5 * id + 0.076 * travelAmount() * cos(PI * id / 3.0 - 2.0 * t);
}

fn owlBand(center: f32, front: f32) -> f32 {
    var ramp: f32 = 9.0 - 36.0 * abs(cell((center - 9.0) / 36.0));
    return clamp(0.493 + 0.102 * (ramp - front), 0.0, 1.0);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var plane: vec2f = p * vec2f(1.847, 2.131);
    var w: f32 = px() * 2.131;
    var front: f32 = 1.081 * travelAmount() * sin(t + 0.49 + 0.45 * sin(2.0 * t));

    // The half-period identifies a single edge between two opposite triangles.
    var nearID: f32 = floor(2.0 * plane.x + 0.5);
    var halfID: f32 = nearID - 1.0 + step(owlVertex(nearID, t), plane.x);
    var left: f32 = owlVertex(halfID, t);
    var right: f32 = owlVertex(halfID + 1.0, t);
    var edgeID: f32 = halfID + 0.5;
    var rank: f32 = owlBand(edgeID, front);
    var side: f32 = 2.0 * fract(halfID * 0.5);
    var z: f32 = (plane.x - left) / (right - left);
    var u: f32 = mix(z, 1.0 - z, side);
    var peak: f32 = smoothstep(0.281, 0.889, rank);
    var flare: f32 = (0.096 + 0.054 * travelAmount() * cos(2.0 * t + PI * edgeID)) * peak;
    var baseBend: f32 = flare * sin(TAU * u);
    var y: f32 = plane.y + baseBend;
    var row: f32 = floor(y + 0.5);
    var v: f32 = y - row;
    var zig: f32 = smoothstep(0.0, 0.251, rank) * (1.0 - smoothstep(0.326, 0.644, rank));
    var fold: f32 = smoothstep(0.261, 0.854, rank);
    var elbow: f32 = max(0.0, 1.0 - abs(abs(v) - 0.213) * 4.691) * sign(v);
    var rhythm: f32 = PI * row + 2.0 * t + PI * edgeID;
    var cut: f32 = 0.5 + v + 0.199 * zig * elbow;
    cut += fold * ((0.117 + 0.031 * travelAmount() * cos(rhythm)) * sin(TAU * v) - 0.037 * sin(2.0 * TAU * v) * (1.0 - 4.0 * v * v));
    var inverted: f32 = step(cut, u);
    var dir: f32 = 1.0 - 2.0 * inverted;
    var center: f32 = 0.5 * (halfID + abs(side - inverted));
    var edge: f32 = min(0.5 - abs(v), 0.461 * abs(u - cut));
    var stage: f32 = owlBand(2.0 * center, front);
    var growth: f32 = smoothstep(0.029, 0.416, stage);
    var late: f32 = stage - 0.047 * inverted;
    var twin: f32 = smoothstep(0.263, 0.719, late);
    var eye: f32 = smoothstep(0.457, 0.849, late);
    var plume: f32 = smoothstep(0.593, 0.904, late);
    var cycle: f32 = 2.0 * t - PI * (row + center) + 1.31 * cos(t - 1.82 * row + 0.83 * center);
    var lift: f32 = 0.027 * plume * travelAmount() * sin(cycle);
    var local: vec2f = vec2f((u - inverted) * 0.5 * (1.0 - 2.0 * side), dir * (v - baseBend * 0.84));
    var q: vec2f = vec2f(abs(local.x), (local.y + lift) * 0.861);

    var ink: vec3f = vec3f(0.077, 0.048, 0.112);
    var ochre: vec3f = vec3f(0.966, 0.53, 0.091);
    var bone: vec3f = vec3f(1.0, 0.913, 0.716);
    var col: vec3f = mix(vec3f(0.217, 0.128, 0.226), vec3f(0.922, 0.556, 0.143), inverted);
    var liner: f32 = abs(edge - 0.071 * growth) - 0.011;
    col = mix(col, mix(bone, ink, inverted), aa(liner, w) * growth * (1.0 - 0.947 * plume));
    var vane: f32 = abs(cell(q.y * 5.7 - 2.143 * q.x + 0.091 * travelAmount() * sin(cycle)));
    var scallop: f32 = cell(5.47 * q.y + 1.31 * cell(8.14 * q.x) * cell(8.14 * q.x));
    var wing: f32 = q.x - 0.181 - 0.414 * q.y + 0.031 * travelAmount() * sin(cycle + q.y * 6.1);
    col += bone * 0.323 * plume * mix(bell(8.91 * scallop), bell(6.67 * vane), smoothstep(-w, w, wing));
    col = mix(col, ink, aa(abs(wing) + 0.013 - 0.027 * plume, w));
    col = mix(col, ochre, aa(abs(wing - 0.071) + 0.017 - 0.031 * plume, w));

    // A lozenge splits into paired lenses, then an iris grows inside each.
    var lens: vec2f = q - vec2f(0.156 * twin, 0.159);
    var corner: f32 = 0.864 * (abs(lens.x) + abs(lens.y));
    var octagon: f32 = max(max(abs(lens.x), abs(lens.y)), 0.818 * corner);
    var medallion: f32 = mix(mix(corner, octagon, twin), length(lens), eye);
    var radius: f32 = (0.121 + shape * 0.047 + 0.027 * travelAmount() * sin(cycle) * (1.0 - eye)) * growth;
    var fringe: f32 = 0.009 * plume * cos(16.0 * angleOf(lens));
    col = mix(col, bone, aa(medallion - radius + fringe + 0.011 * (1.0 - growth), w));
    col = mix(col, ink, aa(abs(medallion - radius * 0.749) - 0.021 * twin + 0.013 * (1.0 - twin), w));
    var beak: f32 = max(q.x - 0.046 - q.y * 0.263, q.y - 0.064);
    col = mix(col, ochre, aa(beak + 0.071 * (1.0 - twin), w));
    var gaze: vec2f = lens - vec2f(0.028 * sign(local.x) * travelAmount() * sin(cycle), 0.018 * travelAmount() * cos(t));
    col = inlayEye(col, gaze, 0.077 * eye, ochre, w);
    var brow: f32 = abs(q.y - 0.257 + 0.024 * travelAmount() * cos(cycle) - q.x * 0.251) + q.x * 0.093 - 0.053 * plume;
    col = mix(col, ink, aa(brow + 0.014 * (1.0 - plume), w));
    col += bone * relief * 0.247 * bell((edge - 0.034) * 67.1);
    col *= 1.0 - relief * 0.613 * bell(21.7 * edge);
    return mix(col, ink, aa(edge - 0.011, w));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * (position.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    var color: vec3f = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    var axis: vec3f = vec3f(0.57735026919);
    var a: f32 = TAU * (hueRotation / 360.0);
    var shifted: vec3f = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { return vec4f(nmP3ToWorking(shifted), 1.0); }
    return vec4f(clamp(shifted, vec3f(0.0), vec3f(1.0)), 1.0);
}
