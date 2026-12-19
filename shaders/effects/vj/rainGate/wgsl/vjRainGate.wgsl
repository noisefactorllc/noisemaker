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


const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn crest(x: f32) -> f32 {
    var u: f32 = clamp(x, 0.0, 1.0);
    var q: f32 = u * u * u;
    return q * q;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Continuous caustics in world space keep the reflected pattern attached.
fn cascade(point: vec3f, t: f32) -> f32 {
    var q: vec3f = point;
    var f: f32 = 0.0;
    var a: f32 = 0.58;
    for (var i: i32 = 0; i < 4; i++) {
        q = q.yzx * 1.73 + sin(q.zxy + t) * 0.91 + vec3f(0.81, 1.39, 2.62);
        f += a * dot(sin(q), cos(q.yzx)) * 0.47;
        a *= 0.56;
    }
    return f;
}

fn drift(d: vec3f, t: f32, tint: f32) -> vec3f {
    var v: vec3f = 2.7 * d + vec3f(0.19 * sin(2.0 * t + 1.56 * d.y), 0.28, 0.57 * sin(t - 1.83 * d.x));
    var a: f32 = cascade(v, t);
    var b: f32 = cascade(v * 1.86 + a, -t);
    var dust: f32 = bell(5.71 * (d.y + 0.53 * a - 0.27 * b));
    var light: vec3f = pigment(tint + 0.18 * b) * (0.17 + 0.14 * a + 0.48 * dust);
    light += pigment(tint + 0.41 + 0.13 * a) * (0.21 + 0.55 * dust) * (0.34 + b * b);
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var grid: vec2f = d.xy * (31.0 + 46.0 * k) + vec2f(sin(k + t), cos(t - k)) * (1.21 + k * 0.81);
        var id: vec2f = floor(grid);
        var seed: f32 = fract(dot(id, vec2f(0.43521, 0.7813)) + 0.076 * k);
        var off: vec2f = 0.5 + 0.33 * sin(vec2f(131.0, 248.0) * seed);
        var q: vec2f = fract(grid) - off;
        var sparkle: f32 = crest(cos(41.0 * seed - t));
        light += (vec3f(0.35) + pigment(tint + seed)) * (0.34 + 0.16f) * sparkle * bell(28.0 * length(q));
    }
    return light;
}

