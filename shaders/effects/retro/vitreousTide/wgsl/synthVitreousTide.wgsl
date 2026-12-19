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
@group(0) @binding(6) var<uniform> waveHeight: f32;
@group(0) @binding(7) var<uniform> sunPosition: f32;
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

fn vtSpin(p: vec2f, axis: vec2f) -> vec2f {
    return vec2f(dot(p, axis), p.y * axis.x - p.x * axis.y);
}

fn vtHash(id: vec2i) -> f32 {
    var n: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    n = (n ^ (n >> 16u)) * 2246822519u;
    n = (n ^ (n >> 13u)) * 3266489917u;
    return f32((n ^ (n >> 16u)) & 16777215u) * (1.0 / 16777216.0);
}

fn vtNoise(p: vec2f) -> f32 {
    var id: vec2i = vec2i(floor(p));
    var r: vec2f = fract(p);
    var u: vec2f = r * r * (vec2f(3.0) - 2.0 * r);
    var a: f32 = mix(vtHash(id), vtHash(id + vec2i(1, 0)), u.x);
    var b: f32 = mix(vtHash(id + vec2i(0, 1)), vtHash(id + vec2i(1)), u.x);
    return mix(a, b, u.y);
}

fn vtPow4(a: f32) -> f32 {
    var x: f32 = a * a;
    return x * x;
}

fn vtDome(ray: vec3f, sun: vec3f, tide: vec2f) -> vec3f {
    var alt: f32 = max(0.0, ray.y);
    var u: vec2f = 1.61 * ray.xz / (0.161 + alt);
    u += 0.79 * tide;
    var cloud: f32 = 0.523 * vtNoise(u);
    cloud += 0.287 * vtNoise(u * 2.18 + vec2f(4.9, 29.7) + 0.326 * tide);
    cloud += 0.134 * vtNoise(u * 4.62 - tide * 0.634);
    cloud += 0.066 * vtNoise(u * 9.93);
    var veil: f32 = smoothstep(0.386, 0.81, cloud) * smoothstep(0.024, 0.2, alt);
    var warm: f32 = 1.0 - smoothstep(0.0, 0.27, alt);
    var air: vec3f = mix(vec3f(0.208, 0.101, 0.49), vec3f(1.0, 0.365, 0.201), warm);
    air = mix(air, vec3f(0.048, 0.102, 0.356), smoothstep(0.21, 0.59, alt));
    air += vec3f(0.126, 0.389, 0.405) * (1.0 - smoothstep(0.0, 0.093, alt));
    var d: f32 = length(ray - sun);
    var glow: f32 = 1.0 / (1.0 + 19.4 * d * d);
    air += vec3f(1.17, 0.48, 0.183) * glow * lighting;
    var vapor: vec3f = vec3f(0.231, 0.146, 0.486) + vec3f(0.869, 0.471, 0.29) * glow;
    vapor += vec3f(0.896, 0.486, 0.354) * (1.0 - smoothstep(0.31, 0.69, cloud));
    air = mix(air, vapor, 0.816 * veil);
    var disc: f32 = 1.0 - smoothstep(0.095, 0.098 + 0.73 / fullResolution.y, d);
    air += vec3f(2.05, 1.71, 1.01) * disc * (1.0 - 0.79 * veil);
    air += vec3f(0.342, 0.161, 0.168) / (1.0 + 163.0 * d * d);
    return air;
}

// Angular stratified terrain, opening into a channel in front of the sun.
fn vtGround(p: vec2f) -> f32 {
    var q: vec2f = p * vec2f(0.376, 0.294);
    var low: f32 = vtNoise(q);
    var nextQ: vec2f = vec2f(1.73 * q.x + 0.94 * q.y, 1.73 * q.y - 0.94 * q.x);
    var ridge: f32 = 1.0 - abs(2.0 * vtNoise(nextQ) - 1.0);
    var seam: f32 = vtNoise(nextQ * 2.21 + vec2f(0.23 * ridge));
    var jagged: f32 = low * low + 0.39 * ridge * ridge + 0.281 * seam * detail;
    var valley: f32 = smoothstep(0.41, 6.28, abs(p.x + 0.232 * p.y + 0.73));
    var bank: f32 = smoothstep(3.0, 8.96, p.y + 0.46 * abs(p.x));
    return bank * (0.436 + 3.76 * valley) * (0.102 + jagged) - 0.341;
}

