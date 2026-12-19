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

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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

fn hexCell(point: vec2f) -> vec2f {
    var period: vec2f = vec2f(1.0, 1.73205081);
    var a: vec2f = wrap2(point / period) * period;
    var b: vec2f = wrap2(point / period - vec2f(0.5)) * period;
    return mix(a, b, step(dot(b, b), dot(a, a)));
}

fn hexRadius(point: vec2f) -> f32 {
    var v: vec2f = abs(point);
    return max(v.x, dot(v, vec2f(0.5, 0.8660254)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var g: vec2f = p * 1.354;
    var q: vec2f = hexCell(g);
    var id: vec2f = g - q;
    var w: f32 = px() * 1.354;
    var r: f32 = length(q);
    var a: f32 = angleOf(q);
    var rim: f32 = 0.5 - hexRadius(q);
    var order: f32 = TAU * 2.0 * id.x / 3.0;
    var twist: f32 = 2.0 * t + order + 1.42 * sin(t - 2.36 * id.y + 4.23 * r);
    var depth: f32 = max(0.0, 1.0 - 2.0 * r);
    var offset: f32 = depth * (1.81 + 3.24 * shape + 1.79 * travelAmount() * sin(twist));
    var theta: f32 = (a + offset + order) * 3.0 / TAU;
    var n: f32 = floor(theta + 0.5);
    var u: f32 = cell(theta);
    var d: f32 = (0.5 - abs(u)) * r * 2.0943951 * inverseSqrt(1.0 + 37.3 * r * r);
    var ivory: vec3f = vec3f(1.0, 0.887, 0.647);
    var green: vec3f = vec3f(0.049, 0.422, 0.374);
    var coral: vec3f = vec3f(0.852, 0.247, 0.149);
    var blue: vec3f = vec3f(0.077, 0.136, 0.197);
    var choose: f32 = 3.0 * fract(n / 3.0);
    var col: vec3f = mix(mix(blue, green, step(0.5, choose)), coral, step(1.5, choose));
    col *= 0.817 + 0.32 * u;
    var tip: f32 = abs(u) * 0.454 + abs(r - 0.389) * 0.924 - 0.081;
    col = mix(col, ivory, aa(min(abs(d - 0.034) - 0.009, abs(tip) - 0.011), w * 1.11) * smoothstep(0.09, 0.171, r));
    var lozenge: f32 = max(abs(u) - 0.091, abs(cell(r * 10.0 - 0.47 * travelAmount() * cos(twist))) - 0.186);
    col = mix(col, ivory, aa(lozenge, w * 7.0) * aa(r - 0.277, w) * smoothstep(0.061, 0.111, r));
    var seam: f32 = min(rim, d);
    col = mix(col, ivory, aa(abs(r - 0.061) - 0.009, w) * smoothstep(0.007, 0.021, d));
    col *= 1.0 - 0.6 * relief * bell(97.0 * seam);
    col += ivory * relief * 0.41 * bell(166.1 * (seam - 0.016));
    return mix(col, blue * 0.49, aa(seam - 0.006, w));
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
