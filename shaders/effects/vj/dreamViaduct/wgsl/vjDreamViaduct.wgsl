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
fn field(atPoint: vec3f, t: f32) -> vec3f {
    var z: f32 = TAU * atPoint.z / 16.0;
    var turn: f32 = z + 0.43 * sin(3.0 * z - 2.0 * t) + 0.36 * mid;
    var shift: vec2f = vec2f(0.21 * cos(2.0 * z), 0.126 * sin(z));
    var v: vec2f = abs(rot(atPoint.xy - shift, turn));
    var hole: f32 = -box(v, vec2f(0.784, 0.462)) + 0.117;
    var arcade: f32 = -box(v - vec2f(1.294, 0.0), vec2f(0.087, 0.493)) + 0.077;
    var skylight: f32 = -box(v - vec2f(0.42, 0.922), vec2f(0.245, 0.087)) + 0.063;
    var opening: f32 = max(hole, max(arcade, skylight));
    var plane: f32 = abs(cell(atPoint.z)) - 0.072 - 0.044 * bass;
    var plate: f32 = max(opening, plane);
    var d: f32 = min(plate, 1.75 - max(v.x, v.y)) - 0.021;
    // The floating panels ride on continuous shafts with cast circular bearing plates.
    var mount: vec2f = v - vec2f(0.99, 0.709);
    var radius: f32 = length(mount);
    var rail: f32 = radius - 0.067;
    var bearing: f32 = max(radius - 0.147, abs(cell(atPoint.z)) - 0.186);
    var cable: f32 = length(v - vec2f(0.173, 0.751)) - 0.027;
    d = min(d, min(cable, min(rail, bearing - 0.008)));
    var mark: f32 = v.x + v.y * 0.63;
    return vec3f(d, mark, opening);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var lean: vec2f = vec2f(0.165 * sin(3.0 * t), 0.143 * cos(2.0 * t));
    var origin: vec3f = vec3f(lean, (16.0 * t + 1.4 * sin(3.0 * t)) / TAU);
    var view: vec2f = rot(p, 0.29 * cos(2.0 * t)) - 0.96 * lean;
    var rd: vec3f = normalize(vec3f(view, 1.27));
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
        var stride: f32 = max(0.34 * pixel, hit.x * 0.54);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.276 * travel);
    col = pigment(-0.18) * (0.032 + haze * 0.45 * glow);
    col += (pigment(-0.43) + vec3f(0.07)) * (1.0 - fog) * 0.69 * bell(5.5 * length(view));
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
        var width: f32 = 0.009 + 0.008 * treble;
        var span: f32 = width + pixel / max(facing, 0.28);
        var trim: f32 = bell((material + 0.06) / span) * width / span;
        var echo: f32 = bell((material + 0.125) / span) * width / span;
        var crest: f32 = 0.5 + 0.5 * cos(TAU * pos.z / 4.0);
        var bevel: f32 = smoothstep(-0.043, 0.014, material);
        var bars: f32 = ridge(cos(39.0 * mark));
        var stripe: f32 = ridge(cos(5.6 * mark + t - TAU * pos.z / 4.0));
        var brush: f32 = bell(18.0 * (reflection.x + 0.35 * reflection.y));
        var surface: vec3f = mix(pigment(-0.237), pigment(0.036), crest) * (0.1 + 0.57 * diffuse + 0.47 * sheen);
        surface += pigment(-0.45) * (0.17 * bars + 1.4 * brush) * (0.35 + rim);
        surface += (pigment(0.176) + vec3f(0.38)) * (0.68 * bevel + 1.29 * trim + 0.37 * echo) * (0.51 + 0.84 * stripe);
        surface += vec3f(0.72 * specular + bevel * 0.56 * sheen);
        surface += pigment(-0.434) * (0.78 + 1.63 * treble) * bevel * bars;

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.y + 0.32 * reflection.z + 0.22;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(21.0 * reflection.x) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(0.147) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        var panel: vec2f = 7.0 * vec2f(pos.x + 0.18 * sin(TAU * pos.z), pos.y);
        var tile: vec2f = abs(fract(panel) - vec2f(0.5));
        var lamp: f32 = step(0.78, fract(dot(floor(panel), vec2f(0.29, 0.37))));
        var slot: f32 = bell(tile.y * 16.0) * (1.0 - smoothstep(0.13, 0.32, tile.x));
        var panelGate: f32 = 1.0 - smoothstep(0.007, 0.019, bevelWidth);
        var seams: f32 = smoothstep(0.32, 0.49, max(tile.x, tile.y));
        surface *= 1.0 - panelGate * (0.41 * seams + 0.19 * lamp);
        surface += (pigment(0.16) + vec3f(0.59)) * slot * lamp * panelGate;
        var phaseZ: f32 = TAU * pos.z / 16.0;
        var axisXY: vec2f = pos.xy - vec2f(0.21 * cos(2.0 * phaseZ), 0.126 * sin(phaseZ));
        var plane: vec2f = abs(rot(axisXY, phaseZ + 0.43 * sin(3.0 * phaseZ - 2.0 * t) + 0.36 * mid));
        var hub: f32 = length(plane - vec2f(0.99, 0.709));
        var nut: f32 = 1.0 - smoothstep(0.145, 0.171, hub);
        var bearing: f32 = bell(97.0 * (hub - 0.116));
        var railLight: f32 = bell(126.0 * (length(plane - vec2f(0.173, 0.751)) - 0.027));
        var fastener: f32 = ridge(cos(27.0 * plane.x + 18.0 * plane.y));
        var sweep: f32 = ridge(cos(TAU * pos.z / 4.0 + 2.0 * t));
        surface *= 0.66 - 0.37 * nut;
        surface += (pigment(0.194) + vec3f(0.39)) * (0.59 * nut * fastener + 0.91 * bearing);
        surface += pigment(-0.417) * (0.34 + 1.66 * sweep) * railLight;
        surface += vec3f(0.42) * (bearing + nut * rim);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(0.163) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.219 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.219;
        var dustRadius: f32 = 0.0045 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (max(abs(speck.x), abs(speck.y))) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.58, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
