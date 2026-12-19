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

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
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

fn honey(q: vec2f) -> vec4f {
    var v: vec2f = q * vec2f(1.0, 0.57735027);
    var a: vec2f = wrap2(v) * vec2f(1.0, 1.73205081);
    var b: vec2f = wrap2(v - vec2f(0.5)) * vec2f(1.0, 1.73205081);
    var u: vec2f = a;
    if (dot(b, b) < dot(a, a)) {
        u = b;
    }
    return vec4f(u, floor((q - u) * vec2f(2.0, 1.15470054) + vec2f(0.5)));
}
fn hexRad(v: vec2f) -> f32 {
    return max(abs(v.x), dot(abs(v), vec2f(0.5, 0.8660254)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var dome: vec2f = p + travelAmount() * vec2f(0.0, 0.184);
    var curvature: f32 = dot(dome, dome);
    var q: vec2f = p * (3.61 + 0.93 * curvature / (1.0 + 0.114 * curvature)) + travelAmount() * vec2f(0.0, 0.65) + p * (0.14 * travelAmount() * sin(t * 2.0 - 4.31 * length(dome)));
    var h: vec4f = honey(q);
    var d: f32 = hexRad(h.xy);
    var r: f32 = length(h.xy);
    var seed: f32 = hash21(vec2i(floor(h.zw)));
    var eye: vec2f = p + travelAmount() * vec2f(0.89 * cos(t - 1.19 * p.y), 0.54 * sin(2.0 * t - 3.13 * length(dome)));
    var tint: f32 = pulse(length(eye) * 2.37 + seed * 0.81);
    var glint: vec2f = eye * 0.18 + h.xy;
    var sheen: f32 = bell(16.0 * (glint.x - 0.36 * glint.y)) * bell(4.9 * glint.y);
    var rim: f32 = 0.487 - 0.11 * shape;
    var iris: vec3f = mix(vec3f(0.07, 0.15, 0.36), vec3f(0.91, 0.26, 0.048), tint);
    iris *= 0.29 + 0.59 * smoothstep(0.09, rim, r) + 0.25 * seed;
    iris += vec3f(0.35, 0.11, 0.04) * bell((r - rim * 0.74) * 32.0);
    iris += relief * (vec3f(0.88, 1.1, 1.28) * sheen + vec3f(0.48, 0.74, 0.67) * bell(length(glint - vec2f(0.22, -0.1)) * 16.0));
    iris += relief * vec3f(0.92, 0.61, 0.21) * bell((d - rim + 0.022) * 72.0) * (0.51 + h.y);
    var point: f32 = length(glint + vec2f(0.073, -0.153));
    iris += vec3f(0.81, 0.93, 0.97) * relief * bell(26.0 * point);
    iris *= 0.62 + 0.51 * smoothstep(-rim, rim, h.y);
    return mix(vec3f(0.033, 0.022, 0.041) + vec3f(0.28, 0.36, 0.48) * relief * bell((d - rim - 0.029) * 100.0), iris, aa(d - rim, px() * (3.41 + 0.99 * min(curvature, 8.0))));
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
