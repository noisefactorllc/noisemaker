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
    var x: vec2f = 2.37 * p + travelAmount() * vec2f(0.27, 0.0);
    var q: vec2f = lattice6(x);
    var id: vec2f = x - q;
    var d: f32 = plane6(rot(q, PI / 6.0)) - 0.433012702;
    var rim: f32 = 0.192 + 0.13 * shape + 0.092 * travelAmount() * cos(t + 1.2 * id.y - 1.7 * id.x + 0.83 * sin(2.0 * t + id.x));
    var drift: vec2f = vec2f(cos(t - id.y), sin(2.0 * t - id.x)) * travelAmount();
    var w: f32 = px() * 2.2;
    var basin: f32 = d + 0.433012702 - rim;
    var castEdge: f32 = plane6(rot(q + 0.164 * drift, PI / 6.0)) - rim;
    var wave: f32 = cos(27.0 * length(q + drift * 0.14) - 4.0 * t);
    var water: vec3f = mix(vec3f(0.035, 0.15, 0.29), vec3f(0.04, 0.56, 0.68), 0.64 + wave * 0.33);
    water *= 1.0 - 0.88 * relief * smoothstep(-0.041, 0.02, castEdge);
    var sand: vec3f = vec3f(0.98, 0.78, 0.51) * (0.78 + 0.12 * cos(id.x * 1.57 + id.y) + 0.11 * noise2(x * 41.0));
    sand *= 1.0 - 0.56 * bell(92.0 * (basin - 0.026)) - 0.19 * bell(59.0 * (d + 0.017));
    var tileColor: vec3f = mix(sand, water, aa(basin, w));
    var small: vec3f = vec3f(0.67, 0.136, 0.076) * (0.47 + 0.65 * smoothstep(0.0, 0.074, d));
    small *= 0.81 + 0.27 * pulse(2.0 * t + 4.2 * x.x + 0.73 * x.y);
    small += vec3f(1.0, 0.79, 0.51) * bell(99.0 * (d - 0.057));
    return mix(small, tileColor, aa(d, w)) * (1.0 - 0.67 * bell(169.0 * d));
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