fn vault(pos: vec3f, t: f32) -> vec2f {
    // Every rim and stud lies outside the inscribed cylinder.
    var clearance: f32 = 1.257 - length(pos.xy);
    if (clearance > 0.41) { return vec2f(clearance, clearance + 0.19); }
    var k: f32 = floor(pos.z / 2.24 + 0.5);
    var z: f32 = pos.z - k * 2.24;
    var q: vec2f = rot(pos.xy, 0.097 * cos(t + 0.41 * k));
    var a: f32 = atan2(q.y, q.x + 0.00001);
    var radius: f32 = length(q);
    var profile: f32 = 1.837 + 0.146 * cos(16.0 * a + t + 1.23 * sin(2.0 * t - 1.03 * k)) + 0.093 * sin(k - t);
    var contour: f32 = radius - profile;
    var race: f32 = abs(contour) - 0.132 - 0.064 * 0.18f;
    var hoop: f32 = min(max(race, abs(z) - 0.156), length(vec2f(race, abs(z) - 0.151)) - 0.036);
    var lip: f32 = length(vec2f(contour + 0.294, z + 0.133)) - 0.042;
    var joint: f32 = TAU * cell(a * 16.0 / TAU) / 16.0;
    var stud: f32 = length(vec3f(radius * sin(joint), contour + 0.198, z)) - 0.133;
    var post: f32 = length(vec2f(joint * radius, contour - 0.27)) - 0.061;
    post = max(post, abs(z) - 2.24 * 0.427);
    var surface: f32 = min(min(hoop, lip), min(stud, post));
    var safe: f32 = 2.24 * 0.573 - abs(z);
    var nearby: vec2f = vec2f(min(surface, safe), min(lip, stud));
    return mix(nearby, vec2f(clearance, clearance + 0.19), smoothstep(0.11, 0.41, clearance));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ro: vec3f = vec3f(0.089 + 0.081 * sin(2.0 * t), 0.23, -1.32 + 0.461 * sin(t));
    var rd: vec3f = normalize(vec3f(rot(p, 0.0), 1.31));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var directEye: vec3f = ro;
    var directRay: vec3f = rd;
    var pool: f32 = 0.0;
    var splash: f32 = 0.0;
    var water: f32 = 99.0;
    if (ro.y > -0.76 && rd.y < -0.00001) { water = (ro.y + 0.76) / -rd.y; }
    var z: f32 = 0.026;
    var mist: f32 = 0.0;
    var light: f32 = 0.0;
    var s: vec2f = vec2f(1.0);
    var width: f32 = 0.001;
    for (var i: i32 = 0; i < 60; i++) {
        var pos: vec3f = ro + rd * z;
        s = vault(pos, t);
        width = max(0.00092, 0.57 * z / (resolution.y * zoom));
        if (s.x < width || z > 23.0) { break; }
        mist += bell(13.0 * s.x) * s.x;
        light += bell(23.0 * s.y) * s.x;
        var advance: f32 = max(0.0007, s.x * 0.55);
        // Walk the direct ray before reflecting. An arch in front of
        // the water must win even on rays aimed below the horizon.
        if (pool == 0.0 && z + advance >= water) {
            var impact: vec3f = ro + water * rd;
            var q: vec2f = impact.xz;
            // Let discrete impacts send widening rings through the reflection.
            var tile: vec2f = q * 2.76;
            var xy: vec2f = floor(tile + vec2f(0.5));
            var offset: f32 = fract(dot(xy, vec2f(0.391, 0.651)));
            var delta: vec2f = tile - xy - 0.11 * sin(vec2f(37.0, 13.0) * offset);
            var r: f32 = length(delta);
            var age: f32 = fract(3.0 * t / TAU + offset);
            var strength: f32 = sin(3.14159265 * age);
            strength *= strength * (1.0 - smoothstep(0.22, 0.389, r));
            var frequency: f32 = 66.0 * (r - 0.34 * age);
            var widthOnWater: f32 = water * 2.76 / (max(-rd.y, 0.024) * resolution.y * zoom);
            var resolved: f32 = 1.0 - smoothstep(0.021, 0.103, widthOnWater);
            splash = resolved * strength * bell(0.41 * frequency);
            var slope: vec2f = delta / max(0.01, r) * cos(frequency) * strength * resolved;
            // Long swells refract both the gate and the falling sheets beyond it.
            var swell: f32 = 2.0 * t + 2.41 * q.y + 0.81 * sin(3.1 * q.x - t);
            slope += 0.34 * sin(3.9 * q + vec2f(2.0 * t, -t));
            slope += vec2f(0.21 * cos(swell - 1.31 * q.x), 0.53 * sin(swell));
            var tilt: vec2f = slope * (0.086 + 0.143 * 0.18f);
            var rise: f32 = max(0.001, -rd.y + tilt.y);
            rd = normalize(vec3f(rd.x + tilt.x, rise, rd.z));
            ro = impact - water * rd;
            pool = 1.0;
            z = water;
        } else {
            z += advance;
        }
    }
    var col: vec3f = drift(rd, t, 0.131) * 0.6 + pigment(0.131 + 0.18) * bell(10.0 * length(rd.xy));
    if (z < 23.0 && s.x < width) {
        var pos: vec3f = ro + rd * z;
        var eps: f32 = max(0.001, width * 0.64);
        var e: vec2f = vec2f(eps, -eps);
        var raw: vec3f = e.xyy * vault(pos + e.xyy, t).x + e.yyx * vault(pos + e.yyx, t).x
            + e.yxy * vault(pos + e.yxy, t).x + e.xxx * vault(pos + e.xxx, t).x;
        var n: vec3f = raw / max(length(raw), 0.0000001);
        var refl: vec3f = reflect(rd, n);
        var a: f32 = atan2(pos.y, pos.x + 0.00001);
        var rim: f32 = 1.0 - abs(dot(rd, n));
        var etch: f32 = crest(cos(74.0 * a + 11.0 * sin(6.0 * a + 3.0 * pos.z) + 53.0 * pos.z));
        var fire: f32 = crest(cos(5.0 * a - 3.0 * t + pos.z * 1.37));
        var tint: f32 = 0.131 + 0.155 * sin(4.0 * a + t + 1.37 * pos.z);
        var stamp: f32 = 1.0 - smoothstep(0.003, 0.021, s.y);
        var coat: vec3f = 0.32 * drift(refl, t, tint);
        coat += pigment(tint) * (0.19 + etch * 0.48 + 0.16 * n.y + 0.29 * rim);
        coat += pigment(tint + 0.39) * (0.69 + fire + 0.16f) * stamp;
        coat += vec3f(crest(rim) * 0.36 + crest(cos(5.0 * refl.x + 3.0 * refl.z - t)) * 0.59);
        col = mix(col, coat, exp(-0.056 * z));
    }
    col += pigment(0.131 + 0.16) * mist * 0.163 + pigment(0.131 + 0.39) * light * (0.653 + glow);
    col *= 1.0 - 0.36 * pool;
    col += (pigment(0.841) + vec3f(0.24)) * splash * (0.51 + 0.16f);
    for (var j: i32 = 0; j < 3; j++) {
        var k: f32 = f32(j) + 1.0;
        // Both ray segments advance along the same depth axis. Intersect a
        // sheet on the reflected segment only after crossing the water.
        var planeZ: f32 = -0.29 + 1.51 * f32(j);
        if (abs(directRay.z) < 0.0001) { continue; }
        var planeDepth: f32 = (planeZ - directEye.z) / directRay.z;
        var rainPos: vec3f = directEye + directRay * planeDepth;
        var transmission: f32 = 1.0;
        if (pool > 0.0 && planeDepth > water) {
            if (abs(rd.z) < 0.0001) { continue; }
            planeDepth = (planeZ - ro.z) / rd.z;
            rainPos = ro + rd * planeDepth;
            transmission = 0.64;
        }
        if (planeDepth < 0.001 || planeDepth >= z) { continue; }
        var visible: f32 = smoothstep(0.001, 0.29, planeDepth) * smoothstep(0.0, 0.12, z - planeDepth);
        var gust: f32 = sin(t - 1.72 * k + 1.53 * rainPos.y);
        var lane: f32 = 10.6 * rainPos.x + 0.48 * gust + 0.71 * rainPos.y;
        var id: f32 = floor(lane + 0.5);
        var fall: f32 = 1.63 * rainPos.y + (9.0 - k) * t / TAU;
        fall += 0.24 * sin(9.34 * id) + 0.61 * sin(id * 3.72 - t) + 0.18 * sin(2.0 * t - 1.14 * k + id);
        var stream: f32 = fract(fall + 0.24) - 0.24;
        var trail: f32 = smoothstep(-0.09, 0.041, stream) * (1.0 - smoothstep(0.14, 0.54, stream));
        var line: f32 = lane - id;
        var footprint: f32 = 16.2 * planeDepth * rigFov() / (resolution.y * zoom * abs(directRay.z));
        var spread: f32 = max(0.058, footprint);
        var streak: f32 = (0.058 / spread) * bell(line / spread) * (1.0 - smoothstep(0.29, 0.5, abs(line)));
        var glint: f32 = 0.59 + 0.41 * cos(4.0 * t - 0.93 * id + 1.7 * k);
        var head: f32 = bell(19.0 * stream) * (1.0 - smoothstep(0.09, 0.23, abs(stream)));
        var rain: vec3f = pigment(0.519 + 0.123 * k) * (0.51 + 0.16f + glint) * trail;
        rain += (vec3f(0.37) + pigment(0.63 + 0.09 * k)) * (0.41 + glint) * head;
        col += rain * (visible * streak * transmission);
    }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
