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

fn noise2(p: vec2f) -> f32 {
    let a = vec2i(floor(p));
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(a), hash21(a + vec2i(1, 0)), u.x);
    var c: f32 = mix(hash21(a + vec2i(0, 1)), hash21(a + vec2i(1)), u.x);
    return mix(b, c, u.y);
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
    var g: vec2f = vec2f(1.048, 1.091) * p;
    var w: f32 = px() * 1.091;
    var k: f32 = 2.0 * t + 1.1 * sin(t + 1.81 * g.x - 0.91 * g.y);
    var dy: f32 = 0.123 * travelAmount() * sin(k + PI * g.x);
    var v: vec2f = g + vec2f(0.087 * travelAmount() * sin(PI * g.y + k), dy);
    var u: vec2f = abs(wrap2(v));
    var corner: vec2f = vec2f(0.5) - u;
    var h: f32 = 1.0 / 17.0;
    var terrace: f32 = (floor(u.x / h) + 0.5) * h;
    var lineX: f32 = (floor(u.y / h) + 0.5) * h;
    var cut: f32 = 0.5 - terrace - u.y;
    var stair: f32 = min(abs(cut), abs(0.5 - lineX - u.x));
    var alt: f32 = step(cut, 0.0);
    var q: vec2f = mix(u, corner, alt);
    var reach: f32 = 0.187 + 0.063 * shape + 0.033 * travelAmount() * sin(k + PI * alt);
    var horn: f32 = min(box2(q - vec2f(reach * 0.5, 0.067), vec2f(reach * 0.5, 0.028)), box2(q - vec2f(reach, 0.114), vec2f(0.028, 0.078)));
    horn = min(horn, box2(q - vec2f(reach - 0.053, 0.153), vec2f(0.077, 0.021)));
    var tileD: f32 = q.x + q.y;
    var tooth: f32 = abs(q.x - 0.079) + abs(q.y - 0.247) - 0.057;
    var mark: f32 = min(min(horn, tooth), abs(tileD - 0.412) - 0.016);
    var red: vec3f = vec3f(0.752, 0.159, 0.091);
    var black: vec3f = vec3f(0.091, 0.129, 0.148);
    var wool: vec3f = vec3f(0.984, 0.865, 0.634);
    var sun: vec3f = vec3f(0.996, 0.618, 0.158);
    var col: vec3f = mix(red, black, alt);
    col = mix(col, mix(wool, sun, alt), aa(mark, w));
    col = mix(col, mix(black, red, alt), aa(min(tileD - 0.089, tooth + 0.041), w));
    col = mix(col, mix(sun, wool, alt), aa(abs(tileD - 0.056) - 0.012, w));
    col = mix(col, wool, aa(stair - 0.013, w));
    var weft: f32 = pulse(TAU * v.y * 77.0) * pulse(56.0 * TAU * v.x);
    var pile: f32 = noise2(v * vec2f(83.0, 63.0));
    col *= 0.991 + relief * ((0.319 * weft - 0.096) * (1.0 - smoothstep(0.003, 0.009, w)) + 0.491 * (pile - 0.5));
    return col * (1.0 - relief * 0.47 * bell(76.0 * mark));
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
