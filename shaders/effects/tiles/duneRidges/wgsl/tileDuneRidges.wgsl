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

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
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

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var q: vec2f = rot(p, 0.54) * vec2f(1.6, 3.56);
    var curl: f32 = 0.77 * sin(q.x * 1.32 + travelAmount() * sin(t - 0.51 * q.y + 0.34 * cos(q.x - 2.0 * t))) + 0.28 * cos(q.x * 3.71 + 0.33 * q.y + travelAmount() * cos(t * 2.0));
    var h: f32 = q.y + curl + 0.58 * noise2(q * 1.36) + travelAmount() * 0.46 * sin(t + q.x * 0.42 - 0.86 * q.y);
    var ridge: f32 = fract(h);
    var k: f32 = 0.36 + 0.49 * shape + 0.047 * sin(2.3 * q.x + q.y);
    var rise: f32 = min(ridge / k, (1.0 - ridge) / (1.0 - k));
    var wind: f32 = pulse(h * 66.0 + travelAmount() * 5.0 * sin(t * 3.0 + q.x) + curl * 6.23);
    var edge: f32 = smoothstep(k - 0.012, k + 0.031, ridge) * (1.0 - smoothstep(0.92, 1.0, ridge));
    var col: vec3f = mix(vec3f(0.43, 0.16, 0.15), vec3f(1.0, 0.74, 0.45), sqrt(max(rise, 0.0)));
    col = mix(col, vec3f(0.23, 0.103, 0.19) + vec3f(0.2, 0.066, 0.059) * rise, edge * (0.34 + 0.65 * relief));
    col *= 0.77 + 0.12 * wind + 0.21 * noise2(q * 79.0) + 0.09 * cos(q.x * 2.5 + curl);
    col += relief * vec3f(0.6, 0.54, 0.36) * bell((ridge - k) * 45.0);
    var stream: f32 = pulse(5.6 * curl + q.x * 5.0 + travelAmount() * 1.26 * cos(t * 2.0));
    col += vec3f(0.91, 0.69, 0.44) * relief * stream * 0.37 * bell((ridge - k + 0.067) * 31.0);
    var lee: f32 = smoothstep(0.42, 0.86, noise2(q * 0.76 + travelAmount() * vec2f(0.7 * sin(t - 0.72 * q.y), 0.34 * sin(3.0 * t - 1.6 * q.x))));
    return col * (1.0 - 0.39 * relief * lee);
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
