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

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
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

fn hexCell(point: vec2f) -> vec2f {
    var period: vec2f = vec2f(1.0, 1.73205081);
    var a: vec2f = wrap2(point / period) * period;
    var b: vec2f = wrap2(point / period - vec2f(0.5)) * period;
    return mix(a, b, step(dot(b, b), dot(a, a)));
}

fn hexRadius(point: vec2f) -> f32 {
    var v: vec2f = abs(point);
    return max(v.x, dot(v, vec2f(0.5, 0.8660254)));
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

fn hareIsland(anchor: vec2f, focus: vec2f, spread: vec2f, lean: f32) -> f32 {
    // The Gaussian falls below the crystal threshold before the lattice repeats.
    var period: vec2f = vec2f(12.0, 10.39230485);
    var offset: vec2f = wrap2((anchor - focus) / period) * period;
    var axis: vec2f = rot(offset, -lean) / spread;
    var level: f32 = exp(-0.5 * dot(axis, axis));
    return smoothstep(0.213, 0.631, level);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var plane: vec2f = 2.463 * p;
    var w: f32 = 2.463 * px();
    var focus: vec2f = travelAmount() * vec2f(0.78 * sin(t + 0.37 * sin(2.0 * t)), 0.18 + 0.256 * cos(2.0 * t));
    var breath: f32 = travelAmount() * cos(2.0 * t - 0.271);
    var spread: vec2f = vec2f(2.387 + 0.516 * breath, 1.389 - 0.311 * breath);
    var lean: f32 = 0.254 * travelAmount() * sin(2.0 * t + 0.213);
    var base: vec2f = hexCell(plane);
    var origin: vec2f = plane - base;

    // Sampling the midpoint gives both neighbours the same edge state.
    // Reversing its normal reverses the offset and preserves the shared cut.
    var axisID: f32 = floor(6.0 * angleOf(base) / TAU + 0.5);
    var n: vec2f = rot(vec2f(1.0, 0.0), axisID * PI / 3.0);
    var mid: vec2f = origin + 0.5 * n;
    var edgeStage: f32 = hareIsland(mid, focus, spread, lean);
    var along: f32 = dot(base, vec2f(-n.y, n.x));
    var shoulder: f32 = abs(along);
    var cusp: f32 = max(0.0, 1.0 - shoulder * 14.1);
    var cheekCut: f32 = max(0.0, 1.0 - abs(shoulder - 0.131) * 14.71);
    var tooth: f32 = 0.071 * cusp - 0.043 * cheekCut;
    var flex: f32 = 0.051 * sin(along * 17.6) * (1.0 - smoothstep(0.131, 0.236, shoulder));
    var hinge: f32 = smoothstep(0.043, 0.391, edgeStage) * (1.0 - smoothstep(0.493, 0.857, edgeStage));
    var tiltEdge: f32 = smoothstep(0.306, 0.873, edgeStage) * (1.0 + 0.196 * travelAmount() * sin(2.0 * t + mid.x * PI));
    var offset: f32 = cos(PI * axisID) * tiltEdge * tooth + hinge * flex;
    var bound: f32 = 0.5 - hexRadius(base) + offset;
    var q: vec2f = base - n * step(bound, 0.0);
    var id: vec2f = plane - q;
    var stage: f32 = hareIsland(id, focus, spread, lean);
    var rim: f32 = abs(bound);
    var knot: f32 = smoothstep(0.011, 0.419, stage);
    var blossom: f32 = smoothstep(0.181, 0.633, stage);
    var wreath: f32 = blossom * (1.0 - smoothstep(0.563, 0.765, stage));
    var tips: f32 = smoothstep(0.423, 0.907, stage);
    var mask: f32 = smoothstep(0.66, 0.931, stage);
    var cycle: f32 = 2.0 * t + TAU * (id.x + id.y / 1.73205081) / 3.0 - 1.13 * length(id - focus);
    var radius: f32 = length(q);
    var twist: f32 = knot * (1.0 - 0.86 * mask);
    var spin: f32 = (PI / 6.0) * (1.0 - knot) + (0.894 + 0.753 * travelAmount() * sin(cycle)) * twist * (1.0 - smoothstep(0.136, 0.507, radius));
    var a: f32 = angleOf(q) + spin;
    var sector: f32 = floor(3.0 * a / TAU + 0.5);
    var tilt: f32 = cell(3.0 * a / TAU) * TAU / 3.0;
    var u: vec2f = radius * vec2f(cos(tilt), sin(tilt));
    var f: vec2f = vec2f(u.x, abs(u.y));
    var link: vec2f = rot(f, -PI / 3.0);
    var cleft: f32 = abs(link.y);
    var slide: f32 = 0.033 * travelAmount() * sin(cycle + 1.48);
    var width: f32 = 0.026 + 0.051 * shape;
    var span: f32 = 0.251 * tips;
    var pinna: f32 = abs(link.x - 0.144 + slide) + 0.613 * link.y * link.y - width * tips;
    var ear: f32 = max(pinna, abs(link.y) - span) + 0.011 * (1.0 - tips);
    var cheek: vec2f = f - vec2f(0.332, 0.0);
    var petals: f32 = 0.057 * wreath * sin(6.0 * tilt + 2.0 * t);
    var head: f32 = (0.207 + 0.056 * cos(3.0 * tilt)) * blossom + petals - radius;
    var ink: vec3f = vec3f(0.061, 0.119, 0.146);
    var leaf: vec3f = vec3f(0.099, 0.373, 0.329);
    var honey: vec3f = vec3f(0.977, 0.613, 0.187);
    var ivory: vec3f = vec3f(1.0, 0.906, 0.699);
    var tone: f32 = pulse(TAU * sector / 3.0 + 0.527);
    var coat: vec3f = mix(vec3f(0.811, 0.286, 0.147), ivory, tone);
    var radial: f32 = cell(radius * 9.1 + 0.196 * cos(6.0 * a));
    var col: vec3f = mix(leaf, ink, 0.409 + 0.449 * bell(11.0 * radial));
    var fold: f32 = abs(cheek.y - 0.221 + 0.363 * cheek.x);
    var face: vec3f = mix(coat, ink, aa(fold + 0.011 - 0.029 * tips, w));
    face = mix(face, leaf, aa(cleft + 0.013 - 0.071 * knot + 0.033 * mask, w));
    face *= 1.0 - 0.53 * relief * bell(23.1 * cleft);
    col = mix(col, face, aa(head, w));
    col = mix(col, ink, aa(cleft - 0.009, w));
    col = mix(col, ivory, aa(ear, w));
    col = mix(col, vec3f(0.849, 0.343, 0.251), aa(ear + 0.021, w));
    var trim: f32 = min(ear, head);
    col = mix(col, ink, aa(abs(trim) - 0.008, w));
    var rosette: f32 = knot * (1.0 - tips);
    var diamond: f32 = abs(cheek.x - 0.031) + abs(cheek.y - 0.101) - 0.089 * rosette;
    col = mix(col, ink, aa(diamond + 0.019, w));
    col = mix(col, honey, aa(diamond + 0.036, w));
    col = inlayEye(col, cheek - vec2f(0.031, 0.109), 0.061 * mask, honey, w);
    var nose: f32 = abs(cheek.x - 0.167) + cheek.y * 0.763 - 0.039 * tips;
    col = mix(col, ink, aa(nose + 0.011 * (1.0 - tips), w));
    var muzzle: f32 = length(cheek - vec2f(0.113, 0.039)) - 0.039;
    col = mix(col, ink, aa(abs(muzzle) + 0.012 - 0.021 * mask, w) * aa(cheek.y - 0.04, w));
    var corolla: f32 = radius - 0.141 * wreath - 0.027 * wreath * cos(6.0 * a - 3.0 * t);
    col = mix(col, ivory, aa(abs(corolla) + 0.023 - 0.043 * wreath, w));
    var seed: f32 = radius - blossom * (0.049 + 0.014 * cos(6.0 * a - 3.0 * t));
    col = mix(col, honey, aa(seed + 0.016 * (1.0 - blossom), w));
    col += relief * honey * (0.421 * bell(91.3 * (rim - 0.031)) + 0.373 * blossom * bell(127.0 * seed));
    return mix(col, ink, aa(rim - 0.012, w));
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
