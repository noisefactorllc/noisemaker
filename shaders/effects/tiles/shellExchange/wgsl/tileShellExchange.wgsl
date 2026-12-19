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

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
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

fn shellBand(centre: vec2f, focus: vec2f, size: f32) -> f32 {
    var u: f32 = (length(centre - focus) - size) / 1.027;
    return smoothstep(0.051, 0.91, exp(-u * u));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var grid: vec2f = rot(p, PI * 0.25) * 2.459;
    var focus: vec2f = travelAmount() * vec2f(0.31 * sin(2.0 * t), 0.15 + 0.46 * cos(t));
    var size: f32 = 2.439 + travelAmount() * (0.93 * sin(t + 0.83 + 0.39 * cos(2.0 * t)) + 0.27 * sin(3.0 * t));
    // Each end of a shared edge samples the annulus at its own lattice vertex.
    var root: vec2f = floor(grid + vec2f(0.5, 0.0));
    var lower: f32 = shellBand(root, focus, size);
    var upper: f32 = shellBand(root + vec2f(0.0, 1.0), focus, size);
    var shear: f32 = mix(lower, upper, smoothstep(0.0, 1.0, fract(grid.y)));
    var ripple: f32 = sin(TAU * grid.x) * (1.0 - cos(TAU * grid.y));
    var bend: f32 = (0.077 + 0.022 * travelAmount() * sin(2.0 * t + 0.91 * grid.x)) * shear;
    var plane: vec2f = grid + vec2f(0.0, bend * ripple);
    var w: f32 = px() * 2.51;
    var anchor: vec2f = floor(plane + vec2f(0.5));
    var tileUV: vec2f = plane - anchor;
    var band: f32 = dot(anchor, vec2f(0.70710678));
    var winding: f32 = shellBand(anchor, focus, size);
    var parity: f32 = fract(0.5 * (anchor.x + anchor.y)) * 2.0;
    var side: f32 = 1.0 - 2.0 * parity;
    var surge: f32 = 2.0 * t - 1.37 * band;
    var r: f32 = length(tileUV);
    var cut: f32 = 1.0 - smoothstep(0.461, 0.5, r);
    var taper: f32 = 0.044 + 0.152 * shape;
    var rate: f32 = (3.36 + 1.81 * shape + 0.647 * travelAmount() * sin(surge)) * winding;
    var curl: f32 = rate * side * log((0.5 + taper) / (min(0.5, r) + taper));
    var q: vec2f = rot(tileUV, curl);
    var rim: f32 = min(abs(q.x) / sqrt(1.0 + cut * rate * rate * q.y * q.y / ((r + taper) * (r + taper))), 0.5 - abs(tileUV.y));
    var idX: f32 = anchor.x + step(0.0, q.x);
    var idY: f32 = anchor.y;
    var light: f32 = fract(0.5 * (idX + idY)) * 2.0;
    var owner: f32 = (idX - 0.5 + idY) * 0.70710678;
    var stain: f32 = shellBand(vec2f(idX - 0.5, idY), focus, size);
    var pewter: vec3f = vec3f(0.074, 0.254, 0.284);
    var shell: vec3f = mix(vec3f(0.041, 0.584, 0.542), vec3f(0.835, 0.266, 0.112), light);
    var pearl: vec3f = vec3f(1.0, 0.918, 0.737);
    var ink: vec3f = vec3f(0.068, 0.111, 0.161);
    var tileColor: vec3f = mix(mix(pewter, pearl, light), shell, 0.71 * stain);
    var diamond: vec2f = vec2f(0.5 - abs(q.x), q.y);
    var ridge: f32 = 0.5 - max(diamond.x, abs(diamond.y));
    var slope: f32 = mix(0.77, 1.08, smoothstep(-0.03, 0.03, diamond.y - diamond.x));
    var col: vec3f = tileColor * (1.0 + relief * (slope - 0.887 + 0.183 * (ridge - 0.25) + 0.184 * travelAmount() * cos(2.0 * t - owner * 1.37 + 5.0 * ridge)));
    var a: f32 = angleOf(tileUV);
    var depth: f32 = abs(q.x) / max(r, 0.001);
    var halfTurn: f32 = fract((a + curl) / PI + 0.5);
    var septum: f32 = 7.0 * a / TAU + 0.191 * sin(TAU * halfTurn) - 1.17 * r * side;
    var septaLine: f32 = abs(cell(septum)) * r * 0.89;
    var amber: f32 = 0.14 + 0.59 * depth;
    var shine: f32 = pulse(5.0 * a - side * 21.47 * r + surge);
    var radius: f32 = 0.498 * winding * (0.932 + 0.065 * cos(2.0 * a + curl - 0.37 * travelAmount() * sin(surge)));
    var coast: f32 = r - radius;
    var nacre: vec3f = mix(shell, pearl, amber);
    nacre *= 0.87 + 0.173 * cos(TAU * septum);
    nacre = mix(nacre, ink, aa(septaLine - 0.007, w));
    nacre += pearl * relief * (0.36 * bell(103.0 * (septaLine - 0.019)) + 0.31 * shine);
    nacre = mix(nacre, pearl, aa(r - 0.061 * winding, w));
    col = mix(col, nacre, aa(coast, w) * smoothstep(0.0, 0.03, radius));
    col = mix(col, pearl, aa(abs(coast) - 0.009, w) * smoothstep(0.0, 0.03, radius));
    col = mix(col, mix(pearl, shell, light), aa(abs(rim - 0.034) - 0.006, w));
    col *= 1.0 - 0.568 * relief * bell(32.0 * rim);
    return mix(col, ink, aa(rim - 0.011, w));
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
