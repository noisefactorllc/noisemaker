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
fn jewel(under: vec4f, origin: vec3f, ray: vec3f, centre: vec3f, axis: vec3f, across: vec3f, radii: vec3f, tint: f32, t: f32, marking: f32) -> vec4f {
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
    var braid: f32 = sin(13.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(23.0 * uv.y - t);
    var groove: f32 = bell(9.2 * braid);
    var lint: f32 = crest(cos(88.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    var diffuse: f32 = 0.53 + 0.43 * dot(n, normalize(vec3f(-0.48, 0.83, -0.41)));
    var lamp: f32 = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    var sparks: f32 = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    var metal: vec3f = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + treble) * groove + 0.87 * lamp);
    metal += vec3f(0.91, 0.88, 1.0) * (0.756 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    if (marking > 0.0) {
        var eye: vec2f = vec2f(1.63 * (uv.x - 0.38), uv.y);
        var ring: f32 = length(eye) + 0.025 * sin(12.0 * uv.x + t);
        var radials: f32 = crest(cos(17.0 * atan2(eye.y, eye.x + 0.00001) + 23.0 * ring + t));
        var spokes: f32 = bell(12.0 * cell(11.0 * (uv.x + 0.34 * abs(uv.y)) + braid * 0.12));
        var corona: vec3f = pigment(tint + 0.31 + 0.17 * ring) * (0.41 + radials + 0.49 * groove);
        corona += pigment(tint - 0.16) * (bell(28.0 * (ring - 0.36)) + bell(48.0 * (ring - 0.55))) * 1.51;
        metal += pigment(tint + 0.08) * spokes * (0.31 + 0.49 * treble);
        metal = mix(metal, corona * smoothstep(0.09, 0.21, ring) + vec3f(0.92 * lamp), (1.0 - smoothstep(0.45, 0.64, ring)) * marking);
    }
    return vec4f(metal, depth);
}

fn bead(under: vec4f, o: vec3f, d: vec3f, centre: vec3f, radii: vec3f, tint: f32, t: f32) -> vec4f {
    return jewel(under, o, d, centre, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), radii, tint, t, 0.0);
}



@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var eye: vec3f = vec3f(0.0, 0.0, -3.31);
    var ray: vec3f = normalize(vec3f(p, 2.31));
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.31);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var col: vec3f = drift(ray, t, 0.728) * 0.58;
    for (var j: i32 = 0; j < 14; j++) {
        var z: f32 = f32(j) * 0.389 + 4.962;
        var pos: vec3f = eye + z * ray;
        pos.x += 0.49 * sin(t + z * 0.346);
        var a: f32 = atan2(pos.y, pos.x + 0.00001);
        var radial: f32 = length(pos.xy);
        var f: f32 = radial - 3.67 - 0.937 * cos(5.0 * a + t + z) - 0.476 * cos(8.0 * a + z);
        var wisp: f32 = crest(cos(39.0 * a + 11.0 * f - t));
        col += pigment(0.728 + 0.213 + 0.131 * sin(z)) * (0.097 + wisp * 0.438) * bell(4.2 * f);
    }
    var swing: f32 = 0.61 * sin(t + 1.3);
    var beat: f32 = sin(3.0 * t + 0.54 * mid);
    var hub: vec3f = vec3f(0.37 * sin(t), 0.18 * sin(2.0 * t + 0.4), 0.24 * cos(t));
    var o: vec3f = turn(eye - hub, swing, 0.33 * sin(2.0 * t));
    var d: vec3f = turn(ray, swing, 0.33 * sin(2.0 * t));
    var roll: f32 = 0.25 * sin(t - 0.19);
    o = vec3f(rot(o.xy, roll), o.z);
    d = vec3f(rot(d.xy, roll), d.z);
    var hit: vec4f = vec4f(col, 99.0);
    for (var j: i32 = 0; j < 2; j++) {
        var s: f32 = 2.0 * f32(j) - 1.0;
        // The hinge turns through depth. Resolve the far wing against the thorax.
        for (var i: i32 = 0; i < 3; i++) {
            var k: f32 = f32(i);
            var hinge: f32 = 0.21 + 0.83 * beat + 0.17 * k * cos(3.0 * t);
            var fan: f32 = 0.324 - 0.36 * k + 0.08 * beat;
            var span: vec3f = vec3f(s * cos(hinge), 0.0, sin(hinge));
            var up: vec3f = vec3f(0.0, 1.0, 0.0);
            var axis: vec3f = span * cos(fan) + up * sin(fan);
            var rib: vec3f = up * cos(fan) - span * sin(fan);
            var root: vec3f = vec3f(0.075 * s, 0.23 - k * 0.245, 0.05);
            var rad: vec3f = vec3f(0.759 - 0.137 * k + 0.116 * bass, 0.42 - 0.046 * k, 0.079 + 0.022 * sin(t + k));
            hit = jewel(hit, o, d, root + rad.x * axis * 0.93, axis, rib, rad, 0.093 + 0.082 * k, t, 1.0 - 0.25 * k);
        }
        for (var i: i32 = 0; i < 5; i++) {
            var k: f32 = 0.2 * f32(i) + 0.1;
            var antenna: vec3f = normalize(vec3f(s * k, 0.813, -0.38));
            var normal: vec3f = normalize(cross(antenna, vec3f(0.0, 0.0, 1.0)));
            var end: vec3f = vec3f(s * (0.09 + 0.32 * k * k), 0.53 + 0.49 * k, -0.18 - 0.22 * k);
            hit = jewel(hit, o, d, end, antenna, normal, vec3f(0.091, 0.017, 0.019), 0.123, t, 0.0);
        }
        hit = bead(hit, o, d, vec3f(0.414 * s, 1.014, -0.397), vec3f(0.036), 0.123, t);
    }
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        var r: f32 = 0.092 + 0.079 * sin(0.37 * k + 0.51);
        var centre: vec3f = vec3f(0.047 * sin(1.34 * k - 3.0 * t), 0.526 - 0.161 * k, -0.126 - 0.128 * cos(0.7 * k - t));
        hit = bead(hit, o, d, centre, vec3f(r, 0.146, r), 0.18 - 0.021 * k, t);
    }
    col = hit.rgb + pigment(0.728 + 0.5) * (0.157 + 0.24 * bass) * bell(1.63 * length(p));
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
