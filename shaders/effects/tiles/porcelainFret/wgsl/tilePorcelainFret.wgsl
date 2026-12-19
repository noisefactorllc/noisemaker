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
    var g: vec2f = p * 1.273;
    var w: f32 = px() * 1.273;
    var row: f32 = floor(g.y + 0.5);
    var odd: f32 = 2.0 * fract(row * 0.5);
    var k: f32 = 2.0 * t + PI * row + 0.86 * sin(t - 1.62 * row);
    var x: f32 = g.x + 0.239 * travelAmount() * sin(k) + 0.5 * odd;
    var q: vec2f = vec2f(cell(x), cell(g.y) * (1.0 - 2.0 * odd));
    var elbow: f32 = 0.129 + 0.059 * travelAmount() * sin(k + 1.27 + 2.23 * floor(x + 0.5));
    var gauge: f32 = 0.031 + 0.034 * shape;
    var v: vec2f = vec2f(abs(q.x), q.y);
    var a: vec2f = vec2f(0.089, 0.343);
    var b: vec2f = vec2f(0.089, -elbow);
    var c: vec2f = vec2f(0.247, -elbow);
    var d: vec2f = vec2f(0.247, elbow);
    var e: vec2f = vec2f(0.406, elbow);
    var f: vec2f = vec2f(0.406, -0.343);
    var da: f32 = min(seg(v, vec2f(0.511, a.y), a), seg(v, a, b));
    var db: f32 = min(seg(v, b, c), seg(v, c, d));
    var dc: f32 = min(seg(v, d, e), seg(v, e, f));
    var dd: f32 = seg(v, f, vec2f(0.0, f.y));
    var dist: f32 = min(min(da, db), min(dc, dd));
    var rail: f32 = abs(abs(q.y) - 0.461);
    var edge: f32 = min(dist - gauge, rail - 0.016);
    var glaze: vec3f = vec3f(0.95, 0.941, 0.847);
    var cobalt: vec3f = vec3f(0.031, 0.167, 0.347);
    var blue: vec3f = vec3f(0.076, 0.496, 0.617);
    var wash: f32 = noise2(vec2f(x, g.y) * 8.63);
    var enamel: vec3f = mix(cobalt, blue, 0.489 * wash + 0.42 * pulse(k + 5.07 * x));
    var col: vec3f = mix(glaze, enamel, aa(edge, w));
    col = mix(col, vec3f(0.836, 0.561, 0.269), aa(dist - gauge * 0.271, w));
    col *= 1.0 - 0.63 * relief * bell(99.7 * (edge - 0.007));
    col += glaze * relief * (0.394 * bell(137.4 * (edge + 0.012)) + 0.213 * bell(11.3 * sin(2.72 * g.x + 1.89 * g.y - t)));
    return col;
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
