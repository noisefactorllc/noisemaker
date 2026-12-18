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
    var v: vec3f = 2.7 * d + vec3f(0.45 * sin(t), 0.28 * cos(t), 0.48 * sin(2.0 * t));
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
        light += (vec3f(0.35) + pigment(tint + seed)) * (0.34 + treble) * sparkle * bell(28.0 * length(q));
    }
    return light;
}

fn turn(q: vec3f, yaw: f32, pitch: f32) -> vec3f {
    var v: vec2f = rot(q.xz, yaw);
    return vec3f(v.x, rot(vec2f(q.y, v.y), pitch));
}

// A local orthonormal frame gives the same ray parameter for every shell.
// Intersect the scaled sphere and transform its normal by the inverse radii.
fn jewel(under: vec4f, origin: vec3f, ray: vec3f, centre: vec3f, axis: vec3f, across: vec3f, radii: vec3f, tint: f32, t: f32) -> vec4f {
    var w: vec3f = cross(axis, across);
    var p: vec3f = origin - centre;
    var ro: vec3f = vec3f(dot(p, axis), dot(p, across), dot(p, w)) / radii;
    var rd: vec3f = vec3f(dot(ray, axis), dot(ray, across), dot(ray, w)) / radii;
    var inv: f32 = 1.0 / dot(rd, rd);
    var along: f32 = -dot(rd, ro) * inv;
    if (along <= 0.0) { return under; }
    var foot: vec3f = ro + along * rd;
    var disc: f32 = 1.0 - dot(foot, foot);
    if (disc <= 0.0) { return under; }
    var chord: f32 = sqrt(disc * inv);
    var depth: f32 = along - chord;
    if (depth > under.w || depth < 0.0) { return under; }
    var uv: vec3f = foot - chord * rd;
    var local: vec3f = uv / radii;
    var n: vec3f = normalize(local.x * axis + local.y * across + local.z * w);
    var facing: f32 = max(0.0, -dot(n, ray));
    var r: vec3f = reflect(ray, n);
    var view: f32 = 1.0 - facing;
    var bend: f32 = dot(uv, vec3f(2.73, 6.12, 1.82));
    var braid: f32 = sin(27.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(39.0 * uv.y - t);
    var groove: f32 = bell(9.2 * braid);
    var lint: f32 = crest(cos(43.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    var diffuse: f32 = 0.53 + 0.43 * dot(n, normalize(vec3f(-0.48, 0.83, -0.41)));
    var lamp: f32 = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    var sparks: f32 = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    var metal: vec3f = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + treble) * groove + 0.87 * lamp);
    metal += vec3f(0.91, 0.88, 1.0) * (0.388 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return vec4f(metal, depth);
}

fn bead(under: vec4f, o: vec3f, d: vec3f, centre: vec3f, radii: vec3f, tint: f32, t: f32) -> vec4f {
    return jewel(under, o, d, centre, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), radii, tint, t);
}



@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ray: vec3f = normalize(vec3f(p, 2.13));
    var ro: vec3f = vec3f(0.373 * cos(t), 0.14 * sin(t), -3.2);
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.2);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var col: vec3f = drift(ray, t, 0.622) * 0.67;
    var hit: vec4f = vec4f(col, 100.0);
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i) - 2.0;
        var wave: f32 = t - 1.14 * k;
        var centre: vec3f = vec3f(k * 1.723, 0.348 * sin(wave), 0.713 * cos(wave));
        var o: vec3f = turn(ro - centre, 0.651 * sin(t + k), 0.517 * cos(wave));
        var d: vec3f = turn(ray, 0.651 * sin(t + k), 0.517 * cos(wave));
        hit = bead(hit, o, d, vec3f(0.0), vec3f(0.326 + 0.137 * bass), 0.579 + 0.213 * k, t);
        for (var j: i32 = 0; j < 3; j++) {
            var f: f32 = f32(j);
            var a: f32 = wave + f * 2.09;
            var eye: vec3f = turn(o, 0.617 * f + 0.28 * cos(a + mid), 0.823 * sin(a));
            var dir: vec3f = turn(d, 0.617 * f + 0.28 * cos(a + mid), 0.823 * sin(a));
            var radius: f32 = 0.57 + 0.243 * f;
            var spin: vec2f = rot(vec2f(radius, 0.0), a * (f + 1.0));
            hit = bead(hit, eye, dir, vec3f(spin, 0.0), vec3f(0.129 + 0.043 * treble), 0.158 + f * 0.166, t);
            // Intersect each inclined brass track from both sides.
            if (abs(dir.z) < 0.003) { continue; }
            var z: f32 = -eye.z / dir.z;
            if (z < 0.0 || z >= hit.a) { continue; }
            var uv: vec2f = eye.xy + z * dir.xy;
            var groove: f32 = length(uv) - radius;
            var theta: f32 = atan2(uv.y, uv.x + 0.00001);
            var stud: f32 = crest(cos(23.0 * theta - t));
            var h: f32 = 0.021 + 0.021 * stud;
            if (abs(groove) < h) {
                var glint: f32 = crest(cos(2.36 * groove / h + 2.0 * theta + t));
                var band: vec3f = pigment(0.143 + f * 0.061) * (0.47 + 0.616 * stud + 0.72 * glint);
                hit = vec4f(band + vec3f(0.81 * glint), z);
            }
        }
    }
    col = hit.rgb;
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
