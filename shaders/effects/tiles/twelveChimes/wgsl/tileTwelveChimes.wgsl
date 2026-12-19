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

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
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

fn lattice6(p: vec2f) -> vec2f {
    var step6: vec2f = vec2f(1.0, 1.732050808);
    var a: vec2f = wrap2(p / step6) * step6;
    var b: vec2f = wrap2(p / step6 - vec2f(0.5)) * step6;
    if (dot(a, a) < dot(b, b)) { return a; }
    return b;
}

fn plane6(p: vec2f) -> f32 {
    var v: vec2f = abs(p);
    return max(v.x, dot(v, vec2f(0.5, 0.866025404)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var plane: vec2f = p * 1.58 + travelAmount() * vec2f(0.34, 0.0);
    var q: vec2f = lattice6(plane);
    var c: vec2f = plane - q;
    var f: f32 = pulse(2.0 * t - 2.43 * c.x - c.y + 1.09 * sin(t - 1.73 * c.y));
    var clip: f32 = plane6(rot(q, PI / 6.0)) - 0.5;
    var d: f32 = max(plane6(q) - 0.5, clip);
    var a: f32 = angleOf(q);
    var z: f32 = cell(12.0 * a / TAU);
    var v: vec2f = rot(q, -floor(a * 12.0 / TAU + 0.5) * TAU / 12.0);
    var turnWave: f32 = pulse(3.0 * t + 6.0 * a + 1.7 * c.y);
    var bend: f32 = 0.146 + 0.108 * travelAmount() * f;
    var petal: f32 = length((v - vec2f(0.283 + 0.044 * travelAmount() * turnWave, 0.0)) * vec2f(1.0, 1.93 - shape)) - bend * 0.57;
    var ink: f32 = abs(z) - 0.44;
    var col: vec3f = mix(vec3f(0.039, 0.037, 0.124), vec3f(0.41, 0.079, 0.16), f * v.x);
    var shell: vec3f = mix(vec3f(0.19, 0.67, 0.81), vec3f(1.0, 0.36, 0.23), pulse(6.0 * a + c.x));
    var w: f32 = px() * 1.46;
    col = mix(col, shell * (1.0 - 0.76 * relief * smoothstep(-0.078, 0.0, petal)), aa(petal, w));
    col += vec3f(0.93, 0.74, 0.34) * (bell(191.0 * (petal - 0.013)) + 0.63 * bell(130.0 * (d + 0.033)) + 0.086 * bell(48.0 * ink));
    col += vec3f(1.0, 0.59, 0.11) * (0.72 * bell(29.0 * length(q)) + 0.87 * bell(128.0 * (length(q) - 0.078 - 0.027 * f)));
    return mix(col, vec3f(0.96, 0.74, 0.48) * (0.71 + 2.38 * clip), smoothstep(-w, w, clip)) * (1.0 - 0.73 * bell(192.0 * d));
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
