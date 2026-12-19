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
    var g: vec2f = vec2f(1.327, 0.853) * p;
    var w: f32 = px() * 1.327;
    var fold: f32 = cos(PI * g.x + 2.0 * t + 0.341 * travelAmount() * sin(PI * g.y + t + 0.9 * cos(2.0 * t - 1.79 * g.x)));
    var x: f32 = g.x + 0.043 * travelAmount() * sin(2.0 * t + PI * g.y);
    var yarn: f32 = floor(53.0 * x);
    var slot: f32 = yarn - floor(yarn / 106.0) * 106.0;
    var nextSlot: f32 = slot + 1.0 - 106.0 * step(105.5, slot + 1.0);
    var fuzz: f32 = smoothstep(0.161, 0.839, fract(53.0 * x));
    var bleed: f32 = mix(hash21(vec2i(floor(vec2f(slot, 1.0)))), hash21(vec2i(floor(vec2f(nextSlot, 1.0)))), fuzz) - 0.5;
    var stagger: f32 = (0.017 + shape * 0.087) * bleed;
    var y: f32 = g.y + stagger + 0.165 * travelAmount() * fold;
    var q: vec2f = wrap2(vec2f(x, y));
    var d: f32 = abs(q.x) + abs(q.y);
    var flare: f32 = 0.039 * travelAmount() * sin(3.0 * t - d * TAU);
    var border: f32 = abs(d - 0.5) - 0.129 - 0.037 * shape - flare;
    var drop: f32 = abs(abs(q.x) - 0.245) + 0.537 * abs(abs(q.y) - 0.245 + 0.054 * travelAmount() * cos(2.0 * t - 2.37 * g.y + 0.53 * g.x));
    var dark: vec3f = vec3f(0.078, 0.097, 0.193);
    var red: vec3f = vec3f(0.733, 0.123, 0.178);
    var gold: vec3f = vec3f(0.934, 0.567, 0.153);
    var cream: vec3f = vec3f(1.0, 0.909, 0.707);
    var col: vec3f = mix(red, dark, aa(border, w));
    col = mix(col, cream, aa(abs(border) - 0.028, w));
    col = mix(col, gold, aa(min(abs(border + 0.069) - 0.016, drop - 0.099), w));
    col = mix(col, cream, aa(min(abs(d - 0.163), abs(d - 0.837)) - 0.023, w));
    col = mix(col, dark, aa(min(min(d, 1.0 - d) - 0.094, drop - 0.047), w));
    var satin: f32 = pulse(TAU * 53.0 * x) * (1.0 - smoothstep(0.002, 0.009, w));
    var loopY: f32 = pulse(TAU * 91.0 * y + PI * yarn) * (1.0 - smoothstep(0.002, 0.007, w));
    return col * (1.0 + relief * (0.172 * fold + 0.26 * bleed + 0.351 * (satin - loopY))) + cream * relief * 0.137 * bell(6.4 * (fold - 0.81));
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
