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
    var x: vec2f = p * 1.77;
    var id: vec2f = floor(x + vec2f(0.5));
    var q: vec2f = x - id;
    var u: vec2f = abs(q);
    var side: f32 = max(u.x, u.y);
    var bevel: f32 = 0.70710678 * (u.x + u.y);
    var width: f32 = px() * 1.42;
    var d: f32 = max(side, bevel) - 0.5;
    var k: f32 = pulse(t + 1.47 * id.x + 0.82 * id.y);
    var aperture: f32 = 0.07 + 0.134 * shape + 0.168 * travelAmount() * k;
    var r: f32 = length(q);
    var a: f32 = angleOf(q) + 2.4 * r + travelAmount() * sin(t + k * 2.0);
    var blade: f32 = cell(8.0 * a / TAU);
    var blue: vec3f = mix(vec3f(0.023, 0.052, 0.116), vec3f(0.18, 0.59, 0.83), 0.5 + blade);
    var groove: f32 = abs(blade + 0.36);
    var col: vec3f = blue * (0.77 + 0.38 * pulse(2.0 * a - t));
    col += vec3f(0.71, 0.9, 1.0) * 0.54 * relief * bell(46.0 * groove);
    var vanes: vec3f = vec3f(0.26, 0.74, 0.72) * (0.19 + 0.77 * pulse(6.0 * a + 5.0 * t - r * 38.0)) * smoothstep(0.015, aperture, r);
    col = mix(vanes, col, smoothstep(aperture - 0.016, aperture + 0.015, r));
    col += vec3f(1.0, 0.59, 0.147) * (bell((r - aperture) * 128.0) + bell(136.0 * (d + 0.031)));
    col += vec3f(0.91, 0.71, 0.41) * bell(171.0 * (r - 0.423)) * pulse(32.0 * a);
    var part: vec2f = rot(fract(x) - vec2f(0.5), -0.78539816);
    var pin: vec2f = rot(part, -t + 1.03 * k);
    var key: f32 = box2(pin, vec2f(0.097 + 0.022 * travelAmount() * sin(2.0 * t - 2.65 * k)));
    var copper: vec3f = vec3f(0.87, 0.49, 0.19) * (0.74 + relief * pin.x * 2.7);
    copper *= 0.29 + 0.71 * aa(key, width);
    copper += vec3f(0.51, 0.49, 0.27) * bell(166.0 * key);
    col = mix(col, copper, step(0.0, d));
    return col * (1.0 - 0.92 * aa(abs(d) - 0.006, width));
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
