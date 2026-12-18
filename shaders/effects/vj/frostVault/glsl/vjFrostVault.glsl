#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const float TAU = 6.28318530718;

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Surface distance, inlay coordinate and material mask.
vec3 field(vec3 atPoint, float t) {
    // Offset the two beds of crystals so the tips slide past each other.
    float bank = smoothstep(-0.25, 0.25, atPoint.y);
    float z = atPoint.z + 0.48 * bank;
    float x = atPoint.x + 0.36 * bank + 0.12 * sin(TAU * z / 8.0);
    vec2 grid = abs(vec2(cell(1.39 * x), cell(z)));
    float depth = 0.758 + 0.164 * cos(3.41 * x + TAU * z / 4.0) - 0.238 * bass;
    float facet = max(grid.x, grid.y) + 0.48 * min(grid.x, grid.y);
    float cone = 1.54 * facet + depth - abs(atPoint.y);
    // Shorter split points between the large crystals break up the silhouettes.
    vec2 splinter = abs(grid - vec2(0.36, 0.45));
    float barb = 2.08 * max(splinter.x, splinter.y) + 0.44 * min(splinter.x, splinter.y);
    cone = min(cone, barb + 0.34 + depth - abs(atPoint.y));
    float wall = 1.7 - abs(atPoint.x) - 0.22 * abs(cell(z));
    float d = min(cone * 0.31, wall);
    // Opposing banks of side crystals reach toward the aurora.
    float stepZ = abs(cell(atPoint.z * 0.5));
    float rib = abs(atPoint.y + 0.33 * sin(TAU * atPoint.z / 4.0));
    float shelf = 1.059 + 2.11 * rib + 1.42 * stepZ - abs(atPoint.x);
    float shard = max(0.42 * shelf, max(rib - 0.163, stepZ - 0.167));
    d = min(d, shard * 0.68);
    float mark = grid.x - grid.y + 0.37 * atPoint.y;
    return vec3(d, mark, 1.0 - smoothstep(0.01, 0.165, cone));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec2 sway = vec2((0.46 + 0.18 * mid) * sin(2.0 * t), 0.18 * sin(3.0 * t));
    vec3 origin = vec3(sway, (16.0 * t + 2.01 * sin(2.0 * t)) / TAU);
    float bank = 0.22 * cos(2.0 * t);
    vec2 view = p * cos(bank) + vec2(-p.y, p.x) * sin(bank) - 0.42 * sway;
    vec3 rd = normalize(vec3(view, 1.24));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float travel = 0.055;
    float haze = 0.0;
    float pixel = 0.0;
    vec3 pos = vec3(0.0);
    vec3 hit = vec3(1.0);
    for (int i = 0; i < 67; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        float stride = max(0.34 * pixel, hit.x * 0.88);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.258 * travel);
    float north = bell(9.0 * view.y + 0.66 * sin(7.0 * view.x + t));
    col = pigment(0.047) * (0.012 + 0.42 * haze * glow);
    col += (pigment(-0.174) + vec3(0.21)) * 0.682 * north * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(0.38 + 0.35 * cos(t), 0.78, -0.36));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(6.7 * (reflection.y - 0.51));
        float mark = hit.y;
        float material = hit.z;
        float glint = ridge(cos(11.0 * mark - 2.0 * t + TAU * pos.z / 4.0));
        float fault = bell(26.0 * cell(3.0 * mark + 0.066 * cos(17.0 * pos.y)));
        float aurora = 0.5 + 0.5 * cos(2.7 * pos.x + 0.25 * TAU * pos.z + t);
        float cut = abs(normal.x) - abs(normal.z);
        vec3 quartz = mix(pigment(0.125), pigment(-0.138), aurora);
        vec3 surface = quartz * (0.16 + diffuse + 0.64 * ridge(max(0.0, 0.4 + cut)) + 0.36 * glint);
        surface += pigment(0.05 + 0.21 * cut) * (0.29 + rim + 0.31 * sheen);
        surface += vec3(0.31, 0.64, 0.69) * (0.41 * sheen + 0.96 * specular + 0.4 * fault);
        surface *= 0.26 + 0.77 * material;
        surface += (vec3(0.58) + quartz) * (0.58 + 1.7 * treble) * fault * glint;
        surface += (vec3(0.4) + pigment(-0.139)) * (1.0 - material) * ridge(aurora) * (0.34 + rim);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.y + 0.22 * reflection.x - 0.15 * reflection.z - 0.48;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(24.0 * reflection.z) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.074) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        // A secondary, tinted highlight travels across the interior facet.
        vec3 transmitted = refract(rd, normal, 0.68);
        float internal = transmitted.z + 0.27 * transmitted.y + 0.21 * transmitted.x - 0.48;
        vec3 split = vec3(internal) + vec3(-0.026, 0.0, 0.029) * (0.26 + rim);
        vec3 caustic = exp(-abs(split) * (1.0 / spreadLight));
        float fracture = ridge(cos(47.0 * mark - 1.6 * cos(14.0 * mark) + TAU * pos.z));
        surface += caustic * material * (0.41 + 1.13 * rim);
        surface += pigment(0.164) * 0.51 * fracture * (1.0 - smoothstep(0.013, 0.028, bevelWidth));
        float fineZ = pos.z + 0.48 * smoothstep(-0.25, 0.25, pos.y);
        float fineX = pos.x + 0.36 * smoothstep(-0.25, 0.25, pos.y) + 0.12 * sin(TAU * fineZ / 8.0);
        vec2 prism = abs(vec2(cell(1.39 * fineX), cell(fineZ)));
        float bevel = min(abs(prism.x - prism.y), min(prism.x, prism.y));
        float edgeLight = bell(bevel / (0.008 + 1.41 * bevelWidth)) * 0.008 / (0.008 + 1.41 * bevelWidth);
        float ribbon = ridge(cos(11.0 * pos.y + 7.3 * pos.x + TAU * pos.z / 4.0 + 2.0 * t));
        float slab = smoothstep(0.95, 1.29, abs(pos.x));
        float crystal = 1.0 - smoothstep(0.12, 0.45, abs(pos.y));
        surface *= 0.796 - 0.12 * slab;
        surface += (pigment(-0.098) + vec3(0.59)) * edgeLight * (0.41 + 0.73 * ribbon) * material;
        surface += pigment(0.161) * slab * (0.162 + 0.56 * crystal) * (0.42 + ribbon);
        surface += vec3(0.62, 0.83, 1.12) * specular * ribbon * 0.68;
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(-0.069) + vec3(0.42)) * (0.68 + 1.46 * treble);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        float layerIndex = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.154 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.154;
        float dustRadius = 0.0048 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        float focus = dustRadius / (dustRadius + spread);
        float dist = (abs(speck.x) + abs(speck.y)) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.26, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
