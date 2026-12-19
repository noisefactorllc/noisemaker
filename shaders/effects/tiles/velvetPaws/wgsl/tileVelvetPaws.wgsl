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

fn aa(dist: f32, width: f32) -> f32 {
    var w: f32 = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn catBand(center: f32, front: f32) -> f32 {
    var ramp: f32 = 5.0 - 20.0 * abs(cell((center - 5.0) / 20.0));
    return clamp(0.543 + 0.179 * (ramp - front), 0.0, 1.0);
}

fn cheekCut(edgeID: f32, y: f32, front: f32, t: f32) -> f32 {
    var stage: f32 = catBand(edgeID, front);
    var parity: f32 = 1.0 - 4.0 * fract(0.5 * floor(edgeID));
    var v: f32 = cell(y);
    var stairs: f32 = smoothstep(0.0, 0.279, stage) * (1.0 - smoothstep(0.31, 0.633, stage));
    var cheeks: f32 = smoothstep(0.296, 0.907, stage);
    var shoulder: f32 = 0.131 * clamp((0.227 - abs(v)) * 13.1, -1.0, 1.0);
    var bend: f32 = -0.104 * sin(TAU * v) + 0.024 * travelAmount() * cos(2.0 * t + PI * edgeID) * sin(2.0 * TAU * v);
    return parity * (stairs * shoulder + cheeks * bend);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var uv: vec2f = p * 2.529;
    var w: f32 = 2.529 * px();
    var front: f32 = travelAmount() * (1.32 * sin(t + 0.19 * sin(2.0 * t - 0.76 * uv.y)) + 0.217 * sin(3.0 * t + 1.221));

    // One vertical boundary owns the cut on both sides of each column.
    var boundary: f32 = floor(uv.x) + 0.5;
    var bend: f32 = cheekCut(boundary, uv.y, front, t);
    var side: f32 = uv.x - boundary - bend;
    var colID: f32 = floor(uv.x) + step(0.0, side);
    var odd: f32 = 2.0 * fract(0.5 * colID);
    var dir: f32 = 1.0 - 2.0 * odd;
    var stage: f32 = catBand(colID, front);
    var x: f32 = uv.x - colID;
    var dx: f32 = abs(x);
    var roof: f32 = smoothstep(0.0, 0.269, stage) * (1.0 - smoothstep(0.281, 0.618, stage));
    var teeth: f32 = smoothstep(0.193, 0.728, stage);
    var eyes: f32 = smoothstep(0.377, 0.817, stage);
    var mask: f32 = smoothstep(0.539, 0.939, stage);
    var beat: f32 = 2.0 * t + PI * colID;
    var height: f32 = 0.151 + 0.173 * shape + 0.063 * travelAmount() * sin(beat);
    var point: f32 = max(0.0, 1.0 - 5.69 * abs(dx - 0.318));
    var crown: f32 = roof * max(0.0, 1.0 - 2.0 * dx) * 0.263;
    var cut: f32 = crown + teeth * (height * point + 0.081 * max(0.0, 1.0 - 3.27 * dx));
    var y: f32 = cell(dir * uv.y - cut) + cut;
    var row: f32 = floor(dir * uv.y - cut + 0.5);
    var seam: f32 = min(abs(side), (0.5 - abs(y - cut)) / (1.0 + 0.51 * teeth));
    var q: vec2f = vec2f(dx, y);

    var ink: vec3f = vec3f(0.047, 0.041, 0.092);
    var ochre: vec3f = vec3f(0.941, 0.518, 0.149);
    var indigo: vec3f = vec3f(0.224, 0.174, 0.353);
    var blush: vec3f = vec3f(0.981, 0.537, 0.479);
    var pearl: vec3f = vec3f(1.0, 0.884, 0.677);
    var shade: f32 = 2.0 * fract(row * 0.5);
    var fur: vec3f = mix(ochre, indigo, odd);
    var back: vec3f = mix(indigo, ochre, odd);
    var outcrop: f32 = 0.661 * dx + abs(y - cut) - 0.969 * teeth;
    var col: vec3f = mix(fur, back, shade * aa(-outcrop - w, w));
    var insert: f32 = dx + abs(y - crown);
    var split: f32 = smoothstep(0.261, 0.491, stage) * (1.0 - smoothstep(0.469, 0.679, stage));
    var diamond: f32 = insert - (0.31 + 0.051 * travelAmount() * sin(beat)) * roof;
    col = mix(col, pearl, aa(diamond, w) * smoothstep(0.0, 0.031, roof));
    col = mix(col, ink, aa(diamond + 0.091, w));
    var angular: f32 = abs(dx + 0.73 * abs(y - 0.041) - 0.294) - 0.011;
    col = mix(col, pearl, aa(angular + 0.079 * (1.0 - split), w));

    // The corners of the lozenge separate and grow into the two eyes.
    var lid: vec2f = q - vec2f(0.203 * eyes, 0.052);
    var blink: f32 = travelAmount() * pow(pulse(3.0 * t + odd * 2.47 + row * PI + 1.38 * colID), 15.0);
    var almond: f32 = mix(0.733 * abs(lid.x), 4.172 * lid.x * lid.x, mask);
    var iris: f32 = abs(lid.y) + almond - 0.098 * eyes * (1.0 - 0.891 * blink);
    var pupil: f32 = abs(lid.x - 0.03 * sign(x) * dir * travelAmount() * sin(beat)) + 1.17 * lid.y * lid.y;
    col = mix(col, ink, aa(iris + 0.024 - 0.039 * eyes, w));
    col = mix(col, vec3f(0.376, 0.921, 0.699), aa(iris + 0.008, w) * smoothstep(0.011, 0.029, pupil + 0.051 * (1.0 - mask)));
    var inner: f32 = abs(q.x - 0.318) * 1.43 + abs(q.y - 0.492 - 0.239 * height) - 0.16 * teeth;
    col = mix(col, blush, aa(inner + 0.012, w) * smoothstep(0.011, 0.054, seam));
    var jaw: f32 = length((q - vec2f(0.089, -0.234)) * vec2f(0.813, 1.0)) + 0.021 - 0.244 * mask;
    col = mix(col, pearl, aa(jaw + 0.007, w));
    var nose: f32 = max(dx - y - 0.131, y + 0.061);
    var muzzle: f32 = abs(length(q - vec2f(0.061, -0.139)) - 0.061);
    col = mix(col, ink, aa(nose + 0.061 * (1.0 - mask), w));
    col = mix(col, ink, aa(muzzle + 0.014 - 0.028 * mask, w) * aa(y + 0.139, w));
    var whisker: f32 = abs(cell(14.0 * (y + 0.207 - (0.117 + 0.059 * travelAmount() * sin(3.0 * t)) * dx))) / 14.0;
    var reach: f32 = max(dx - 0.431 * mask, max(0.151 - dx, abs(y + 0.181) - 0.09));
    col = mix(col, ink, aa(max(reach, whisker - 0.009), w));
    var marking: f32 = abs(cell(q.x * 6.83 + 0.51 * q.y * q.y + 0.081 * travelAmount() * cos(beat + 4.31 * y)));
    col = mix(col, ink, 0.51 * aa(marking - mask * 0.243, 6.83 * w) * smoothstep(0.471 - 0.29 * mask, 0.47 + 0.021, y));
    col += pearl * relief * (0.34 * bell(71.0 * (seam - 0.038)) + 0.153 * bell(7.0 * (x - 0.211 * travelAmount() * cos(beat))));
    return mix(col, ink, aa(seam - 0.013, w));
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
