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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var x: vec2f = 8.41 * rot(p, 0.51);
    var tilt: vec2f = vec2f(0.62 + 0.38 * cos(2.0 * t), 0.71 * sin(t)) * travelAmount();
    var ray: vec2f = 0.036 * x + 0.46 * tilt;
    var rd: vec3f = normalize(vec3f(ray / sqrt(1.0 + 1.82 * dot(ray, ray)), -1.0));
    var ro: vec3f = vec3f(x + tilt, 3.0);
    if (rigChanged()) {
        var right: vec3f = normalize(rigDirection(vec3f(1.0, 0.0, 0.0), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0)));
        var up: vec3f = normalize(rigDirection(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0)));
        ro = rigOrigin(vec3f(tilt, 3.0), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.0) + rigFov() * (x.x * right + x.y * up);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
        // The height solver is single-valued while the ray stays inside its slope bound.
        rd = normalize(vec3f(rd.xy, -max(-rd.z, 1.01 * length(rd.xy) + 0.0001)));
    }
    var col: vec3f = vec3f(0.024, 0.015, 0.08);
    var left: f32 = 1.0;
    for (var i: i32 = 0; i < 5; i++) {
        var j: f32 = f32(i);
        var uv: vec2f = ro.xy - rd.xy * (ro.z + j * 4.0) / rd.z + vec2f(PI, 0.0) * j;
        var z: f32 = 0.0;
        var q: vec2f = uv;
        // Solve the ray against a cosine saddle with a bounded gradient.
        for (var k: i32 = 0; k < 4; k++) {
            var residual: f32 = z - 0.68 * (cos(q.x) - cos(q.y));
            var slope: f32 = 1.0 + 0.68 * dot(vec2f(sin(q.x), -sin(q.y)), rd.xy / rd.z);
            z -= residual / slope;
            q = uv + rd.xy * (z / rd.z);
        }
        var norm: vec3f = normalize(vec3f(0.68 * sin(q.x), -0.68 * sin(q.y), 1.0));
        var clipD: f32 = cos(q.x) + cos(q.y) + 0.31 - 0.91 * shape;
        var key: f32 = pulse(j * 2.07 + t + 0.88 * sin(2.0 * t - 1.39 * j));
        var dye: vec3f = mix(vec3f(0.051, 0.34, 0.54), vec3f(0.93, 0.23, 0.089), key);
        dye = mix(dye, vec3f(0.11, 0.26, 0.48), 1.0 - exp(-0.23 * j));
        var light: vec3f = normalize(vec3f(cos(t + j), sin(2.0 * t - 1.74 * j), 0.86));
        var spec: f32 = pow(max(dot(norm, normalize(light - rd)), 0.0), 32.0);
        var band: f32 = bell(14.0 * (clipD - 0.135));
        dye *= 0.43 + 0.72 * max(0.0, dot(norm, light)) + 0.23 * z;
        dye += vec3f(0.96, 0.76, 0.42) * relief * (spec + band + 0.36 * bell(27.0 * (clipD - 0.39)));
        var a: f32 = aa(-clipD, px() * 8.0);
        col += dye * left * a * exp(-0.23 * j);
        left *= 1.0 - a;
        if (left < 0.002) { break; }
    }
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
