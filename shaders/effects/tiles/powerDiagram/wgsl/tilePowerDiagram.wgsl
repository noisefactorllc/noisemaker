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

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var x: vec2f = p * 3.16;
    var n: vec2f = floor(x);
    var center: vec2f = vec2f(0.0);
    var best: f32 = 8.0;
    var edge: f32 = 8.0;
    var seed: f32 = 0.0;
    var tide: f32 = 0.0;
    for (var i: i32 = 0; i < 9; i++) {
        var id: vec2f = n + vec2f(f32(i % 3) - 1.0, f32(i / 3) - 1.0);
        var key: f32 = hash21(vec2i(floor(8.0 * fract(id / 8.0) + vec2f(0.01))));
        var h: f32 = pulse(5.3 * key + t - TAU * (id.x - id.y) / 8.0);
        var u: vec2f = id + vec2f(0.5) + 0.198 * vec2f(cos(key * 3.7 + t - TAU * id.y / 8.0), sin(key * 2.3 - 2.0 * t + TAU * id.x / 4.0)) * travelAmount();
        var d: f32 = dot(x - u, x - u) - (0.064 + 0.22 * shape) * h;
        edge = min(edge, max(best, d));
        if (d < best) {
            best = d;
            center = u;
            seed = key;
            tide = h;
        }
    }
    var q: vec2f = x - center;
    var margin: f32 = edge - best;
    var color: vec3f = mix(vec3f(0.025, 0.11, 0.22), vec3f(0.11, 0.79, 0.58), seed);
    if (seed > 0.71) { color = mix(vec3f(0.98, 0.21, 0.09), vec3f(0.91, 0.77, 0.29), tide); }
    var glint: f32 = bell(6.1 * (q.x + (seed - 0.5) * q.y - 0.29 * cos(t + seed * 4.1)));
    color *= 0.66 + 0.21 * q.y + 0.31 * tide + 0.22 * pulse(6.2 * margin + 7.8 * seed + t);
    color += (vec3f(0.38, 0.54, 0.71) * glint + vec3f(0.46, 0.67, 0.91) * bell(28.0 * (margin - 0.133))) * relief;
    color *= 0.094 + 0.906 * smoothstep(0.0, 0.079 + px() * 2.1, margin);
    return color;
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
