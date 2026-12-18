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

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

// Map each sextant to its nearest beam by reflecting about a thirty-degree plane.
fn fold(v: vec2f) -> vec2f {
    var u: vec2f = abs(v);
    if (u.y <= u.x * 0.57735026919) { return u; }
    return vec2f(0.5 * u.x + 0.86602540378 * u.y, abs(0.5 * u.y - 0.86602540378 * u.x));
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
    var q: vec3f = vec3f(rot(point.xy, mid * 0.34 - 0.6 * cos(t)), point.z);
    // Use the untwisted radius for the shaft and the inlay.
    let shaftRadius: f32 = length(q.yz);
    q = vec3f(q.x, rot(q.yz, t + 0.44 * sin(3.0 * q.x - 2.0 * t)));
    var v: vec2f = fold(q.yz);
    // Accumulate the bass offset first. Reassociation can change which
    // surface sample is nearest along a grazing ray.
    let bassLift = fma(0.17, bass, 0.56);
    let lift = fma(0.19, cos(q.x * 4.0 - 3.0 * t), bassLift);
    var beam: f32 = box(v - vec2f(lift, 0.0), vec2f(0.11, 0.135));
    var d: f32 = max(max(beam, abs(q.x) - 1.09), 0.049 - abs(cell(q.x * 2.0)) * 0.5) - 0.032;
    d = min(d * 0.58, max(shaftRadius - 0.157, abs(q.x) - 1.16));
    var stripe: f32 = q.x + shaftRadius;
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

// The city obscures the distant terrain. Only the sunset and haze reach its skyline.
fn basin(uv: vec2f, t: f32, tint: f32, horizon: f32) -> vec3f {
    var path: f32 = 0.67 * sin(t + 5.85) + 0.14 * cos(2.0 * t);
    var sky: vec2f = vec2f(uv.x + 0.14 * path, uv.y - horizon);
    var airUV: vec2f = sky;
    if (rigChanged()) { airUV = rigLayerUV(uv, 1.0, 24.0) + vec2f(0.14 * path, -horizon); }
    var lamp: vec2f = airUV - vec2f(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    var ray: f32 = length(lamp);
    var wisps: f32 = vaporAt(airUV * vec2f(1.81, 8.14) + vec2f(0.32 * cos(t), 0.24 * sin(t)));
    var sun: f32 = 1.0 - smoothstep(0.146, 0.155, ray);
    var glowColor: vec3f = pigment(tint + 0.33) + vec3f(0.23, 0.12, 0.09);
    var air: vec3f = pigment(tint) * (0.028 + 0.52 * bell(2.76 * airUV.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(airUV, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, airUV.y);
    return air;
}

// Tilt the pinion axis and intersect the front and back tooth profiles.
fn cog(sky: vec3f, uv: vec2f, t: f32, tint: f32, sides: f32) -> vec3f {
    var tilt: f32 = 0.51 + 0.375 * sin(t + 0.38);
    var yaw: f32 = 0.21 * sin(2.0 * t) + t;
    var inv: f32 = 1.0 / max(0.41, cos(tilt) + uv.x * 0.19 * sin(tilt));
    var atFront: vec2f = vec2f(uv.x, uv.y * cos(tilt)) * inv;
    var gear: vec2f = rot(atFront, yaw);
    var r: f32 = length(gear);
    if (abs(r - 1.0) > 0.49) { return sky; }
    var atRear: vec2f = atFront * 1.055 + vec2f(0.148 * sin(tilt) * inv, 0.0);
    var rear: vec2f = rot(atRear, yaw);
    var backR: f32 = length(rear);
    var backU: f32 = abs(fract(atan2(rear.y, rear.x + 0.000001) * sides / TAU + 0.5) - 0.5);
    var backD: f32 = min(max(abs(backR - 1.0) - 0.116, (backU - 0.41) * TAU / sides), abs(backR - 0.928) - 0.023);
    var a: f32 = atan2(gear.y, gear.x + 0.000001);
    var u: f32 = abs(fract(a * sides / TAU + 0.5) - 0.5);
    var d: f32 = max(abs(r - 1.0) - 0.116, (u - 0.41) * TAU / sides);
    d = min(d, abs(r - 0.928) - 0.023);
    var ridgeLine: f32 = 0.43 * bell(105.0 * d) + 0.54 * bell(155.0 * (d + 0.026));
    var lamp: f32 = bell(53.0 * length(vec2f(0.36 * u, r - 1.042)));
    var shine: f32 = ridge(cos(3.0 * a - 5.0 * t));
    var key: f32 = smoothstep(-0.45, 0.53, gear.y + 0.413 * gear.x);
    var plate: vec3f = pigment(tint - 0.084) * (0.027 + 0.073 * key + 0.21 * shine);
    plate += pigment(tint + 0.05) * (0.11 + 1.73 * key) * ridgeLine;
    var axial: f32 = abs(r - 1.0) - 0.116;
    var band: f32 = abs(backR - 1.0) - 0.116;
    var castD: f32 = min(backD, max(max(min(r,backR) - 1.06, 0.904 - max(r,backR)), min(axial,band)));
    var glint: f32 = bell(13.0 * (atRear.y - 0.53)) + 0.6 * bell(12.0 * (atFront.y + 0.53));
    var edge: vec3f = pigment(tint - 0.031) * (0.102 + 0.21 * key + 1.39 * glint) * (0.73 + 0.24 * cos(161.0 * backR));
    var result: vec3f = mix(sky, edge, 1.0 - smoothstep(-0.008, 0.004, castD));
    result = mix(result, plate, 1.0 - smoothstep(-0.008, 0.004, d));
    result += (pigment(tint + 0.092) + vec3f(0.34)) * (0.27 + 2.63 * shine) * lamp;
    result += pigment(tint) * 0.44 * bell((r - 0.834) * 119.0);
    return result;
}

// Intersect three rows of box towers. Each street has its own facade depth.
fn district(sky: vec3f, view: vec2f, t: f32, tint: f32, columns: f32, size: f32) -> vec3f {
    var scene: vec3f = sky;
    var truck: f32 = 0.187 * sin(t) + 0.041 * cos(2.0 * t);
    var cityOrigin: vec3f = vec3f(truck, 0.0, 0.0);
    var cityRay: vec3f = vec3f(view.x, view.y + 0.481, 1.0);
    if (rigChanged()) {
        cityOrigin = rigOrigin(cityOrigin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 0.75);
        cityRay = rigDirection(normalize(vec3f(cityRay.xy * rigFov(), cityRay.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        if (cityRay.z < 0.001) { return sky; }
        cityRay /= cityRay.z;
    }
    for (var k: i32 = 0; k < 3; k++) {
        var row: f32 = f32(k);
        var depth: f32 = 1.0 - 0.269 * row;
        var scale: f32 = columns * depth / (1.0 + row * 0.37);
        var longitude: f32 = (view.x * depth + truck) * scale + 17.2 * row;
        if (rigChanged()) {
            if (depth <= cityOrigin.z) { continue; }
            longitude = (cityOrigin.x + cityRay.x * (depth - cityOrigin.z)) * scale + 17.2 * row;
        }
        var id: f32 = floor(longitude);
        var u: f32 = longitude - id - 0.5;
        var r: f32 = seedAt(vec2f(id, row + 37.0));
        var q: f32 = seedAt(vec2f(id, row + 65.0));
        var h: f32 = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs((id + 0.5 - 17.2 * row) / scale)));
        var slope: f32 = view.x * 0.76;
        if (rigChanged()) { slope = cityRay.x * 0.76; }
        var side: f32 = 0.254 + 0.076 * q;
        var reach: f32 = (0.088 + 0.051 * q) / (1.0 + abs(slope));
        var depthIn: f32 = clamp((abs(u) - side) / max(0.003, -slope * sign(u)), 0.0, reach);
        var hitX: f32 = u + slope * depthIn;
        var hitY: f32 = (view.y + 0.481) * (depth + 0.76 * depthIn / scale) - 0.481 + 0.04 * q;
        if (rigChanged()) { hitY = cityOrigin.y + cityRay.y * (depth - cityOrigin.z + 0.76 * depthIn / scale) - 0.481 + 0.04 * q; }
        var edge: f32 = max(hitY - h, (abs(hitX) - side) / scale);
        var roof: f32 = max(hitY - h - 0.046 - 0.034 * q, (abs(hitX) - side * 0.61) / scale);
        var mast: f32 = max(hitY - h - 0.131 * r, (abs(hitX + 0.047) - 0.039) / scale);
        var wall: f32 = min(edge, min(roof, mast));
        var facing: f32 = step(side, abs(u)) * step(0.0, -u * slope);
        var faceU: f32 = mix(hitX, depthIn * 2.9, facing);
        var cells: vec2f = vec2f(faceU * 5.6 + id * 7.0, hitY * 26.0);
        var slots: vec2f = abs(fract(cells) - vec2f(0.5));
        var lit: f32 = smoothstep(0.43, 0.88, seedAt(floor(cells))) * (1.0 - smoothstep(0.171, 0.44, max(slots.x, slots.y)));
        var normal: vec3f = vec3f(sign(u) * facing, 0.0, facing - 1.0);
        var rake: f32 = max(0.0, dot(normal, normalize(vec3f(0.81, 0.261, -0.27))));
        var stone: vec3f = pigment(tint - 0.11) * (0.061 + 0.56 * rake * q + 0.13 * bell(11.0 * (abs(hitX) - side))) * (1.0 - 0.27 * row);
        stone += pigment(tint + 0.096) * (0.39 + 0.81 * r) * lit;
        var cover: f32 = 1.0 - smoothstep(-0.0027, 0.0027, wall);
        var flank: f32 = smoothstep(0.0, 0.026, reach - depthIn) * step(0.0, -u * slope);
        cover = max(cover, flank * (1.0 - smoothstep(-0.0027, 0.0027, hitY - h)));
        scene = mix(scene, stone + sky * (0.32 - 0.134 * row), cover);
        scene += pigment(tint + 0.11) * bell(113.0 * (hitY - h)) * cover * (0.57 + treble);
    }
    return scene;
}

// Fractures in the obsidian pavement catch glancing light from above.
fn tessellate(sky: vec3f, uv: vec2f, t: f32, tint: f32, lamp: f32) -> vec3f {
    if (uv.y >= 0.0) { return sky; }
    var z: f32 = 1.0 / (max(-uv.y, 0.0) + 0.17);
    var p: vec2f = vec2f(uv.x * z + 0.61 * sin(t), 1.52 * z + 0.45 * cos(2.0 * t));
    var id: vec2f = floor(p);
    var v: f32 = seedAt(id);
    var gap: vec2f = fract(p) - vec2f(0.5);
    var cut: f32 = abs(gap.y - (v * 1.36 - 0.68) * gap.x - 0.17 * v);
    var d: f32 = min(0.5 - max(abs(gap.x), abs(gap.y)), cut);
    var aa: f32 = max(0.013, 1.32 * z * z / (resolution.y * zoom));
    var groove: f32 = bell(d / aa) * min(1.0, 0.037 / aa);
    var spec: f32 = bell(4.3 * (uv.x - lamp + 0.28 * (v - 0.5)));
    var wave: f32 = ridge(cos(3.56 * length(p) - 5.0 * t));
    var shine: f32 = 0.04 + 0.47 * spec + 0.37 * wave;
    var glass: vec3f = pigment(tint - 0.162 + 0.12 * v) * (0.035 + 0.4 * spec + 0.18 * v * v);
    glass += pigment(tint) * (0.28 + 2.01 * shine) * groove;
    glass += (vec3f(0.18) + pigment(tint + 0.09)) * shine * bell(47.0 * (d - 0.056));
    return mix(sky, glass, smoothstep(0.0, 0.127, -uv.y));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * -1.14;
    p = (p - vec2f(0.0, 0.052)) * 1.33;

    // Orbit the axle so each row of prisms can occlude the next.
    var yaw: f32 = 0.96 * sin(t);
    var view: vec3f = normalize(vec3f(p, -2.86));
    var direction: vec2f = rot(view.xz, yaw);
    var ray: vec3f = vec3f(direction.x, view.y, direction.y);
    var origin: vec3f = vec3f(-sin(yaw), 0.0, cos(yaw)) * 3.55;
    if (rigChanged()) {
        var cameraRight: vec3f = vec3f(cos(yaw), 0.0, sin(yaw));
        var cameraUp: vec3f = vec3f(0.0, 1.0, 0.0);
        var cameraForward: vec3f = -normalize(origin);
        origin = rigOrigin(origin, cameraRight, cameraUp, cameraForward, 3.55);
        ray = rigDirection(normalize(ray * rigFov() + cameraForward * dot(ray, cameraForward) * (1.0 - rigFov())), cameraRight, cameraUp, cameraForward);
    }
    var aim: f32 = -dot(origin, ray);
    var entry: f32 = aim * aim + 1.63 * 1.63 - dot(origin, origin);
    var radiusAlongRay: f32 = sqrt(max(0.0, entry));
    var travel: f32 = aim - radiusAlongRay;
    if (rigChanged()) { travel = max(0.001, travel); }
    var farSide: f32 = aim + radiusAlongRay;
    var cone: f32 = 1.0 / (2.86 * zoom * resolution.y);
    if (rigChanged()) {
        cone *= rigFov();
    }
    var closest: f32 = 1.0;
    var gapPixels: f32 = 1.55;
    var surfaceTravel: f32 = travel;
    var surfaceHit: vec2f = vec2f(1.0);
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        if (entry < 0.0 || travel > farSide) { break; }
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
        if (hit.x < max(0.00045, 0.56 * cone * travel)) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    // The opaque part of a hit replaces the environment completely.
    if (coverage < 1.0) {
        col = pigment(0.07) * (0.046 + 0.29 * glow) * bell(closest * 13.0) * smoothstep(0.0, 0.16, entry);
        col += pigment(0.22) * (0.037 + 0.045 * glow) * bell(2.2 * (length(p) - 0.74));
        var track: vec2f = rot(p, 0.6 * cos(t));
        var rail: f32 = cell(track.y * 3.5 + 0.31 * sin(4.0 * track.x - 2.0 * t));
        var flash: f32 = ridge(cos(4.0 * track.x - 6.0 * t));
        col += pigment(0.38) * (0.04 + 0.34 * flash) * bell(7.0 * rail) * bell(1.5 * track.y);
        col += pigment(0.05) * (0.13 + 0.62 * flash) * bell(4.0 * track.y);
        col = 0.52 * col + 0.79 * basin(windowUV, t, 0.08, -0.51);
        var dock: vec2f = vista + vec2f(0.11 * sin(t), 0.64);
        col += pigment(0.46) * 0.69 * bell(1.87 * (dock.y - 0.18));
        col = district(col, dock, t, 0.45, 9.63, 1.35);
        col = tessellate(col, dock, t, 0.48, 0.15);
        var cradle: vec2f = vec2f(abs(dock.x) - 0.861, dock.y - 0.372);
        var strut: f32 = max(abs(cradle.x - cradle.y * 0.37) - 0.091, abs(cradle.y + 0.19) - 0.43);
        var tubeX: f32 = (cradle.x - cradle.y * 0.37) / 0.091;
        var tubeZ: f32 = sqrt(max(0.0,1.0 - tubeX * tubeX));
        var nickel: vec3f = pigment(0.41) * (0.064 + 0.28 * tubeZ + 1.19 * bell(9.7 * (tubeX + 0.53 * tubeZ)));
        col = mix(col, nickel, 1.0 - smoothstep(-0.003, 0.003, strut));
        col = cog(col, 2.21 * cradle, t, 0.41, 21.0);
        var spindle: f32 = max(abs(cradle.y) - 0.076, cradle.x - 0.023);
        var pinion: f32 = length(cradle);
        var shaft: f32 = sqrt(max(0.0,0.005776 - cradle.y * cradle.y));
        var spiral: f32 = cos(144.0 * cradle.x + 3.0 * atan2(cradle.y,shaft + 0.0001) + t * 6.0);
        var pipe: vec3f = pigment(0.43) * (0.048 + 4.37 * shaft + 1.18 * bell(154.0 * (cradle.y - shaft * 0.67))) * (0.77 + 0.22 * spiral);
        col = mix(col, pipe, 1.0 - smoothstep(-0.003, 0.003, spindle));
        var hub: vec3f = vec3f(cradle, sqrt(max(0.0,0.0121 - pinion * pinion))) / 0.11;
        col = mix(col, pigment(0.49) * (0.078 + 2.57 * ridge(dot(hub,vec3f(-0.38,0.58,0.706))) + 0.24 * hub.z), 1.0 - smoothstep(0.101, 0.114, pinion));
        col += pigment(-0.093) * 1.2 * bell(96.0 * (pinion - 0.14));
    }
    var haze: vec3f = col;
    if (coverage > 0.0) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        // Pair opposite signs before scaling the tetrahedral gradient.
        let sample0: f32 = field(pos + e.xyy, t).x;
        let sample1: f32 = field(pos + e.yyx, t).x;
        let sample2: f32 = field(pos + e.yxy, t).x;
        let sample3: f32 = field(pos + e.xxx, t).x;
        let grad: vec3f = e.x * vec3f(
            (sample3 - sample1) + (sample0 - sample2),
            (sample3 - sample0) + (sample2 - sample1),
            (sample3 - sample2) + (sample1 - sample0));
        var n: vec3f = grad / max(length(grad), 0.000001);
        var v: vec3f = reflect(ray, n);
        var rim: f32 = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        var s: f32 = v.z - v.x;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.48 + 0.21 * cos(t), 0.71, 0.67));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(5.5 * (s - 0.44)) + 0.49 * bell(7.0 * (v.y + 0.36));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(hit.y * 2.0 - 4.0 * t / TAU);
        var line: f32 = bell(cut / (0.038 + 0.048 * treble + pixel * 3.0));
        var shade: f32 = smoothstep(-1.18, 0.66, pos.z);
        col = pigment(0.19 * hit.y + 0.061 * s) * (0.27 + 0.83 * diffuse + 1.85 * sheen);
        col += pigment(0.39 + 0.1 * s) * (1.7 * rim * rim + (1.06 + treble) * line);
        col += vec3f(1.16 * specular * specular + 0.33 * sheen * sheen + 0.31 * line * line);
        col += pigment(0.2) * (0.32 + 0.73 * treble) * ridge(cos(11.0 * hit.y - 3.0 * t));
        col *= (0.2 + 0.88 * shade) * (0.32 + 0.9 * contact) * (0.8 + 0.56 * glow);
        var seamLight: f32 = cos(24.0 * pos.x + 11.0 * pos.z - t * 4.0);
        col += pigment(0.48) * (0.15 + 1.31 * rim) * ridge(seamLight) * smoothstep(0.02, 0.62, -v.y);
        col = mix(haze, col * 0.72, coverage);
    }

    col = cog(col, (vista + vec2f(-1.54, 1.34)) * 1.33, -t, 0.42, 30.0);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / -1.14, windowUV.y), 2.86, 2.9) * vec2f(-1.14, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / -1.14, windowUV.y), 2.86, 4.35) * vec2f(-1.14, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
