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
@group(0) @binding(6) var<uniform> stoneFold: f32;
@group(0) @binding(7) var<uniform> archSpan: f32;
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

fn drHash(cellId: vec2i) -> f32 {
    var a: u32 = u32(cellId.x) * 1597334677u + u32(cellId.y) * 3812015801u;
    a = (a ^ (a >> 16u)) * 2246822519u;
    a = (a ^ (a >> 13u)) * 3266489917u;
    return f32((a ^ (a >> 16u)) & 16777215u) * (1.0 / 16777216.0);
}

fn drNoise(p: vec2f) -> f32 {
    var id: vec2i = vec2i(floor(p));
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var a: f32 = mix(drHash(id), drHash(id + vec2i(1, 0)), u.x);
    var b: f32 = mix(drHash(id + vec2i(0, 1)), drHash(id + vec2i(1)), u.x);
    return mix(a, b, u.y);
}

fn drFbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var sum: f32 = 0.0;
    var weight: f32 = 0.53;
    for (var i: i32 = 0; i < 4; i++) {
        sum += weight * drNoise(q);
        q = vec2f(1.78 * q.x - 1.13 * q.y, 1.13 * q.x + 1.78 * q.y) + vec2f(3.8, 5.2);
        weight *= 0.5;
    }
    return sum;
}

// Three monoliths share the same folded stone. Shear sends the side
// formations deeper into the valley so they silhouette against the mist.
fn drStone(p: vec3f, t: f32) -> f32 {
    var pressure: f32 = motion * sin(t - 0.672 * p.x + 0.928 * p.y);
    var hinge: f32 = 0.451 + 0.566 * (stoneFold - 0.5) + 0.098 * pressure;
    var side: f32 = max(0.0, abs(p.x) - 3.62);
    var x: f32 = abs(abs(p.x + 0.34 + 0.19 * (p.y - 1.7)) - 4.81) - 4.81;
    x = abs(x);
    var y: f32 = p.y - 2.15 - 0.114 * side;
    var z: f32 = p.z - 0.46 - 0.16 * p.x - 0.51 * side;
    var block: f32 = max(max(0.423 * y - 0.977, x * 0.308 - 1.0), abs(z) * 0.52 - 0.935);
    var arch: f32 = 0.533 + 0.437 * (archSpan - 0.5) + 0.122 * pressure - max(0.392 * x, 0.239 * x + 0.45 * y);
    var d: f32 = max(block, arch);
    if (d > 0.145) { return d * 1.29; }

    // Intersect successive folded cubes. Keep the most restrictive
    // surface at each scale, including the open vault under the lintel.
    var q: vec3f = vec3f(0.294 * x, 0.413 * y, 0.49 * z);
    var level: f32 = 1.0;
    for (var i: i32 = 0; i < 4; i++) {
        var r: vec3f = abs(q);
        var hi: f32 = max(r.x, r.y);
        var lo: f32 = min(r.x, r.y);
        var big: f32 = max(hi, r.z);
        var mid: f32 = min(hi, max(lo, r.z));
        var small: f32 = min(lo, r.z);
        var twist: f32 = hinge + 0.026 * pressure * f32(i) + f32(i) * (detail - 0.46) * 0.114;
        q.x = 2.682 * big + twist * mid - 1.73;
        q.y = 2.682 * mid - twist * big - 1.59;
        q.z = 1.01 - abs(small * 2.72 - 1.01);
        level *= 2.78;
        var cube: vec3f = abs(q);
        var face: f32 = max(max(cube.x, cube.y), cube.z);
        d = max(d, (face - 1.064) / level);
    }
    return d * 1.31;
}

fn drNormal(pos: vec3f, e: f32, t: f32) -> vec3f {
    var d1: vec3f = vec3f(e, -e, -e);
    var d2: vec3f = vec3f(-e, -e, e);
    var d3: vec3f = vec3f(-e, e, -e);
    var d4: vec3f = vec3f(e);
    var g: vec3f = d1 * drStone(pos + d1, t) + d2 * drStone(pos + d2, t);
    g += d3 * drStone(pos + d3, t) + d4 * drStone(pos + d4, t);
    return g * (1.0 / sqrt(max(1.0e-18, dot(g, g))));
}

