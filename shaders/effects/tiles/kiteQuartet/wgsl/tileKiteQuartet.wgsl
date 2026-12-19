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

fn inlayEye(base: vec3f, pos: vec2f, size: f32, shell: vec3f, w: f32) -> vec3f {
    var r: f32 = length(pos);
    var ink: vec3f = vec3f(0.042, 0.053, 0.071);
    var iris: vec3f = mix(base, ink, aa(r - size * 1.14, w));
    iris = mix(iris, shell, aa(r - size * 0.94, w));
    iris = mix(iris, ink, aa(r - size * 0.55, w));
    var shine: f32 = length(pos - size * vec2f(-0.19, 0.31));
    return mix(iris, vec3f(1.0), aa(shine - 0.187 * size, w));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    // The conformal strip lifted to the hyperboloid, scaled by cos(latitude).
    // Fold by a full translation before reflecting. It spans two squares
    // and therefore preserves both the checker phase and the orientation.
    var course: f32 = p.y * 0.819;
    var latitude: f32 = PI * cell(course);
    var lane: f32 = floor(course + 0.5);
    var travel: f32 = travelAmount() * (0.573 * sin(t) + 0.224 * cos(2.0 * t + lane));
    var x: f32 = PI * p.x * 0.819 + travel;
    var period: f32 = 2.633915794;
    var scroll: f32 = floor(x / period + 0.5) * period;
    var e: f32 = exp(x - scroll);
    var h: vec3f = vec3f(0.5 * (e - 1.0 / e), sin(latitude), 0.5 * (e + 1.0 / e));
    var east: vec3f = vec3f(1.0, 0.0, 0.0);
    var north: vec3f = vec3f(0.0, 1.0, 0.0);
    var pole: vec3f = vec3f(0.0, 0.0, 1.0);
    var parity: f32 = 0.0;
    // Timelike coordinate last. Mirror normals have Lorentz norm squared two.
    for (var i: i32 = 0; i < 14; i++) {
        var side: vec2f = vec2f(sign(h.x), 0.0);
        if (abs(h.x) < abs(h.y)) { side = vec2f(0.0, sign(h.y)); }
        var n: vec3f = vec3f(side * 1.73205081, 1.0);
        var mirror: vec3f = vec3f(n.xy, -1.0);
        var d: f32 = dot(h, mirror);
        if (d <= 0.0) { break; }
        h -= n * d;
        east -= n * dot(east, mirror);
        north -= n * dot(north, mirror);
        pole -= n * dot(pole, mirror);
        parity = 1.0 - parity;
    }
    // Klein coordinates straighten the square for the inlay. The inverse
    // Lorentz frame gives the same growth stage throughout an entire tile.
    var localUV: vec2f = 0.8660254 * h.xy / max(h.z, 0.00001);
    var cx: f32 = scroll + 0.5 * log(max(0.0001, pole.z - east.z) / max(0.0001, pole.z + east.z));
    var cy: f32 = sign(north.z) * log(abs(north.z) + sqrt(1.0 + north.z * north.z));
    var crestX: f32 = 1.27 + travel + travelAmount() * (1.68 * cos(t + lane) + 0.79 * sin(2.0 * t));
    var span: vec2f = vec2f((cx - crestX) * 0.338, 0.48 * (cy - 0.57 * sin(t - 0.78 * cx + lane)));
    var bloom: f32 = smoothstep(0.03, 0.83, exp(-dot(span, span)));
    var sweep: f32 = smoothstep(0.03, 0.96, bloom);
    var rhythm: f32 = 2.0 * t - 0.69 * cx + cy + parity * PI + 1.13 * sin(t - 1.59 * cy);
    var pitch: f32 = 2.22 * px() / max(0.0001, cos(latitude));
    var w: f32 = min(0.061, pitch);
    var r: f32 = length(localUV);
    var square: f32 = max(abs(localUV.x), abs(localUV.y));
    var margin: f32 = 0.5 - square;
    var flex: f32 = (0.48 + 1.24 * shape + 0.34 * travelAmount() * sin(rhythm - 5.1 * r)) * sweep;
    var turn: f32 = flex * (1.0 - smoothstep(0.0, 0.492, r));
    var a: f32 = angleOf(localUV) + turn;
    var blade: f32 = cell(a * 4.0 / TAU) * PI * 0.5;
    var axis: f32 = floor(a * 4.0 / TAU + 0.5);
    var huePair: f32 = 2.0 * fract(0.5 * (axis + parity));
    var q: vec2f = r * vec2f(cos(blade), sin(blade));
    var reach: f32 = 0.894 * bloom;
    var slash: f32 = (q.x - abs(q.y)) * 0.7071;
    var tip: f32 = q.x + (0.77 + 0.051 * travelAmount() * sin(rhythm)) * abs(q.y);
    var wedge: f32 = max(-slash, tip - reach);
    var ink: vec3f = vec3f(0.043, 0.098, 0.148);
    var pearl: vec3f = vec3f(1.0, 0.915, 0.724);
    var lake: vec3f = vec3f(0.036, 0.375, 0.409);
    var coral: vec3f = vec3f(0.929, 0.276, 0.163);
    var lacquer: vec3f = mix(lake, coral, huePair);
    var backing: vec3f = mix(vec3f(0.057, 0.234, 0.276), pearl, parity);
    var bevel: f32 = smoothstep(0.388, 0.451, square) - smoothstep(0.448, 0.488, square);
    backing *= 1.0 + relief * (0.21 * bevel * (localUV.y - localUV.x) + 0.117 * (localUV.y - localUV.x) + 0.167 * travelAmount() * sin(rhythm + 4.0 * localUV.x - 4.0 * localUV.y));
    var cove: f32 = abs(q.y) - 0.016 - 0.362 * q.x * q.x;
    var arch: f32 = q.x - 0.294 + q.y * q.y * 2.3;
    var rays: f32 = cell(9.32 * q.x - 5.72 * abs(q.y) + 0.56 * travelAmount() * sin(rhythm - 9.1 * q.y));
    var rib: f32 = bell(7.4 * rays) * smoothstep(0.001, 0.044, cove);
    var eyeY: f32 = abs(q.y) - 0.047;
    var wing: vec3f = lacquer * (0.871 + 0.153 * cos(6.1 * blade));
    wing += pearl * (0.319 * rib + 0.31 * relief * bell(48.0 * (q.y - 0.067 * q.x)));
    wing = mix(wing, pearl, aa(abs(cove) - 0.008, w));
    wing = mix(wing, pearl, aa(abs(arch) - 0.012, w));
    wing = inlayEye(wing, vec2f(q.x - 0.393, eyeY), 0.032, pearl, w);
    var col: vec3f = mix(backing, wing, aa(wedge, w) * smoothstep(0.0, 0.021, reach));
    var rim: f32 = min(margin, mix(0.5, abs(wedge), smoothstep(0.0, 0.021, reach)));
    col += pearl * relief * 0.31 * bell(39.0 * (q.x - 0.244 - 0.094 * travelAmount() * sin(rhythm))) * aa(wedge, w);
    col = mix(col, mix(pearl, ink, 0.2 * parity), aa(abs(rim - 0.033) - 0.006, w));
    col *= 1.0 - 0.59 * relief * bell(42.1 * rim);
    col = mix(col, ink, aa(rim - 0.009, w));
    var hem: f32 = abs(cos(latitude));
    var thread: vec3f = mix(ink, pearl, 0.61 * bell((hem - 0.032) / (0.009 + 1.29 * px())));
    return mix(col, thread, smoothstep(0.084, 0.32, pitch));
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
