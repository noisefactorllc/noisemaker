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

fn lattice6(p: vec2f) -> vec2f {
    var step6: vec2f = vec2f(1.0, 1.732050808);
    var a: vec2f = wrap2(p / step6) * step6;
    var b: vec2f = wrap2(p / step6 - vec2f(0.5)) * step6;
    if (dot(a, a) < dot(b, b)) { return a; }
    return b;
}

fn plane6(p: vec2f) -> f32 {
    var v: vec2f = abs(p);
    return max(v.x, dot(v, vec2f(0.5, 0.866025404)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var v: vec2f = p * 2.29 + travelAmount() * vec2f(0.53, 0.0);
    var q: vec2f = lattice6(v);
    var center: vec2f = v - q;
    // Staggered columns lie on half-integers. Snap back to that grid
    // so subtraction error cannot split a cell between different seeds.
    center.x = round(center.x * 2.0) * 0.5;
    var seed: f32 = hash21(vec2i(floor(center * 3.0 + vec2f(0.5))));
    var h: vec2f = rot(q, step(0.5, seed) * PI / 3.0 - PI / 6.0);
    var idx: f32 = floor(3.0 * angleOf(h) / TAU + 0.5);
    var u: vec2f = rot(h, -idx * TAU / 3.0) - vec2f(0.577350269, 0.0);
    var r: f32 = length(u);
    var d: f32 = abs(r - 0.288675135);
    var span: f32 = 0.077 + 0.077 * shape;
    var path: f32 = angleOf(u) * (1.0 - 2.0 * step(0.5, seed));
    var pulseArc: f32 = pulse(9.0 * path + 3.0 * t + 1.32 * sin(t - 1.73 * v.y + 1.09 * v.x));
    var sparkle: f32 = pulse(18.0 * path - 4.0 * t + 0.79 * sin(2.0 * t + 1.31 * v.x));
    var w: f32 = 2.29 * px();
    var surface: vec3f = mix(vec3f(0.051, 0.062, 0.103), vec3f(0.072, 0.088, 0.144), seed);
    surface *= 1.0 - relief * 0.68 * bell(39.0 * (d - span));
    surface *= 0.38 + 0.62 * smoothstep(0.05, 0.093, length(q));
    surface += vec3f(0.97, 0.57, 0.21) * bell(65.0 * (length(q) - 0.091));
    surface += vec3f(0.33, 0.097, 0.25) * bell(48.0 * (d - span - 0.038));
    var ribbon: vec3f = mix(vec3f(0.31, 0.16, 0.89), vec3f(0.99, 0.15, 0.45), pulseArc);
    ribbon *= 0.39 + 0.61 * sqrt(max(0.0, 1.0 - d * d / (span * span)));
    ribbon += vec3f(0.86, 0.91, 1.0) * relief * bell(117.0 * (d - 0.057)) * (0.24 + 0.47 * sparkle + 0.53 * pulse(t + v.x + 1.7 * v.y));
    return mix(surface, ribbon, aa(d - span, w));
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
