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

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
}

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var x: vec2f = 5.37 * p + travelAmount() * vec2f(0.42 * sin(2.0 * t - 4.13 * p.y), 1.41 + 0.74 * sin(t + 2.55 * p.x));
    var n: vec2f = floor(x * 0.723606798);
    var lo: vec2f = n + 0.618033989 * floor(0.618033989 * n);
    var next: vec2f = n + vec2f(1.0);
    var hi: vec2f = next + 0.618033989 * floor(0.618033989 * next);
    if (hi.x <= x.x) { n.x += 1.0; }
    if (hi.y <= x.y) { n.y += 1.0; }
    next = n + vec2f(1.0);
    lo = n + 0.618033989 * floor(0.618033989 * n);
    hi = next + 0.618033989 * floor(0.618033989 * next);
    var span: vec2f = hi - lo;
    var q: vec2f = (x - lo) / span - vec2f(0.5);
    var id: f32 = hash21(vec2i(floor(n)));
    var lift: f32 = pulse(t * 2.0 + n.x * 1.94 + n.y * 0.63 + 0.94 * cos(t - 1.618 * n.x));
    var center: vec2f = q * span;
    center.y += 0.139 * travelAmount() * (lift - 0.5);
    var extent: vec2f = span * 0.5 - vec2f(0.079 + 0.066 * shape);
    var d: f32 = box2(center, extent);
    var rim: f32 = box2(center, extent - vec2f(0.095));
    var dye: vec3f = mix(vec3f(0.48, 0.13, 0.25), vec3f(1.0, 0.61, 0.12), id);
    if (span.x > 1.3) { dye = mix(vec3f(0.05, 0.09, 0.27), vec3f(0.05, 0.7, 0.71), id); }
    var reed: f32 = q.x + 0.21 * q.y + 0.12 * travelAmount() * lift;
    if (span.y > 1.3) { reed = q.y + 0.21 * q.x - 0.12 * travelAmount() * lift; }
    var pane: vec3f = dye * (0.63 + 0.12 * cos(reed * 39.0) + 0.5 * lift);
    pane += vec3f(1.0, 0.97, 0.8) * relief * (0.41 * bell(43.0 * rim) + 0.32 * bell(15.0 * (reed - 0.28 + 0.53 * lift)));
    pane += vec3f(0.36, 0.31, 0.24) * bell(32.0 * (abs(rim) - 0.12)) * lift;
    pane *= 1.0 - relief * 0.72 * aa(rim, px() * 6.1) * smoothstep(0.09, 0.53, abs(q.y));
    return mix(vec3f(0.052, 0.034, 0.067), pane, aa(d, px() * 4.0));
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
