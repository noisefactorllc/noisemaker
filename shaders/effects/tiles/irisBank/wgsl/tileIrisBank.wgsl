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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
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
    var q: vec2f = rot(p, 0.13) * 1.84 + travelAmount() * vec2f(0.0, 0.16);
    var h: vec4f = honey(q);
    var w: f32 = px() * 1.92;
    var r: f32 = length(h.xy);
    var key: f32 = hash21(vec2i(floor(h.zw)));
    var wave: f32 = sin(0.89 * h.z - 0.68 * h.w + 2.0 * t + 0.84 * sin(t - 1.62 * h.w + key) + 0.34 * sin(3.0 * t + 2.7 * key));
    var opening: f32 = 0.078 + shape * 0.17 + travelAmount() * 0.119 * wave;
    var iris: f32 = clamp(opening, 0.023, 0.322);
    var a: f32 = angleOf(h.xy) + key - iris * 2.1;
    var n: f32 = 7.0;
    var da: f32 = cell(a * n / TAU) * TAU / n;
    var cut: f32 = r * cos(da) - iris;
    var blade: f32 = fract((a + acos(clamp(iris / max(iris, r), 0.0, 1.0))) * n / TAU);
    var tilt: f32 = pulse(a + blade * 0.97 + 1.61 * travelAmount() * cos(t));
    var scratch: f32 = 0.06 * noise2(h.xy * 76.0);
    var leaf: vec3f = mix(vec3f(0.078, 0.103, 0.133), vec3f(0.51, 0.58, 0.59), tilt);
    leaf *= 0.55 + 0.37 * blade + scratch - relief * 0.48 * bell(blade * 7.3);
    leaf += relief * vec3f(0.93, 0.91, 0.77) * bell((1.0 - blade) * 41.0) * 0.56;
    leaf *= 1.0 - relief * 0.75 * bell((r - 0.41) * 21.0);
    var reflectionPoint: vec2f = h.xy + vec2f(0.088 * wave, 0.069) * travelAmount();
    var glass: vec3f = vec3f(0.017, 0.028, 0.062) + vec3f(0.041, 0.39, 0.47) * bell((length(reflectionPoint) - 0.16) * 18.0);
    glass += vec3f(0.61, 0.83, 1.0) * bell(24.0 * length(reflectionPoint + vec2f(0.046, -0.056)));
    glass += vec3f(0.44, 0.18, 0.38) * bell((length(reflectionPoint) - 0.25) * 56.0);
    glass *= 1.0 - relief * 0.91 * bell(cut * 24.0);
    var col: vec3f = mix(glass, leaf, aa(-cut, w));
    col += vec3f(0.78, 0.63, 0.46) * bell(cut * 137.0) * relief;
    var bezel: vec3f = vec3f(0.069, 0.081, 0.091) * (0.62 + 0.38 * pulse(a * 90.0));
    bezel += vec3f(0.96, 0.66, 0.29) * (0.24 + 0.81 * relief * pulse(2.0 * a)) * (bell((r - 0.419) * 163.0) + bell((r - 0.477) * 168.0));
    bezel += vec3f(0.94, 0.77, 0.54) * relief * aa(abs(cell(a * 28.0 / TAU)) - 0.112, max(0.046, w * 10.0)) * bell((r - 0.445) * 68.0) * 0.45;
    bezel *= 1.0 - smoothstep(0.452, 0.479, hexRad(h.xy)) * 0.78;
    return mix(col, bezel, aa(0.398 - r, w));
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
