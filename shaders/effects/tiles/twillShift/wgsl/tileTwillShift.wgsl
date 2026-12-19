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

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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
    var v: vec2f = rot(p, -0.26) * 12.0;
    var fold: f32 = sin(v.x * 0.23 + v.y * 0.15 + t);
    var x: vec2f = v + travelAmount() * vec2f(2.4 * fold + 1.41 * cos(2.0 * t - 0.33 * v.y), 1.37 * sin(t - 0.27 * v.x) + 0.91 * sin(2.0 * t + v.y * 0.29));
    var i: vec2f = floor(x);
    var course: f32 = fract((i.x - i.y) * 0.25);
    var over: f32 = step(0.5, course);
    var q: vec2f = mix(fract(x), fract(x.yx), over) - vec2f(0.5);
    var index: f32 = mix(i.x, i.y, over);
    var key: f32 = step(0.5, fract(index * 0.125));
    var n: f32 = hash21(vec2i(floor(i)));
    var yarn: vec3f = mix(vec3f(0.084, 0.164, 0.21), vec3f(0.847, 0.65, 0.471), key);
    var u: f32 = q.x / (0.33 + 0.181 * shape);
    var core: f32 = sqrt(max(0.0, 1.0 - u * u));
    var sheen: f32 = bell(5.7 * (u + 0.47 * cos(t + 0.49 * index)));
    var ply: f32 = cos(q.x * 27.0 + q.y * TAU * 2.0);
    yarn *= 0.67 + 0.33 * core + relief * (0.13 * ply + 0.21 * n + 0.29 * fold);
    yarn *= 0.85 + 0.15 * smoothstep(0.01, 0.38, abs(course - 0.5) + 0.185 * (q.y + 0.5));
    yarn += vec3f(0.26, 0.19, 0.136) * relief * sheen;
    return mix(vec3f(0.032, 0.01, 0.027), yarn, aa(abs(u) - 1.0, px() * 25.0));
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
