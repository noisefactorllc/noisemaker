@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var moon: vec2f = p - vec2f(0.5 * sin(t), 0.054 + 0.071 * cos(3.0 * t));
    var r: f32 = length(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var skyWindow: vec2f = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 1.0, 52.0); }
    var stars: vec2f = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    var h: f32 = -p.y - 0.15 + 0.057 * bass;
    var z: f32 = 1.0 / (0.224 + max(0.0, h));
    var x: f32 = moon.x - 0.183 * sin(5.7 * p.y - 3.0 * t) - 0.042 * sin(p.y * 11.0 - 5.0 * t);
    var width: f32 = 0.077 + 0.087 * mid + 0.46 * p.y * p.y;
    var passage: f32 = 8.0 * p.y - 5.0 * t;
    col += pigment(0.117 * p.y) * bell(x / width) * (0.71 + 0.92 * bass);
    col += vec3f(1.92 * bell(4.8 * x / width) * (0.57 + 0.78 * pulse(passage)));
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var ribbon: f32 = x + width * (1.0 + 0.36 * k) * sin(4.0 * p.y - 2.0 * t + 1.57 * k);
        col += neon(ribbon, 0.003 + 0.004 * treble, 0.108 * k) * (0.19 + 0.51 * pulse(passage + k));
    }
    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(3.16 * windPos.x - 0.56 * windPos.y, 8.2 * windPos.y + 0.49 * sin(3.3 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(-0.56 * sin(t), 0.49 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.33);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.384), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.97), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    if (h < 0.01 && h > -0.88) {
        // Follow a viewing ray over the basalt bed, retaining the closest grazing hit.
        var best: f32 = 1.0;
        var travel: f32 = 4.0;
        var prev: f32 = 0.24;
        var lastZ: f32 = 0.29;
        var offset: vec2f = vec2f(0.69 * sin(t), 0.17 * sin(t));
        var terrainHeight: f32 = 0.0;
        var slopeRay: vec3f = vec3f(p.x, (-h) + 0.24, 1.0);
        if (rigChanged()) {
            var groundEye: vec3f = rigOrigin(vec3f(offset.x, 0.0, offset.y), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.0);
            slopeRay = rigDirection(vec3f(slopeRay.xy * rigFov(), slopeRay.z), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
            offset = groundEye.xz;
            terrainHeight = groundEye.y;
        }
        for (var k: i32 = 0; k < 14; k++) {
            var depth: f32 = 0.41 + 0.083 * f32(k) + 0.0151 * f32(k * k);
            var footprint: vec2f = vec2f(p.x * depth, depth) + offset;
            if (rigChanged()) { footprint = offset + slopeRay.xz * depth; }
            var baseRock: f32 = grit(footprint * vec2f(2.21, 1.44));
            var rough: f32 = abs(sin(12.0 * footprint.x + 9.4 * footprint.y + 6.0 * baseRock));
            var reliefY: f32 = (0.69 + smoothstep(0.17,1.42,abs(footprint.x)) * 0.36) * baseRock + 0.129 * rough - 0.531;
            var gap: f32 = ((-h) + 0.24) * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21;
            if (rigChanged()) { gap = terrainHeight + slopeRay.y * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21; }
            if (gap < best) {
                best = gap;
                travel = mix(lastZ, depth, clamp(prev / max(0.0001,prev - gap), 0.0, 1.0));
            }
            if (gap < -0.005) { break; }
            lastZ = depth;
            prev = gap;
        }
        if (best < 0.03) {
            var hit: vec2f = vec2f(p.x * travel,travel) + offset;
            if (rigChanged()) { hit = offset + slopeRay.xz * travel; }
            var mapUV: vec2f = hit * vec2f(2.21, 1.44);
            var base: f32 = grit(mapUV);
            var slopeX: f32 = grit(mapUV + vec2f(0.047,0.0)) - base;
            var slopeZ: f32 = grit(mapUV + vec2f(0.0,0.054)) - base;
            var normal: vec3f = normalize(vec3f(-slopeX,0.02,-0.69 * slopeZ));
            var lit: f32 = max(0.0,dot(normal,vec3f(0.75,0.33,0.57)));
            var strata: f32 = grit(hit * 11.2 + vec2f(travel * 6.0,(-h) * travel * 39.0));
            var fade: f32 = smoothstep(0.47,4.9,travel);
            var rock: vec3f = coldSky * (0.059 + 0.14 * strata + 0.26 * fade);
            rock += sunlit * (0.13 + 0.93 * bell(1.7 * r)) * lit * (strata * 0.65 + 0.19);
            rock += sunlit * 0.35 * bell(91.0 * best) * strata;
            col = mix(col,rock,(1.0 - 0.56 * fade) * (1.0 - smoothstep(-0.006,0.005,best)));
        }
    }
    var wave: f32 = (0.012 + 0.023 * treble) * sin(17.0 * p.x * z + 7.0 * z + 3.0 * t) + 0.043 * sin(5.1 * p.x * z + 10.0 * z + 7.0 * t);
    var ripple: f32 = cell((z + wave) * 3.1 + 6.0 * t / TAU);
    var mask: f32 = bell((x + wave) * (2.1 + 0.66 * z));
    var sea: vec3f = (0.096 + mask * 0.637) * neon(ripple, 0.029 + 0.059 * treble, 0.16 + 0.052 * z);
    sea += pigment(0.043) * mask * 0.63 * bell(h * 2.0);
    var split: f32 = h + 0.118 + 0.174 * mid + 0.061 * sin(4.0 * t + p.x * 2.1);
    col += pigment(-0.07) * 0.97 * bell(split * 28.0) * bell(1.61 * p.x);
    col += vec3f(0.86 * bell(19.0 * h) * bell(x * 2.8));
    sea += pigment(0.035) * 0.91 * bell((x + 1.4 * wave) * 14.0) * bell(h * 1.8);
    var rippled: vec2f = vec2f(p.x * z, z * 2.51) + vec2f(0.24 * cos(t), 0.72 * sin(t));
    var surface: f32 = relief(rippled * vec2f(5.8, 9.1) + vec2f(wave * 4.93));
    var foam: f32 = bell(17.21 * (surface - 0.621)) * bell(3.83 * ripple);
    sea *= 0.37 + 1.13 * surface;
    sea += mix(coldSky, sunlit, mask) * (surface * 0.24 + foam * (0.71 + 1.31 * mask));
    sea += sunlit * (0.53 + 0.67 * mask) * bell(11.38 * h) * (0.261 + 1.08 * wisps);
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.003, 0.1) * 0.48;

    // Curved wave fronts gather into foam toward the viewer.
    var nearWater: f32 = smoothstep(0.03, 0.53, h);
    var wake: vec2f = vec2f(p.x * z, z + 0.21 * wave);
    var spray: f32 = relief(wake * vec2f(5.7, 17.1) + vec2f(0.38 * sin(t), 0.32 * cos(t)));
    var ring: f32 = length(wake - vec2f(0.76 * sin(t), 2.37));
    var swell: f32 = cos(31.3 * ring + 3.73 * surface + spray * 3.41 - 6.0 * t);
    var breaking: f32 = bell(9.17 * (spray + 0.19 * swell - 0.641));
    var foamLight: vec3f = mix(coldSky, sunlit, mask);
    col += nearWater * foamLight * (0.059 + 0.67 * mask + 0.23 * treble) * breaking * (0.36 + 0.61 * surface);
    col += nearWater * sunlit * ridge(swell) * (0.03 + 0.61 * mask) * bell(1.58 * (ring - 0.76));

    var fireflies: vec2f = p * 4.7 + vec2f(0.41 * sin(2.0 * t + p.y), 0.33 * cos(t + p.x));
    var flash: f32 = grit(floor(fireflies));
    var gnat: vec2f = fract(fireflies) - vec2f(0.5) + 0.21 * vec2f(cos(11.4 * flash + t), sin(23.14 * flash + 2.0 * t));
    var radial: f32 = length(gnat);
    var firelight: f32 = bell(radial * 21.2) * (1.0 - smoothstep(0.17, 0.29, radial));
    col += sunlit * (1.17 + 0.81 * treble) * ridge(cos(4.0 * t + 19.4 * flash)) * firelight;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
