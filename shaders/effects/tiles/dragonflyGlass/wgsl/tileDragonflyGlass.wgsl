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
    var q: vec2f = rot(p, 0.46) * vec2f(6.7 - 4.4 * shape, 6.8);
    q += vec2f(0.24 * q.y + travelAmount() * 0.29 * sin(t - 1.47 * q.y + 0.32 * cos(2.0 * q.x + t)), 0.45 * sin(q.x * 0.88) + travelAmount() * (0.41 + 0.17 * sin(1.07 * q.x - 2.0 * t)));
    var h: vec4f = facets(q, 0.78);
    var arch: f32 = 0.5 - abs(cell(q.y * 0.25 + 0.032 * sin(q.x * 1.33)));
    var d: f32 = min(h.z, arch * 1.05);
    var film: f32 = 0.84 * h.w + 0.43 * length(h.xy) + 0.53 * noise2(q * 1.5) + 0.13 * bell(h.z * 13.0);
    var gloss: f32 = sin(q.y * 0.79 - q.x * 1.3 + 2.3 * travelAmount() * sin(2.0 * t + 0.24 * q.x));
    var membrane: vec3f = vec3f(0.47, 0.59, 0.64) + vec3f(0.17, 0.20, 0.23) * cos(vec3f(4.2, 2.1, 0.4) + vec3f(4.7 * film + gloss * 2.9));
    membrane *= 0.65 + 0.21 * gloss + 0.095 * noise2(q * 48.0);
    membrane += vec3f(0.48, 0.78, 0.75) * relief * bell((gloss - 0.83 + 0.37 * h.x) * 6.7);
    var vein: vec3f = vec3f(0.084, 0.057, 0.062) + vec3f(0.92, 0.52, 0.18) * relief * bell((d - 0.017) * 92.0) * (0.61 + 0.32 * gloss);
    membrane *= 1.0 - 0.58 * relief * bell(arch * 12.0);
    membrane += vec3f(0.52, 0.87, 0.98) * relief * 0.34 * bell((d - 0.064) * 62.0);
    return mix(vein, membrane * (1.0 - relief * 0.72 * bell(14.0 * d)), smoothstep(0.019, 0.029 + px() * 4.8, d));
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