fn vtOrb(tide: vec2f) -> vec3f {
    return vec3f(0.857 + 0.198 * tide.x, 1.286 + 0.369 * tide.y, 1.034 - 0.223 * tide.x);
}

fn vtPearl(tide: vec2f) -> vec3f {
    return vec3f(-0.17 - 0.58 * tide.y, 2.536 + 0.371 * tide.x, 2.193 + 0.86 * tide.x);
}

fn vtBall(p: vec3f, ray: vec3f, r: f32) -> f32 {
    var b: f32 = dot(p, ray);
    var c: f32 = dot(p, p) - r * r;
    var disc: f32 = b * b - c;
    if (disc < 0.0 || b >= 0.0) { return 64.0; }
    return max(0.0, c / max(0.00001, -b + sqrt(disc)));
}

// Clip the ray against opposite faces of each of four diagonal slabs.
fn vtCut(origin: vec3f, ray: vec3f, axis: vec2f, sizeG: f32) -> f32 {
    var xz: vec2f = vtSpin(origin.xz, axis);
    var dxz: vec2f = vtSpin(ray.xz, axis);
    var o: vec3f = vec3f(xz.x, origin.y * 0.903, xz.y);
    var v: vec3f = vec3f(dxz.x, ray.y * 0.903, dxz.y);
    var lo: f32 = 0.001;
    var hi: f32 = 64.0;
    for (var i: i32 = 0; i < 4; i++) {
        var f: f32 = f32(i);
        var n: vec3f = vec3f(4.0 * fract(f * 0.5) - 1.0, 2.0 * floor(f * 0.5) - 1.0, 1.0);
        var u: f32 = dot(n, o);
        var s: f32 = dot(n, v);
        if (abs(s) > 0.000001) {
            var a: f32 = (-sizeG - u) / s;
            var b: f32 = (sizeG - u) / s;
            lo = max(lo, min(a, b));
            hi = min(hi, max(a, b));
        } else if (abs(u) > sizeG) {
            return 64.0;
        }
    }
    if (lo > hi) { return 64.0; }
    return lo;
}

fn vtTrace(origin: vec3f, ray: vec3f, tide: vec2f, axis: vec2f) -> vec2f {
    var found: vec2f = vec2f(49.0, 0.0);
    if (ray.y < -0.00001 && origin.y > 0.0) {
        var water: f32 = -origin.y / ray.y;
        if (water < found.x) { found = vec2f(water, 1.0); }
    }
    var ball: f32 = vtBall(origin - vtOrb(tide), ray, 1.048);
    if (ball < found.x) { found = vec2f(ball, 3.0); }
    var pearl: f32 = vtBall(origin - vtPearl(tide), ray, 0.326);
    if (pearl < found.x) { found = vec2f(pearl, 4.0); }
    var gem: f32 = vtCut(origin - vec3f(-1.754, 1.101, 2.114), ray, axis, 1.519);
    if (gem < found.x) { found = vec2f(gem, 5.0); }
    var twin: f32 = vtCut(origin - vec3f(4.54, 0.516, 4.61), ray, vec2f(axis.y, -axis.x), 1.239);
    if (twin < found.x) { found = vec2f(twin, 6.0); }
    if (ray.z > 0.0001) {
        var d: f32 = max(0.0, (2.999 - origin.z) / ray.z);
        var prev: f32 = d;
        for (var i: i32 = 0; i < 34; i++) {
            if (d > found.x || d > 34.0) { break; }
            var loc: vec3f = origin + ray * d;
            if (loc.y > 7.33 && ray.y > 0.0) { break; }
            var gap: f32 = loc.y - vtGround(loc.xz);
            if (gap <= 0.0) {
                for (var j: i32 = 0; j < 4; j++) {
                    var t: f32 = 0.5 * (prev + d);
                    var probe: vec3f = origin + ray * t;
                    if (probe.y > vtGround(probe.xz)) { prev = t; } else { d = t; }
                }
                found = vec2f(d, 2.0);
                break;
            }
            prev = d;
            d = min(found.x, d + clamp(0.47 * gap, 0.17, 1.14));
            if (d <= prev) { break; }
        }
    }
    return found;
}

