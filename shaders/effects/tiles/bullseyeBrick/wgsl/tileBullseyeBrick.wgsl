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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var q: vec2f = p * vec2f(2.08, 3.13) + travelAmount() * vec2f(0.0, 0.17);
    q += vec2f(0.5 * floor(q.y), 0.0);
    var u: vec2f = fract(q) - vec2f(0.5);
    var d: f32 = 0.5 - max(abs(u.x), abs(u.y));
    var r: f32 = length(u * vec2f(1.44, 1.0));
    var arrival: f32 = 2.0 * t - dot(floor(q), vec2f(1.33, 0.71));
    var ring: f32 = pulse(59.0 * r - 3.0 * arrival + 0.25 * sin(u.y * 23.0));
    var lens: vec2f = u * (0.39 * shape / (0.043 + r * r) + 0.109 * ring - 0.74 * bell(d * 21.0));
    var ray: vec2f = p * 2.71 + lens + travelAmount() * vec2f(1.11 * sin(arrival - 7.0 * r), 0.77 * cos(3.0 * t - 3.8 * p.x));
    var ribbon: f32 = pulse(2.44 * ray.x - 2.83 * ray.y);
    var crossing: f32 = pulse(1.98 * ray.x + 2.12 * ray.y);
    var col: vec3f = mix(vec3f(0.024, 0.13, 0.18), vec3f(0.081, 0.61, 0.69), crossing);
    col = mix(col, vec3f(0.92, 0.48, 0.19), smoothstep(0.58, 0.91, ribbon));
    col *= 0.77 + 0.18 * ring - 0.15 * bell(d * 11.0);
    col += vec3f(0.89, 0.96, 0.92) * relief * (pow(crossing, 9.0) * 0.36 + 0.62 * bell((r - 0.112) * 73.0) + bell((d - 0.062) * 86.0) * (u.y - u.x + 0.43));
    col += vec3f(0.86, 0.97, 1.0) * relief * 0.61 * bell(length(u - vec2f(-0.037, 0.056)) * 47.0);
    return mix(vec3f(0.052, 0.089, 0.107), col, smoothstep(0.021, 0.043, d));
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
