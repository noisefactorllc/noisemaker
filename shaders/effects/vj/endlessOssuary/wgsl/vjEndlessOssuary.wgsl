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

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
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

// Surface distance, inlay coordinate and material mask.
fn field(atPoint: vec3f, t: f32) -> vec3f {
    var bend: f32 = atPoint.z * TAU / 8.0;
    var center: vec2f = vec2f((0.29 + 0.19 * mid) * sin(bend), 0.15 * sin(2.0 * bend));
    var local: vec2f = rot(atPoint.xy - center, 0.51 * cos(bend));
    var v: vec3f = abs(vec3f(local, cell(atPoint.z)));
    var socket: f32 = length(v.xy - vec2f(1.02, 0.48));
    var ribRadius: f32 = length(vec2f(v.x * 0.72, v.y + 0.14 * v.x * v.x));
    var rib: f32 = length(vec2f(ribRadius - 0.935, v.z)) - 0.094 - bass * 0.059;
    var bone: f32 = socket - 0.112 - 0.086 * bell(6.3 * v.z);
    var spine: f32 = length(vec2f(v.x, v.y - 1.02)) - 0.127;
    var joint: f32 = length(vec3f(v.x * 0.75, v.y - 0.972, v.z)) - 0.219;
    var d: f32 = min(min(bone, rib), min(joint, spine)) - 0.037 * bell(11.0 * (rib - bone));
    // A second cage curves around the vertebrae. Bridging spurs join the sockets.
    var cage: f32 = length(vec2f(ribRadius - 1.248, v.z - 0.372)) - 0.053;
    var spur: f32 = length(vec2f((v.y - 0.55) * 0.83, v.z - 0.12)) - 0.071;
    var crossbar: f32 = max(spur, abs(v.x - 1.292) - 0.261);
    var knuckle: f32 = length(vec3f(v.x - 1.171, v.y - 0.528, v.z - 0.103)) - 0.118;
    d = min(d, min(cage, min(knuckle, crossbar)));
    var arc: f32 = angleOf(v.xy);
    var mark: f32 = 1.65 * v.z + 0.15 * cos(10.0 * arc) + 0.056 * sin(21.0 * ribRadius);
    return vec3f(d, mark, smoothstep(-0.044, 0.08, min(bone, spine) - min(rib, joint)));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // The eye follows the bend but lags the axial roll.
    var run: f32 = (16.0 * t + 1.57 * sin(3.0 * t)) / TAU;
    var yaw: f32 = run * TAU / 8.0;
    var track: vec2f = vec2f(0.32 * sin(yaw), 0.24 * sin(2.0 * yaw - 0.73));
    var origin: vec3f = vec3f(track, run);
    var view: vec2f = rot(p, -0.31 * sin(yaw)) + vec2f(0.25 * cos(yaw), 0.092 * cos(2.0 * yaw));
    var rd: vec3f = normalize(vec3f(view, 1.1));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var travel: f32 = 0.055;
    var haze: f32 = 0.0;
    var pixel: f32 = 0.0;
    var pos: vec3f = vec3f(0.0);
    var hit: vec3f = vec3f(1.0);
    for (var i: i32 = 0; i < 67; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        var stride: f32 = max(0.34 * pixel, hit.x * 0.63);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.27 * travel);
    var ember: f32 = bell(7.4 * length(view));
    col = pigment(-0.084) * (0.023 + (0.48 + glow * 0.45) * haze);
    col += (pigment(-0.054) + vec3f(0.17, 0.025, 0.01)) * (0.056 + 0.95 * ember) * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.59, 0.7 + 0.4 * cos(2.0 * t), -0.26));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(6.7 * (reflection.y - 0.51));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var marrow: f32 = bell(11.0 * cell(mark - 0.32));
        var vessel: f32 = 0.34 + 0.66 * ridge(cos(pos.z * TAU / 4.0 - 2.0 * t));
        var grain: f32 = sin(49.0 * mark + 1.7 * sin(23.0 * mark));
        var textureAmt: f32 = 1.0 - smoothstep(0.007, 0.016, pixel);
        var rough: f32 = 0.85 + 0.15 * grain * textureAmt;
        var ivory: vec3f = mix(pigment(0.007), vec3f(1.0, 0.77, 0.56), 0.61);
        var surface: vec3f = ivory * rough * (0.15 + diffuse + 0.41 * sheen) * (0.33 + 0.68 * material);
        surface += pigment(-0.119) * (0.16 + rim + 1.17 * vessel * marrow);
        surface += (pigment(0.015) + vec3f(0.33)) * (0.36 + treble) * vessel * marrow * material;
        surface += vec3f(0.79 * specular + 0.86 * specular * specular) * rough;
        surface += pigment(0.46) * 0.51 * rim * (1.0 - material);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.y + 0.27 * reflection.x - 0.38;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(21.0 * reflection.x) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(0.011) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        var tendon: f32 = 17.0 * pos.x + TAU * pos.z + 0.76 * sin(19.0 * pos.y);
        var pore: f32 = 0.5 + 0.5 * cos(4.0 * tendon + 3.1 * sin(5.0 * tendon - 30.0 * mark));
        var crack: f32 = bell(41.0 * cell(tendon / TAU + 0.043 * pore));
        surface *= 1.0 - (0.17 * pore + 0.28 * crack) * textureAmt;
        surface += pigment(-0.081) * vessel * (0.27 + 1.4 * crack) * (1.0 - material);
        var axis: f32 = pos.z * TAU / 8.0;
        var spineXY: vec2f = pos.xy - vec2f((0.29 + 0.19 * mid) * sin(axis), 0.15 * sin(2.0 * axis));
        var cage: f32 = smoothstep(1.24, 1.49, length(spineXY));
        var facet: f32 = angleOf(spineXY);
        var stria: f32 = sin(29.0 * facet + 6.7 * mark + 1.73 * cos(13.0 * facet));
        var pit: f32 = bell(17.0 * cell(2.0 * mark + 0.17 * stria));
        var lace: f32 = bell(14.0 * cell(4.0 * pos.z + 0.21 * sin(17.0 * facet)));
        var scar: f32 = (0.46 * pit + 0.32 * lace) * (1.0 - smoothstep(0.011, 0.042, bevelWidth));
        surface *= (0.81 - 0.39 * cage) * (1.0 - scar);
        surface += pigment(-0.46) * (0.19 + 1.3 * cage) * (0.54 * rim + lace * 0.46);
        surface += vec3f(0.96, 0.78, 0.42) * pit * (0.16 + 0.59 * vessel) * material;
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(-0.044) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.245 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.245;
        var dustRadius: f32 = 0.0041 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (length(speck)) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.54, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
