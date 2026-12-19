#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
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

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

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
    float bend = atPoint.z * TAU / 8.0;
    vec2 center = vec2((0.29 + 0.19 * 0.24) * sin(bend), 0.15 * sin(2.0 * bend));
    vec2 local = rot(atPoint.xy - center, 0.23 * cos(bend));
    vec3 v = abs(vec3(local, cell(atPoint.z)));
    float socket = length(v.xy - vec2(1.02, 0.48));
    float ribRadius = length(vec2(v.x * 0.72, v.y + 0.14 * v.x * v.x));
    float rib = length(vec2(ribRadius - 0.935 - 0.091 * sin(2.0 * t - 3.0 * bend + 0.79 * sin(t + bend)), v.z)) - 0.094 - 0.18 * 0.059;
    float bone = socket - 0.112 - (0.089 + 0.052 * cos(t + 4.0 * bend)) * bell(6.3 * v.z);
    float spine = length(vec2(v.x, v.y - 1.02)) - 0.127;
    float joint = length(vec3(v.x * 0.75, v.y - 0.972, v.z)) - 0.219;
    float d = min(min(bone, rib), min(joint, spine)) - 0.037 * bell(11.0 * (rib - bone));
    // A second cage curves around the vertebrae. Bridging spurs join the sockets.
    float cage = length(vec2(ribRadius - 1.248, v.z - 0.372)) - 0.053;
    float spur = length(vec2((v.y - 0.55) * 0.83, v.z - 0.12)) - 0.071;
    float crossbar = max(spur, abs(v.x - 1.292) - 0.261);
    float knuckle = length(vec3(v.x - 1.171, v.y - 0.528, v.z - 0.103)) - 0.118;
    d = min(d, min(cage, min(knuckle, crossbar)));
    float arc = angleOf(v.xy);
    float mark = 1.65 * v.z + 0.15 * cos(10.0 * arc) + 0.056 * sin(21.0 * ribRadius);
    return vec3(d, mark, smoothstep(-0.044, 0.08, min(bone, spine) - min(rib, joint)));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // The eye follows the bend but lags the axial roll.
    float run = (16.0 * t + 1.57 * sin(3.0 * t)) / TAU;
    float yaw = run * TAU / 8.0;
    vec2 track = vec2(0.32 * sin(yaw), 0.24 * sin(2.0 * yaw - 0.73));
    vec3 origin = vec3(track, run);
    vec2 view = rot(p, -0.31 * sin(yaw)) + vec2(0.25 * cos(yaw), 0.092 * cos(2.0 * yaw));
    vec3 rd = normalize(vec3(view, 1.1));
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
        float stride = max(0.34 * pixel, hit.x * 0.63);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.27 * travel);
    float ember = bell(7.4 * length(view));
    col = pigment(-0.084) * (0.023 + (0.48 + glow * 0.45) * haze);
    col += (pigment(-0.054) + vec3(0.17, 0.025, 0.01)) * (0.056 + 0.95 * ember) * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.59, 0.7 + 0.4 * cos(2.0 * t), -0.26));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(6.7 * (reflection.y - 0.51));
        float mark = hit.y;
        float material = hit.z;
        float marrow = bell(11.0 * cell(mark - 0.32));
        float vessel = 0.34 + 0.66 * ridge(cos(pos.z * TAU / 4.0 - 2.0 * t));
        float grain = sin(49.0 * mark + 1.7 * sin(23.0 * mark));
        float textureAmt = 1.0 - smoothstep(0.007, 0.016, pixel);
        float rough = 0.85 + 0.15 * grain * textureAmt;
        vec3 ivory = mix(pigment(0.007), vec3(1.0, 0.77, 0.56), 0.61);
        vec3 surface = ivory * rough * (0.15 + diffuse + 0.41 * sheen) * (0.33 + 0.68 * material);
        surface += pigment(-0.119) * (0.16 + rim + 1.17 * vessel * marrow);
        surface += (pigment(0.015) + vec3(0.33)) * (0.36 + 0.16) * vessel * marrow * material;
        surface += vec3(0.79 * specular + 0.86 * specular * specular) * rough;
        surface += pigment(0.46) * 0.51 * rim * (1.0 - material);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.y + 0.27 * reflection.x - 0.38;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(21.0 * reflection.x) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(0.011) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        float tendon = 17.0 * pos.x + TAU * pos.z + 0.76 * sin(19.0 * pos.y);
        float pore = 0.5 + 0.5 * cos(4.0 * tendon + 3.1 * sin(5.0 * tendon - 30.0 * mark));
        float crack = bell(41.0 * cell(tendon / TAU + 0.043 * pore));
        surface *= 1.0 - (0.17 * pore + 0.28 * crack) * textureAmt;
        surface += pigment(-0.081) * vessel * (0.27 + 1.4 * crack) * (1.0 - material);
        float axis = pos.z * TAU / 8.0;
        vec2 spineXY = pos.xy - vec2((0.29 + 0.19 * 0.24) * sin(axis), 0.15 * sin(2.0 * axis));
        float cage = smoothstep(1.24, 1.49, length(spineXY));
        float facet = angleOf(spineXY);
        float stria = sin(29.0 * facet + 6.7 * mark + 1.73 * cos(13.0 * facet));
        float pit = bell(17.0 * cell(2.0 * mark + 0.17 * stria));
        float lace = bell(14.0 * cell(4.0 * pos.z + 0.21 * sin(17.0 * facet)));
        float scar = (0.46 * pit + 0.32 * lace) * (1.0 - smoothstep(0.011, 0.042, bevelWidth));
        surface *= (0.81 - 0.39 * cage) * (1.0 - scar);
        surface += pigment(-0.46) * (0.19 + 1.3 * cage) * (0.54 * rim + lace * 0.46);
        surface += vec3(0.96, 0.78, 0.42) * pit * (0.16 + 0.59 * vessel) * material;
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(-0.044) + vec3(0.42)) * (0.68 + 1.46 * 0.16);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        float layerIndex = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.245 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.245;
        float dustRadius = 0.0041 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        float focus = dustRadius / (dustRadius + spread);
        float dist = (length(speck)) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.54, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