fn vtNormal(q: vec3f, id: f32, tide: vec2f, axis: vec2f, distanceToEye: f32) -> vec3f {
    if (id == 1.0) {
        var smallWave: f32 = 1.0 - smoothstep(6.0, 17.0, distanceToEye);
        var uv: vec2f = q.xz;
        var swell: f32 = vtNoise(uv * vec2f(1.71, 6.66) + 0.92 * tide);
        var gust: f32 = vtNoise(uv * vec2f(3.27, 21.0) + 1.42 * tide);
        var v: vec2f = uv - vtOrb(tide).xz;
        var r: f32 = length(v);
        var ring: f32 = sin(25.2 * r - 6.81 * tide.x) / (1.0 + 0.93 * r * r);
        var ns: vec2f = v * (0.149 * ring / max(0.001, r));
        ns += vec2f(0.063 * (swell - 0.5), 0.061 * (gust - 0.5) + 0.023 * sin(uv.y * 7.1 + tide.x * 2.7));
        var dent: f32 = 0.096 * (vtNoise(uv * vec2f(8.7, 42.1) + tide * 2.49) - 0.5);
        ns.y += detail * smallWave * dent;
        ns *= 2.0 * waveHeight;
        return normalize(vec3f(ns.x, 1.0, ns.y));
    }
    if (id == 2.0) {
        var e: f32 = 0.016 + distanceToEye / fullResolution.y * 0.247;
        var x: vec2f = vec2f(e, 0.0);
        var z: vec2f = vec2f(0.0, e);
        var nx: f32 = vtGround(q.xz - x) - vtGround(q.xz + x);
        var nz: f32 = vtGround(q.xz - z) - vtGround(q.xz + z);
        return normalize(vec3f(nx, 2.0 * e, nz));
    }
    if (id == 3.0) { return normalize(q - vtOrb(tide)); }
    if (id == 4.0) { return normalize(q - vtPearl(tide)); }
    var spin: vec2f = axis;
    var pivot: vec3f = vec3f(-1.754, 1.101, 2.114);
    if (id == 6.0) {
        pivot = vec3f(4.54, 0.516, 4.61);
        spin = vec2f(axis.y, -axis.x);
    }
    var pos: vec3f = q - pivot;
    var s: vec2f = vtSpin(sign(vtSpin(pos.xz, spin)), vec2f(spin.x, -spin.y));
    return normalize(vec3f(s.x, sign(pos.y) * 0.903, s.y));
}

