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
    var z: f32 = atPoint.z * TAU;
    var x: f32 = atPoint.x;
    var swell: f32 = z + 1.71 * smoothstep(-0.22, 0.22, atPoint.y);
    var s: f32 = sin(3.2 * x + swell) * cos(2.8 * x - t);
    var wave: f32 = 0.101 * sin(5.0 * x - swell) + (0.086 + 0.142 * bass) * s;
    var drift: f32 = 0.081 * cos(z / 4.0 + 1.57 * x);
    var detail: f32 = sin(11.0 * x + 2.0 * z) * cos(7.7 * x - z);
    var d: f32 = (0.635 - abs(atPoint.y - drift) + wave + 0.017 * detail) * 0.331;
    // Pairs of tilted basalt sentinels break the open horizon.
    var dz: f32 = cell(atPoint.z / 3.0) * 3.0;
    var ridgeX: f32 = abs(x) - 1.52 + atPoint.y * 0.237;
    var taper: f32 = max(abs(ridgeX), abs(dz)) + 0.108 * atPoint.y;
    var spur: f32 = max(taper - 0.177, atPoint.y - 0.278 + 0.46 * ridgeX);
    var fin: f32 = max(max(abs(ridgeX - 0.37) - 0.096, abs(dz - 0.33) - 0.089), atPoint.y + 0.076);
    d = min(d, 0.71 * min(spur, fin));
    var mark: f32 = 0.52 * x + 1.19 * wave + 0.22 * cos(swell) + 0.049 * detail;
    return vec3f(d, mark, smoothstep(-0.028, 0.171, -wave));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var run: f32 = (12.0 * t + 1.26 * sin(3.0 * t)) / TAU;
    var coast: vec2f = vec2f(0.71 * sin(t), 0.078 * cos(3.0 * t) + 0.079 * sin(2.0 * t));
    var origin: vec3f = vec3f(coast, run);
    var view: vec2f = rot(p, 0.29 * cos(2.0 * t) + 0.29 * mid) + vec2f(0.17 * cos(t), 0.076 * sin(2.0 * t));
    var rd: vec3f = normalize(vec3f(view, 1.37));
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
        var stride: f32 = max(0.34 * pixel, hit.x * 0.91);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.222 * travel);
    var outline: f32 = view.y - 0.024 * cos(13.0 * view.x + t) - 0.017 * sin(27.0 * view.x + 2.0 * t);
    var sun: f32 = 0.49 * sin(2.0 * t);
    var sky: f32 = bell(view.y * 18.0);
    var dusk: f32 = bell((view.x - sun) * 4.8);
    col = pigment(0.093) * (0.024 + 0.29 * haze * glow);
    col += sky * (1.0 - fog) * (pigment(-0.016) * 0.41 + (pigment(0.49) + vec3f(0.34)) * 1.48 * dusk);
    col += (pigment(0.51) + vec3f(0.87)) * ridge(sky) * ridge(dusk) * (1.0 - fog);
    col += pigment(0.076) * bell(122.0 * outline) * (1.0 - fog) * 0.46;
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(sun, 0.27, 0.91));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(16.0 * (abs(reflection.y) - 0.346));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var horizon: f32 = bell(9.0 * reflection.y);
        var skyLamp: f32 = bell(5.0 * (reflection.x - sun * reflection.z));
        var frost: f32 = ridge(cos(23.0 * mark + sin(16.0 * pos.y)));
        var width: f32 = 0.008 + 0.011 * treble;
        var span: f32 = width + pixel * 1.6 / max(0.16, facing);
        var crack: f32 = bell(cell(2.25 * mark - 0.13) / span) * width / span;
        var salt: f32 = 0.23 + 0.77 * material;
        var surface: vec3f = pigment(0.077) * (0.069 + 0.22 * diffuse + 0.37 * rim);
        surface += pigment(-0.034) * (0.11 * frost + 1.48 * crack + 0.41 * sheen) * salt;
        surface += (pigment(0.43) + vec3f(0.43)) * (0.26 + 2.72 * skyLamp) * horizon;
        surface += (pigment(0.017) + vec3f(0.39)) * (0.19 * rim + 0.89 * specular * specular);
        surface += vec3f(0.37, 0.71, 0.9) * (0.16 + 0.84 * frost) * salt * (0.26 + 0.64 * treble);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = abs(reflection.y) - 0.086 + 0.16 * reflection.z;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(27.0 * reflection.x) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.019) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        var lowSun: f32 = bell(15.0 * (reflection.x - sun * reflection.z));
        var stria: f32 = cos(64.0 * mark + 1.25 * sin(13.0 * pos.x - TAU * pos.z));
        var spray: f32 = ridge(stria) * (1.0 - smoothstep(0.007, 0.021, bevelWidth));
        surface += (pigment(0.511) + vec3f(0.54)) * lowSun * horizon * (1.43 + 2.57 * spray);
        surface += pigment(-0.053) * spray * (0.078 + 0.83 * crack);
        var dz: f32 = cell(pos.z / 3.0) * 3.0;
        var ridgeX: f32 = abs(pos.x) - 1.52 + pos.y * 0.237;
        var taper: f32 = max(abs(ridgeX), abs(dz)) + 0.108 * pos.y;
        var spur: f32 = max(taper - 0.177, pos.y - 0.278 + 0.46 * ridgeX);
        var fin: f32 = max(max(abs(ridgeX - 0.37) - 0.096, abs(dz - 0.33) - 0.089), pos.y + 0.076);
        var tower: f32 = 1.0 - smoothstep(0.007, 0.036, min(spur, fin));
        var cracks: f32 = bell(14.0 * cell(7.12 * pos.y + 0.61 * ridgeX));
        var trim: f32 = bell(134.0 * (abs(dz) - 0.143 + 0.108 * pos.y));
        var rib: f32 = ridge(cos(79.0 * ridgeX + 31.0 * dz));
        var pillar: vec3f = pigment(0.099) * (0.031 + 0.18 * diffuse + 0.072 * rib);
        pillar += (pigment(0.461) + vec3f(0.26)) * (0.76 * trim + 0.43 * cracks) * (0.36 + rim);
        pillar += pigment(-0.086) * (0.32 * specular + 0.21 * rim);
        surface = mix(surface, pillar, tower);
        var returnZ: f32 = dz + 0.23 * reflection.z;
        var returnX: f32 = ridgeX + 0.23 * reflection.x;
        var reflectionMask: f32 = bell(5.1 * returnX) * bell(4.9 * returnZ);
        surface *= 1.0 - 0.71 * reflectionMask * (1.0 - tower);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }
    col += (pigment(0.505) + vec3f(0.18)) * bell(86.0 * view.y) * bell(1.8 * (view.x - sun)) * (0.16 + 0.45 * glow);

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(0.047) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 12.0) * 12.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.15 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.15;
        var dustRadius: f32 = 0.0038 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (length(speck * vec2f(0.71, 1.24))) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.38, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
