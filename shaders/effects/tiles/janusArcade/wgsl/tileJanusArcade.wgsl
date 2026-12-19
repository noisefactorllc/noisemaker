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

fn janusCut(id: f32, side: f32, wave: f32, zig: f32, profile: f32) -> f32 {
    var band: f32 = clamp(0.5 + (id * side - wave) / 6.19, 0.0, 1.0);
    return id + mix(zig, profile, band);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var w: f32 = px() * 2.25;
    var yLine: f32 = 1.86 * p.y - 0.091 * travelAmount() * sin(2.0 * t + 2.13 * p.x);
    var y: f32 = cell(yLine);
    var row: f32 = floor(yLine + 0.5);
    var side: f32 = 1.0 - 4.0 * fract(0.5 * row);
    var travel: f32 = travelAmount() * 0.42 * sin(t + 1.27 * row);
    var u: f32 = side * (p.x * 2.91 - travel);
    var nearest: f32 = floor(u + 0.5);
    var wave: f32 = travelAmount() * (0.77 * sin(2.0 * t - 0.87 * row) + 0.43 * cos(t + 0.55 * row)) - travel;
    var tempo: f32 = 3.0 * t + 1.37 * row + 0.94 * sin(t + row);
    var lipY: f32 = y + 0.169 + 0.021 * travelAmount() * sin(tempo);
    var bridge: f32 = clamp(min((0.152 - y) * 5.28, (y + 0.126) * 14.2), 0.0, 1.0);
    var nose: f32 = (0.136 + 0.147 * shape) * bridge;
    var lips: f32 = 0.074 * bell(52.0 * (lipY - 0.022)) + 0.069 * bell(51.0 * (lipY + 0.023));
    var jaw: f32 = 0.111 * bell(15.2 * (y + 0.311)) - 0.127 * smoothstep(0.319, 0.444, -y);
    var forehead: f32 = 0.054 * bell(19.0 * (y - 0.198)) - 0.15 * smoothstep(0.244, 0.481, y);
    var profile: f32 = nose + lips + jaw + forehead;
    var zig: f32 = (0.141 + 0.071 * shape + 0.042 * travelAmount() * cos(tempo)) * (1.0 - 4.0 * abs(y));
    var border: f32 = janusCut(nearest, side, wave, zig, profile);
    var tileId: f32 = nearest - 1.0 + step(border, u);
    var leftCut: f32 = janusCut(tileId, side, wave, zig, profile);
    var rightCut: f32 = janusCut(tileId + 1.0, side, wave, zig, profile);
    var g: f32 = clamp(0.5 + ((tileId + 0.5) * side - wave) / 6.19, 0.0, 1.0);
    var x: f32 = u - tileId;
    var edge: f32 = min(min(u - leftCut, rightCut - u), 0.5 - abs(y));
    var parity: f32 = 2.0 * fract(0.5 * (tileId + row));
    var ink: vec3f = vec3f(0.031, 0.062, 0.138);
    var bone: vec3f = vec3f(0.99, 0.872, 0.679);
    var gold: vec3f = vec3f(0.967, 0.598, 0.154);
    var jade: vec3f = vec3f(0.067, 0.406, 0.423);
    var base: vec3f = mix(ink, bone, parity);
    var counter: vec3f = mix(bone, ink, parity);
    var col: vec3f = mix(base, mix(jade, bone, parity), g * 0.87);
    var curls: f32 = cell(8.1 * length(vec2f(x - 0.125, 1.29 * (y - 0.146))) + angleOf(vec2f(x - 0.125, y - 0.146)) / TAU + 0.31 * travelAmount() * sin(tempo));
    var hair: f32 = mix(leftCut - tileId - 0.044, 0.334 + 0.044 * cos(7.8 * y + travelAmount() * 0.46 * cos(tempo)), g);
    var locks: vec3f = ink + gold * (0.17 + 0.61 * bell(curls * 7.0));
    col = mix(col, locks, aa(x - hair, w));
    var blink: f32 = travelAmount() * g * pow(pulse(tempo + 0.64 * tileId), 19.0);
    var eye: vec2f = vec2f(x - 0.5 - 0.206 * g, y - 0.119 * g);
    var halfWidth: f32 = 0.278 - 0.089 * g;
    var halfHeight: f32 = (0.275 - 0.213 * g) * (1.0 - 0.88 * blink);
    var dx: f32 = abs(eye.x) / halfWidth;
    var eyelid: f32 = abs(eye.y) + halfHeight * mix(dx, dx * dx, g) - halfHeight;
    col = mix(col, counter, aa(eyelid - 0.026, w));
    col = mix(col, mix(gold, bone, g), aa(eyelid, w));
    var gaze: vec2f = (eye - vec2f(0.037 * g + 0.041 * g * travelAmount() * cos(tempo), 0.0)) * vec2f(0.66, 1.0);
    var pupil: f32 = mix(abs(gaze.x) + abs(gaze.y), length(gaze), g) - mix(0.127, 0.045, g);
    col = mix(col, ink, aa(max(pupil, eyelid), w));
    var shine: f32 = length(gaze - vec2f(0.0, 0.01)) - mix(0.044, 0.013, g);
    col = mix(col, bone, aa(max(shine, eyelid), w));
    var brow: f32 = abs(y - 0.261 + g * (0.029 + 0.71 * (x - 0.708) * (x - 0.708))) + 0.071 * abs(x - 0.708);
    col = mix(col, ink, aa(brow - 0.018 + 0.055 * (1.0 - g), w));
    var smile: f32 = abs(lipY - 0.58 * (x - 0.981) * (x - 0.981)) + 0.078 * abs(x - 0.985);
    col = mix(col, ink, aa(smile - 0.017 + 0.044 * (1.0 - g), w));
    var cheek: f32 = length((vec2f(x, y) - vec2f(0.624, -0.084)) * vec2f(0.77, 1.0));
    col = mix(col, gold, aa(cheek - 0.077 * g + 0.052 * (1.0 - g), w));
    col += bone * relief * 0.28 * bell((edge - 0.037) * 67.0);
    return mix(col, ink, aa(edge - 0.011, w));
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
