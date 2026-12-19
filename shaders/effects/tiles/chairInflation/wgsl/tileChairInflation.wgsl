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

fn chairEdge(p: vec2f) -> f32 {
    return min(min(p.x, p.y), min(2.0 - max(p.x, p.y), max(1.0 - p.x, 1.0 - p.y)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var uv: vec2f = p * 0.91 + vec2f(0.71 + 0.112 * sin(t - 2.37 * p.y), 0.069 * sin(2.0 * t - 1.9 * p.x)) * travelAmount();
    var q: vec2f = fract(uv / vec2f(3.0, 2.0)) * vec2f(3.0, 2.0);
    if (q.x > 2.0 || (q.x > 1.0 && q.y > 1.0)) { q = vec2f(3.0, 2.0) - q; }
    var parent: f32 = 10.0;
    var hueKey: f32 = 0.0;
    var dir: f32 = 0.0;
    for (var i: i32 = 0; i < 3; i++) {
        parent = min(parent * 2.0, chairEdge(q));
        q *= 2.0;
        dir = 0.0;
        if (q.x > 1.0 && q.y > 1.0 && q.x < 3.0 && q.y < 3.0) {
            q -= vec2f(1.0);
            dir = 1.0;
        } else if (q.x > 2.0) {
            q = vec2f(4.0 - q.x, q.y);
            dir = 2.0;
        } else if (q.y > 2.0) {
            q = vec2f(q.x, 4.0 - q.y);
            dir = 3.0;
        }
        hueKey = 0.52 * hueKey + dir * 0.25;
    }
    var rim: f32 = chairEdge(q);
    var wave: f32 = pulse(t + 9.7 * hueKey + 1.19 * sin(2.0 * t - 1.87 * uv.y + uv.x));
    var w: f32 = 5.9 * px();
    var inset: f32 = 0.026 + 0.064 * shape + 0.139 * wave * wave * travelAmount();
    var dye: vec3f = mix(vec3f(0.092, 0.39, 0.43), vec3f(0.96, 0.73, 0.41), wave);
    if (dir > 1.4) { dye = mix(vec3f(0.68, 0.096, 0.052), vec3f(0.99, 0.41, 0.073), wave); }
    dye *= 0.79 + 0.18 * q.y + relief * (0.57 * bell(34.0 * (rim - inset - 0.092)) - 0.5 * bell(41.0 * (rim - inset - 0.036)));
    var gap: f32 = min(rim - inset, parent * 1.34 - inset - 0.081);
    var under: vec3f = vec3f(0.039, 0.029, 0.071) + vec3f(0.22, 0.092, 0.019) * bell(14.0 * (parent - 0.053)) * wave;
    return mix(under, dye, smoothstep(-w, w, gap));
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
