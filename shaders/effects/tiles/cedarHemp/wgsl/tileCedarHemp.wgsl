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

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
}

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn noise2(p: vec2f) -> f32 {
    let a = vec2i(floor(p));
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(a), hash21(a + vec2i(1, 0)), u.x);
    var c: f32 = mix(hash21(a + vec2i(0, 1)), hash21(a + vec2i(1)), u.x);
    return mix(b, c, u.y);
}

fn seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    var d: vec2f = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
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

fn hexCell(point: vec2f) -> vec2f {
    var period: vec2f = vec2f(1.0, 1.73205081);
    var a: vec2f = wrap2(point / period) * period;
    var b: vec2f = wrap2(point / period - vec2f(0.5)) * period;
    return mix(a, b, step(dot(b, b), dot(a, a)));
}

fn hexRadius(point: vec2f) -> f32 {
    var v: vec2f = abs(point);
    return max(v.x, dot(v, vec2f(0.5, 0.8660254)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var g: vec2f = 1.324 * p;
    var q: vec2f = hexCell(g);
    var w: f32 = 1.324 * px();
    var a: f32 = angleOf(q);
    var r: f32 = length(q);
    var sector: f32 = floor(6.0 * a / TAU + 0.5);
    var v: vec2f = rot(q, -sector * PI / 3.0);
    var b: vec2f = abs(v);
    var lean: f32 = 0.131 * travelAmount() * sin(2.0 * t + sector * PI + (g.x - q.x) * TAU / 3.0 + 0.94 * sin(1.81 * (g.y - q.y) - t));
    var joint: vec2f = vec2f(0.333 + lean, 0.0);
    var spine: f32 = seg(b, vec2f(0.0), vec2f(0.5, 0.288675));
    var limb: f32 = seg(b, joint, vec2f(0.5, 0.288675));
    var branch: f32 = min(limb, seg(b, vec2f(0.0), joint));
    var rim: f32 = 0.5 - hexRadius(q);
    var cut: f32 = min(min(rim, spine), branch + 0.009) - 0.011 - 0.019 * shape;
    var grain: f32 = noise2(v * vec2f(12.1, 129.1));
    var fleck: f32 = noise2(q * vec2f(211.0, 83.3));
    var sun: f32 = pulse(PI * g.x + 3.6275987 * g.y + 2.0 * t);
    var paper: vec3f = mix(vec3f(0.746, 0.537, 0.334), vec3f(1.0, 0.899, 0.651), 0.47 * pulse(6.0 * a + 1.62 * travelAmount() * sin(t - 1.68 * g.y + 7.2 * r)) + 0.53 * sun);
    paper += vec3f(0.087, 0.104, 0.089) * (fleck - 0.5);
    paper *= 1.0 - relief * 0.61 * bell(cut * 44.0);
    var tint: vec3f = vec3f(0.119, 0.398, 0.349);
    var inset: f32 = aa(v.x - joint.x, w) * (0.209 + 0.791 * abs(sin(sector * PI * 0.5)));
    paper = mix(paper, tint, 0.607 * inset);
    var wood: vec3f = mix(vec3f(0.176, 0.068, 0.031), vec3f(0.474, 0.211, 0.087), 0.67 * grain + 0.313 * sun);
    wood += vec3f(0.601, 0.393, 0.204) * relief * bell(203.7 * (cut + 0.008));
    var col: vec3f = mix(paper, wood, aa(cut, w));
    return mix(col, vec3f(0.213, 0.077, 0.043), aa(r - 0.031, w));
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
