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

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 4; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Slip beneath the hanging vaults. The aisle moves with the foot of each pier.
    float advance = (10.0 * t + 1.4 * sin(3.0 * t)) / TAU;
    vec2 drift = vec2(0.156 * sin(2.0 * t), 0.091 * sin(3.0 * t) + 0.066);
    vec2 eye = rot(p - drift, 0.081 * cos(2.0 * t));
    float aisle = bell(2.9 * eye.x) * bell(13.0 * eye.y);
    col = pigment(0.083) * (0.038 + 0.74 * aisle);
    col += (pigment(-0.448) + vec3(0.47)) * bell(28.0 * eye.x) * bell(7.4 * eye.y);
    for (int i = 0; i < 7; i++) {
        float z = (6.0 - float(i) + fract(-advance)) / 7.0;
        float gate = smoothstep(0.0, 0.129, z) * (1.0 - smoothstep(0.79, 1.0, z));
        float hinge = 1.0 + 0.089 * sin(3.0 * t - 7.0 * z) + 0.125 * bass;
        vec2 ray = rot(eye, (0.107 + 0.221 * mid) * sin(2.0 * t + 5.7 * z));
        vec2 pitch = vec2(0.24 * sin(t + z * 4.1),0.13 * cos(2.0 * t - z * 4.7));
        float denom = max(0.54,1.0 + dot(pitch,ray));
        vec2 plane = ray * exp(4.45 * z - 1.51) / denom;
        vec2 sway = vec2(0.201 * sin(2.0 * t + 6.7 * z), 0.077 * sin(t - 7.0 * z));
        vec2 q = vec2(abs(plane.x + sway.x) / hinge, plane.y + sway.y);
        float spring = 0.142 + 0.066 * cos(3.0 * t - 4.0 * z);
        float arch = length(vec2(q.x + 0.31, max(0.0, q.y + spring))) - 0.973;
        float lit = 6.0 * q.y + 7.0 * q.x - 3.0 * t;
        float rib = abs(arch) - 0.067;
        float shade = 0.23 + 0.77 * ridge(cos(lit));
        vec3 frame = enamel(rib, 0.019, -0.466, lit);
        vec2 rear = plane + (pitch + ray) * 0.316 / denom + sway;
        float deep = length(vec2(abs(rear.x) / hinge + 0.31,max(0.0,rear.y + spring))) - 0.973;
        float bound = max(min(arch,deep) - 0.1,-max(arch,deep) - 0.089);
        float depth = clamp((abs(arch) - 0.089) / max(abs(deep - arch),0.00001),0.0,1.0);
        float side = 1.0 - smoothstep(-0.015,0.006,bound);
        vec2 hit = mix(q,vec2(abs(rear.x) / hinge,rear.y),depth);
        float grout = smoothstep(0.37,0.5,abs(cell(5.83 * (hit.x - hit.y))));
        float trim = bell(16.0 * (depth - 0.74));
        float facing = sqrt(max(0.0,1.0 - 107.0 * arch * arch));
        vec3 marble = pigment(-0.387) * (0.11 + 0.37 * facing + 0.28 * shade) * (1.0 - 0.69 * depth) * (1.0 - 0.8 * grout);
        marble += pigment(0.078) * (0.49 + shade) * trim;
        frame += side * marble + pigment(0.078) * bell(13.0 * arch) * (0.31 + 1.1 * shade);
        frame += neon(arch, 0.004 + 0.006 * treble, 0.16) * (0.41 + shade);
        float stud = length(vec2(arch, cell((q.y + 0.79 * q.x) * 9.0) * 0.131));
        frame += neon(stud, 0.011, -0.421) * shade;
        vec2 rosette = q - vec2(0.71, -spring - 0.122);
        vec3 gemN = vec3(rosette,sqrt(max(0.0,0.0256 - dot(rosette,rosette)))) / 0.16;
        rosette *= 0.98 + 0.64 * gemN.z;
        float rose = length(gemN.xy) * 0.16;
        float spoke = cos(8.0 * angleOf(rosette) + 2.0 * t - 6.0 * z);
        float glass = 1.0 - smoothstep(0.131, 0.174, rose);
        vec3 jewel = pigment(0.26 + 0.094 * spoke + 0.051 * gemN.z) * (0.084 + 0.48 * gemN.z + 0.47 * spoke * spoke);
        jewel += vec3(2.48 * ridge(dot(gemN,vec3(-0.464,0.577,0.67))));
        frame = mix(frame,jewel,glass);
        frame += neon(rose - 0.15, 0.006, -0.477) + neon(rose - 0.079 - 0.043 * spoke, 0.005, -0.113);
        frame += (pigment(-0.447) + vec3(0.45)) * bell(rose * 36.0) * (1.49 + treble);
        // Inset lancets in the spandrels and divide the glass with crossing lead.
        vec2 pane = vec2(abs(q.x - 0.842), q.y - 0.227);
        float lancet = max(length(vec2(pane.x + 0.086, max(0.0, pane.y))) - 0.193, -pane.y - 0.193);
        float fill = 1.0 - smoothstep(-0.019, 0.0, lancet);
        float lead = cos(41.0 * pane.x) * cos(33.0 * pane.y);
        vec3 glassLight = pigment(0.26 + 0.166 * lead) * (0.35 + 0.43 * shade + 0.29 * lead);
        frame += glass * pigment(0.15) * bell(17.0 * (rose - 0.118)) * ridge(spoke) * 1.82;
        frame += fill * glassLight * smoothstep(0.05, 0.39, abs(lead));
        frame += 0.46 * neon(lancet, 0.006, -0.478);
        float foot = max(abs(q.x - 0.674) - 0.139, abs(q.y + 0.589) - 0.047);
        frame += neon(foot, 0.006, -0.431) * (0.18 + shade);
        float cutoff = smoothstep(-0.724, -0.651, q.y);
        float slab = max(abs(q.y + 0.677) - 0.029, q.x - 0.77);
        float path = max(abs(q.x - 0.376) - 0.013, abs(q.y + 0.766) - 0.135);
        vec3 floorLight = neon(slab, 0.006, 0.082) * (0.26 + 0.65 * bell(5.1 * q.x));
        floorLight += neon(path, 0.004, -0.476) * 0.7;
        float spandrel = max(max(pane.x - 0.146,abs(pane.y) - 0.227),-arch + 0.066);
        float cornice = 1.0 - smoothstep(-0.011,0.002,spandrel);
        frame += cornice * (1.0 - fill) * (0.091 + 0.64 * bell(81.0 * (lancet - 0.016))) * pigment(-0.443);
        float floorStep = max(max(min(q.y,rear.y) + 0.641,-max(q.y,rear.y) - 0.702),q.x - 0.77);
        float stone = 1.0 - smoothstep(-0.006,0.007,floorStep);
        floorLight += pigment(0.071) * stone * (0.067 + 0.27 * ridge(cos(q.x * 37.0)));
        float housing = max(stone,max(cornice,max(glass,side)) * cutoff);
        col *= 1.0 - gate * 0.93 * housing;
        col += gate * (1.17 - z) * (frame * cutoff + floorLight);
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            float layerNo = floor(fract((7.0 * z + advance + 0.25) / 10.0) * 10.0);
            vec2 dustGrid = plane * 6.4 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
            vec3 tileSeed = vec3(floor(dustGrid), layerNo);
            vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
            vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
            float radiusDust = 0.034 * (0.43 + 0.86 * flicker.z);
            float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            float profile = (length(speck)) / (radiusDust + blur);
            float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            float twinkle = smoothstep(0.55, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.46) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }
    col += pigment(-0.049) * bell(3.5 * eye.x) * bell(3.8 * eye.y) * 0.15;

    // A vanishing point shared with the nave keeps the incandescent tiles under the piers.
    float run = 0.57 / max(0.063, -eye.y);
    vec2 tiles = vec2(eye.x * run, 1.31 * run + advance);
    float blurFloor = 1.0 - smoothstep(0.11, 0.63, length(fwidth(tiles)));
    vec2 edging = abs(fract(tiles * vec2(2.47, 1.0)) - vec2(0.5));
    float marble = densityAt(vec2(tiles.x * 2.02, 0.9301 * run + 0.5 * cos(2.0 * t)));
    float reflection = bell(3.64 * (abs(tiles.x) - 0.69 + 0.083 * sin(43.0 * marble + t)));
    float gilding = bell(42.0 * (max(edging.x, edging.y) - 0.42));
    float beam = bell(6.9 * tiles.x) * (0.29 + 0.29 * cos(14.0 * marble - 3.0 * t));
    vec3 glassFloor = pigment(-0.45) * (0.039 + 0.56 * reflection + 0.48 * gilding * blurFloor);
    glassFloor += pigment(0.083) * (beam + 0.26 * marble + (0.09 + 0.2 * treble) * gilding * blurFloor);
    float pavement = smoothstep(0.065, 0.28, -eye.y) * (1.0 - smoothstep(0.49, 0.82, abs(tiles.x)));
    col = mix(col, glassFloor * (0.52 + marble), 0.75 * pavement);
    float incense = vaporAt(eye * vec2(2.0, 1.4) + vec2(sin(t), 0.41 * cos(2.0 * t)));
    col += pigment(0.16) * bell(14.0 * (abs(eye.x + 0.092 * sin(t)) + eye.y * 0.4 - 0.41)) * incense * 0.29;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
