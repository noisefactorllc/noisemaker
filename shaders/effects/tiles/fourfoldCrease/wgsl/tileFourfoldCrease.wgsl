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

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn angleOf(p: vec2f) -> f32 {
    return atan2(p.y, p.x + 0.0000001);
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
    var g: vec2f = rot(p * 1.122, 0.246);
    var w: f32 = px() * 1.122;
    var amp: f32 = 0.037 + 0.081 * shape;
    var hinge: f32 = amp + 0.041 * travelAmount() * sin(2.0 * t);
    var u: vec2f = g + hinge * vec2f(sin(TAU * g.y), -sin(TAU * g.x));
    var q: vec2f = wrap2(u);
    var id: vec2f = floor(u + vec2f(0.5));
    var alt: f32 = 2.0 * fract((id.x + id.y) * 0.5);
    var v: vec2f = vec2f(q.x, q.y * (1.0 - 2.0 * alt));
    var turn: f32 = floor(angleOf(v) * 4.0 / TAU + 0.5);
    var f: vec2f = rot(v, -turn * PI * 0.5);
    var gap: f32 = 0.7071 * (f.x - abs(f.y));
    var seam: f32 = min(gap, 0.5 - f.x);
    var unfold: f32 = t - dot(id, vec2f(1.279, 0.941)) + turn * PI * 0.5;
    var ratio: f32 = (0.54 * sin(2.0 * unfold + PI * alt + 1.31) + 0.34 * cos(unfold - 0.61 * sin(unfold))) * travelAmount();
    var crease: f32 = f.y - ratio * f.x;
    var lip: f32 = 0.287 - f.x + 0.401 * f.y + 0.102 * travelAmount() * cos(unfold - 4.31 * f.y);
    var lime: vec3f = vec3f(0.969, 0.854, 0.463);
    var orange: vec3f = vec3f(0.889, 0.269, 0.139);
    var iris: vec3f = vec3f(0.147, 0.201, 0.457);
    var jade: vec3f = vec3f(0.076, 0.578, 0.573);
    var odd: f32 = 2.0 * fract(turn * 0.5);
    var col: vec3f = mix(mix(lime, orange, odd), mix(jade, iris, odd), alt);
    col *= 0.741 + 0.259 * aa(crease, w);
    var flap: vec3f = mix(orange, lime, alt);
    flap = mix(flap, mix(iris, jade, alt), odd);
    col = mix(col, flap * 0.914, aa(lip, w));
    var shade: f32 = min(abs(crease), abs(lip));
    col += vec3f(0.077, 0.092, 0.107) * bell(79.7 * (seam - 0.023));
    col *= 1.0 - relief * (0.67 * bell(22.4 * seam) + 0.41 * bell(34.1 * shade));
    col += vec3f(1.0, 0.934, 0.788) * relief * (0.43 * bell(124.1 * (lip + 0.012)) + 0.441 * bell(103.1 * (crease - 0.009)));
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
