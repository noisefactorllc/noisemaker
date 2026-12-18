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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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

// Surface distance, inlay coordinate and material mask.
fn field(atPoint: vec3f, t: f32, pixel: f32) -> vec3f {
    var z: f32 = atPoint.z;
    var point: vec2f = rot(atPoint.xy, (0.24 + 0.24 * mid) * sin(TAU * z / 8.0));
    var a: vec2f = abs(point);
    var bank: f32 = smoothstep(-0.12, 0.12, a.x - a.y);
    var cycle: f32 = cos(TAU * z / 4.0 + 3.0 * t) * (2.0 * bank - 1.0);
    var wall: f32 = 1.15 - max(a.x, a.y) - 0.134 * bass;
    var u: f32 = min(a.x, a.y);
    // Test each scale only if its maximum extension can beat the current clearance.
    var extension: f32 = 0.342 + 0.124 * cycle;
    var mark: f32 = 1.0;
    var local: vec2f = vec2f(u, z);
    var b: vec2f = fract(local + vec2f(0.5)) - vec2f(0.5);
    var face: f32 = box(b, vec2f(0.193, 0.163));
    var d: f32 = min(wall, max(wall - extension, face) - 0.023);
    if (wall < d + 0.17) {
        mark = mix(mark, face, 1.0 - smoothstep(0.038, 0.066, max(wall - extension, face)));
        var detailUV: vec2f = fract(local * 3.0 + vec2f(0.5)) - vec2f(0.5);
        var detail: f32 = box(detailUV, vec2f(0.193, 0.163));
        var cap: f32 = max(3.0 * wall - extension, detail) - 0.023;
        d = min(d, cap / 3.0);
        mark = mix(mark, detail, 1.0 - smoothstep(0.015, 0.043, cap));
        if (wall < d + 0.057) {
            var inset: vec2f = fract(local * 9.0 + vec2f(0.5)) - vec2f(0.5);
            var trim: f32 = box(inset, vec2f(0.193, 0.163));
            var extent: f32 = extension * (1.0 - smoothstep(0.26, 0.52, 9.0 * pixel));
            var lip: f32 = max(9.0 * wall - extent, trim) - 0.023;
            d = min(d, lip / 9.0);
            mark = mix(mark, trim, 1.0 - smoothstep(0.015, 0.043, lip));
        }
    } else {
        mark = face;
    }
    // The pumping blocks slide through paired guide rails with recessed wheel hubs.
    var track: f32 = length(a - vec2f(0.667, 0.667)) - 0.038;
    var collar: f32 = max(abs(cell(z - 0.31)) - 0.052, track - 0.056);
    var hub: f32 = length(b);
    var socket: f32 = max(hub - 0.084, 0.271 + 0.124 * cycle - wall);
    d = min(max(d, 0.0 - socket), min(track, collar));
    return vec3f(d, mark, smoothstep(0.045, 0.189, wall));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var lurch: vec2f = vec2f(0.18 * cos(2.0 * t), 0.23 * sin(3.0 * t + 0.4));
    var origin: vec3f = vec3f(lurch, (16.0 * t + 1.22 * sin(4.0 * t)) / TAU);
    // Interpolate the camera offset to stabilize the first hit on grazing rays.
    let rotated = rot(p, 0.38 * sin(2.0 * t) + 0.29 * mid);
    let view = mix(rotated, rotated - lurch, 0.78);
    var rd: vec3f = normalize(vec3f(view, 1.28));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    // The tallest cap at full bass still clears this central cylinder.
    var travel: f32 = max(0.143, (0.517 - length(lurch)) / max(0.08, length(rd.xy)));
    var haze: f32 = 0.0;
    var pixel: f32 = 0.0;
    var pos: vec3f = vec3f(0.0);
    var hit: vec3f = vec3f(1.0);
    for (var i: i32 = 0; i < 53; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t, pixel);
        if (hit.x < 0.675 * pixel || travel > 9.04) { break; }
        var stride: f32 = max(0.34 * pixel, hit.x * 0.773);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.331 * travel) * (1.0 - smoothstep(7.7, 9.04, travel));
    var core: f32 = bell(22.0 * view.x) * bell(3.8 * view.y) + bell(3.8 * view.x) * bell(22.0 * view.y);
    col = pigment(-0.21) * (0.014 + 0.42 * haze * glow);
    col += pigment(-0.38) * (0.28 + core) * (1.0 - fog);
    if (travel < 9.04 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.675, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t, pixel).x + e.yyx * field(pos + e.yyx, t, pixel).x
            + e.yxy * field(pos + e.yxy, t, pixel).x + e.xxx * field(pos + e.xxx, t, pixel).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t, pixel).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(6.7 * (reflection.y - 0.51));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var lane: f32 = smoothstep(-0.05, 0.05, abs(pos.x) - abs(pos.y));
        var width: f32 = 0.007 + treble * 0.005;
        var edge: f32 = width + pixel * 1.4;
        var border: f32 = bell((mark + 0.044) / edge) * width / edge;
        var port: f32 = bell((mark + 0.149) / edge) * width / edge;
        var chase: f32 = ridge(cos(TAU * pos.z / 4.0 + 3.0 * t + TAU * lane * 0.5));
        var lamp: vec3f = mix(pigment(-0.38), pigment(0.195), lane);
        var plate: vec3f = pigment(-0.042) * (0.13 + 0.56 * diffuse + 0.32 * sheen);
        var surface: vec3f = (plate + lamp * (0.21 * rim + 0.42 * diffuse)) * (0.21 + 0.88 * material);
        surface += lamp * (0.36 + 1.46 * chase) * (0.35 + 0.54 * material);
        surface += (lamp + vec3f(0.48)) * (0.82 + 1.29 * chase) * (border + 1.36 * port);
        surface += vec3f(0.66 * specular + 0.29 * sheen * material);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.x - 0.19 * reflection.y + 0.23;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(24.0 * reflection.z) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.32) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        var mesh: vec2f = vec2f(6.0 * (pos.x + pos.y), 9.0 * pos.z);
        var hatch: vec2f = fract(mesh) - vec2f(0.5);
        var recess: f32 = smoothstep(0.27, 0.36, max(abs(hatch.x), abs(hatch.y)));
        var slot: f32 = bell(13.0 * hatch.x) * (1.0 - smoothstep(0.19, 0.24, abs(hatch.y)));
        var paint: f32 = 1.0 - smoothstep(0.009, 0.027, bevelWidth);
        surface *= 1.0 - (0.43 - 0.34 * recess) * paint * (1.0 - material);
        surface += lamp * (0.32 + 1.42 * chase) * slot * paint;
        var local: vec2f = abs(rot(pos.xy, (0.24 + 0.24 * mid) * sin(TAU * pos.z / 8.0)));
        var guide: f32 = length(local - vec2f(0.667));
        var runner: f32 = 1.0 - smoothstep(0.079, 0.117, guide);
        var slider: f32 = bell(29.0 * cell(pos.z - 0.312));
        var rotor: vec2f = vec2f(cell(min(local.x, local.y)), cell(pos.z));
        var recessR: f32 = length(rotor);
        var boss: f32 = bell(97.0 * (recessR - 0.11)) * material;
        var teeth: f32 = ridge(cos(54.0 * rotor.x)) + ridge(cos(54.0 * rotor.y));
        var pin: f32 = bell(22.0 * recessR) * material;
        var rimFlare: f32 = 0.41 + 0.59 * ridge(cos(TAU * 0.5 * pos.z + 4.0 * t));
        surface *= 0.71 - 0.29 * runner;
        surface += (lamp + vec3f(0.33)) * (0.46 + 1.12 * rimFlare) * (boss * (0.61 + teeth) + 1.36 * pin);
        surface += (pigment(0.245) + vec3f(0.31)) * runner * (slider + 0.42 * rimFlare);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(0.171) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        if (depth >= travel * rd.z) { break; }
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.248 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.248;
        var dustRadius: f32 = 0.0047 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        if (max(abs(speck.x), abs(speck.y)) >= 1.25 * (dustRadius + spread)) { continue; }
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (max(abs(speck.x), abs(speck.y))) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.56, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
