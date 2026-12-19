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
    var grid: vec2f = rot(p, 0.31) * 1.86 + vec2f(0.22 + 0.146 * sin(t - 2.17 * p.y), 0.091 * sin(2.0 * t - 3.19 * p.x)) * travelAmount();
    var h: f32 = 0.577350269;
    var spine: f32 = 0.5 * (1.0 - h);
    var id: vec2f = floor(grid + vec2f(0.5));
    var q: vec2f = grid - id;
    var flip: f32 = fract(dot(id, vec2f(0.5)));
    if (flip > 0.0) { q = q.yx; }
    if (abs(q.x) > spine + h * abs(q.y)) {
        q = vec2f(q.y, q.x - sign(q.x));
        flip = 0.5 - flip;
    }
    var mirror: f32 = step(0.0, q.y);
    q = vec2f(q.x, abs(q.y));
    var edge: f32 = min(q.y, min((spine - abs(q.x)) * 0.866025404 + 0.5 * q.y, 0.866025404 * (1.0 - spine - q.y) - 0.5 * abs(q.x)));
    var a: f32 = atan(q.x / (q.y + 0.27));
    var wave: f32 = pulse(2.0 * t + 0.97 * grid.x + 1.27 * grid.y + 0.67 * sin(t + 0.81 * grid.y));
    var r: f32 = length(q + vec2f(0.0, 0.27));
    var crease: f32 = cell(a * (4.0 + 6.0 * shape) + 1.52 * travelAmount() * wave);
    var dye: vec3f = mix(vec3f(0.16, 0.55, 0.61), vec3f(0.82, 0.13, 0.043), 2.0 * flip);
    dye = mix(dye, vec3f(0.99, 0.59, 0.16), mirror * 0.39);
    dye *= 0.56 + 0.47 * q.y + relief * (0.74 * crease + 0.23 * wave);
    dye += vec3f(1.0, 0.78, 0.5) * (0.69 * bell(94.0 * (edge - 0.036)) + 0.28 * bell(19.0 * (crease + 0.38)) + 0.47 * bell(65.0 * (r - 0.76)));
    dye *= 1.0 - relief * 0.69 * bell(29.0 * (q.y - 0.086));
    return mix(vec3f(0.037, 0.046, 0.079), dye, aa(0.013 - edge, px() * 1.94));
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
