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

fn inlayEye(base: vec3f, pos: vec2f, size: f32, shell: vec3f, w: f32) -> vec3f {
    var r: f32 = length(pos);
    var ink: vec3f = vec3f(0.042, 0.053, 0.071);
    var iris: vec3f = mix(base, ink, aa(r - size * 1.14, w));
    iris = mix(iris, shell, aa(r - size * 0.94, w));
    iris = mix(iris, ink, aa(r - size * 0.55, w));
    var shine: f32 = length(pos - size * vec2f(-0.19, 0.31));
    var detail: vec3f = mix(iris, vec3f(1.0), aa(shine - 0.187 * size, w));
    return mix(base, detail, smoothstep(0.0, w, size));
}

fn flockStage(column: f32, tide: f32) -> f32 {
    return clamp(0.5 + (column - tide) / 6.8, 0.0, 1.0);
}

// Both figures share each wing cut. Its complement is a fish flank,
// so it also defines the silhouette in the row above or below.
fn wingCut(x: f32, shoulder: f32, phase: f32, bend: f32) -> f32 {
    var k: f32 = cell(x);
    var wing: f32 = 1.0 - smoothstep(0.0, 0.349, abs(k + 0.105));
    var crown: f32 = 1.0 - smoothstep(0.0, 0.171, abs(k - 0.277));
    var primary: f32 = abs(cell(8.0 * k + 0.11 * sin(phase)));
    var flight: f32 = -0.307 + 0.669 * wing + 0.166 * crown + (0.087 * primary + 0.104 * bend) * wing;
    var tail: f32 = cell(x + 0.5);
    var flank: f32 = 0.251 - 0.591 * (1.0 - smoothstep(0.032, 0.358, abs(tail + 0.053)));
    flank -= 0.124 * smoothstep(0.37, 0.5, abs(tail));
    return mix(flight, flank, shoulder);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var w: f32 = 2.21 * px();
    var pos: vec2f = vec2f(2.62, 3.79) * p + vec2f(0.34 * travelAmount(), 0.0);
    var tide: f32 = 1.63 * travelAmount() * cos(t + 0.67 * sin(1.18 * pos.y - 2.0 * t));
    var left: f32 = floor(pos.x);
    var stage: f32 = mix(flockStage(left, tide), flockStage(left + 1.0, tide), fract(pos.x));
    var beat: f32 = 2.0 * t + 1.73 * pos.x;
    var bend: f32 = travelAmount() * sin(beat);
    var y: f32 = pos.y + 0.117 * bend;
    var cutY: f32 = cell(y * 0.5) * 2.0;
    var beak: f32 = max(0.0, 1.0 - abs(cutY - 0.103) * 6.75);
    var mouth: f32 = max(0.0, 1.0 - abs(cell((y - 1.0) * 0.5) * 2.0 - 0.057) * 3.73);
    var reach: f32 = 0.123 + 0.127 * shape;
    var disp: f32 = (1.0 - 0.83 * stage) * reach * beak - (0.021 + 0.103 * stage) * mouth;
    var u: f32 = pos.x - disp;
    var top: f32 = wingCut(u, stage, beat, bend);
    var bottom: f32 = wingCut(u + 0.038, stage, beat + 0.71, -bend) * 0.78;
    var row: f32 = floor((y - 0.5 * (top - bottom)) * 0.5 + 0.5) * 2.0;
    var offset: f32 = (stage - 0.5) * 0.179;
    var high: f32 = row + 0.5 + top - offset;
    var low: f32 = row - 0.5 - bottom + offset;
    // Use a discrete owner for engraving, and integrate the wing contour
    // across the pixel without interpolating the two local coordinate systems.
    var inside: f32 = min(y - low, high - y);
    var bird: f32 = step(0.0, inside);
    var boundary: f32 = aa(-inside, max(w, 0.5 * fwidth(inside)));
    var tileY: f32 = row;
    if (y > high) { tileY += 1.0; }
    if (y < low) { tileY -= 1.0; }
    var c: f32 = 1.0 - bird;
    var xc: f32 = floor(u + c * 0.5 + 0.5) - c * 0.5;
    var rank: f32 = flockStage(xc, tide);
    var q: vec2f = vec2f((pos.x - xc) * (2.0 * bird - 1.0), y - tileY);
    var seam: f32 = min(abs(y - low), abs(y - high));
    var vertical: f32 = 0.5 - abs(u - xc);
    var edge: f32 = min(vertical, seam * 0.62);
    var engraving: f32 = mix(smoothstep(0.37, 0.86, rank), 1.0 - smoothstep(0.06, 0.59, rank), bird);
    var cutout: f32 = mix(smoothstep(0.23, 0.47, rank), 1.0 - smoothstep(0.53, 0.77, rank), bird);
    var ink: vec3f = vec3f(0.039, 0.057, 0.119);
    var milk: vec3f = vec3f(0.971, 0.903, 0.71);
    var foil: vec3f = vec3f(1.0, 0.479, 0.106);
    var body: vec3f = mix(milk, ink, bird);
    var trim: vec3f = mix(ink, milk, bird);
    var tooth: f32 = noise2(pos * 69.0);
    var col: vec3f = body * (0.967 + 0.051 * tooth);
    var feather: f32 = q.y + 0.59 * q.x + 1.12 * q.x * q.x - 0.069 * bend;
    var pinion: f32 = cell(6.4 * q.x + 1.87 * feather - 1.49 * q.y * q.y);
    var barbs: f32 = pulse(41.0 * feather + 6.1 * abs(pinion));
    var rib: f32 = aa(q.x + abs(q.y) * 0.21 - 0.208, w);
    if (bird > 0.5) {
        var sweep: f32 = abs(q.y - 0.14 * q.x) - 0.076 - 1.04 * max(0.0, abs(q.x + 0.28) - 0.087);
        col = mix(col, milk, 0.94 * smoothstep(0.1, 0.22, -q.x) * smoothstep(0.0, 0.13, sweep) * engraving);
        col = mix(col, trim, rib * (0.24 * barbs + 0.39 * bell(16.0 * pinion)) * engraving);
        col = mix(col, foil, aa(abs(feather) - 0.029, w) * rib * engraving);
        var bib: f32 = length(q - vec2f(0.30, 0.135)) - 0.19;
        col = mix(col, trim, aa(abs(bib) - 0.021, w) * aa(q.x - 0.39, w) * engraving);
        var bill: f32 = q.x - 0.381 - 0.62 * abs(q.y - 0.103);
        col = mix(col, foil * (0.73 + 0.27 * step(0.103, q.y)), smoothstep(-w, w, bill) * engraving);
    } else {
        var course: f32 = floor(6.2 * q.y + 0.5);
        var stripe: f32 = cell(6.2 * q.y);
        var fishScale: f32 = cell(6.6 * q.x + 0.5 * course + 1.81 * stripe * stripe);
        var tail: f32 = smoothstep(0.19, 0.41, -q.x + 0.19 * abs(q.y));
        var fin: f32 = abs(cell(8.0 * q.y - 0.91 * q.x - 0.81 * abs(q.y) * q.x));
        var gill: f32 = q.x + 0.29 * q.y * q.y - 0.121;
        var slash: f32 = abs(q.y - 0.013) - 0.114 * max(0.0, -q.x);
        col = mix(col, foil, tail * engraving * aa(slash, w));
        var hook: f32 = abs(q.y - 0.046) - 0.511 * max(0.0, -0.08 - q.x);
        col = mix(col, ink, 0.81 * engraving * aa(hook, w));
        col = mix(col, vec3f(0.037, 0.442, 0.481), engraving * aa(gill, w) * (0.68 + 0.11 * bend));
        col = mix(col, trim, engraving * aa(gill, w) * mix(0.49 * bell(9.1 * fishScale), bell(8.3 * fin), tail));
        col = mix(col, foil, engraving * aa(abs(gill) - 0.029, w));
        col = mix(col, ink, aa(abs(q.y + 0.087) - 0.013, w) * smoothstep(0.39, 0.47, q.x) * engraving);
    }
    var eye: vec2f = vec2f(q.x - 0.257 - 0.04 * bird, 0.69 * (q.y - 0.114));
    col = inlayEye(col, eye, 0.073 * engraving, foil, w);
    col *= 1.0 - relief * 0.39 * bell(24.0 * edge) * cutout;
    col += trim * 0.31 * relief * bell(41.0 * (edge - 0.034)) * cutout;
    col = mix(col, trim, aa(vertical - 0.013, w) * cutout);
    col = mix(col, trim, abs(boundary - bird));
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
