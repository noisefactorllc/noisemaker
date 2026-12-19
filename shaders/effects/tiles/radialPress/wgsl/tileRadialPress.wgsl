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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var x: vec2f = 1.14 * p + travelAmount() * vec2f(0.23, 0.0);
    var radius: f32 = max(length(x), px()) * exp(0.14 * travelAmount() * sin(t - 2.13 * log(max(length(x), px()))));
    var u: f32 = 3.12 * log(radius);
    var row: f32 = floor(u);
    var side: f32 = cos(PI * row);
    var tilePos: vec2f = vec2f(28.0 * angleOf(x) / TAU + 1.24 * side * sin(2.0 * t - 0.52 * row) + 0.71 * row + travelAmount() * 1.18 * sin(t + row), u);
    var q: vec2f = fract(tilePos) - vec2f(0.5);
    var key: f32 = 0.255 + 0.15 * shape;
    var d: f32 = box2(q, vec2f(key, 0.421)) - 0.038;
    var w: f32 = 3.2 * px() / radius;
    var parity: f32 = pulse(PI * floor(tilePos.x) + row * PI);
    var base: vec3f = mix(vec3f(0.87, 0.31, 0.059), vec3f(0.96, 0.86, 0.54), parity);
    if (side < 0.0) { base = mix(vec3f(0.092, 0.49, 0.48), vec3f(0.06, 0.17, 0.32), parity); }
    var col: vec3f = base * (0.87 + 0.13 * cos(t + 5.0 * q.y));
    col *= 1.0 - 0.82 * relief * bell(23.0 * (d + 0.046));
    col += vec3f(0.71, 0.66, 0.5) * bell(51.0 * (d + 0.098)) * relief;
    var pin: f32 = length(q * vec2f(1.0, 1.27)) - 0.109 + 0.029 * cos(t + row);
    col += relief * vec3f(0.72, 0.61, 0.53) * bell(74.0 * (pin - 0.027));
    col = mix(col, base.bgr * (0.35 + 0.37 * pulse(t + row)), aa(pin, w));
    var background: vec3f = vec3f(0.034, 0.041, 0.082) + vec3f(0.91, 0.62, 0.23) * bell(83.0 * (radius - 0.134));
    return mix(background, col, aa(d, w) * smoothstep(max(0.143, 12.0 * px()), max(0.19, 41.0 * px()), radius));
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
