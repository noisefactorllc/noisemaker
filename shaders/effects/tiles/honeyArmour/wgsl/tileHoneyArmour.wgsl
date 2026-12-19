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
    return mix(iris, vec3f(1.0), aa(shine - 0.187 * size, w));
}


fn sectionAt(x: f32) -> f32 {
    var v: f32 = clamp(x / 6.24 + 0.5, 0.0, 1.0);
    return mix(v, smoothstep(0.0, 1.0, v), 0.146);
}

fn beetleEdge(pos: vec2f, id: vec2f, normal: vec2f, wave: f32) -> f32 {
    var midpoint: vec2f = id + 0.5 * normal;
    var delta: vec2f = pos - midpoint;
    var tangent: vec2f = vec2f(-normal.y, normal.x);
    var k: f32 = dot(delta, tangent);
    var cap: f32 = 1.0 - smoothstep(0.127, 0.277, abs(k));
    var span: f32 = sectionAt(midpoint.x + wave);
    var shoulder: f32 = 0.116 * cos(20.0 * k) * normal.y;
    var side: f32 = normal.x * (0.09 * sin(17.0 * delta.y) - 0.026 * cos(28.0 * delta.y));
    var offset: f32 = mix(side, shoulder, abs(normal.y) * 1.1547);
    return cap * span * offset - dot(delta, normal);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var plane: vec2f = p * 2.57;
    var w: f32 = px() * 2.61;
    var v: vec2f = hexCell(plane);
    var id: vec2f = plane - v;
    var wave: f32 = travelAmount() * (1.08 * sin(t - 0.39 + 0.55 * cos(2.0 * t)) + 0.146 * sin(3.0 * t + 1.75));
    var owner: vec2f = id;
    var rim: f32 = 1.0;
    for (var i: i32 = 0; i < 6; i++) {
        var n: vec2f = rot(vec2f(1.0, 0.0), f32(i) * PI / 3.0);
        var d: f32 = beetleEdge(plane, id, n, wave);
        rim = min(rim, abs(d));
        if (d < 0.0) { owner = id + n; }
    }
    var localUV: vec2f = plane - owner;
    var axis: f32 = floor(owner.x * 2.0 + 0.51);
    var band: f32 = 0.5 * axis + wave;
    var growth: f32 = sectionAt(band);
    var hatch: f32 = smoothstep(0.25, 1.0, growth);
    var cycle: f32 = 2.0 * t - 0.94 * axis + 1.16 * sin(t - 2.45 * owner.y);
    var openAngle: f32 = (0.048 + 0.302 * shape + 0.299 * travelAmount() * pulse(cycle)) * hatch;
    var size: f32 = max(0.12, min(1.0, 1.278 * growth));
    var insect: vec2f = localUV / size;
    var x: f32 = insect.x - growth * 0.029 * sin(8.0 * insect.y);
    var q: vec2f = vec2f(abs(x), insect.y);
    var stroke: f32 = w / size;
    var field: f32 = hexRadius(localUV);
    var tone: f32 = fract(axis / 3.0 + 0.05);
    var gold: vec3f = vec3f(0.989, 0.67, 0.217);
    var cream: vec3f = vec3f(1.0, 0.922, 0.653);
    var ink: vec3f = vec3f(0.036, 0.088, 0.145);
    var blue: vec3f = vec3f(0.106, 0.602, 0.631);
    var facet: f32 = floor(angleOf(localUV) * 3.0 / PI + 0.5);
    var wax: vec3f = mix(vec3f(0.897, 0.352, 0.092), cream, tone);
    wax *= 0.932 + 0.2 * relief * cos(facet * PI / 3.0 - 1.9 + 0.89 * travelAmount() * sin(cycle));
    wax *= 1.0 - 0.29 * relief * smoothstep(0.349, 0.47, field);
    var growR: f32 = 0.616 * growth;
    var reach: f32 = field - growR - 0.07 * growth * growth * cos(3.0 * angleOf(localUV));
    var knee: f32 = q.y + q.x * (0.577 + 0.09 * sin(cycle) * travelAmount());
    var legs: f32 = cell(4.61 * knee);
    var joint: f32 = max(abs(legs) - 0.163, abs(q.y) - 0.379);
    var col: vec3f = mix(ink, mix(gold, blue, tone), aa(joint, stroke * 4.61));
    var shell: f32 = max(q.x - 0.224, abs(q.y + 0.084) + 0.57735 * q.x - 0.405);
    var plate: f32 = cell(5.19 * (q.y + 0.57735 * q.x) + 0.18 * travelAmount() * sin(cycle + 1.57));
    col = mix(col, blue * (0.68 + 0.42 * cos(TAU * plate)), aa(shell, stroke));
    col = mix(col, ink, aa(abs(shell) - 0.011, stroke));
    var wing: vec2f = rot(q - vec2f(0.017, 0.211), -openAngle);
    var tear: f32 = length((wing + vec2f(-0.145, 0.234)) * vec2f(1.619, 0.876));
    var oval: f32 = max(tear - 0.241 * sqrt(hatch), 0.042 - rim);
    var stripe: f32 = cell(12.09 * wing.x + 0.229 * sin(11.0 * wing.y));
    var amber: vec3f = mix(gold, vec3f(0.878, 0.174, 0.036), smoothstep(-0.52, 0.0, wing.y));
    amber *= 1.0 - 0.37 * bell(9.43 * stripe);
    var spot: f32 = length(wing - vec2f(0.169, -0.232)) - 0.047 * hatch;
    amber = mix(amber, ink, aa(spot, stroke));
    amber = mix(amber, cream, aa(abs(spot) - 0.009, stroke));
    amber += relief * vec3f(0.53, 0.47, 0.371) * bell(32.0 * (wing.x - 0.065 + 0.038 * sin(cycle)));
    col *= 1.0 - 0.83 * relief * bell(19.7 * oval) * hatch;
    col = mix(col, amber, aa(oval, stroke));
    col = mix(col, ink, aa(abs(oval) - 0.009, stroke));
    var head: f32 = length((q - vec2f(0.0, 0.311)) * vec2f(0.851, 1.132));
    var horn: f32 = abs(q.x - 0.069 - 1.87 * (q.y - 0.343) * (q.y - 0.343));
    col = mix(col, gold, aa(horn - 0.016, stroke) * smoothstep(0.316, 0.371, q.y));
    col = mix(col, blue, aa(head - 0.143, stroke));
    col = inlayEye(col, q - vec2f(0.088, 0.329), 0.044, gold, stroke);
    col = mix(wax, col, aa(reach, w) * smoothstep(0.0, 0.02, growR));
    col *= 1.0 - 0.53 * relief * bell(32.0 * rim);
    col = mix(col, cream, aa(abs(rim - 0.043) - 0.008, w));
    return mix(col, ink, aa(rim - 0.014, w));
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