fn drSky(ray: vec3f, sun: vec3f, drift: vec2f) -> vec3f {
    var sky: vec2f = ray.xy / max(0.22, ray.z);
    var layer: f32 = drFbm(vec2f(sky.x * 4.7, sky.y * 15.2) + drift * 0.51);
    var haze: f32 = 1.0 - smoothstep(0.07, 0.64, sky.y + 0.26 * (layer - 0.41));
    var col: vec3f = mix(vec3f(0.024, 0.051, 0.111), vec3f(0.471, 0.339, 0.292), haze);
    col += vec3f(0.203, 0.112, 0.066) * layer * (0.37 + haze);
    var delta: f32 = length(ray - sun);
    var halo: f32 = 1.0 / (1.0 + 31.0 * delta * delta);
    col += vec3f(1.14, 0.57, 0.224) * halo * (0.49 + 0.91 * lighting);
    var rim: f32 = 1.0 - smoothstep(0.073, 0.078 + 0.62 / fullResolution.y, delta);
    col += vec3f(2.75, 2.79, 2.12) * rim * (0.38 + lighting);
    var ridge: f32 = 0.111 * drFbm(vec2f(sky.x * 9.31, 1.96)) - 0.018;
    var mountain: f32 = 1.0 - smoothstep(ridge - 0.002, ridge + 0.004, sky.y);
    return mix(col, vec3f(0.084, 0.107, 0.149) + vec3f(0.53, 0.243, 0.096) * halo, 0.89 * mountain);
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var drift: vec2f = motion * vec2f(sin(2.0 * t - 0.47), cos(t));
    var eye: vec3f = vec3f(0.28, 1.613, -8.9088)
        + vec3f(0.46,0.0,0.0) * (motion * (sin(t-0.21*sin(t))));
    var forward: vec3f = normalize(vec3f(-0.24, 0.502, 9.64));
    var right: vec3f = normalize(vec3f(forward.z, 0.0, -forward.x));
    var up: vec3f = cross(forward, right);
    var ray: vec3f = normalize(1.034 * forward + p.x * right + p.y * up);
    var rigSkip: f32 = 5.2;
    if (rigChanged()) {
        var rigOriginal: vec3f = eye;
        eye = rigOrigin(eye, right, up, forward, 9.64 / forward.z);
        var rigAxial: vec3f = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), right, up, forward);
        rigSkip = max(0.018, rigSkip - length(eye - rigOriginal));
    }
    var sun: vec3f = normalize(vec3f(-0.043, 0.064 + 0.022 * drift.y, 1.0));
    var lightDir: vec3f = normalize(vec3f(-0.59 + 0.23 * drift.x, 0.59 + 0.08 * drift.y, 0.57));
    var px: f32 = 1.0 / max(fullResolution.y, 1.0);
    var floorT: f32 = eye.y / max(0.0001, -ray.y);
    if (rigChanged()) {
        if (floorT <= 0.0) { floorT = 34.0; }
    }
    var limit: f32 = min(24.0, floorT);
    var dist: f32 = 5.2;
    if (rigChanged()) {
        dist = rigSkip;
    }
    var hit: f32 = 0.0;
    var eps: f32 = 0.001;
    var dust: f32 = 0.0;
    for (var i: i32 = 0; i < 75; i++) {
        if (dist >= limit) { break; }
        var sd: f32 = drStone(eye + ray * dist, t);
        eps = max(0.00085, min(0.00118, 0.243 * px) * dist);
        if (sd < eps) {
            hit = 1.0;
            break;
        }
        dust += min(0.028, 0.000158 / max(0.0007, sd));
        dist += sd;
    }
    var col: vec3f = vec3f(0.0);
    var depth: f32 = 1.0;
    var bearing: f32 = max(dot(ray, sun), 0.0);
    var halo: f32 = 1.0 / (1.0 + 33.0 * (1.0 - bearing));
    if (hit > 0.5) {
        var pos: vec3f = eye + dist * ray;
        var n: vec3f = drNormal(pos, max(0.0014, eps * 0.81), t);
        var relief: f32 = drStone(pos + n * 0.163, t) * 4.76;
        relief += drStone(pos + n * 0.451, t) * 1.259;
        var ao: f32 = clamp(relief, 0.036, 1.0);
        var shade: f32 = clamp(drStone(pos + lightDir * 0.267, t) * 7.35, 0.0, 1.0);
        shade *= clamp(drStone(pos + lightDir * 1.17, t) * 3.19, 0.0, 1.0);
        var diffuse: f32 = max(0.0, dot(n, lightDir));
        var glint: f32 = 1.0 - clamp(dot(n, -ray), 0.0, 1.0);
        var vein: vec2f = vec2f(pos.x + 0.57 * pos.z, pos.y + 0.38 * pos.z);
        var ore: f32 = drFbm(vein * vec2f(6.1, 14.3));
        var fault: f32 = abs(fract(6.07 * vein.y + 0.69 * ore + 0.09 * vein.x) - 0.5);
        var seam: f32 = (1.0 - smoothstep(0.006, 0.086, fault)) * smoothstep(0.51, 0.79, ore);
        var pulse: f32 = 0.51 + 0.49 * motion * sin(t - 1.34 * pos.y + 0.35 * pos.x);
        var basalt: vec3f = mix(vec3f(0.033, 0.063, 0.087), vec3f(0.174, 0.249, 0.279), ore);
        basalt *= 0.81 + 0.45 * n.y + detail * (ore - 0.42);
        col = basalt * ao * 0.83;
        col += vec3f(0.996, 0.528, 0.224) * diffuse * shade * (0.39 + lighting) * (0.41 + ore);
        col += vec3f(0.152, 0.251, 0.327) * glint * glint * (0.23 + ao);
        col += vec3f(1.41, 0.493, 0.133) * seam * pulse * detail * lighting;
        var fog: f32 = smoothstep(6.64, 17.82, dist);
        fog = clamp(fog + 0.27 * (1.0 - smoothstep(0.07, 1.21, pos.y)), 0.0, 0.91);
        col = mix(col, vec3f(0.112, 0.148, 0.191) + vec3f(0.57, 0.329, 0.156) * halo, fog);
        depth = clamp(dist / 20.0, 0.0, 1.0);
    } else if (floorT < 34.0) {
        var bed: vec3f = eye + floorT * ray;
        var uv: vec2f = bed.xz;
        var channel: f32 = abs(uv.x + 0.42 * sin(uv.y * 0.87) + 0.84);
        var ripple: f32 = drFbm(uv * vec2f(3.87, 31.0) + vec2f(0.21 * motion * sin(t - 1.11 * uv.y), 0.84 * motion * cos(2.0 * t + 1.79 * uv.x)));
        var silt: f32 = drFbm(uv * vec2f(1.74, 2.14));
        var dry: f32 = smoothstep(0.45, 1.74, channel + 0.94 * (silt - 0.49));
        var wet: f32 = 1.0 - dry;
        var sparkle: f32 = smoothstep(0.46, 0.749, ripple + 0.161 * (silt - 0.5));
        var gleam: f32 = wet * (0.126 + 1.73 * sparkle) + 0.094 * dry * ripple;
        col = vec3f(0.044, 0.091, 0.116) * (0.17 + silt + 0.34 * ripple);
        col += vec3f(1.127, 0.569, 0.203) * gleam * (0.16 + 0.69 * lighting);
        col = mix(col, vec3f(0.112, 0.148, 0.191) + vec3f(0.53, 0.268, 0.099) * halo, smoothstep(6.34, 28.0, floorT));
        depth = clamp(floorT / 20.0, 0.0, 1.0);
    } else {
        col = drSky(ray, sun, drift);
    }
    col += vec3f(0.623, 0.291, 0.119) * halo * (0.59 + lighting) * (0.061 + 0.48 * min(0.51, dust));
    var vignette: f32 = 1.0 - 0.287 * smoothstep(0.286, 1.053, length(p));
    var exposed: vec3f = max(vec3f(0.0), col * (0.83 + 0.41 * lighting) * vignette);
    if (nmExtendedColor) { return vec4f(sqrt(exposed / (vec3f(0.847) + exposed)) + nmHighlight(exposed / 0.847), depth); }
    return vec4f(sqrt(exposed / (vec3f(0.847) + exposed)), depth);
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
