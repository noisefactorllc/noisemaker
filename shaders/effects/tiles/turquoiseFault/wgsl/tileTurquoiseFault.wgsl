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

fn noise2(p: vec2f) -> f32 {
    let a = vec2i(floor(p));
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(a), hash21(a + vec2i(1, 0)), u.x);
    var c: f32 = mix(hash21(a + vec2i(0, 1)), hash21(a + vec2i(1)), u.x);
    return mix(b, c, u.y);
}

fn fbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var value: f32 = 0.0;
    var scale: f32 = 0.5333333;
    for (var i: i32 = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2f(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2f(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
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

fn facets(q: vec2f, jitter: f32) -> vec4f {
    var center: vec2f = floor(q);
    var u: vec2f = vec2f(0.0);
    var best: f32 = 8.0;
    var nextBest: f32 = 8.0;
    var key: f32 = 0.0;
    for (var j: i32 = -1; j <= 1; j++) {
        for (var i: i32 = -1; i <= 1; i++) {
            var id: vec2f = center + vec2f(f32(i), f32(j));
            var k: f32 = hash21(vec2i(floor(id)));
            var offset: vec2f = vec2f(k, hash21(vec2i(floor(id + vec2f(78.0, 0.0))))) - vec2f(0.5);
            var v: vec2f = q - id - vec2f(0.5) - jitter * offset;
            var r: f32 = dot(v, v);
            if (r < best) {
                nextBest = best;
                best = r;
                u = v;
                key = k;
            } else {
                nextBest = min(nextBest, r);
            }
        }
    }
    return vec4f(u, 0.5 * (sqrt(nextBest) - sqrt(best)), key);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var q: vec2f = rot(p, -0.32) * 3.4 + travelAmount() * vec2f(0.47, 0.0);
    var grain: f32 = fbm(q * 6.2);
    var h: vec4f = facets(q + 0.18 * vec2f(grain, noise2(q * 3.5)), 0.77);
    var w: f32 = 0.008 + 0.068 * shape;
    var d: f32 = h.z - w;
    var cloud: f32 = 0.47 * h.w + 0.59 * grain;
    var light: f32 = pulse(q.x + q.y * 1.4 + travelAmount() * (2.16 * sin(t * 2.0 - grain * 3.9 + 0.53 * q.y) + 1.07 * cos(t + q.x - q.y)) + 1.2 * h.x);
    var gem: vec3f = mix(vec3f(0.008, 0.145, 0.236), vec3f(0.27, 0.88, 0.76), cloud);
    var seam: f32 = bell((grain + 0.24 * h.w - 0.754) * 69.0);
    gem = mix(gem, vec3f(0.46, 0.31, 0.145), 0.54 * seam);
    gem *= 0.63 + 0.42 * light + 0.15 * noise2(q * 49.0);
    gem += relief * vec3f(0.62, 0.91, 0.93) * (0.34 * bell((light - 0.978) * 28.0) + 0.32 * bell(82.0 * (d - 0.042)));
    var vein: vec3f = vec3f(0.12, 0.056, 0.033) + vec3f(0.92, 0.65, 0.29) * smoothstep(0.39, 0.71, grain) * (0.6 + 0.47 * light);
    vein += vec3f(0.92, 0.72, 0.28) * relief * light * bell((d + 0.007) * 123.0);
    vein *= 0.43 + 0.73 * bell((d + w * 0.55) * 120.0);
    gem *= 1.0 - relief * 0.71 * bell((d - 0.014) * 29.0);
    return mix(vein, gem, smoothstep(-px() * 3.0, px() * 3.0, d));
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
