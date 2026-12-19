const nmExtendedColor: bool = false;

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
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> spiralPitch: f32;
@group(0) @binding(7) var<uniform> ribWidth: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;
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

// A fluted bore exposes recursive vaults at successively finer scales.
// The same folded coordinates drive both the relief and the metal inlay.
fn vaultDistance(point: vec3f, hinge: vec2f) -> vec2f {
    var axial: f32 = length(point.xy);
    if (axial < 0.58) { return vec2f(0.694 - axial, 1.0); }
    var surge: f32 = motion * sin(hinge.x - 1.12 * point.z);
    var twist: f32 = point.z * (0.197 + 0.947 * (spiralPitch - 0.5)) + 0.096 * surge;
    var sector: f32 = TAU / 7.0;
    var folded: vec2f = point.xy * cos(twist) + vec2f(-point.y, point.x) * sin(twist);
    folded.y = abs(folded.y);
    var b1: vec2f = vec2f(0.974927912, -0.222520934);
    var b2: vec2f = vec2f(-0.781831482, 0.623489802);
    var b3: vec2f = vec2f(-0.433883739, 0.900968868);
    folded -= 2.0 * min(0.0, dot(b1, folded)) * b1;
    folded -= 2.0 * max(0.0, dot(b2, folded)) * b2;
    folded -= 2.0 * max(0.0, dot(b3, folded)) * b3;
    var chord: f32 = folded.y / axial;
    var a: f32 = chord * (1.0 + chord * chord * (0.16666667 + 0.085 * chord * chord));
    var z: f32 = point.z + 0.118 * surge;
    var arc: f32 = a * 1.14;
    var swell: f32 = cos(4.2 * z + 0.5 * surge);
    var pillar: f32 = 1.217 - 0.109 * swell - 0.148 * surge + 0.073 * sin(14.0 * a) * sin(14.0 * a);
    var rim: f32 = length(vec2f(0.887 * arc, axial - pillar)) - (0.236 + 0.255 * (ribWidth - 0.5));
    var d: f32 = min(rim, 1.61 - axial - 0.158 * swell);
    var cell: vec2f = vec2f(arc / (1.14 * sector), 4.2 * z / TAU);
    var trap: f32 = 0.41;
    var units: f32 = 1.0;
    for (var i: i32 = 0; i < 4; i++) {
        var u: vec2f = abs(fract(cell + vec2f(0.5)) - vec2f(0.5));
        var s: f32 = length((u - vec2f(0.218, 0.254)) * vec2f(1.0, 1.27));
        var ring: f32 = abs(s - 0.181);
        var bay: f32 = (0.12 + 0.056 * surge - s) * units;
        var bevel: f32 = 0.074 * units;
        var high: f32 = 0.028 * units * (0.37 + detail);
        var blend: f32 = max(bevel - abs(bay - d), 0.0);
        d = max(min(bay, 2.17 - axial), d) + 0.25 * blend * blend / bevel;
        d -= high * (1.0 - smoothstep(0.017, 0.081, ring));
        trap = min(trap, ring + 0.043 * f32(i));
        units *= 0.323;
        cell = cell * 3.0 + vec2f(0.0, 0.316);
    }
    var arch: f32 = abs(fract(z * 4.2 / TAU + 0.5) - 0.5);
    var flank: f32 = axial - (1.12 + 0.206 * cos(a * 7.0));
    var bond: f32 = length(vec2f(arch * 1.49, flank)) - 0.083;
    var blend: f32 = max(0.079 - abs(bond - d), 0.0);
    d = min(d, bond) - 3.164 * blend * blend;
    return vec2f(max(0.727 - axial, 0.73 * d), trap);
}

