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

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Return the conservative step and the surface coordinate used by the moving inlay.
fn field(point: vec3f, t: f32) -> vec2f {
    var q: vec3f = vec3f(rot(point.xy, 2.0 * t + 0.73 * mid), point.z);
    q = vec3f(q.x, rot(q.yz, 0.84 * cos(3.0 * t) + 0.28));
    var w: vec3f = q * (5.05 + 0.81 * sin(4.0 * t)) + vec3f(t, -2.0 * t, 2.0 * t);
    var pore: f32 = dot(sin(w), cos(w.yzx));
    var d: f32 = max(length(q) - 0.89, (abs(pore) - 0.39 + 0.19 * bass + 0.086 * sin(5.0 * t)) / 11.6) - 0.012;
    var stripe: f32 = q.y + 0.33 * q.x + 0.19 * sin(w.z + w.y);
    return vec2f(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn densityAt(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var uv: vec2f = fract(p);
    var u: vec2f = uv * uv * (vec2f(3.0) - 2.0 * uv);
    var b: f32 = mix(seedAt(a), seedAt(a + vec2f(1.0, 0.0)), u.x);
    var c: f32 = mix(seedAt(a + vec2f(0.0, 1.0)), seedAt(a + vec2f(1.0)), u.x);
    return mix(b, c, u.y);
}

fn vaporAt(p: vec2f) -> f32 {
    var q: vec2f = p;
    var density: f32 = 0.0;
    var scale: f32 = 0.53;
    for (var j: i32 = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2f(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2f(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
fn pinlights(uv: vec2f, scale: f32, t: f32, tint: f32, defocus: f32) -> vec3f {
    var q: vec2f = uv * scale;
    var id: vec2f = floor(q);
    var depth: f32 = seedAt(id);
    var orbit: f32 = TAU * seedAt(id + vec2f(11.0, 27.0));
    var center: vec2f = vec2f(0.17) + 0.66 * vec2f(seedAt(id + vec2f(97.0, 0.0)), seedAt(id - vec2f(23.0, 79.0)));
    var wind: vec2f = vec2f(cos(orbit + t), sin(orbit + 2.0 * t));
    var delta: vec2f = fract(q) - center - 0.076 * wind;
    var d: f32 = length(delta);
    var dotSize: f32 = 0.013 + 0.012 * depth;
    var aperture: f32 = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    var normalized: f32 = d / aperture;
    var transmission: f32 = dotSize / aperture;
    var glint: f32 = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    var brightness: f32 = 8.0 * depth * depth * depth * glint * transmission * transmission;
    var light: f32 = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    var rays: f32 = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3f(0.32)) * light * brightness;
}

fn fissures(sky: vec3f, uv: vec2f, t: f32, tint: f32) -> vec3f {
    var eye: vec3f = vec3f(0.79 * sin(t), 0.137 * cos(2.0 * t), -0.35 * cos(t));
    var rd: vec3f = vec3f(rot(uv, 0.31 * cos(t)), 1.7);
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(vec3f(rd.xy * rigFov(), rd.z), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        if (rd.z < 0.001) { return sky; }
    }
    var best: f32 = 99.0;
    var result: vec3f = sky;
    for (var row: i32 = 0; row < 4; row++) {
        var layer: f32 = f32(row);
        var z: f32 = 2.69 + 1.36 * layer;
        if (rigChanged() && z <= eye.z) { continue; }
        var x: f32 = eye.x + (z - eye.z) * rd.x / rd.z;
        for (var site: i32 = 0; site < 2; site++) {
            var id: f32 = floor(x + 0.43 * layer) + f32(site);
            var seed: f32 = seedAt(vec2f(id,layer));
            var wing: f32 = 2.0 * step(0.0, rd.y) - 1.0;
            var bend: f32 = 2.41 * seed + 0.52 * sin(t + layer);
            var peak: f32 = 0.63 + 1.19 * seed + 0.16 * sin(3.0 * t + 4.1 * seed);
            var root: vec3f = vec3f(id - 0.43 * layer, 0.716 * wing * z, z);
            peak = min(peak, abs(root.y) - 0.283);
            var origin: vec3f = eye - root;
            var localRay: vec3f = vec3f(rot(rd.xz, bend), rd.y);
            var localEye: vec3f = vec3f(rot(origin.xz, bend), origin.y);
            var first: f32 = 0.0;
            var flank: f32 = 0.0;
            var last: f32 = best;
            var n: vec3f = vec3f(0.0);
            // Each mineral is a square pyramid pointing back into the fault.
            for (var k: i32 = 0; k < 4; k++) {
                var normal: vec2f = rot(vec2f(1.0, 0.0), f32(k) * TAU * 0.25);
                var axis: vec3f = vec3f(normal, -wing * 0.297 / peak);
                var den: f32 = dot(localRay, axis);
                var num: f32 = 0.297 - dot(localEye, axis);
                if (den < 0.0) {
                    var enter: f32 = num / min(-0.00001, den);
                    if (enter > first) {
                        flank = first;
                        first = enter;
                        n = axis;
                    } else { flank = max(flank, enter); }
                } else { last = min(last, num / max(0.00001, den)); }
            }
            if (first < last && first > 0.0) {
                best = first;
                var pos: vec3f = localEye + first * localRay;
                var mirror: vec3f = reflect(normalize(localRay), normalize(n));
                var seam: f32 = bell(37.0 * (first - flank)) + bell(36.0 * (last - first));
                var amber: f32 = ridge(cos(3.4 * mirror.x - 4.2 * mirror.y + t));
                var inclusions: f32 = bell(14.0 * cell(3.91 * pos.z + 3.471 * pos.x + 1.937 * pos.y));
                var base: vec3f = pigment(tint + 0.17 * n.y + 0.19 * seed);
                var crystal: vec3f = base * (0.087 + 0.28 * inclusions + 0.51 * amber);
                crystal += (vec3f(0.28) + pigment(tint + 0.32)) * (0.27 + 1.37 * amber + treble) * seam;
                result = mix(crystal, sky, min(0.74, 0.149 * layer + 0.07));
            }
        }
    }
    return result;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * 1.38;
    p *= 1.13;

    var drift: vec2f = vec2f(0.33 * sin(2.0 * t), 0.06 * sin(3.0 * t));
    p -= drift;
    var lens: f32 = 3.15 + 0.33 * sin(3.0 * t + 0.7);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    var reach: f32 = 1.24;
    var aim: f32 = -dot(origin, ray);
    var entry: f32 = reach * reach - dot(origin, origin) + aim * aim;
    var travel: f32 = aim - sqrt(max(0.0, entry));
    if (rigChanged()) { travel = max(0.001, travel); }
    var cone: f32 = 1.0 / (lens * zoom * resolution.y);
    var farDepth: f32 = 5.5;
    if (rigChanged()) {
        cone *= rigFov();
        farDepth = length(origin) + 1.95;
    }
    var closest: f32 = 1.0;
    var gapPixels: f32 = 1.55;
    var surfaceTravel: f32 = travel;
    var surfaceHit: vec2f = vec2f(1.0);
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        // A grazing ray can enter the antialiasing band and leave it again.
        // Keep the field and depth of the same sample in screen space.
        var separation: f32 = hit.x / max(0.0005, cone * travel);
        if (separation < gapPixels) {
            gapPixels = separation;
            surfaceTravel = travel;
            surfaceHit = hit;
        }
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > farDepth) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    // Wavering light through the membrane pools behind the openings.
    var deep: vec2f = p + 0.74 * drift;
    var beam: f32 = deep.x + 0.47 * deep.y + 0.28 * cos(2.0 * deep.y + 2.0 * t);
    var caustic: f32 = sin(6.0 * beam - 2.0 * t) + 0.42 * sin(12.0 * beam + deep.y + 3.0 * t);
    var water: f32 = bell(0.94 * deep.x) * smoothstep(-1.49, 1.35, deep.y);
    col = pigment(0.11 + 0.078 * deep.x) * (0.072 + water * (0.34 + 0.36 * ridge(0.69 * caustic)));
    col += pigment(-0.045) * (0.08 + 0.23 * glow) * water * bell(3.4 * caustic);
    var flare: f32 = length(p - vec2f(0.18 * cos(3.0 * t), 0.22 * sin(4.0 * t)));
    col += pigment(0.45) * (1.19 + 0.86 * glow) * bell(3.7 * flare) + vec3f(1.41 * bell(13.0 * flare));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // A glowing membrane in the hollow beneath the reef.
    var cavity: vec2f = rot(vista, 0.14 * sin(t));
    var shaft: f32 = vaporAt(cavity * vec2f(3.94, 0.93) + vec2f(0.66 * cos(t), 0.56 * sin(t)));
    var shoal: f32 = smoothstep(-0.51, 1.12, cavity.y - 0.18 * cavity.x);
    var seaGlow: vec3f = pigment(0.011) * (0.14 + 1.77 * shaft * shaft) * shoal;
    seaGlow += pigment(0.18) * 0.48 * bell(2.1 * cavity.y);
    col = fissures(seaGlow, vista * vec2f(1.12, 1.21), -t, 0.089) + 0.54 * col;
    var haze: vec3f = col;
    if (coverage > 0.0) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var n: vec3f = grad / max(length(grad), 0.000001);
        var v: vec3f = reflect(ray, n);
        var rim: f32 = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        var s: f32 = v.x + 0.4 * v.y;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(hit.y * 1.8 - 4.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.084 * s + 0.071 * pos.y + 0.043 * sin(3.0 * t);
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * treble) * line);
        col += vec3f(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        var fresnel: f32 = 0.05 + 0.95 * rim * rim * rim * rim;
        var horizonLight: f32 = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        var aperture: f32 = 0.026 + 3.7 * pixel;
        var dispersion: vec3f = (vec3f(horizonLight) + vec3f(-0.022, 0.0, 0.031) * rim) / aperture;
        var skylight: vec3f = vec3f(1.0) / (vec3f(1.0) + dispersion * dispersion);
        var stripFlash: f32 = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.460 + 0.22 * diffuse;
        col += 1.050 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var lip: f32 = smoothstep(0.872, 0.897, radius);
        var fire: f32 = ridge(cos(17.0 * hit.y + 4.0 * t));
        col += pigment(0.46) * (0.63 + 1.88 * treble + 2.25 * fire) * lip * (0.29 + rim);
        col += pigment(0.425) * (1.0 - contact) * (0.35 + 2.17 * fire);
        // A second membrane glows through the chromed skin.
        var bent: vec3f = refract(ray, n, 0.695);
        var inner: vec3f = pos + bent * (0.074 + 0.115 * (1.0 - rim));
        var filament: vec3f = 19.0 * inner + vec3f(3.0 * t, -2.0 * t, t);
        var grain: f32 = dot(sin(filament), cos(filament.zxy));
        var mesh: f32 = bell(grain / (0.093 + 26.0 * pixel));
        var scaleLight: f32 = 0.21 + 0.79 * ridge(cos(8.4 * hit.y - 4.0 * t));
        col += pigment(-0.12) * mesh * (0.39 + 2.5 * scaleLight) * (1.0 - lip);
        col += vec3f(0.78 * mesh * scaleLight * line);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.63 + 0.36 * lip;
        col += pigment(0.026) * (1.08 * shaft + 0.31 * shoal) * (rim + mesh);
        col = mix(haze, col * 0.72, coverage);
    }


    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / 1.38, windowUV.y), 3.15 + 0.33 * sin(3.0 * t + 0.7), 2.9) * vec2f(1.38, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / 1.38, windowUV.y), 3.15 + 0.33 * sin(3.0 * t + 0.7), 4.35) * vec2f(1.38, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
