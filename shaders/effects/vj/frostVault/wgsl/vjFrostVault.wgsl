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
    // Offset the two beds of crystals so the tips slide past each other.
    var bank: f32 = smoothstep(-0.25, 0.25, atPoint.y);
    var z: f32 = atPoint.z + 0.48 * bank;
    var x: f32 = atPoint.x + 0.36 * bank + 0.12 * sin(TAU * z / 8.0);
    var grid: vec2f = abs(vec2f(cell(1.39 * x), cell(z)));
    var depth: f32 = 0.758 + 0.164 * cos(3.41 * x + TAU * z / 4.0) - 0.238 * bass;
    var facet: f32 = max(grid.x, grid.y) + 0.48 * min(grid.x, grid.y);
    var cone: f32 = 1.54 * facet + depth - abs(atPoint.y);
    // Shorter split points between the large crystals break up the silhouettes.
    var splinter: vec2f = abs(grid - vec2f(0.36, 0.45));
    var barb: f32 = 2.08 * max(splinter.x, splinter.y) + 0.44 * min(splinter.x, splinter.y);
    cone = min(cone, barb + 0.34 + depth - abs(atPoint.y));
    var wall: f32 = 1.7 - abs(atPoint.x) - 0.22 * abs(cell(z));
    var d: f32 = min(cone * 0.31, wall);
    // Opposing banks of side crystals reach toward the aurora.
    var stepZ: f32 = abs(cell(atPoint.z * 0.5));
    var rib: f32 = abs(atPoint.y + 0.33 * sin(TAU * atPoint.z / 4.0));
    var shelf: f32 = 1.059 + 2.11 * rib + 1.42 * stepZ - abs(atPoint.x);
    var shard: f32 = max(0.42 * shelf, max(rib - 0.163, stepZ - 0.167));
    d = min(d, shard * 0.68);
    var mark: f32 = grid.x - grid.y + 0.37 * atPoint.y;
    return vec3f(d, mark, 1.0 - smoothstep(0.01, 0.165, cone));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var sway: vec2f = vec2f((0.46 + 0.18 * mid) * sin(2.0 * t), 0.18 * sin(3.0 * t));
    var origin: vec3f = vec3f(sway, (16.0 * t + 2.01 * sin(2.0 * t)) / TAU);
    var bank: f32 = 0.22 * cos(2.0 * t);
    var view: vec2f = p * cos(bank) + vec2f(-p.y, p.x) * sin(bank) - 0.42 * sway;
    var rd: vec3f = normalize(vec3f(view, 1.24));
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
        var stride: f32 = max(0.34 * pixel, hit.x * 0.88);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.258 * travel);
    var north: f32 = bell(9.0 * view.y + 0.66 * sin(7.0 * view.x + t));
    col = pigment(0.047) * (0.012 + 0.42 * haze * glow);
    col += (pigment(-0.174) + vec3f(0.21)) * 0.682 * north * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(0.38 + 0.35 * cos(t), 0.78, -0.36));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(6.7 * (reflection.y - 0.51));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var glint: f32 = ridge(cos(11.0 * mark - 2.0 * t + TAU * pos.z / 4.0));
        var fault: f32 = bell(26.0 * cell(3.0 * mark + 0.066 * cos(17.0 * pos.y)));
        var aurora: f32 = 0.5 + 0.5 * cos(2.7 * pos.x + 0.25 * TAU * pos.z + t);
        var cut: f32 = abs(normal.x) - abs(normal.z);
        var quartz: vec3f = mix(pigment(0.125), pigment(-0.138), aurora);
        var surface: vec3f = quartz * (0.16 + diffuse + 0.64 * ridge(max(0.0, 0.4 + cut)) + 0.36 * glint);
        surface += pigment(0.05 + 0.21 * cut) * (0.29 + rim + 0.31 * sheen);
        surface += vec3f(0.31, 0.64, 0.69) * (0.41 * sheen + 0.96 * specular + 0.4 * fault);
        surface *= 0.26 + 0.77 * material;
        surface += (vec3f(0.58) + quartz) * (0.58 + 1.7 * treble) * fault * glint;
        surface += (vec3f(0.4) + pigment(-0.139)) * (1.0 - material) * ridge(aurora) * (0.34 + rim);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.y + 0.22 * reflection.x - 0.15 * reflection.z - 0.48;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(24.0 * reflection.z) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.074) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        // A secondary, tinted highlight travels across the interior facet.
        var transmitted: vec3f = refract(rd, normal, 0.68);
        var internal: f32 = transmitted.z + 0.27 * transmitted.y + 0.21 * transmitted.x - 0.48;
        var split: vec3f = vec3f(internal) + vec3f(-0.026, 0.0, 0.029) * (0.26 + rim);
        var caustic: vec3f = exp(-abs(split) * (1.0 / spreadLight));
        var fracture: f32 = ridge(cos(47.0 * mark - 1.6 * cos(14.0 * mark) + TAU * pos.z));
        surface += caustic * material * (0.41 + 1.13 * rim);
        surface += pigment(0.164) * 0.51 * fracture * (1.0 - smoothstep(0.013, 0.028, bevelWidth));
        var fineZ: f32 = pos.z + 0.48 * smoothstep(-0.25, 0.25, pos.y);
        var fineX: f32 = pos.x + 0.36 * smoothstep(-0.25, 0.25, pos.y) + 0.12 * sin(TAU * fineZ / 8.0);
        var prism: vec2f = abs(vec2f(cell(1.39 * fineX), cell(fineZ)));
        var bevel: f32 = min(abs(prism.x - prism.y), min(prism.x, prism.y));
        var edgeLight: f32 = bell(bevel / (0.008 + 1.41 * bevelWidth)) * 0.008 / (0.008 + 1.41 * bevelWidth);
        var ribbon: f32 = ridge(cos(11.0 * pos.y + 7.3 * pos.x + TAU * pos.z / 4.0 + 2.0 * t));
        var slab: f32 = smoothstep(0.95, 1.29, abs(pos.x));
        var crystal: f32 = 1.0 - smoothstep(0.12, 0.45, abs(pos.y));
        surface *= 0.796 - 0.12 * slab;
        surface += (pigment(-0.098) + vec3f(0.59)) * edgeLight * (0.41 + 0.73 * ribbon) * material;
        surface += pigment(0.161) * slab * (0.162 + 0.56 * crystal) * (0.42 + ribbon);
        surface += vec3f(0.62, 0.83, 1.12) * specular * ribbon * 0.68;
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(-0.069) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.154 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.154;
        var dustRadius: f32 = 0.0048 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (abs(speck.x) + abs(speck.y)) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.26, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
