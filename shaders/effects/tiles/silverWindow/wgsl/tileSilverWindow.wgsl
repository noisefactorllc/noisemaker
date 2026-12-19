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

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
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

fn face8(p: vec2f, e: vec2f, g: vec2f, k: vec2f, l: vec2f, a: vec2f, b: vec2f, u: vec2f, v: vec2f) -> vec3f {
    var delta: vec2f = -2.0 * wrap2(0.5 * vec2f(dot(k, p), dot(l, p)));
    var h: f32 = dot(u, v);
    var det: f32 = 1.0 - h * h;
    // The acceptance window can cross a rounding boundary in either axis.
    // Remove the fractional displacement within the face before testing its center.
    var best: vec3f = vec3f(0.0, 0.0, 4.0);
    for (var i: i32 = 0; i < 4; i++) {
        var shift: vec2f = vec2f(f32(i % 2), f32(i / 2));
        if ((shift.x > 0.0 && abs(delta.x) < 0.79) || (shift.y > 0.0 && abs(delta.y) < 0.79)) { continue; }
        var d: vec2f = delta - shift * 2.0 * sign(delta);
        var ab: vec2f = (d - h * d.yx) / det;
        var win: vec2f = ab.x * u + ab.y * v;
        var q: vec2f = fract(0.5 * vec2f(dot(e, p) + dot(a, win), dot(g, p) + dot(b, win))) - vec2f(0.5);
        var c: vec2f = win - q.x * a - q.y * b;
        var test: vec2f = vec2f(dot(c, u), dot(c, v));
        var inside: vec2f = abs(test - h * test.yx) / det;
        var r: f32 = max(inside.x, inside.y);
        if (r < best.z) { best = vec3f(q, r); }
        if (r <= 0.5) { break; }
    }
    return best;
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var x: vec2f = 3.13 * p + travelAmount() * vec2f(1.0, 0.0);
    var face: vec3f = vec3f(0.0, 0.0, 2.0);
    var candidate: vec3f = face;
    var e: vec2f = vec2f(0.0);
    var g: vec2f = vec2f(0.0);
    // Choose the complementary axes whose intersection lies inside the acceptance window.
    candidate = face8(x, vec2f(1.0, 0.0), vec2f(0.707106781, 0.707106781), vec2f(0.0, 1.0), vec2f(-0.707106781, 0.707106781), vec2f(1.0, 0.0), vec2f(-0.707106781, 0.707106781), vec2f(0.0, -1.0), vec2f(0.707106781, 0.707106781));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2f(1.0, 0.0);
        g = vec2f(0.707106781, 0.707106781);
    }
    candidate = face8(x, vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.707106781, 0.707106781), vec2f(-0.707106781, 0.707106781), vec2f(1.0, 0.0), vec2f(0.0, -1.0), vec2f(-0.707106781, 0.707106781), vec2f(0.707106781, 0.707106781));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2f(1.0, 0.0);
        g = vec2f(0.0, 1.0);
    }
    candidate = face8(x, vec2f(1.0, 0.0), vec2f(-0.707106781, 0.707106781), vec2f(0.707106781, 0.707106781), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(0.707106781, 0.707106781), vec2f(-0.707106781, 0.707106781), vec2f(0.0, -1.0));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2f(1.0, 0.0);
        g = vec2f(-0.707106781, 0.707106781);
    }
    candidate = face8(x, vec2f(0.707106781, 0.707106781), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(-0.707106781, 0.707106781), vec2f(-0.707106781, 0.707106781), vec2f(0.0, -1.0), vec2f(1.0, 0.0), vec2f(0.707106781, 0.707106781));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2f(0.707106781, 0.707106781);
        g = vec2f(0.0, 1.0);
    }
    candidate = face8(x, vec2f(0.707106781, 0.707106781), vec2f(-0.707106781, 0.707106781), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(-0.707106781, 0.707106781), vec2f(0.707106781, 0.707106781), vec2f(1.0, 0.0), vec2f(0.0, -1.0));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2f(0.707106781, 0.707106781);
        g = vec2f(-0.707106781, 0.707106781);
    }
    candidate = face8(x, vec2f(0.0, 1.0), vec2f(-0.707106781, 0.707106781), vec2f(1.0, 0.0), vec2f(0.707106781, 0.707106781), vec2f(0.0, -1.0), vec2f(0.707106781, 0.707106781), vec2f(1.0, 0.0), vec2f(-0.707106781, 0.707106781));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2f(0.0, 1.0);
        g = vec2f(-0.707106781, 0.707106781);
    }

    var q: vec2f = face.xy;
    var local: vec2f = e * q.x + g * q.y;
    var center: vec2f = x - local;
    var id: f32 = pulse(18.0 * center.x + 9.0 * center.y);
    var square: f32 = 1.0 - step(0.4, abs(dot(e, g)));
    var distanceToEdge: f32 = min(0.5 - abs(q.x), 0.5 - abs(q.y));
    var glint: f32 = t - 1.76 * length(center) + 0.61 * sin(2.0 * t + id);
    var r: f32 = length(local) / ((0.147 + 0.123 * shape + 0.048 * travelAmount() * cos(glint)) * (1.0 + 0.39 * square));
    var z: f32 = sqrt(max(0.0, 1.0 - r * r));
    var normal: vec3f = vec3f(normalize(local + vec2f(0.00001, 0.0)) * r, z);
    var spec: f32 = max(0.0, dot(normal, vec3f(0.6 * cos(glint), 0.6 * sin(glint), 0.8)));
    var glass: vec3f = mix(vec3f(0.09, 0.42, 0.73), vec3f(0.34, 0.92, 0.76), square);
    glass *= (0.21 + id * 0.29 + z * 0.37);
    glass += relief * (vec3f(1.2) * pow(min(1.0, spec), 39.0) + vec3f(0.22, 0.37, 0.43) * bell(14.0 * (r - 0.88)));
    var shine: f32 = pulse(t + 4.0 * (local.x + local.y) + 1.4 * id);
    var col: vec3f = vec3f(0.053, 0.128, 0.21) * (0.68 + id);
    col += vec3f(1.0, 0.55, 0.26) * (0.23 + 0.68 * shine) * (bell(64.0 * (distanceToEdge - 0.05)) + bell(18.0 * (r - 1.14)));
    col += vec3f(0.16, 0.32, 0.41) * bell(74.0 * (abs(q.x) - abs(q.y))) * distanceToEdge;
    var caustic: f32 = length(local + 0.067 * vec2f(cos(glint), sin(2.0 * glint + id)));
    col *= 1.0 - 0.62 * relief * bell(24.0 * (caustic - 0.31));
    glass += relief * vec3f(0.19, 0.42, 0.45) * bell(18.0 * (caustic - 0.13));
    return mix(col, glass, aa(r - 1.0, px() * 11.6));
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
