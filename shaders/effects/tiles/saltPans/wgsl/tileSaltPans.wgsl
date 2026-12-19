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
    var q: vec2f = rot(p, -0.25) * vec2f(1.21, 1.57) + travelAmount() * vec2f(0.0, 0.48);
    q += vec2f(0.093 * sin(2.83 * q.y + travelAmount() * 0.48 * cos(t)), 0.15 * q.x + 0.049 * travelAmount() * sin(2.01 * q.x + t));
    var id: vec2f = floor(q);
    var f: vec2f = fract(q);
    var seed: f32 = hash21(vec2i(floor(id)));
    var key: f32 = hash21(vec2i(floor(id + vec2f(19.0))));
    var bars: vec2f = vec2f(1.0 + floor(seed * 3.0), 1.0 + floor(key * 3.0));
    var v: vec2f = f * bars;
    var sub: vec2f = floor(v) + id * 3.0;
    var u: vec2f = fract(v) - vec2f(0.5);
    var d: vec2f = (vec2f(0.5) - abs(u)) / bars;
    var edge: f32 = min(d.x, d.y);
    var w: f32 = 0.003 + shape * 0.026;
    var brine: f32 = hash21(vec2i(floor(sub)));
    var film: f32 = fbm(q * 9.7);
    var gloss: f32 = pulse(1.8 * q.x + 3.2 * q.y + 0.55 * film + travelAmount() * 3.63 * sin(t - 0.91 * q.y + 0.72 * noise2(1.48 * q + vec2f(cos(2.0 * t), sin(2.0 * t)))));
    var salt: vec3f = mix(vec3f(0.19, 0.046, 0.097), vec3f(0.97, 0.47, 0.41), smoothstep(0.07, 0.46, brine));
    salt = mix(salt, vec3f(0.84, 0.65, 0.23), smoothstep(0.46, 0.551, brine));
    salt = mix(salt, vec3f(0.034, 0.53, 0.51), smoothstep(0.58, 0.72, brine));
    var crystal: f32 = bell((edge - w - 0.036 - 0.024 * film) * 47.0);
    salt += vec3f(0.47, 0.64, 0.58) * crystal * (0.29 + 0.44 * film);
    salt *= 0.62 + 0.31 * film + 0.12 * gloss;
    salt += vec3f(0.96, 0.81, 0.65) * relief * 0.43 * pow(gloss, 9.0);
    salt *= 1.0 - relief * 0.8 * bell((edge - w) * 56.0);
    var bank: vec3f = vec3f(0.97, 0.88, 0.72) * (0.76 + 0.25 * noise2(q * 74.0));
    bank *= 0.81 + 0.18 * step(d.x, d.y);
    bank *= 1.0 - relief * 0.53 * bell((edge - w) * 108.0);
    return mix(bank, salt, smoothstep(w, w + px() * 3.0, edge));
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
