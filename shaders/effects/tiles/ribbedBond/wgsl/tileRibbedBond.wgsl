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

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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
    var q: vec2f = rot(p, -0.31) * vec2f(1.55, 5.75) + travelAmount() * vec2f(0.0, 0.88);
    var lane: f32 = 0.03 + 0.19 * shape;
    var row: f32 = floor(q.y);
    var shift: f32 = 0.5 * row + 0.33 * travelAmount() * sin(2.0 * t + PI * row + 0.21 * row + 1.13 * sin(t - 0.66 * row));
    var v: vec2f = vec2f(q.x + shift, q.y);
    var u: vec2f = fract(v) - vec2f(0.5);
    var id: vec2f = floor(v);
    var seed: f32 = hash21(vec2i(floor(id)));
    var height: f32 = 0.61 + 0.32 * sin(seed * TAU + row);
    var d: f32 = max((abs(u.x) - 0.477) * 3.5, abs(u.y) - 0.493 + lane);
    var w: f32 = px() * 4.9;
    var roof: vec3f = mix(vec3f(0.84, 0.28, 0.103), vec3f(0.96, 0.62, 0.17), seed * 1.8);
    roof = mix(roof, vec3f(0.067, 0.43, 0.49), smoothstep(0.32, 0.44, seed));
    roof = mix(roof, vec3f(0.78, 0.78, 0.71), smoothstep(0.69, 0.74, seed));
    var rib: f32 = pulse(u.x * TAU * 17.0 + 0.67 * u.y);
    var rim: f32 = bell((d + 0.035) * 72.0);
    roof *= 0.61 + relief * (0.31 * rib + 0.18 * height + 0.26 * rim) + 0.13 * noise2(q * 38.0);
    roof += vec3f(0.79, 0.93, 1.0) * relief * 0.6 * bell((u.y + lane - 0.42) * 54.0);
    roof *= 1.0 - 0.73 * aa(d + 0.008, w) * bell((abs(u.x) - 0.446) * 144.0);
    roof *= 0.59 + 0.41 * smoothstep(-0.48 + lane, -0.32 + lane, u.y);
    roof += vec3f(0.81, 0.85, 0.89) * relief * 0.28 * bell((u.x + 0.42) * 142.0);
    var reflection: f32 = pulse(1.58 * q.x + 0.83 * row + travelAmount() * 2.16 * cos(t));
    roof += vec3f(0.53, 0.73, 0.77) * relief * pow(reflection, 6.0) * rib * 0.37;
    var footing: f32 = box2((u + vec2f(-0.012, height * lane)) * vec2f(3.5, 1.0), vec2f(1.67, 0.49 - lane));
    var dock: vec3f = vec3f(0.118, 0.143, 0.165) * (1.0 - 0.88 * relief * aa(footing, 0.026));
    var shaft: f32 = cell((q.x + 0.083 * q.y) * 0.36 + travelAmount() * 0.45 * sin(t * 2.0));
    var penumbra: f32 = bell(28.0 * shaft) + 0.43 * bell((abs(shaft) - 0.12) * 67.0);
    return mix(dock, roof, aa(d, w)) * (1.0 - 0.58 * relief * penumbra);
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
