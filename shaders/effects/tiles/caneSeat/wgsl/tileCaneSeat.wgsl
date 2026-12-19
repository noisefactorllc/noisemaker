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
    var q: vec2f = p * 3.48 + travelAmount() * vec2f(0.0, 0.48);
    q += travelAmount() * vec2f(0.172, 0.129) * sin(q.yx * vec2f(1.16, 1.73) + vec2f(2.0 * t, -t));
    var w: f32 = px() * 3.6;
    var width: f32 = 0.057 + shape * 0.052;
    var col: vec3f = vec3f(0.074, 0.055, 0.034);
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var u: vec2f = rot(q, 0.5 * PI * k);
        var z: f32 = abs(cell(u.x)) - 0.149;
        if (i > 1) {
            u = rot(q, PI * (0.25 + 0.5 * k)) * 1.41421356;
            z = cell(u.x - 0.5);
        }
        var d: f32 = abs(z) - width;
        var strand: f32 = hash21(vec2i(floor(vec2f(floor(u.x + 0.5 - 0.5 * step(1.5, k)), k))));
        var grain: f32 = noise2(vec2f(94.0 * z, u.y * 2.0));
        var sheen: f32 = pulse(0.71 * u.y + strand + travelAmount() * 2.74 * sin(2.0 * t - u.y + k + strand) + z * 16.0);
        var fiber: vec3f = mix(vec3f(0.43, 0.195, 0.075), vec3f(0.93, 0.67, 0.33), strand);
        fiber *= 0.61 + 0.33 * grain + 0.28 * sheen;
        fiber += vec3f(0.92, 0.86, 0.56) * relief * bell((z + width * 0.34) * 102.0) * sheen;
        var layer: f32 = 1.0;
        var xCross: f32 = cell(q.x);
        var yCross: f32 = cell(q.y);
        if (i == 1 && xCross * yCross > 0.0) {
            layer = 1.0 - aa(abs(abs(xCross) - 0.149) - width, w);
        }
        if (i == 2) {
            layer = 1.0 - aa(abs(abs(xCross) - 0.149) - width, w);
        }
        if (i == 3) {
            layer = 1.0 - aa(abs(abs(yCross) - 0.149) - width, w);
        }
        var over: f32 = pulse(u.y * TAU * 2.0 + 0.43 * k);
        fiber *= 1.0 - relief * 0.31 * over;
        col *= 1.0 - layer * relief * 0.94 * bell(17.0 * d);
        col = mix(col, fiber, layer * aa(d, w));
    }
    return col;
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
