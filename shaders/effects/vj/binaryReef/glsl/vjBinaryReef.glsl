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

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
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
    float z = atPoint.z * TAU;
    float tide = 0.177 * sin(z / 6.0) + 0.083 * cos(2.7 * atPoint.x + z / 3.0);
    vec2 q = atPoint.xy - vec2(0.0, tide);
    // Bound the two lips and the highest coral rim before evaluating either surface.
    float waterGap = 0.453 - abs(q.y);
    float crownGap = q.y + 0.296;
    if (waterGap > 0.083 && crownGap > 0.134) {
        return vec3(min(waterGap, 0.78 * crownGap), 0.0, 0.0);
    }
    float lip = 0.54 - abs(q.y) + 0.087 * sin(3.26 * q.x + z);
    float d = 1.0;
    if (q.y < -0.092) {
        // A cup and its stem share the same radial profile.
        vec2 bedCell = vec2(cell(q.x * 1.47 + 0.071 * sin(z + 3.0 * q.y + q.x * 2.1)), cell(atPoint.z));
        float crown = q.y + 0.429 + 0.061 * cos(3.6 * q.x + z / 3.0);
        float radius = length(bedCell);
        float stalk = radius - 0.036 - 0.024 * bell(15.2 * crown);
        float cup = abs(radius - 0.071 - 0.47 * crown) - 0.017;
        float polyp = max(cup, abs(crown) - 0.072);
        float sprout = max(stalk, abs(crown + 0.223) - 0.219);
        d = 0.55 * min(polyp, sprout);
        if (d < lip && d > 0.065) { return vec3(d, 0.0, 0.0); }
    }
    vec3 v = vec3(4.12 * q.x + 0.62 * sin(t), 4.36 * q.y, z);
    vec3 s = sin(v);
    vec3 c = cos(v);
    float pores = dot(s, c.yzx);
    float cavity = (abs(pores) - 0.32 - 0.194 * bass) * 0.087;
    float bevel = max(0.078 - abs(lip - cavity), 0.0);
    float reef = max(lip, cavity) + 3.2 * bevel * bevel;
    d = min(d, reef);
    float mark = 0.36 * q.x + 0.19 * c.z - 0.21 * s.y + 0.12 * pores;
    return vec3(d, mark, smoothstep(-0.077, 0.03, cavity - lip));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float run = (12.0 * t + 1.26 * sin(2.0 * t)) / TAU;
    vec2 swim = vec2(0.75 * sin(2.0 * t), 0.17 * sin(run * TAU / 6.0) + 0.08 * cos(3.0 * t));
    vec3 origin = vec3(swim, run);
    vec2 view = rot(p, 0.32 * cos(2.0 * t) - 0.19 + 0.35 * mid) - 0.28 * swim;
    vec3 rd = normalize(vec3(view, 1.21));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    // The nearest crown clears the camera by at least 0.133 in tide space.
    float travel = 0.11;
    float haze = 0.0;
    float pixel = 0.0;
    vec3 pos = vec3(0.0);
    vec3 hit = vec3(1.0);
    for (int i = 0; i < 47; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.675 * pixel || travel > 8.96) { break; }
        float stride = max(0.34 * pixel, hit.x * 0.91);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.338 * travel) * (1.0 - smoothstep(7.54, 8.96, travel));
    float shoal = bell(7.8 * view.y);
    float shaft = ridge(cos(13.0 * view.x + 5.0 * view.y + 1.3 * sin(2.0 * t)));
    col = pigment(0.159) * (0.074 + 0.42 * haze * glow);
    col += pigment(0.065) * (0.34 + shaft * 0.33) * shoal * (1.0 - fog);
    if (travel < 8.96 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.675, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(6.7 * (reflection.y - 0.51));
        float mark = hit.y;
        float material = hit.z;
        float bank = smoothstep(-0.28, 0.28, pos.y);
        float span = 0.018 + 0.018 * treble;
        float width = span + 1.5 * pixel / max(facing, 0.28);
        float line = bell(cell(mark * 2.24) / width) * span / width;
        float cellLight = 0.5 + 0.5 * sin(TAU * pos.z / 3.0 - 2.0 * t + 4.0 * mark);
        float lattice = 0.54 + 0.46 * cos(12.7 * pos.x + 11.1 * pos.y + TAU * pos.z + t);
        float bubbles = ridge(lattice) * ridge(cellLight);
        vec3 coral = mix(pigment(-0.39), pigment(0.086), bank);
        vec3 mineral = mix(pigment(-0.266), pigment(-0.053), bank);
        vec3 surface = coral * (0.16 + 0.82 * diffuse + 0.54 * rim + 0.36 * cellLight);
        surface *= 1.13 - 0.52 * material;
        surface += mineral * (0.19 + 0.71 * sheen + rim + 1.6 * line) * (0.23 + cellLight);
        surface += (mineral + vec3(0.82)) * bubbles * (0.46 + 2.27 * treble);
        surface += vec3(0.68 * specular) + pigment(0.12) * 0.19 * rim;

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.x + 0.32 * reflection.z - 0.24;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(19.0 * reflection.y) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.082) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        float shell = 5.0 * pos.x + 4.0 * pos.y + 0.21 * cos(2.0 * TAU * pos.z - 4.0 * mark);
        vec2 reefCell = vec2(cell(shell), cell(4.0 * pos.z + 0.21 * sin(8.0 * mark)));
        float polyp = bell((length(reefCell) - 0.16) / (0.036 + 1.9 * bevelWidth));
        float flash = bell(length(reefCell) * 9.4);
        surface += mineral * (polyp + flash * 1.8) * (0.16 + cellLight) * (1.0 - smoothstep(0.01, 0.027, bevelWidth));
        float coralZ = TAU * pos.z;
        float y = pos.y - 0.177 * sin(coralZ / 6.0) - 0.083 * cos(2.7 * pos.x + coralZ / 3.0);
        vec2 bedCell = vec2(cell(pos.x * 1.47 + 0.071 * sin(coralZ + 3.0 * y + pos.x * 2.1)), cell(pos.z));
        float crown = y + 0.429 + 0.061 * cos(3.6 * pos.x + coralZ / 3.0);
        float tip = length(vec3(bedCell, crown));
        float lamp = 1.0 - smoothstep(0.127, 0.161, tip);
        float stem = (1.0 - smoothstep(0.061, 0.097, length(bedCell))) * (1.0 - bank);
        float bristle = ridge(cos(57.0 * bedCell.x + 18.0 * y));
        float larva = bell(121.0 * (crown - 0.066));
        surface *= 0.76 - 0.18 * stem - 0.21 * lamp;
        surface += (pigment(0.209) + vec3(0.31)) * (0.11 + 0.39 * bristle) * stem;
        surface += (pigment(-0.233) + vec3(0.43)) * lamp * (0.13 + 0.98 * larva + 0.19 * cellLight);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(-0.06) + vec3(0.42)) * (0.68 + 1.46 * treble);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        if (depth >= travel * rd.z) { break; }
        float layerIndex = floor(fract((planeZ + 0.25) / 12.0) * 12.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.143 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.143;
        float dustRadius = 0.0044 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        if (max(abs(speck.x), abs(speck.y)) >= 1.25 * (dustRadius + spread)) { continue; }
        float focus = dustRadius / (dustRadius + spread);
        float dist = (length(speck)) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.28, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
