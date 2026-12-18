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

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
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
    var z: f32 = atPoint.z;
    var railPlane: vec2f = rot(atPoint.xy, z * (TAU / 18.0) + 0.29 * mid * sin(z * TAU / 9.0));
    var s: vec2f = fold(railPlane, 9.0);
    var r: f32 = length(railPlane);
    var dz: f32 = abs(cell(z));
    var rail: f32 = box(s - vec2f(0.96, 0.0), vec2f(0.069, 0.035)) - 0.018;
    var cap: vec2f = abs(s - vec2f(0.94, 0.0));
    var crystal: f32 = max(cap.x, 0.52 * cap.x + 0.87 * cap.y);
    var clasp: f32 = max(crystal + 0.36 * dz - 0.17 - 0.07 * bass, dz - 0.27);
    var truss: f32 = max(abs(r - 1.16) - 0.16, dz - 0.034);
    var cable: f32 = length(s - vec2f(1.377, 0.312)) - 0.026;
    var gantry: f32 = max(abs(r - 1.445) - 0.121, abs(dz - 0.461) - 0.024);
    truss = min(truss, min(cable, gantry));
    // Inset bearing rings narrow the passage at each landing.
    var bearingZ: f32 = abs(cell(z / 3.0 - 0.5)) * 3.0;
    var band: f32 = max(abs(r - 0.796) - 0.046, bearingZ - 0.027);
    var bolt: f32 = length(vec3f(s.x - 0.742, s.y - 0.144, bearingZ)) - 0.056;
    truss = min(truss, min(band, bolt));
    var d: f32 = min(min(rail, clasp), truss) - 0.009;
    var mark: f32 = min(abs(s.y - 0.039), abs(dz - 0.086));
    var kind: f32 = smoothstep(-0.02, 0.02, rail - clasp);
    return vec3f(d, mark, mix(kind, 2.0, smoothstep(-0.02, 0.02, min(rail, clasp) - truss)));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Lean into the turn, with the car moving through a complete twist of the shaft.
    var swing: vec2f = vec2f(cos(2.0 * t), sin(2.0 * t));
    var origin: vec3f = vec3f(0.34 * swing, (18.0 * t + 1.15 * sin(3.0 * t)) / TAU);
    var view: vec2f = rot(p, 0.34 * sin(2.0 * t) + 0.16 * mid) - 0.24 * swing;
    var rd: vec3f = normalize(vec3f(view, 1.16));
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
    var fog: f32 = exp(-0.26 * travel);
    var vanishing: f32 = length(view);
    var rays: f32 = ridge(cos(9.0 * angleOf(view) + 3.0 * t));
    col = pigment(-0.125) * (0.012 + haze * 0.53 * glow);
    col += (pigment(-0.19) + vec3f(0.32)) * (0.24 + 0.94 * rays) * bell(vanishing * 6.8) * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(6.7 * (reflection.y - 0.51));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var tint: f32 = 0.174 * cos(3.0 * angleOf(pos.xy) + TAU * pos.z / 6.0);
        var span: f32 = 0.004 + 0.006 * treble;
        var width: f32 = span + pixel * 0.74 / max(0.3, facing);
        var trace: f32 = bell(mark / width) * span / width;
        var sleeve: f32 = 1.0 - abs(1.0 - material);
        var collar: f32 = max(0.0, material - 1.0);
        var glint: f32 = bell(19.0 * (reflection.x + 0.29 * reflection.z));
        var scan: f32 = ridge(cos(TAU * pos.z / 3.0 + 2.0 * t));
        var jewel: vec3f = pigment(tint) * (0.18 + 1.35 * diffuse + 0.94 * sheen);
        jewel += pigment(tint + 0.25) * (0.25 + 1.8 * rim + 0.6 * scan);
        var surface: vec3f = jewel * (0.38 + 0.75 * sleeve - 0.31 * collar);
        surface += (vec3f(0.54) + pigment(tint - 0.125)) * (0.75 + 2.4 * scan) * trace;
        surface += vec3f(1.3 * specular + (0.31 + sleeve) * glint);
        var outer: f32 = smoothstep(1.296, 1.358, length(pos.xy));
        var ringLight: vec3f = mix(pigment(0.34), pigment(-0.161), outer);
        surface += ringLight * collar * (0.24 + 2.3 * scan) * (1.0 - 0.38 * outer);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.x + 0.23 * reflection.y - 0.24;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(23.0 * reflection.y) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.19) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        var gasket: f32 = abs(cell(pos.z * 2.0));
        var ladder: f32 = bell((gasket - 0.14) / (0.021 + 2.0 * bevelWidth));
        var notch: f32 = ridge(cos(32.0 * pos.x + 17.0 * pos.y));
        surface *= 1.0 - 0.36 * ladder * (1.0 - sleeve);
        surface += (vec3f(0.31) + pigment(-0.215)) * ladder * (0.51 + scan) * (0.22 + notch);
        var internal: f32 = reflection.y - 0.293 * reflection.z + 0.33;
        var split: vec3f = vec3f(internal) + vec3f(-0.041, 0.0, 0.036) * (0.26 + rim);
        surface += exp(-abs(split) * (1.0 / spreadLight)) * (0.19 + 1.2 * sleeve);
        var r: f32 = length(pos.xy);
        var deck: f32 = abs(cell(pos.z / 3.0 - 0.5)) * 3.0;
        var ring: f32 = (1.0 - smoothstep(0.065, 0.119, deck)) * (1.0 - smoothstep(0.846, 0.907, r));
        var chase: f32 = angleOf(pos.xy) / TAU + t / TAU;
        var dial: f32 = bell(17.0 * cell(chase * 36.0));
        var sweep: f32 = ridge(cos(3.0 * TAU * chase));
        var foundation: f32 = smoothstep(1.09, 1.29, r);
        var facets: f32 = ridge(cos(69.0 * pos.x - 24.0 * pos.y + 4.0 * TAU * pos.z));
        surface *= (0.694 - 0.19 * foundation) * (1.0 - 0.82 * ring);
        surface += (pigment(-0.227) + vec3f(0.63)) * ring * (0.038 + 0.58 * dial + 0.39 * sweep);
        surface += pigment(0.293) * sleeve * 0.43 * facets * (0.36 + scan);
        surface += vec3f(0.23, 0.34, 0.49) * foundation * bell(37.0 * cell(pos.z * 8.0));
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(-0.204) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 18.0) * 18.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.223 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.223;
        var dustRadius: f32 = 0.0054 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (length(speck * vec2f(0.73, 1.26))) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.36, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
