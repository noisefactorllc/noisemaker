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
    var q: vec2f = rot(p, 0.55) * vec2f(6.31, 5.44) + travelAmount() * vec2f(0.0, 0.71);
    q += vec2f(0.41 * sin(q.y * 0.49 + travelAmount() * 0.76 * sin(t)), 0.81 * cos(0.59 * q.x + travelAmount() * 0.81 * cos(2.0 * t)));
    var id: vec2f = floor(q);
    var wave: f32 = sin(0.83 * id.x + 0.39 * id.y + travelAmount() * (2.0 * sin(t - 0.41 * id.y) + 1.17 * sin(2.0 * t + 0.93 * id.x)));
    var radius: f32 = (0.272 + 0.173 * shape) * (0.78 + 0.196 * wave);
    var u: vec2f = fract(q) - vec2f(0.5);
    var d: f32 = length(u) - radius;
    var w: f32 = px() * 5.2;
    var sun: f32 = travelAmount() * 0.074 * cos(t);
    var shadow: f32 = length(u - vec2f(sun, -0.077) * smoothstep(0.0, 0.154, 0.5 - radius)) - radius;
    var baseColor: vec3f = mix(vec3f(0.082, 0.042, 0.093), vec3f(0.33, 0.13, 0.16), noise2(q * 0.34));
    baseColor *= 0.72 + 0.13 * noise2(q * 13.0) + 0.21 * bell(u.y * 4.0);
    baseColor *= 1.0 - relief * 0.95 * aa(shadow, w + 0.039);
    baseColor += vec3f(0.72, 0.42, 0.18) * relief * 0.63 * bell((d - min(0.064, (0.5 - radius) * 0.57)) * 49.0);
    var v: vec2f = u / radius;
    var z: f32 = sqrt(max(0.0, 1.0 - dot(v, v)));
    var light: f32 = max(0.0, 0.52 * v.y - 0.42 * v.x + 0.73 * z);
    var glaze: f32 = pulse(id.x * 0.34 - id.y * 0.52 + 0.89 * wave);
    var jewel: vec3f = mix(vec3f(0.054, 0.59, 0.58), vec3f(0.93, 0.58, 0.13), glaze);
    jewel *= 0.39 + relief * 0.94 * light;
    jewel += vec3f(0.91, 0.99, 0.87) * relief * (pow(light, 19.0) + 0.37 * bell((length(v) - 0.81) * 16.0));
    return mix(baseColor, jewel, aa(d, w));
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
