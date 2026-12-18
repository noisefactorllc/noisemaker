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

// A local orthonormal frame gives the same ray parameter for every shell.
// Intersect the scaled sphere and transform its normal by the inverse radii.
fn jewel(under: vec4f, origin: vec3f, ray: vec3f, centre: vec3f, axis: vec3f, across: vec3f, radii: vec3f, tint: f32, t: f32) -> vec4f {
    var w: vec3f = cross(axis, across);
    var p: vec3f = origin - centre;
    // The longest semi-axis bounds the whole surface. Reject rays
    // outside that sphere before entering the ellipsoid frame.
    var miss: vec3f = cross(p, ray);
    var bound: f32 = max(radii.x, max(radii.y, radii.z));
    if (dot(miss, miss) > bound * bound) { return under; }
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
    var braid: f32 = sin(2.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(3.0 * uv.y - t);
    var groove: f32 = bell(9.2 * braid);
    var lint: f32 = crest(cos(13.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    var diffuse: f32 = 0.53 + 0.43 * dot(n, normalize(vec3f(-0.48, 0.83, -0.41)));
    var lamp: f32 = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    var sparks: f32 = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    var metal: vec3f = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + treble) * groove + 0.87 * lamp);
    metal += vec3f(0.91, 0.88, 1.0) * (0.558 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return vec4f(metal, depth);
}

fn wave(q: vec2f, t: f32) -> f32 {
    var a: f32 = sin(2.6 * q.x + 4.8 * q.y - 3.0 * t + sin(2.36 * q.x + t));
    var b: f32 = cos(1.4 * q.y - 1.3 * q.x + t + 0.4 * sin(4.1 * q.y + t));
    return (0.13 + 0.11 * bass) * b + 0.062 * a + 0.019 * sin(16.0 * q.y + 4.3 * q.x - 6.0 * t + a);
}

fn glint(d: vec3f, t: f32) -> vec3f {
    var r: f32 = abs(d.y + 0.094 * sin(7.0 * d.x - 3.0 * d.z + t));
    var f: f32 = cascade(vec3f(4.0, 1.31, 3.7) * d, t);
    var bars: f32 = crest(sin(37.0 * d.x + 15.0 * d.z + 2.97 * f + t));
    var tide: f32 = cos(7.0 * d.x - 8.0 * d.z + t);
    return (pigment(0.155 + 0.127 * f) * (0.21 + 1.48 * bars) + pigment(0.031) * (0.49 + 0.42 * tide)) * bell((3.1 + 1.38 * tide) * r);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ro: vec3f = vec3f(0.61 * sin(t), 1.17 + 0.16 * cos(2.0 * t), -3.8);
    var rd: vec3f = normalize(vec3f(p.x + 0.23 * cos(t), p.y - 0.227, 1.61));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.8);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var col: vec3f = vec3f(0.0);
    if (rd.y > -0.13) { col = 0.39 * drift(rd, t, 0.268) + glint(rd, t); }
    var limit: f32 = 200.0;
    var contact: vec3f = ro;
    var bounceRay: vec3f = rd;
    if (rd.y < -0.005) {
        limit = -ro.y / rd.y;
        var a: f32 = limit;
        for (var i: i32 = 0; i < 5; i++) {
            var q: vec2f = ro.xz + a * rd.xz;
            a = mix(a, (wave(q, t) - ro.y) / rd.y, 0.32);
        }
        var q: vec2f = ro.xz + a * rd.xz;
        var eps: f32 = 0.006 + 0.002 * a;
        var e: vec2f = vec2f(eps, 0.0);
        var n: vec3f = normalize(vec3f(wave(q - e, t) - wave(q + e, t), 2.0 * eps, wave(q - e.yx, t) - wave(q + e.yx, t)));
        contact = ro + a * rd;
        bounceRay = reflect(rd, normalize(mix(vec3f(0.0, 1.0, 0.0), n, 0.23)));
        var refl: vec3f = reflect(rd, n);
        var deep: vec3f = glint(refl, t) + 0.36 * drift(refl, t, 0.156);
        deep += pigment(0.488) * crest(cos(17.4 * q.x + 4.31 * q.y + 5.83 * n.z - t)) * (0.31 + treble);
        col = mix(col, deep, smoothstep(0.0, 0.13, -rd.y));
        limit = a;
    }
    // The current is a braid of silver and blue glass, crossing above the waves.
    var hit: vec4f = vec4f(col, limit);
    var reflection: vec4f = vec4f(col, 100.0);
    // A ray that clears the highest crest before reaching the nearest
    // segment cannot see the braid, even at maximum bass.
    var nearZ: f32 = 2.71 - 3.99 - 0.36 - ro.z;
    var direct: bool = (!rigChanged() || rd.z > 0.001) && ro.y + (rd.y / rd.z) * nearZ < 2.33 && limit * rd.z > nearZ;
    var bounced: bool = limit < 13.0 && bounceRay.y > 0.0;
    for (var i: i32 = 0; i < 40; i++) {
        if (!direct && !bounced) { break; }
        var k: f32 = f32(i);
        var a: f32 = k * TAU / 40.0 + t;
        var b: f32 = 3.0 * a + t + 0.53 * mid;
        var centre: vec3f = vec3f(3.22 * sin(a), 1.17 + 0.79 * cos(b), 2.71 + 3.99 * cos(a));
        var axis: vec3f = normalize(vec3f(3.22 * cos(a), -2.37 * sin(b), -3.99 * sin(a)));
        var side: vec3f = normalize(cross(axis, vec3f(0.0, 1.0, 0.0)));
        var r: f32 = 0.174 + 0.071 * sin(2.0 * b) + 0.086 * bass;
        var radii: vec3f = vec3f(0.36, r, 1.13 * r);
        var tint: f32 = 0.142 + 0.147 * cos(b);
        if (direct) { hit = jewel(hit, ro, rd, centre, axis, side, radii, tint, t); }
        // Reuse the same segment on the reflected ray from the displaced water.
        if (bounced && hit.w >= limit) {
            reflection = jewel(reflection, contact, bounceRay, centre, axis, side, radii, tint, t);
        }
    }
    col = hit.rgb;
    if (hit.w >= limit && reflection.w < 100.0) {
        var fresnel: f32 = 0.51 + 0.42 * crest(1.0 + rd.y);
        var fade: f32 = (1.0 - smoothstep(8.0, 13.0, limit)) * exp(-0.091 * reflection.w);
        col = mix(col, reflection.rgb, fresnel * fade);
    }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
