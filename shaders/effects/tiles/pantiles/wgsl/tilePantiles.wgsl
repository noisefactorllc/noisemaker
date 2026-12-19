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
    var q: vec2f = rot(p, -0.17) * vec2f(4.6, 2.53) + travelAmount() * vec2f(0.42 + 0.16 * sin(t - 2.99 * p.y), 0.0);
    var c: f32 = abs(cell(q.x));
    var width: f32 = 0.112 + 0.231 * shape;
    var arch: f32 = smoothstep(0.0, width, c);
    var rim: f32 = 0.106 * arch + 0.047 * sin(c * TAU);
    var id: vec2f = floor(vec2f(q.x + 0.5, q.y - rim));
    var v: f32 = fract(q.y - rim);
    var key: f32 = hash21(vec2i(floor(id)));
    var sun: f32 = 0.26 + 0.57 * travelAmount() * sin(t + 0.16 * q.y);
    var slope: f32 = -sin(PI * clamp(c / width, 0.0, 1.0)) * sign(cell(q.x));
    var shadow: f32 = smoothstep(width + 0.019, width + 0.15 + 0.166 * abs(sun), c);
    var light: f32 = 0.9 + relief * (sun * slope - 0.59 * arch * (1.0 - shadow) - 0.52 * bell((v - 0.976) * 8.0));
    var tileColor: vec3f = mix(vec3f(0.46, 0.155, 0.09), vec3f(0.91, 0.49, 0.275), key);
    var glaze: f32 = smoothstep(0.51, 0.82, noise2(q * 1.29));
    tileColor = mix(tileColor, vec3f(0.16, 0.46, 0.39), glaze * 0.56);
    tileColor *= (0.74 + 0.46 * fbm(q * 15.0)) * light;
    tileColor *= 1.0 - relief * 0.41 * bell((v - 0.936 + 0.024 * arch) * 23.0);
    tileColor += vec3f(0.86, 0.65, 0.39) * relief * (0.52 * bell((v - 0.057) * 61.0) + 0.51 * bell((cell(q.x) - 0.099 * sun) * 34.0));
    var sheen: f32 = pulse(1.41 * q.x + 0.61 * q.y + travelAmount() * 2.94 * cos(2.0 * t - 0.52 * q.x + 1.07 * sin(t + 0.71 * q.y)));
    tileColor += vec3f(0.96, 0.76, 0.47) * relief * sheen * bell((c - width * 0.65) * 18.0) * 0.29;
    return tileColor * (0.45 + 0.55 * smoothstep(0.0, 0.043, v));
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
