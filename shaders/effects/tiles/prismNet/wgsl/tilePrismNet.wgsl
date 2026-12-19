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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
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

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn triHeight(i: vec2f, t: f32) -> f32 {
    return mix(0.5 + 0.43 * sin(1.49 * i.x + 1.85 * i.y - 2.0 * t), hash21(vec2i(floor(i))), 0.08 + 0.54 * shape);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var v: vec2f = p * 3.11;
    var grid: vec2f = vec2f(v.x - 0.577350269 * v.y, v.y * 1.15470054);
    grid += 0.263 * travelAmount() * vec2f(sin(v.y * 2.08 + t + 0.61 * sin(2.0 * t - v.y)), cos(v.x * 1.73 - 2.0 * t));
    var n: vec2f = floor(grid);
    var q: vec2f = fract(grid);
    var flip: f32 = step(1.0, q.x + q.y);
    q = abs(q - vec2f(flip));
    var a: vec2f = n + vec2f(flip);
    var b: vec2f = n + vec2f(1.0 - flip, flip);
    var c: vec2f = n + vec2f(flip, 1.0 - flip);
    var height: vec3f = vec3f(triHeight(a, t), triHeight(b, t), triHeight(c, t));
    var z: f32 = dot(vec3f(1.0 - q.x - q.y, q.x, q.y), height);
    var slope: vec2f = (height.yz - vec2f(height.x)) * (1.0 - 2.0 * flip) * (0.32 + 2.6 * relief);
    var normal: vec3f = normalize(vec3f(-slope.x, 0.577350269 * slope.x - 1.15470054 * slope.y, 1.0));
    var sun: vec3f = normalize(vec3f(0.8 + 0.4 * cos(t), 0.74 * sin(2.0 * t), 0.77));
    var lambert: f32 = max(0.0, dot(normal, sun));
    var spec: f32 = pow(max(0.0, dot(normal, normalize(sun + vec3f(0.0, 0.0, 1.0)))), 23.0);
    var dye: vec3f = mix(vec3f(0.139, 0.079, 0.39), vec3f(1.0, 0.33, 0.084), z);
    var edge: f32 = min(1.0 - q.x - q.y, min(q.x, q.y));
    var fresnel: f32 = 1.0 - normal.z;
    dye = mix(dye, vec3f(0.49, 0.51, 0.97), fresnel * fresnel);
    var contour: f32 = bell(25.0 * cell(z * 3.0 - t / TAU));
    dye += vec3f(0.37, 0.26, 0.49) * contour * relief;
    return dye * (0.46 + 0.79 * lambert) + vec3f(0.97, 0.73, 0.61) * (0.94 * spec + 0.197 * bell(67.0 * edge));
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
