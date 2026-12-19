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
    var v: vec2f = 2.73 * p + vec2f(0.62, 0.0) * travelAmount();
    var n: vec2f = floor(v);
    var q: vec2f = fract(v);
    if (hash21(vec2i(floor(n))) < 0.5) { q.x = 1.0 - q.x; }
    var over: f32 = step(1.0, q.x + q.y);
    var corner: vec2f = abs(q - vec2f(over));
    var dist: f32 = length(corner) - 0.5;
    var gap: f32 = abs(dist);
    var phi: f32 = atan2(corner.y, corner.x + 0.000001);
    var order: f32 = 1.0 - 2.0 * fract(0.5 * (n.y + n.x)) * 2.0;
    var arc: f32 = phi * order;
    var width: f32 = 0.11 + 0.083 * shape + 0.046 * travelAmount() * sin(2.0 * t - 2.81 * v.x + 1.43 * v.y);
    var rim: f32 = gap - width;
    var w: f32 = px() * 2.29;
    var gloss: f32 = pulse(2.0 * t + 1.67 * v.x + 1.3 * v.y);
    var tide: f32 = pulse(16.0 * arc + 3.0 * t + 1.07 * sin(t + 1.28 * v.x + 1.74 * v.y));
    var zip: f32 = pulse(40.0 * arc - 4.0 * t);
    var floorColor: vec3f = vec3f(0.029, 0.058, 0.119) + vec3f(0.13, 0.11, 0.16) * bell(151.0 * (gap - width - 0.036));
    var enamel: vec3f = mix(vec3f(0.018, 0.42, 0.45), vec3f(0.039, 0.91, 0.76), tide);
    enamel *= 0.27 + 0.73 * sqrt(max(0.0, 1.0 - dist * dist / (width * width)));
    enamel += vec3f(0.98, 0.53, 0.091) * aa(abs(gap - 0.66 * width) - 0.025, w);
    enamel *= 0.56 + 0.26 * zip + 0.21 * gloss;
    enamel += vec3f(1.0, 0.93, 0.57) * relief * (0.24 + 0.76 * gloss) * bell(85.0 * (gap - 0.42 * width));
    var filament: f32 = smoothstep(0.78, 0.99, pulse(4.0 * arc + 2.0 * t));
    enamel += vec3f(0.72, 0.84, 0.38) * filament * aa(gap - 0.026, w);
    floorColor += vec3f(0.13, 0.23, 0.29) * bell(41.0 * (gap - 0.28)) * gloss;
    return mix(floorColor, enamel, aa(rim, w));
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
