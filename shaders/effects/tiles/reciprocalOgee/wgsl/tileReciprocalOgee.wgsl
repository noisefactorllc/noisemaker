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
    var w: f32 = px() * 1.371;
    var g: vec2f = p * vec2f(1.269, 0.694);
    var pinch: f32 = (0.151 + 0.196 * shape) + 0.078 * travelAmount() * sin(2.0 * t + 1.23 * g.y - 0.82 * sin(t - 1.41 * g.x));
    var slide: f32 = 0.096 * travelAmount() * cos(TAU * g.x - 2.0 * t);
    var y: f32 = g.y + slide;
    var leaf: f32 = 0.5 + pinch * sin(PI * y);
    var shift: f32 = 0.067 * travelAmount() * sin(TAU * y + 3.0 * t);
    var x: f32 = cell(g.x * 0.5 + shift) * 2.0;
    var odd: f32 = step(leaf, abs(x));
    var side: f32 = mix(leaf, 1.0 - leaf, odd);
    var u: f32 = mix(abs(x), 1.0 - abs(x), odd);
    var v: f32 = cell(0.5 * (y - 0.5 - odd)) * 2.0;
    var cut: f32 = side - u;
    var angleV: f32 = atan2(v, u + 0.000001);
    var flourish: f32 = length(vec2f(u * 1.361, v)) - 0.476 - 0.124 * cos(6.0 * angleV + 0.861 * travelAmount() * sin(t * 2.0 - 1.57 * g.x));
    var feather: f32 = abs(v) - 0.713 + 0.641 * u + 0.023 * travelAmount() * sin(17.43 * u + 3.0 * t);
    var dark: vec3f = vec3f(0.076, 0.107, 0.143);
    var gold: vec3f = vec3f(0.979, 0.698, 0.301);
    var plum: vec3f = vec3f(0.544, 0.084, 0.212);
    var jade: vec3f = vec3f(0.091, 0.443, 0.403);
    var col: vec3f = mix(plum, jade, odd);
    col *= 0.711 + 0.313 * pulse(38.7 * cut);
    col = mix(col, dark, aa(flourish, w));
    col = mix(col, gold, aa(abs(flourish) - 0.029, w * 1.71));
    col = mix(col, gold, aa(min(abs(feather), abs(cut - 0.071)) - 0.014, w));
    var quill: f32 = abs(cell(7.0 * abs(v) - 2.17 * u + 0.141 * sin(17.31 * u + 2.0 * t))) - 0.116;
    col = mix(col, mix(jade, plum, odd), aa(quill, 5.0 * w) * aa(flourish + 0.091, w));
    col = mix(col, gold, aa(u - 0.017, w) * aa(feather, w));
    col = mix(col, gold, aa(abs(flourish + 0.069) - 0.009, w * 1.7));
    col += relief * gold * (0.467 * bell(83.0 * (cut - 0.041)) + 0.193 * pulse(4.1 * v + sin(2.0 * t)));
    return mix(col, dark, aa(cut - 0.022, w));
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
