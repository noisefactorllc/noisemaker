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

fn fbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var value: f32 = 0.0;
    var scale: f32 = 0.5333333;
    for (var i: i32 = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2f(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2f(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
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
    var q: vec2f = rot(p, -0.38) * 2.7 + travelAmount() * vec2f(0.0, 0.48);
    var fold: f32 = q.y + 0.31 * fbm(q * 1.6) + 0.46 * sin(q.x + 0.32 * q.y + travelAmount() * sin(t - 1.48 * q.x + 0.68 * q.y + 0.74 * sin(1.81 * q.y - 2.0 * t))) + 0.091 * sin(5.4 * q.x + 1.8 * q.y);
    var level: f32 = fold * (3.8 - 2.6 * shape);
    var k: f32 = floor(level);
    var v: f32 = fract(level);
    var chip: f32 = noise2(vec2f(q.x * 2.0, k));
    var flake: f32 = pulse(q.x * 6.3 + fold * 2.1 + chip * 5.7);
    var flash: f32 = travelAmount() * (1.83 * sin(t * 2.0 - 0.77 * k + chip * 1.9 + q.x * 0.6) + 0.86 * cos(t + q.y * 0.74)) + 0.45 * q.y;
    var tint: f32 = 4.9 * chip + 0.42 * v + 0.44 * q.x + flash + 0.26 * noise2(q * 15.0);
    var col: vec3f = vec3f(0.60, 0.64, 0.67) + vec3f(0.29, 0.22, 0.19) * cos(vec3f(0.2, 2.8, 4.04) + vec3f(tint));
    var jade: f32 = smoothstep(0.21, 0.62, noise2(q * 0.75));
    col *= mix(vec3f(0.16, 0.28, 0.43), vec3f(1.0, 0.99, 1.0), jade);
    col *= 0.74 + 0.21 * v + 0.12 * flake + 0.071 * pulse(25.0 * level + 1.1 * flake) - relief * 0.78 * bell(v * 9.0);
    col += relief * vec3f(0.99, 0.94, 0.75) * (0.52 * bell(20.0 * (1.0 - v)) + 0.34 * bell((sin(tint + v) - 0.81) * 6.0));
    col += vec3f(0.72, 0.95, 0.91) * relief * flake * bell((v - 0.82) * 38.0) * 0.28;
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
