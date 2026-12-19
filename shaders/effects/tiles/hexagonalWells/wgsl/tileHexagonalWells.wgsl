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

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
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
@group(0) @binding(10) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(11) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

fn rigOrigin(eye: vec3f, right: vec3f, up: vec3f, ahead: vec3f, focusDistance: f32) -> vec3f {
    let offset = -viewMatrix[3].xyz;
    let position = vec3f(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    let shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

fn rigDirection(ray: vec3f, right: vec3f, up: vec3f, ahead: vec3f) -> vec3f {
    let localRay = vec3f(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    let worldRay = vec3f(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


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

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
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

fn fbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var value: f32 = 0.0;
    var scale: f32 = 0.5333333;
    for (var i: i32 = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2f(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2f(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
}

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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

fn lacquer(h: f32) -> vec3f {
    var a: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(h) + vec3f(0.0, -0.33333, 0.33333)));
    return a * a + vec3f(0.022, 0.012, 0.031);
}

fn crest(x: f32) -> f32 {
    var a: f32 = clamp(x, 0.0, 1.0);
    var b: f32 = a * a;
    return b * b * b;
}

fn stripe(x: f32, softness: f32) -> f32 {
    return bell(cell(x) / softness);
}

fn honey(p: vec2f) -> vec2f {
    var period: vec2f = vec2f(1.0, 1.73205081);
    var a: vec2f = wrap2(p / period) * period;
    var b: vec2f = (fract(p / period) - vec2f(0.5)) * period;
    if (dot(a, a) < dot(b, b)) { return a; }
    return b;
}

fn honeyEdge(p: vec2f) -> f32 {
    var q: vec2f = abs(p);
    return max(q.x, dot(q, vec2f(0.5, 0.8660254))) - 0.5;
}

fn deepSea(d: vec3f, t: f32, h: f32) -> vec3f {
    var uv: vec2f = vec2f(d.x + d.y * 0.49, d.y);
    var ray: f32 = fbm(uv * vec2f(8.61, 1.06) + vec2f(0.61 * sin(t - 1.83 * uv.y), 0.34 * cos(2.0 * t - 3.25 * uv.x)));
    var fall: f32 = smoothstep(-0.63, 0.83, d.y);
    return lacquer(h + 0.1) * (0.043 + 0.13 * ray) + lacquer(h) * (0.11 + 1.81 * ray * ray) * fall;
}

fn sparks(p: vec2f, t: f32, h: f32) -> vec3f {
    var cellP: vec2f = p + vec2f(0.22 * sin(t - 0.74 * p.y), 0.27 * cos(2.0 * t - 0.31 * p.x));
    var id: vec2f = floor(cellP);
    var z: f32 = hash21(vec2i(floor(id + vec2f(7.1, 31.3))));
    var seed: vec2f = vec2f(hash21(vec2i(floor(id))), hash21(vec2i(floor(id + vec2f(6.0, 27.0)))));
    var u: vec2f = fract(cellP) - vec2f(0.21) - 0.58 * seed;
    var d: f32 = length(u);
    var pulseLight: f32 = 0.18 + 1.43 * crest(cos(seed.x * TAU + t * 3.0));
    var glint: f32 = bell(d * 47.0) + 0.47 * bell(d * 21.0);
    var star: f32 = bell(u.x * 92.0) + bell(u.y * 92.0);
    return (lacquer(h + 0.18 * seed.y) + vec3f(0.43)) * (glint + 0.21 * star) * z * z * pulseLight * aa(d - 0.14, 0.058);
}

fn lensRay(p: vec2f, lens: f32, forward: vec3f) -> vec3f {
    var w: vec3f = normalize(forward);
    var u: vec3f = normalize(cross(w, vec3f(0.0, 1.0, 0.0)));
    return normalize(u * p.x + cross(u, w) * p.y + lens * w);
}

fn tileField(point: vec3f, t: f32) -> f32 {
    var q: vec2f = honey(point.xz);
    var rim: f32 = honeyEdge(q);
    var well: f32 = abs(rim + 0.074 + 0.13 * shape) - 0.043;
    var id: vec2f = point.xz - q;
    var h: f32 = 0.27 * sin(1.82 * id.x + 3.0 * t) + 0.23 * sin(1.49 * id.y + t);
    var wall: f32 = max(well, point.y + 0.24 - h);
    var drop: f32 = length(vec3f(q, point.y - h + 0.167 - 0.31 * sin(2.0 * t + id.x + 1.13 * cos(t - 1.69 * id.y)))) - 0.173;
    return min(min(wall, drop), point.y + 1.14);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var swing: f32 = travelAmount() * (0.17 * sin(t));
    var sway: f32 = travelAmount() * (0.93 + 0.07 * cos(2.0 * t));
    var film: vec2f = rot(p, 0.29 * sway);
    var ro: vec3f = vec3f(0.47 + 1.29 * swing, 1.51 + 0.32 * sway, 1.5 * sway);
    var forward: vec3f = vec3f(0.071 - 0.35 * swing, -1.18, -0.86 - 0.27 * sway);
    var rd: vec3f = lensRay(film, 1.72, forward);
    var focalLength: f32 = 1.72;
    if (rigChanged()) {
        var ahead: vec3f = normalize(forward);
        var right: vec3f = normalize(cross(ahead, vec3f(0.0, 1.0, 0.0)));
        var up: vec3f = cross(right, ahead);
        ro = rigOrigin(ro, right, up, ahead, 1.0);
        rd = rigDirection(normalize(rd * rigFov() + ahead * dot(rd, ahead) * (1.0 - rigFov())), right, up, ahead);
        focalLength /= rigFov();
    }
    var sun: vec3f = normalize(vec3f(-0.63, 0.81, -0.21));
    var tone: f32 = 0.058;
    var sky: vec3f = 0.64 * (deepSea(rd, t, 0.477));
    var travel: f32 = 0.013;
    var epsilon: f32 = 0.001;
    var closest: f32 = 2.0;
    var volume: f32 = 0.0;
    var distanceToTile: f32 = 1.0;
    for (var i: i32 = 0; i < 69; i++) {
        var samplePoint: vec3f = ro + rd * travel;
        distanceToTile = tileField(samplePoint, t);
        epsilon = max(0.00074, 0.467 * px() * travel / focalLength);
        closest = min(closest, distanceToTile / epsilon);
        if (i == 68 || distanceToTile <= epsilon || travel > 13.0) { break; }
        var d: f32 = distanceToTile * 11.0;
        volume += d * bell(d) / (1.0 + 0.15 * travel * travel);
        // Heights jump at a cell edge. Bound the next step by the nearest
        // possible neighbouring wall and bead, without shading those bounds.
        var boundary: f32 = -honeyEdge(honey(samplePoint.xz));
        var nextWall: f32 = max(boundary + 0.031 + 0.13 * shape, samplePoint.y - 0.26);
        var nextBead: f32 = max(boundary + 0.327, samplePoint.y - 0.816);
        travel += min(distanceToTile, min(nextWall, nextBead)) * 0.81;
    }
    var col: vec3f = sky;
    if (distanceToTile < 1.43 * epsilon && travel < 13.0) {
        var pos: vec3f = ro + rd * travel;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(epsilon * 1.27, 0.0011, 0.014);
        var g: vec3f = e.xyy * tileField(pos + e.xyy, t) + e.yyx * tileField(pos + e.yyx, t)
            + e.yxy * tileField(pos + e.yxy, t) + e.xxx * tileField(pos + e.xxx, t);
        var n: vec3f = g / max(length(g), 0.000001);
        var mirror: vec3f = reflect(rd, n);
        var facing: f32 = max(0.0, dot(-rd, n));
        var rim: f32 = 1.0 - min(facing, 1.0);
        var footprint: f32 = travel * px() / focalLength;
        var detail: f32 = 1.0 - smoothstep(0.012, 0.051, footprint);
        // Compensate for conservative field scaling on unobstructed faces.
        var slope: f32 = clamp(length(g) / (4.0 * e.x), 0.46, 1.0);
        var contact: f32 = clamp((0.62 * tileField(pos + 0.062 * n, t) / 0.062
            + 0.38 * tileField(pos + 0.179 * n, t) / 0.179) / slope, 0.0, 1.0);
        var vis: f32 = min(tileField(pos + 0.048 * n + 0.154 * sun, t) * 8.0,
            tileField(pos + 0.074 * n + 0.41 * sun, t) * 4.8);
        // Sample the short occluders nearest a seam before the distant key.
        var k0: f32 = tileField(pos + n * 0.016 + 0.071 * sun, t);
        var k1: f32 = tileField(pos + n * 0.051 + 0.264 * sun, t);
        vis = min(vis, min(21.0 * k0, 7.1 * k1));
        var diffuse: f32 = max(0.0, dot(sun, n));
        var key: f32 = diffuse * (0.21 + 0.79 * clamp(vis, 0.0, 1.0));
        var fill: f32 = max(0.0, dot(n, vec3f(-0.47, 0.37, 0.79)));
        var highlight: f32 = crest(dot(sun, mirror));
        var panel: vec2f = rot(mirror.xy, 0.33 * sway + 1.73 * tone);
        var strip: f32 = panel.y + 0.127 * panel.x - 0.21 * sin(2.0 * t) - 0.219 * mirror.z;
        var reflection: f32 = bell(23.0 * strip) + 0.41 * bell(44.0 * (strip + 0.087)) + 0.37 * bell(16.0 * (mirror.x + 0.36));
        var pane: vec2f = vec2f(panel.x - 0.46 * swing, panel.y - 0.37);
        var trimD: f32 = box2(pane, vec2f(0.44, 0.132));
        var frameLight: f32 = bell(57.0 * trimD) + 0.49 * aa(trimD, 0.018) * stripe(pane.x * 6.0, 0.162);
        var reflectedRoom: f32 = tileField(pos + 0.046 * n + 0.186 * mirror, t);
        var openRay: f32 = smoothstep(0.0, 0.13, reflectedRoom);
        reflection *= 0.32 + 0.68 * openRay;
        var base: vec3f = lacquer(tone);
        var lit: vec3f = vec3f(0.0);
        var gloss: f32 = 0.69;
        var q: vec2f = honey(pos.xz);
        var cap: f32 = smoothstep(0.174, 0.213, length(q));
        var horizontal: f32 = stripe(pos.y * 6.0 + t / TAU, 0.097);
        var center: vec2f = pos.xz - q;
        var lift: f32 = 0.27 * sin(1.82 * center.x + 3.0 * t) + 0.23 * sin(1.49 * center.y + t);
        var focus: f32 = pos.y - lift + 0.167 - 0.31 * sin(2.0 * t + center.x + 1.13 * cos(t - 1.69 * center.y));
        var caustic: f32 = bell(9.0 * focus);
        var rings: f32 = stripe(length(q) * 18.0 + 3.0 * t / TAU, 0.117);
        base = mix(vec3f(1.0, 0.31, 0.061), vec3f(0.037, 0.156, 0.196), cap);
        base += vec3f(0.41, 0.21, 0.077) * rings * max(0.0, n.y);
        gloss = 0.57 + 0.68 * (1.0 - cap);
        lit = vec3f(1.0, 0.34, 0.009) * (1.0 - cap) * (0.061 + 0.52 * rim + 0.29 * max(n.y, 0.0));
        lit += vec3f(0.033, 0.42, 0.57) * cap * horizontal * (1.0 - abs(n.y));
        lit += vec3f(0.071, 0.67, 0.76) * cap * bell(113.0 * (honeyEdge(q) + 0.049 + 0.13 * shape)) * max(n.y, 0.0);
        lit += vec3f(1.0, 0.29, 0.036) * caustic * cap * (0.18 + 0.81 * rings);
        var shade: f32 = mix(0.49, 0.043 + 1.41 * key + 0.29 * fill, relief);
        var shine: f32 = relief * gloss * (1.58 * highlight * highlight + (0.34 + 1.23 * rim) * reflection);
        var surface: vec3f = base * shade + (vec3f(0.53) + 0.62 * base) * shine;
        surface += (vec3f(0.41) + lacquer(tone + 0.143)) * frameLight * (0.31 + 0.68 * openRay) * relief * gloss * detail;
        surface += lacquer(tone + 0.22) * gloss * relief * rim * rim * (0.39 + 0.74 * fill);
        // A cool bounce on the reverse faces separates overlapping layers.
        var back: f32 = max(0.0, dot(n, -sun));
        surface += relief * (0.026 + 0.26 * back) * lacquer(tone - 0.37) * (base + vec3f(0.17));
        surface *= 1.0 - relief * 0.83 * (1.0 - contact);
        surface += lit * (0.61 + 0.58 * relief);
        var grazing: f32 = 1.0 - smoothstep(0.0, 0.17, facing);
        var edgeFade: f32 = 1.0 - smoothstep(1.0 - 0.48 * grazing, 1.43, distanceToTile / epsilon);
        var veil: f32 = exp(-0.46 * 0.074 * travel);
        var haze: vec3f = mix(sky * 0.28, sky, smoothstep(0.42, 0.86, 1.0 - veil));
        col = mix(sky, mix(haze, surface, veil), edgeFade * (1.0 - smoothstep(0.77 * 13.0, 13.0, travel)));
    }
    col += lacquer(tone + 0.09) * 0.103 * (0.041 * volume + 0.11 * bell(closest));

    col += 0.36 * sparks(film * 6.1, t, tone + 0.178);
    var mapped: vec3f = clamp(vec3f(1.0) - exp(-1.18 * max(col, vec3f(0.0))), vec3f(0.0), vec3f(1.0));
    if (nmExtendedColor) {
        return sqrt(mapped) * (vec3f(0.67) + 0.4 * smoothstep(vec3f(0.014), vec3f(0.63), mapped)) + nmHighlight(1.18 * col);
    }
    return sqrt(mapped) * (vec3f(0.67) + 0.4 * smoothstep(vec3f(0.014), vec3f(0.63), mapped));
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
