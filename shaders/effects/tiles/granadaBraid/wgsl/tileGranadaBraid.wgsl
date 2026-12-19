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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var w: f32 = px() * 1.419;
    var base: vec2f = 1.419 * p;
    var sway: f32 = 0.042 * travelAmount();
    var g: vec2f = base + sway * vec2f(cos(PI * base.y + t), sin(PI * base.x + 2.0 * t));
    var q: vec2f = wrap2(g);
    var corner: vec2f = wrap2(g - vec2f(0.5));
    var v: vec2f = abs(q);
    var a: f32 = angleOf(q);
    var r: f32 = length(q);
    var rise: f32 = 0.047 * travelAmount() * sin(2.0 * t - 1.07 * base.x + 1.78 * base.y);
    var b: f32 = 0.022 + 0.038 * shape;
    // Reserve the full width of the braid before folding across a cell.
    var draw: f32 = (0.348 - b) - 0.023 * (1.0 + travelAmount() * cos(2.0 * t + 2.11 * base.y));
    var outer: f32 = max(v.x, v.y) - 0.336 - rise;
    var inner: f32 = (v.x + v.y) * 0.70710678 - draw;
    var top: f32 = step(0.0, sin(4.0 * a));
    var bandA: f32 = abs(outer);
    var bandB: f32 = abs(inner);
    var depth: f32 = mix(smoothstep(b, b + w, bandA), 1.0 - smoothstep(b, b + w, bandB), top);
    var nearest: f32 = min(bandA, bandB);
    var d: f32 = mix(bandA, bandB, depth);
    var ink: vec3f = vec3f(0.039, 0.096, 0.113);
    var ivory: vec3f = vec3f(1.0, 0.871, 0.617);
    var clover: f32 = length(corner) - 0.159 - 0.047 * cos(4.0 * angleOf(corner) + 1.73 * travelAmount() * cos(3.0 * t));
    var well: f32 = max(outer, inner);
    var petal: f32 = r - 0.131 - 0.063 * cos(8.0 * a + 3.0 * t + 1.39 * travelAmount() * sin(2.0 * t + r * 14.4));
    var col: vec3f = mix(ink, vec3f(0.071, 0.538, 0.449), aa(min(well, clover), w));
    col = mix(col, ivory, aa(min(abs(petal), abs(clover)) - 0.011, w));
    col = mix(col, vec3f(0.921, 0.447, 0.118), aa(length(corner) - 0.061, w));
    col = mix(col, ink, aa(petal + 0.027, w));
    var strap: vec3f = mix(vec3f(0.093, 0.311, 0.587), vec3f(0.939, 0.483, 0.121), depth);
    strap = mix(strap, ivory, aa(abs(d - b * 0.68) - 0.008, w));
    var under: f32 = mix(bandB, bandA, top);
    var over: f32 = mix(bandA, bandB, top);
    strap *= 1.0 - relief * 0.76 * aa(under - b, w) * bell(46.3 * (over - b)) * smoothstep(b, b + 0.011, over);
    strap += relief * ivory * (0.33 * bell(167.3 * d) + 0.16 * pulse(24.0 * a - 3.0 * t));
    col = mix(col, ink, aa(nearest - b - 0.009, w));
    col *= 1.0 - 0.41 * relief * bell(42.4 * (nearest - b - 0.017));
    return mix(col, strap, aa(nearest - b, w));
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
