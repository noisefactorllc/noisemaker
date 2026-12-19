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
    var wall: f32 = smoothstep(0.41, 2.16, abs(q.x + 0.34 * sin(2.31 * q.y)));
    var reef: f32 = grit(2.6 * q) + 0.57 * grit(6.9 * q);
    return (0.213 + wall + 0.12 * sin(q.x)) * (0.197 + 0.639 * reef);
}

fn terrain(sky: vec3f, p: vec2f, t: f32, lamp: vec3f, flash: f32) -> vec3f {
    var ro: vec3f = vec3f(0.13 * sin(2.0 * t), 1.56 + 0.04 * cos(3.0 * t), 0.467 + 0.206 * cos(t));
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
    var polyps: f32 = smoothstep(0.57, 0.804, grain);
    var sweep: f32 = ridge(cos(1.92 * hit.x + 2.32 * hit.z + 3.0 * t));
    var rock: vec3f = pigment(0.84) * (0.032 + 0.176 * key + 0.126 * rim) * (0.47 + grain);
    rock += pigment(0.47) * (0.219 + 0.75 * flash) * polyps * sweep * (0.27 + fissure);
    var fog: f32 = 1.0 - exp(-0.093 * d);
    var mist: vec3f = 0.31 * sky + pigment(0.12) * (0.147 + 0.193 * flash);
    return mix(mix(rock, mist, fog), sky, smoothstep(8.1, 16.5, d));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Refracted light and suspended motes pass behind the silhouette.
    var waterUV: vec2f = p;
    if (rigChanged()) { waterUV = rigLayerUV(p, 1.38, 13.0); }
    var siltUV: vec2f = p;
    if (rigChanged()) { siltUV = rigLayerUV(p, 1.38, 6.7); }
    var veil: f32 = waterUV.x + 0.26 * waterUV.y + 0.21 * sin(3.7 * waterUV.y + 2.0 * t);
    var ray: f32 = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    var shaft: f32 = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    var dust: vec2f = siltUV * 5.0 + vec2f(0.34 * sin(2.0 * t + siltUV.y), -8.0 * t / TAU);
    var tile: vec2f = floor(dust);
    var grain: vec2f = fract(vec2f(tile.x, fract(tile.y * 0.125) * 8.0) * vec2f(0.1977, 0.1643));
    grain += vec2f(dot(grain, grain.yx + vec2f(15.19)));
    var scatter: f32 = 18.0 * fract((grain.x + grain.y) * grain.y);
    var mote: vec2f = fract(dust) - vec2f(0.5) - 0.26 * sin(vec2f(scatter, 2.3 * scatter));
    var sparks: f32 = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.847) * (0.125 + 0.14 * shaft) * bell(1.6 * (waterUV.y - 0.76));
    col += pigment(0.054) * (0.16 * bell(1.57 * length(waterUV)) + (0.34 + 0.37 * 0.16f) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    var driftUV: vec2f = waterUV + vec2f(0.21 * sin(t), -0.073 * cos(2.0 * t));
    var depthUV: f32 = max(0.15, 1.47 - waterUV.y);
    var beamUV: f32 = (waterUV.x - 0.79 + 0.28 * cos(t)) / depthUV;
    var mist: f32 = relief(3.7 * driftUV + 0.47 * vec2f(cos(t - 2.03 * driftUV.y), sin(2.0 * t + 1.51 * driftUV.x)));
    var shaftField: f32 = relief(vec2f(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    var lensLight: f32 = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    var surface: vec2f = vec2f(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    var caustics: f32 = relief(surface + vec2f(mist, shaftField));
    var laceLight: f32 = bell(16.4 * (caustics - 0.528));
    var sunlight: vec3f = mix(pigment(0.771), vec3f(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, waterUV.y);
    col += pigment(0.847) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * waterUV.y);

    col = terrain(col, p, t, vec3f(0.871 * sin(t), 1.0, 0.47), lensLight);
    var stroke: f32 = 3.0 * t + 0.66 * sin(3.0 * t);
    var surge: f32 = pulse(stroke);
    var tilt: f32 = 0.471 * cos(t) + 0.17 * sin(3.0 * t);
    var centre: vec2f = vec2f(0.179 * sin(t) - 0.106 * cos(3.0 * t), 0.091 + 0.113 * sin(stroke));
    var lens: vec2f = rot(p - centre, -0.29 * cos(t));
    var span: f32 = 0.537 + 0.171 * surge + 0.113 * 0.18f;
    var crest: f32 = 0.574 - 0.236 * surge;
    var radii: vec3f = vec3f(span, crest, span);
    var rayBell: vec3f = vec3f(0.0, sin(tilt), cos(tilt));
    var point: vec3f = vec3f(lens.x, lens.y * cos(tilt), -lens.y * sin(tilt));
    var scaled: vec3f = point / radii;
    var dir: vec3f = rayBell / radii;
    var proj: f32 = dot(dir, scaled);
    var disc: f32 = proj * proj + dot(dir, dir) * (1.0 - dot(scaled,scaled));
    var nearRoot: f32 = (-proj + sqrt(max(0.0, disc))) / dot(dir,dir);
    var farRoot: f32 = (-proj - sqrt(max(0.0, disc))) / dot(dir,dir);
    var closest: f32 = -2.0;
    var tentacles: vec3f = vec3f(0.0);
    for (var i: i32 = 0; i < 19; i++) {
        var a: f32 = TAU * f32(i) / 19.0 + 0.21 * sin(2.0 * t);
        var height: f32 = (span * sin(a) * sin(tilt) - lens.y) / cos(tilt);
        var lengthArm: f32 = 0.831 + 0.241 * sin(3.0 * a - 2.0 * t);
        var reach: f32 = height / lengthArm;
        var wave: f32 = 8.0 * height - 5.0 * t + a + 1.81 * sin(stroke - 4.07 * height + 2.0 * a);
        var roll: f32 = a + (0.71 + 0.41 * 0.24f) * height * sin(wave);
        var drift: f32 = height * (0.224 * cos(4.1 * height - 2.0 * t + 0.69 * sin(wave)) + 0.189 * 0.24f);
        var x: f32 = drift + span * (1.0 - 0.611 * reach) * cos(roll);
        var z: f32 = span * sin(roll) - height * sin(tilt);
        var radial: f32 = lens.x - x;
        var width: f32 = (0.011 + 0.007 * sin(4.0 * a)) * (1.0 - 0.73 * reach);
        var roundZ: f32 = sqrt(max(0.0, 1.0 - radial * radial / max(0.000004, width * width)));
        var gate: f32 = smoothstep(-0.082, 0.0, height) * (1.0 - smoothstep(0.69, 1.0, reach));
        var pulseArm: f32 = ridge(cos(wave * 2.0 + a));
        var fiber: vec3f = pigment(0.231 + 0.18 * sin(a)) * (0.281 + 1.041 * roundZ + 0.379 * z);
        fiber += vec3f(0.74 + 0.16f) * pulseArm * roundZ;
        if (z > closest && roundZ * gate > 0.12) {
            closest = z;
            tentacles *= 0.41;
        }
        tentacles += fiber * gate * (0.41 * bell(39.0 * radial) + roundZ * 0.74);
    }
    col += tentacles;
    for (var shell: i32 = 0; shell < 2; shell++) {
        var depth: f32 = mix(farRoot,nearRoot,f32(shell));
        var hit: vec3f = point + rayBell * depth;
        var normal: vec3f = normalize(hit / (radii * radii) + vec3f(0.0,0.0,0.00001));
        var a: f32 = atan2(hit.x,hit.z + 0.000001);
        var v: f32 = hit.y / crest;
        var rim: f32 = 0.051 * cos(13.0 * a + 0.631 * sin(stroke));
        var mask: f32 = smoothstep(-0.031, 0.024, v - rim) * smoothstep(-0.041, 0.11, disc);
        var ribs: f32 = bell(5.11 * sin(8.0 * a + 0.29 * sin(7.7 * v + stroke)));
        var hoop: f32 = bell(11.8 * (v - rim));
        var fresnel: f32 = 1.0 - abs(dot(normal,rayBell));
        var shimmer: f32 = ridge(dot(reflect(-rayBell,normal),normalize(vec3f(0.37,0.89,0.27))));
        var vein: f32 = bell(9.0 * sin(11.2 * v - 3.0 * t + 0.74 * sin(8.0 * a)));
        var gel: vec3f = pigment(0.182 + 0.184 * v) * (0.119 + 0.83 * fresnel + 0.873 * ribs);
        gel += pigment(0.029) * (0.18 + 0.471 * vein + 0.61 * ribs) * (0.29 + surge);
        gel += vec3f(0.839, 0.728, 1.29) * (hoop + 1.78 * shimmer + fresnel * fresnel * 0.53);
        col = col * (1.0 - 0.29 * mask) + gel * mask * (0.391 + 0.47 * f32(shell));
    }
    // Carry linear light and coverage separately until the final resolve.
    col *= 0.86 + 0.26 * glow;
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
