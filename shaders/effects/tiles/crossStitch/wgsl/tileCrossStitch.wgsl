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
    var warpGrid: vec2f = rot(p, 0.785398163) * 3.41;
    var st: vec2f = warpGrid + vec2f(2.0, -2.0) * ((t + 0.35 * sin(2.0 * t)) / TAU);
    st += 0.49 * travelAmount() * vec2f(sin(0.81 * warpGrid.y + 2.0 * t), cos(0.92 * warpGrid.x - t));
    var q: vec2f = wrap2(st);
    var width: f32 = 0.162 + 0.19 * shape;
    var w: f32 = 3.13 * px();
    var high: f32 = step(0.0, cos(PI * (floor(st.x + 0.5) + floor(st.y + 0.5))));
    var roll: f32 = 1.41 * travelAmount() * cos(2.0 * t - 1.26 * warpGrid.x + 0.76 * warpGrid.y);
    var yarn: vec2f = q + 0.031 * sin(TAU * st.yx + vec2f(roll, -roll));
    var d: vec2f = abs(yarn) - vec2f(width);
    var h: vec2f = sqrt(max(vec2f(0.0), vec2f(1.0) - yarn * yarn / (width * width)));
    var thread: vec2f = cos(31.0 * yarn / width + 3.0 * sin(TAU * st.yx) + vec2f(4.0, -4.0) * t);
    var lighting: vec2f = vec2f(0.156) + h * 0.78 + thread * (0.136 - 0.095 * smoothstep(0.005, 0.015, px()));
    var warp: vec3f = vec3f(0.97, 0.39, 0.047) * lighting.x;
    var weft: vec3f = vec3f(0.15, 0.89, 0.83) * lighting.y;
    warp += vec3f(0.46, 0.42, 0.26) * bell(48.0 * (abs(yarn.x) - width * 0.71));
    weft += vec3f(0.31, 0.39, 0.46) * bell(48.0 * (abs(yarn.y) - width * 0.71));
    var castX: f32 = 1.0 - relief * 0.89 * aa(abs(yarn.x + 0.064) - width - 0.032, 0.105);
    var castY: f32 = 1.0 - relief * 0.89 * aa(abs(yarn.y - 0.064) - width - 0.032, 0.105);
    var dark: vec3f = vec3f(0.014, 0.018, 0.038);
    var a: vec3f = mix(mix(dark, warp * castY, aa(d.x, w)), weft, aa(d.y, w));
    var b: vec3f = mix(mix(dark, weft * castX, aa(d.y, w)), warp, aa(d.x, w));
    return mix(a, b, high);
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
