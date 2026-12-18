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
    float z = TAU * atPoint.z;
    vec2 offset = vec2(0.244 * cos(z / 6.0), 0.194 * sin(z / 6.0));
    vec2 q = atPoint.xy - offset;
    float a = angleOf(q);
    float r = length(q);
    float curl = 7.0 * a + z / 3.0 + (0.74 + 0.88 * mid) * sin(z / 6.0 + t);
    float ridgeWave = cos(curl);
    float pulseWave = cos(z + 0.72 * ridgeWave);
    float constrict = 0.09 * cos(z / 2.0 - 2.0 * t);
    float lumen = 0.95 - 0.145 * bass + 0.127 * ridgeWave + 0.062 * pulseWave + constrict;
    float d = (lumen - r) * 0.41;
    // Seed chambers form in the furrows between the turning flutes.
    vec2 pocket = vec2(cell(curl / TAU - 0.5) * 0.68, cell(atPoint.z + 0.034 * ridgeWave));
    float chamber = length(vec3(pocket, r - 0.731 + 0.108 * bass)) - 0.107;
    float halo = length(vec2(length(pocket) - 0.153, r - 0.746 + 0.106 * bass)) - 0.021;
    d = min(d, min(chamber, halo) * 0.61);
    float mark = 0.53 * ridgeWave + 0.146 * sin(z - curl) + 0.19 * pulseWave;
    return vec3(d, mark, 0.5 + 0.5 * ridgeWave);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float run = (12.0 * t + 1.25 * sin(3.0 * t)) / TAU;
    vec2 orbit = vec2(cos(TAU * run / 6.0), sin(TAU * run / 6.0));
    vec3 origin = vec3(0.35 * orbit, run);
    vec2 view = p + vec2(-orbit.y, orbit.x) * 0.193 - orbit * 0.11;
    vec3 rd = normalize(vec3(view, 1.15));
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
        float stride = max(0.34 * pixel, hit.x * 0.94);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.32 * travel);
    col = pigment(0.088) * (0.02 + 0.47 * haze * glow);
    col += pigment(0.168) * 0.39 * bell(length(view + orbit * 0.13) * 4.6) * (1.0 - fog);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(0.63 * sin(2.0 * t), -0.76, -0.58));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(6.7 * (reflection.y - 0.51));
        float mark = hit.y;
        float material = hit.z;
        float width = 0.023 + 0.019 * treble;
        float span = width + 1.16 * pixel / max(facing, 0.24);
        float seam = bell(cell(mark * 1.82 + 0.21) / span) * width / span;
        float grain = ridge(cos(mark * 61.0 + 3.0 * sin(18.0 * mark)));
        float vein = grain * (1.0 - smoothstep(0.006, 0.018, pixel));
        float patina = smoothstep(0.1, 0.75, material);
        float wave = ridge(cos(TAU * pos.z / 3.0 + 2.0 * t + 1.66 * mark));
        vec3 surface = mix(pigment(0.194), pigment(0.048), patina) * (0.17 + diffuse + 0.26 * sheen);
        surface *= 0.72 + 0.42 * vein + 0.38 * wave;
        surface += pigment(-0.074) * (0.21 * material + rim + 0.66 * wave);
        surface += (pigment(-0.229) + vec3(0.31)) * (0.48 + 1.76 * wave) * seam;
        surface += vec3(0.36 * sheen * sheen + 1.85 * specular * specular);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.y - 0.142 * reflection.z - 0.37;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(36.0 * reflection.x) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(0.051) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        float rings = 3.0 * pos.z + 0.13 * sin(13.1 * pos.x - 2.2 * mark);
        float scales = bell(cell(rings) / (0.037 + bevelWidth * 2.9));
        float speckle = ridge(cos(37.0 * pos.y + 13.0 * mark + 1.1 * cos(TAU * rings)));
        surface *= 1.0 - 0.25 * scales;
        surface += pigment(-0.179) * (0.23 + 1.02 * wave) * speckle * (0.32 + 1.2 * scales);
        float axial = TAU * pos.z;
        vec2 stalk = pos.xy - vec2(0.244 * cos(axial / 6.0), 0.194 * sin(axial / 6.0));
        float angle = angleOf(stalk);
        float trace = 7.0 * angle + axial / 3.0 + (0.74 + 0.88 * mid) * sin(axial / 6.0 + t);
        vec2 chamber = vec2(cell(trace / TAU - 0.5) * 0.68, cell(pos.z + 0.034 * cos(trace)));
        float radius = length(chamber);
        float seamLight = bell(83.0 * (radius - 0.151));
        float filament = ridge(cos(6.0 * angleOf(chamber) + 13.0 * radius));
        float heat = 0.63 + 0.37 * cos(axial / 3.0 + 4.0 * t);
        float vessel = bell(10.6 * radius);
        surface *= 0.774 - 0.127 * vessel;
        surface += pigment(-0.277) * (seamLight * 0.86 + vessel * (0.76 + 0.93 * filament)) * heat;
        surface += (pigment(-0.187) + vec3(0.63)) * bell(32.0 * radius) * (0.61 + 0.86 * heat);
        surface += pigment(0.158) * 0.37 * rim * (0.34 + filament);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(-0.134) + vec3(0.42)) * (0.68 + 1.46 * treble);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        float layerIndex = floor(fract((planeZ + 0.25) / 12.0) * 12.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.223 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.223;
        float dustRadius = 0.0047 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        float focus = dustRadius / (dustRadius + spread);
        float dist = (abs(speck.x) + abs(speck.y)) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.43, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
