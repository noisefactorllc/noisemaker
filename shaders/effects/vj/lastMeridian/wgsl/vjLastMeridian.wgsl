@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(10) var<uniform> viewTanHalfFov: f32;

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

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
fn rigLayerUV(film: vec2f, lens: f32, depth: f32) -> vec2f {
    var right: vec3f = vec3f(1.0, 0.0, 0.0);
    var up: vec3f = vec3f(0.0, 1.0, 0.0);
    var ahead: vec3f = vec3f(0.0, 0.0, -1.0);
    var eye: vec3f = rigOrigin(vec3f(0.0), right, up, ahead, 5.0);
    var ray: vec3f = rigDirection(vec3f(film * rigFov(), -lens), right, up, ahead);
    var slope: f32 = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}
fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Smooth lattice field. Integer corner products stay inside exact f32 range.
fn grit(p: vec2f) -> f32 {
    var base: vec2f = floor(p);
    var f: vec2f = fract(p);
    f = f * f * (vec2f(3.0) - 2.0 * f);
    var u: vec4f = vec4f(base.x) + vec4f(0.0, 1.0, 0.0, 1.0);
    var v: vec4f = vec4f(base.y) + vec4f(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    var z: vec4f = (u + vec4f(57.0)) * (v + vec4f(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

fn relief(p: vec2f) -> f32 {
    var q: vec2f = vec2f(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

fn bedAt(q: vec2f) -> f32 {
    var v: f32 = 0.61 * grit(q * 1.64) + 0.26 * grit(q * 3.77) + 0.13 * grit(q * 8.11);
    var fold: f32 = 1.0 - abs(2.0 * v - 1.0);
    var trough: f32 = smoothstep(0.13, 2.4, abs(q.x - 0.31 * sin(q.y)));
    return (0.119 + 1.21 * fold * fold * fold) * (0.477 + 0.523 * trough);
}

fn terrain(sky: vec3f, p: vec2f, t: f32, lamp: vec3f, flash: f32) -> vec3f {
    var ro: vec3f = vec3f(0.33 + 0.14 * cos(2.0 * t), 1.41 + 0.068 * sin(3.0 * t), 0.46 * sin(t));
    var ray: vec3f = normalize(vec3f(p.x, p.y - 0.138, 1.38));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.3);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    if (ray.y > 0.154) { return sky; }
    var d: f32 = 0.16;
    var prev: f32 = 0.0;
    var gap: f32 = 1.0;
    for (var i: i32 = 0; i < 46; i++) {
        var samplePos: vec3f = ro + d * ray;
        gap = samplePos.y - bedAt(samplePos.xz);
        if (gap <= 0.0 || d > 17.0) { break; }
        prev = d;
        d += clamp(0.41 * gap, 0.043 + 0.009 * d, 0.29 + 0.049 * d);
    }
    if (gap > 0.0 || d > 17.0) { return sky; }
    for (var i: i32 = 0; i < 5; i++) {
        var midD: f32 = 0.5 * (d + prev);
        var q: vec3f = ro + midD * ray;
        if (q.y > bedAt(q.xz)) { prev = midD; } else { d = midD; }
    }
    var hit: vec3f = ro + d * ray;
    var stepN: f32 = 0.009 + d * 0.0013;
    var e: vec2f = vec2f(stepN, 0.0);
    var dx: f32 = bedAt(hit.xz + e) - bedAt(hit.xz - e);
    var dz: f32 = bedAt(hit.xz + e.yx) - bedAt(hit.xz - e.yx);
    var n: vec3f = normalize(vec3f(-dx, 2.0 * stepN, -dz));
    var sun: vec3f = normalize(lamp);
    var shade: f32 = smoothstep(-0.17, 0.18, hit.y + 0.71 * sun.y - bedAt(hit.xz + 0.71 * sun.xz));
    var key: f32 = max(dot(sun, n), 0.0) * shade;
    var hot: f32 = ridge(dot(reflect(ray,n), sun));
    var rim: f32 = 1.0 - clamp(dot(n,-ray), 0.0, 1.0);
    var grain: f32 = grit(hit.xz * 19.7 + hit.yy * 3.9);
    var fissure: f32 = bell(17.0 * cell(8.1 * hit.y + 0.18 * grain + 0.31 * sin(3.1 * hit.x)));
    var aurora: f32 = ridge(cos(2.1 * hit.x + 1.11 * hit.z + 3.0 * t));
    var rock: vec3f = pigment(0.114) * (0.023 + 0.181 * rim + 0.44 * key * grain);
    rock += pigment(0.577) * (0.024 + flash + aurora) * (0.34 + 0.16f) * fissure;
    rock += vec3f(0.23, 0.46, 0.89) * hot * hot * shade;
    var fog: f32 = 1.0 - exp(-0.093 * d);
    var mist: vec3f = 0.31 * sky + pigment(0.12) * (0.147 + 0.193 * flash);
    return mix(mix(rock, mist, fog), sky, smoothstep(8.1, 16.5, d));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var moon: vec2f = p - vec2f(0.121 * sin(t), 0.213 + 0.113 * cos(2.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.51 + 0.066 * 0.18f;
    var a: f32 = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var skyWindow: vec2f = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 1.38, 52.0); }
    var stars: vec2f = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * 0.16f));

    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(2.1 * windPos.x + 0.71 * windPos.y, 5.2 * windPos.y + 0.97 * sin(3.9 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(0.71 * sin(t + 0.36 * stratus.y), 0.97 * cos(2.0 * t - 0.27 * stratus.x)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.34);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.126), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.544), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // A hot prominence sweeps around the cool rim as the shadow crosses it.
    var ring: f32 = r - radius;
    var flare: f32 = ridge(cos(a - 3.0 * t - 1.8 * 0.24f));
    var storm: f32 = 11.0 * a + 28.0 * ring - 7.0 * t + 1.68 * sin(4.0 * a + 2.0 * t + 0.69 * cos(t - 8.0 * ring));
    var corona: f32 = ridge(sin(53.0 * a + 2.0 * sin(storm) + 4.0 * t));
    var plume: f32 = ring - (0.021 + 0.093 * pulse(storm)) * (0.45 + flare + 0.21 * 0.24f);
    col += pigment(0.044) * (0.43 + 1.17 * corona + 0.44 * sin(storm)) * exp(-abs(ring) * (6.4 - 2.0 * 0.24f));
    col += pigment(0.522) * (0.21 + 2.31 * flare) * bell(34.0 * plume);
    col += vec3f(4.6 * flare * bell(37.0 * ring));
    var bodyXY: vec2f = moon / radius;
    var bodyZ: f32 = sqrt(max(0.0, 1.0 - dot(bodyXY, bodyXY)));
    var n: vec3f = vec3f(bodyXY, bodyZ);
    var meridian: vec2f = rot(n.xz, 0.42 * sin(t - 3.6 * n.y) + 0.149 * cos(2.0 * t + 7.61 * n.y));
    var swirls: f32 = relief(vec2f(2.1 * meridian.x + meridian.y, 7.2 * n.y + 0.8 * meridian.y));
    var limb: f32 = pow(max(0.0, 1.0 - bodyZ), 2.2);
    var sheen: f32 = max(0.0, dot(n, normalize(vec3f(cos(3.0 * t), sin(3.0 * t), -0.56))));
    var planet: vec3f = coldSky * (0.009 + 0.047 * swirls + limb * 0.4);
    planet += sunlit * (0.31 + 0.91 * swirls) * sheen;
    planet += coldSky * bell(38.0 * (swirls - 0.54)) * (0.061 + sheen);
    col = mix(planet, col, smoothstep(-0.003, 0.003, ring));
    col += neon(ring, 0.007, 0.068) * (0.15 + flare);
    var turn: vec2f = rot(moon, 0.61 + 0.26 * sin(t));
    var slope: f32 = 1.17 + 0.154 * sin(2.0 * t);
    var orbit: vec2f = vec2f(turn.x, turn.y / cos(slope));
    var z: f32 = orbit.y * sin(slope);
    var radial: f32 = length(orbit);
    var longitude: f32 = angleOf(orbit) - 2.0 * t;
    var strata: f32 = cell(27.7 * radial + 0.139 * sin(9.0 * longitude));
    var gaps: f32 = smoothstep(0.006, 0.019, abs(radial - 0.794));
    var lane: f32 = bell(5.9 * strata) * (0.3 + 1.3 * gaps);
    var gritA: f32 = grit(rot(orbit, -2.0 * t) * vec2f(67.0, 42.0));
    var rocks: f32 = max(0.0, sin(31.0 * longitude + 1.73 * strata));
    var edge: f32 = smoothstep(0.63, 0.68, radial) * (1.0 - smoothstep(0.887, 0.95, radial));
    var density: f32 = 1.0 - exp(-edge * (lane + 0.34 * rocks) * (0.27 + 3.11 * gritA));
    var front: f32 = max(smoothstep(-0.009, 0.009, ring), smoothstep(-0.032, 0.032, z - bodyZ * radius));
    var debris: vec3f = mix(coldSky, sunlit, gritA) * (0.14 + 0.97 * lane + 0.51 * rocks);
    col = mix(col, debris, front * density);
    col = terrain(col, p, t, vec3f(moon.x, 0.357, 0.72), flare);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