fn vtBase(q: vec3f, ray: vec3f, n: vec3f, id: f32, sun: vec3f, tide: vec2f) -> vec3f {
    var key: vec3f = normalize(vec3f(sun.x - 0.37, 0.834, -0.25));
    var lit: f32 = max(dot(key, n), 0.0);
    var reflected: vec3f = reflect(ray, n);
    var spot: f32 = vtPow4(vtPow4(max(0.0, dot(reflected, sun))));
    var col: vec3f = vec3f(0.0);
    if (id == 1.0) {
        var under: f32 = length(q.xz - vtOrb(tide).xz);
        var port: f32 = length(q.xz - vec2f(-1.754, 2.114));
        var shade: f32 = smoothstep(0.21, 1.74, min(under, port));
        col = mix(vec3f(0.019, 0.049, 0.146), vec3f(0.09, 0.389, 0.449), shade);
        col += vec3f(1.21, 0.639, 0.167) * spot * spot;
    } else if (id == 2.0) {
        var st: vec2f = vec2f(q.x + 0.28 * q.z, q.y + 0.064 * q.z);
        var seam: f32 = vtNoise(st * vec2f(6.1, 21.4));
        var stripe: f32 = 0.5 + 0.5 * sin(23.9 * st.y + 2.37 * seam);
        var cap: f32 = smoothstep(2.07, 4.599, q.y + 0.795 * n.y + 0.321 * stripe);
        var rock: vec3f = mix(vec3f(0.136, 0.07, 0.251), vec3f(0.669, 0.212, 0.326), lit);
        rock *= 0.669 + 0.194 * stripe + 0.391 * seam;
        col = mix(rock, vec3f(0.469, 0.607, 0.94), cap);
        col *= 0.41 + 1.191 * lit * lighting;
    } else if (id < 5.0) {
        col = vtDome(reflected, sun, tide);
        if (reflected.y < 0.0) {
            col = mix(vec3f(0.014, 0.087, 0.146), vec3f(0.219, 0.439, 0.519), 1.0 + reflected.y);
        }
        if (id == 4.0) { col *= vec3f(1.441, 0.668, 0.251); }
    } else {
        var tint: vec3f = vec3f(0.789, 0.094, 0.24);
        if (id == 6.0) { tint = vec3f(0.253, 0.82, 0.677); }
        var seam: f32 = 0.021 * (0.5 + 0.5 * cos(35.0 * q.y));
        col = tint * (0.191 + lit * 0.881 + seam);
        col += vec3f(0.54, 0.31, 0.23) * spot;
    }
    var fog: f32 = 1.0 - 1.0 / (1.0 + 0.00097 * dot(q, q));
    return mix(col, vec3f(0.813, 0.361, 0.349), fog);
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var tide: vec2f = motion * vec2f(sin(t), cos(t));
    var spin: f32 = -0.516 + 0.717 * tide.x + 0.136 * tide.x * tide.y;
    var axis: vec2f = vec2f(cos(spin), sin(spin));
    var eye: vec3f = vec3f(0.393 + 0.396 * tide.y, 1.566 + 0.186 * tide.x, -5.324 + 0.27 * tide.x);
    var aim: vec3f = vec3f(0.0, 1.297, 1.18);
    var forward: vec3f = normalize(aim - eye);
    var right: vec3f = normalize(vec3f(forward.z, 0.0, -forward.x));
    var up: vec3f = cross(forward, right);
    var ray: vec3f = normalize(1.073 * forward + right * p.x + up * p.y);
    if (rigChanged()) {
        eye = rigOrigin(eye, right, up, forward, length(aim - eye));
        var rigAxial: vec3f = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), right, up, forward);
    }
    var sun: vec3f = normalize(vec3f(-0.382 + (sunPosition - 0.5) * 1.102 + 0.075 * tide.y, 0.23 + 0.036 * tide.x, 1.0));
    var best: vec2f = vtTrace(eye, ray, tide, axis);
    var depth: f32 = 1.0;
    var col: vec3f = vec3f(0.0);
    if (best.y < 0.5) {
        col = vtDome(ray, sun, tide);
    } else {
        var q: vec3f = eye + best.x * ray;
        var n: vec3f = vtNormal(q, best.y, tide, axis, best.x);
        if (best.y != 3.0 && best.y != 4.0) { col = vtBase(q, ray, n, best.y, sun, tide); }
        depth = clamp(best.x / 14.2, 0.0, 1.0);
        if (best.y != 2.0) {
            var reflected: vec3f = reflect(ray, n);
            if (best.y == 1.0) { reflected.y = abs(reflected.y); }
            var start: vec3f = q + n * 0.0024;
            var nextHit: vec2f = vtTrace(start, reflected, tide, axis);
            var bounce: vec3f = vec3f(0.0);
            if (nextHit.y < 0.5) {
                bounce = vtDome(reflected, sun, tide);
            } else {
                var targetPos: vec3f = start + nextHit.x * reflected;
                var nextN: vec3f = vtNormal(targetPos, nextHit.y, tide, axis, nextHit.x);
                bounce = vtBase(targetPos, reflected, nextN, nextHit.y, sun, tide);
                if (nextHit.y == 1.0) {
                    var waterSky: vec3f = vtDome(reflect(reflected, nextN), sun, tide);
                    var grazing: f32 = vtPow4(1.0 - clamp(-reflected.y, 0.0, 1.0));
                    bounce = mix(bounce, waterSky, 0.17 + 0.64 * grazing);
                }
            }
            var fresnel: f32 = vtPow4(1.0 - clamp(dot(n, -ray), 0.0, 1.0));
            if (best.y == 1.0) {
                col = mix(col, bounce * vec3f(0.89, 0.984, 1.064), 0.402 + 0.518 * fresnel);
            } else if (best.y < 5.0) {
                if (best.y == 4.0) { bounce *= vec3f(1.479, 0.641, 0.292); }
                col = bounce * 0.984;
                col += vec3f(0.32, 0.314, 0.26) * fresnel;
            } else {
                col = mix(col, bounce * vec3f(1.22, 0.679, 0.926), 0.173 + 0.39 * fresnel);
            }
        }
    }
    var vignette: f32 = 1.0 - 0.191 * smoothstep(0.394, 1.024, length(p));
    col = max(vec3f(0.0), col * vignette * (0.516 + 0.766 * lighting));
    var mapped: vec3f = sqrt(col / (vec3f(0.666) + col));
    if (nmExtendedColor) { return vec4f(max((mapped - vec3f(0.336)) * 1.27 + vec3f(0.29), vec3f(0.0)) + nmHighlight(col / 0.666), depth); }
    return vec4f(clamp((mapped - vec3f(0.336)) * 1.27 + vec3f(0.29), vec3f(0.0), vec3f(1.0)), depth);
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