fn vaultNormal(p: vec3f, hinge: vec2f, e: f32) -> vec3f {
    var h: vec2f = vec2f(e, -e);
    var n: vec3f = h.xyy * vaultDistance(p + h.xyy, hinge).x
           + h.yyx * vaultDistance(p + h.yyx, hinge).x
           + h.yxy * vaultDistance(p + h.yxy, hinge).x
           + h.xxx * vaultDistance(p + h.xxx, hinge).x;
    return n / max(0.00000001, length(n));
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var wind: vec2f = vec2f(t, motion * sin(t - 0.58));
    var eye: vec3f = vec3f(0.274, 0.0, -1.897)
        + vec3f(0.0,0.024,0.15) * (motion * (1.0-cos(t+0.35*sin(t))));
    var aim: vec3f = normalize(vec3f(-0.1544, 0.067, 1.0));
    var right: vec3f = normalize(cross(vec3f(0.0, 1.0, 0.0), aim));
    var ray: vec3f = normalize(aim * 0.801 + right * p.x + cross(aim, right) * p.y);
    var lamp: vec3f = vec3f(-0.053, 0.037, 2.21 + 0.569 * wind.y);
    if (rigChanged()) {
        eye = rigOrigin(eye, right, cross(aim, right), aim, length(lamp - eye));
        var rigAxial: vec3f = aim * dot(ray, aim);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), right, cross(aim, right), aim);
    }
    var s: f32 = 0.11;
    var epsilon: f32 = 0.0004;
    var hit: vec2f = vec2f(0.0);
    for (var i: i32 = 0; i < 103; i++) {
        hit = vaultDistance(eye + s * ray, wind);
        epsilon = max(0.00038, s * 0.51 / (zoom * fullResolution.y));
        if (hit.x < epsilon || s > 9.8) { break; }
        s += 0.943 * hit.x;
    }
    var q: vec3f = eye + s * ray;
    var halo: f32 = max(0.0, dot(ray, normalize(lamp - eye)));
    var flame: f32 = pow(halo, 14.0);
    var ember: vec3f = vec3f(1.0, 0.344, 0.059) * (0.677 + 1.104 * lighting);
    var haze: vec3f = vec3f(0.043, 0.024, 0.039) + ember * (0.22 + 0.568 * flame + 5.0 * pow(halo, 128.0));
    var color: vec3f = haze;
    if (s < 9.8) {
        var normal: vec3f = vaultNormal(q, wind, epsilon * 1.44);
        var l: vec3f = normalize(lamp - q);
        var ao: f32 = 0.0;
        var shadow: f32 = 1.0;
        for (var i: i32 = 0; i < 5; i++) {
            var testD: f32 = epsilon * 1.61 + 0.006 * exp2(f32(i));
            var clearance: f32 = vaultDistance(q + normal * testD, wind).x;
            ao += 0.2 * clamp(clearance / testD, 0.0, 1.0);
            shadow = min(shadow, clamp(vaultDistance(q + normal * epsilon * 2.0 + l * testD * 2.6, wind).x * 2.73 / testD, 0.0, 1.0));
        }
        var bounce: vec3f = reflect(ray, normal);
        var diffuse: f32 = max(0.0, dot(l, normal));
        var edge: f32 = pow(clamp(1.0 + dot(ray, normal), 0.0, 1.0), 3.0);
        var glint: f32 = pow(max(0.0, dot(l, bounce)), 22.0);
        var gold: f32 = 1.0 - smoothstep(0.027, 0.112, hit.y);
        var stone: vec3f = mix(vec3f(0.046, 0.156, 0.152), vec3f(0.593, 0.228, 0.072), gold);
        var light: f32 = (0.32 + 3.4 * diffuse + 4.19 * glint) * (0.061 + 0.939 * shadow);
        var blue: vec3f = vec3f(0.175, 0.661, 0.959) * (0.261 + 1.73 * pow(max(0.0, bounce.y), 7.0));
        var relief: vec3f = (0.167 * stone + (stone + vec3f(0.154)) * blue + (stone + vec3f(0.151)) * light * ember + 0.237 * edge * blue) * (0.104 + 1.446 * ao);
        color = mix(relief, haze, 1.0 - exp(-0.0071 * s * s));
    }
    if (nmExtendedColor) { return vec4f(sqrt(vec3f(1.0) - exp(-1.28 * color)) + nmHighlight(1.28 * color), clamp(s * 0.126 + 0.129, 0.0, 1.0)); }
    color = sqrt(vec3f(1.0) - exp(-1.28 * color));
    return vec4f(color, clamp(s * 0.126 + 0.129, 0.0, 1.0));
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = rotation * PI / 180.0;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
