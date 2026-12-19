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

fn angleOf(p: vec2f) -> f32 {
    return atan2(p.y, p.x + 0.0000001);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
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

fn vertexAt(id: vec2f, t: f32) -> vec3f {
    var wave: f32 = 1.679 * id.x + 0.786 * id.y - 2.0 * t + 1.48 * sin(t + 1.63 * id.y - 0.85 * id.x);
    var height: f32 = 0.201 + 0.39 * shape + 0.241 * pulse(wave);
    var wobble: vec2f = 0.062 * travelAmount() * vec2f(cos(wave + t), sin(2.0 * wave - id.x));
    return vec3f(wobble, height);
}

fn gemColor(h: f32) -> vec3f {
    var c: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(h) + vec3f(0.0, -0.33333, 0.33333)));
    return c * c + vec3f(0.034, 0.013, 0.093);
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var swing: f32 = travelAmount() * (0.17 * sin(t));
    var sway: f32 = travelAmount() * (0.93 + 0.07 * cos(2.0 * t));
    var tilt: vec2f = 0.416 * vec2f(cos(0.61 + 0.56 * swing), sin(0.61 + 0.56 * swing));
    var view: vec3f = normalize(vec3f(tilt, 1.0));
    var right: vec3f = normalize(vec3f(1.0, 0.0, -tilt.x));
    var up: vec3f = cross(view, right);
    var imageUV: vec2f = rot(p, -0.289 + 0.196 * sway);
    var origin: vec3f = 2.117 * (imageUV.x * right + imageUV.y * up);
    if (rigChanged()) {
        var filmRight: vec3f = normalize(rigDirection(right, right, up, -view));
        var normalView: vec3f = -rigDirection(-view, right, up, -view);
        // Keep the projected footprint within the cells tested by the analytic solver.
        tilt = normalView.xy / max(max(0.0001, normalView.z), length(normalView.xy) / 0.50);
        var rigView: vec3f = normalize(vec3f(tilt, 1.0));
        var filmX: vec3f = normalize(filmRight - rigView * dot(filmRight, rigView) + 0.000001 * right);
        var filmY: vec3f = cross(rigView, filmX);
        var centerEye: vec3f = rigOrigin(view * 2.0, right, up, -view, 2.0);
        origin = centerEye + rigFov() * (filmX * dot(origin, right) + filmY * dot(origin, up));
        view = rigView;
    }
    var baseXY: vec2f = origin.xy - origin.z * tilt + vec2f(0.841 * swing, 0.697 * sway);
    var rayFoot: vec2f = honey(baseXY);
    var id: vec2f = baseXY - rayFoot;
    var peak: vec3f = vertexAt(id, t);
    var zHit: f32 = 2.0;
    var second: f32 = 2.0;
    var normal: vec3f = vec3f(0.0, 0.0, 1.0);
    // The apex projects strictly inside its own hexagon even at maximum tilt.
    // Intersect the six half-spaces from the footprint in the base plane.
    for (var i: i32 = 0; i < 6; i++) {
        var axis: vec2f = rot(vec2f(1.0, 0.0), f32(i) * PI / 3.0);
        var span: f32 = 0.5 - dot(axis, peak.xy);
        var z: f32 = peak.z * (0.5 - dot(axis, rayFoot)) / (span + peak.z * dot(axis, tilt));
        if (z < zHit) {
            second = zHit;
            zHit = z;
            normal = normalize(vec3f(axis * peak.z, span));
        } else {
            second = min(second, z);
        }
    }
    var uv: vec2f = rayFoot + zHit * tilt;
    var sunRay: vec3f = vec3f(-1.11 + 0.22 * swing, 0.479 + 0.318 * sway, 1.0);
    var key: vec3f = normalize(sunRay);
    var mirror: vec3f = reflect(-view, normal);
    var shadow: f32 = 1.0;
    var cavity: f32 = 0.0;
    // Clip the path to the light against the adjacent pyramids.
    for (var j: i32 = 0; j < 6; j++) {
        var offset: vec2f = rot(vec2f(1.0, 0.0), f32(j) * PI / 3.0);
        var adjacent: vec3f = vertexAt(id + offset, t);
        var toTip: vec3f = vec3f(offset + adjacent.xy - uv, adjacent.z - zHit);
        cavity += max(0.0, dot(normal, toTip)) / (0.19 + dot(toTip, toTip));
        if (dot(offset - uv, sunRay.xy) > -0.07 && adjacent.z > zHit - 0.05) {
            var first: f32 = 0.0;
            var last: f32 = adjacent.z - zHit;
            for (var i: i32 = 0; i < 6; i++) {
                var axis: vec2f = rot(vec2f(1.0, 0.0), f32(i) * PI / 3.0);
                var span: f32 = 0.5 - dot(axis, adjacent.xy);
                var den: f32 = span + adjacent.z * dot(axis, sunRay.xy);
                var num: f32 = adjacent.z * (0.5 - dot(axis, uv - offset)) - span * zHit;
                if (den < 0.0) {
                    first = max(first, num / min(-0.00001, den));
                } else {
                    last = min(last, num / max(0.00001, den));
                }
            }
            shadow *= 1.0 - 0.897 * smoothstep(-0.041, 0.036, last - first);
        }
    }
    var w: f32 = max(0.001, 2.44 * px());
    var seam: f32 = max(0.0, -honeyEdge(rayFoot));
    var cut: f32 = second - zHit;
    var swingLight: f32 = 1.679 * id.x + 0.786 * id.y - 2.0 * t + 1.48 * sin(t + 1.63 * id.y - 0.85 * id.x);
    var hueGem: f32 = 0.571 + 0.149 * sin(swingLight) + 0.088 * (normal.x - normal.y);
    var crystal: vec3f = gemColor(hueGem);
    var caustic: vec3f = gemColor(hueGem + 0.156);
    var glass: vec3f = refract(-view, normal, 0.648);
    var inside: vec2f = uv + glass.xy * (1.86 * zHit / max(0.01, -glass.z));
    var fold: vec2f = honey(inside);
    var ridge: f32 = abs(abs(fold.x) * 0.5 - abs(fold.y) * 0.8660254);
    var line: f32 = min(ridge, min(abs(fold.x), -honeyEdge(fold)));
    var flange: f32 = bell(line / (0.0086 + w));
    var angleV: f32 = floor(0.5 + angleOf(fold) * 3.0 / PI) * PI / 3.0;
    var flash: f32 = pulse(angleV + swingLight + 3.1 * fold.y);
    var grain: f32 = noise2(inside * vec2f(19.2, 8.1) + vec2f(0.62 * sin(t), 0.71 * cos(t)));
    var cleavage: f32 = 0.048 * grain + dot(inside, vec2f(0.726, -0.439)) + 0.319 * zHit;
    var strata: f32 = bell(cell(8.6 * cleavage) / (0.043 + 3.0 * w));
    var sparkle: f32 = pulse(31.6 * cleavage + 2.0 * t + id.y);
    var fill: f32 = 0.081 + 0.739 * max(0.0, dot(normal, key)) * shadow;
    var contact: f32 = 1.0 / (1.0 + 0.611 * cavity);
    var base: vec3f = crystal * (0.049 + 0.127 * grain + 0.508 * flash);
    base += caustic * (0.096 + 0.328 * flange) * (0.183 + sparkle);
    base += vec3f(0.647, 0.854, 1.0) * (0.039 + 0.192 * flash * flash) * strata;
    var shade: vec3f = base * mix(0.791, 0.053 + 1.791 * fill, relief);
    var strip: f32 = bell(8.7 * (mirror.y + 0.339 * mirror.z + 0.223 * swing));
    var pin: f32 = max(0.0, dot(key, mirror));
    pin *= pin;
    pin *= pin;
    pin *= pin;
    var fresnel: f32 = 1.0 - clamp(dot(view, normal), 0.0, 1.0);
    var bounce: vec3f = mix(vec3f(0.347, 0.831, 1.01), vec3f(1.0, 0.419, 0.747), pulse(3.79 * mirror.z + t));
    shade += relief * bounce * (0.29 * strip + 0.682 * fresnel * fresnel);
    shade += relief * vec3f(1.23, 0.968, 0.762) * pin * pin * shadow;
    var prism: f32 = bell(cut / (0.006 + w * 1.16));
    shade += (vec3f(0.483, 0.61, 0.658) + caustic) * prism * (0.18 + 0.831 * sparkle);
    shade *= (0.177 + 0.823 * smoothstep(0.007, 0.078, seam)) * mix(1.0, contact, relief);
    shade += caustic * (0.11 + sparkle * flash) * bell((seam - 0.016) / (0.004 + w));
    var mapped: vec3f = vec3f(1.0) - exp(-1.54 * max(vec3f(0.0), shade));
    if (nmExtendedColor) {
        return sqrt(mapped) * (vec3f(0.742) + 0.318 * mapped) + nmHighlight(1.54 * shade);
    }
    return sqrt(mapped) * (vec3f(0.742) + 0.318 * mapped);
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
