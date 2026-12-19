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
    var q: vec2f = p * vec2f(3.1, 2.48);
    var wave: f32 = 0.42 * travelAmount() * cos(t + 0.74 * q.x + 0.61 * sin(q.x - 2.0 * t));
    q.x += 0.21 * travelAmount() * sin(t + 0.38 * q.y);
    q.y += wave;
    var slope: f32 = 0.12 + 0.57 * shape;
    var row: f32 = floor(q.y + slope * abs(cell(q.x)));
    var xx: f32 = cell(q.x);
    var yy: f32 = q.y - row;
    var id: vec2f = vec2f(floor(q.x + 0.5), row);
    var beat: f32 = pulse(3.0 * t + id.y * 2.1 + id.x * 0.79);
    var eave: f32 = yy + slope * abs(xx);
    var fold: f32 = yy + 0.74 * slope * abs(xx) - 0.65 + 0.319 * beat * travelAmount();
    var d: f32 = min(0.5 - abs(xx), min(eave, 1.0 - eave));
    var dye: vec3f = mix(vec3f(0.028, 0.189, 0.201), vec3f(0.11, 0.61, 0.64), hash21(vec2i(floor(id))));
    var paper: vec3f = mix(vec3f(0.81, 0.33, 0.18), vec3f(1.0, 0.84, 0.46), hash21(vec2i(floor(id + vec2f(29.0)))));
    var roof: vec3f = paper * (0.72 + 0.31 * sign(xx) * sin(t - id.y * 1.32 + 0.46 * id.x) + 0.15 * beat);
    dye *= 1.0 - 0.97 * relief * bell(6.9 * (fold + 0.06));
    var col: vec3f = mix(dye, roof, smoothstep(-0.012, 0.01, fold));
    var windowD: f32 = abs(yy + slope * abs(xx) - 0.23) - 0.041;
    col = mix(col, vec3f(1.0, 0.81, 0.34) * (0.13 + 0.91 * beat), aa(windowD, px() * 3.0));
    col += relief * vec3f(0.51, 0.39, 0.27) * (bell(87.0 * windowD) + 0.51 * bell(62.0 * fold) + 0.36 * bell(44.0 * xx));
    return col * (1.0 - 0.92 * aa(d - 0.01, px() * 2.1));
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
