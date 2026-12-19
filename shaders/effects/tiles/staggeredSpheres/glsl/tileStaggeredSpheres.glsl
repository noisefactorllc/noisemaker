#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Linear Display P3 to linear sRGB (D65).
vec3 nmP3Linear(vec3 c) {
    return vec3(dot(c.rg, vec2(1.22493995, -0.224940095)),
                dot(c.rg, vec2(-0.042056822, 1.04205693)),
                dot(c, vec3(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
vec3 nmP3ToWorking(vec3 c) {
    vec3 m = abs(c);
    vec3 decoded = sign(c) * mix(pow((m + vec3(0.055)) / 1.055, vec3(2.4)), m / 12.92, lessThanEqual(m, vec3(0.04045)));
    vec3 rgb = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * mix(1.055 * pow(m, vec3(1.0 / 2.4)) - vec3(0.055), m * 12.92, lessThanEqual(m, vec3(0.0031308)));
}

// Extend the highlight shoulder smoothly above diffuse white.
vec3 nmHighlight(vec3 light) {
    vec3 excess = max(light - vec3(1.0), vec3(0.0));
    return sqrt(vec3(1.0) + excess * (excess / (vec3(1.0) + excess))) - vec3(1.0);
}


uniform vec2 fullResolution;
uniform vec2 tileOffset;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float shape;
uniform float relief;
uniform float motion;
uniform float hueRotation;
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


const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float px() {
    return 2.0 / (fullResolution.y * zoom);
}

vec2 rot(vec2 p, float a) {
    return cos(a) * p + sin(a) * vec2(-p.y, p.x);
}

float box2(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
}

float aa(float dist, float width) {
    float w = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec4 packedSphere(vec2 id, float tier, float t) {
    float wave = 2.0 * t + 1.431 * id.x - 1.073 * id.y + 1.46 * cos(t - 1.08 * length(id));
    float radius = 0.446 + 0.016 * cos(wave);
    float height = 0.231 * travelAmount() * sin(wave) + 0.054 * cos(t + 2.3 * id.y);
    if (tier == 1.0) {
        radius = 0.111 + 0.099 * shape + 0.018 * cos(wave + t);
        height = 0.067 - 0.412 * travelAmount() * sin(wave);
    }
    if (tier == 2.0) {
        radius = 0.421;
        height = -1.24;
    }
    return vec4(id, height, radius);
}

vec3 sphereDye(vec2 id, float tier, float t) {
    float wave = pulse(1.431 * id.x - 1.073 * id.y + 2.0 * t);
    float pat = fract((id.x + 2.0 * id.y) / 3.0 + 0.17);
    vec3 base = mix(vec3(0.012, 0.063, 0.131), vec3(0.017, 0.713, 0.629), wave);
    if (pat > 0.60) { base = mix(vec3(0.581, 0.194, 0.128), vec3(1.41, 0.926, 0.613), wave); }
    if (tier == 1.0) { base = mix(vec3(1.13, 0.129, 0.024), vec3(1.41, 0.617, 0.063), wave); }
    return base;
}

vec3 pattern(vec2 p, float t) {
    float swing = travelAmount() * (0.13 * sin(t));
    float sway = travelAmount() * (0.86 + 0.14 * cos(2.0 * t));
    vec2 panel = rot(p, 0.59 + 0.252 * swing);
    vec2 tilt = vec2(0.181 + 0.226 * sway, -0.259 + 0.151 * swing);
    vec3 view = normalize(vec3(tilt, 1.0));
    vec3 right = normalize(vec3(1.0, 0.0, -tilt.x));
    vec3 up = cross(view, right);
    vec3 origin = 2.29 * (right * panel.x + up * panel.y);
    if (rigChanged()) {
        vec3 filmRight = normalize(rigDirection(right, right, up, -view));
        vec3 normalView = -rigDirection(-view, right, up, -view);
        // Keep the projected footprint within the cells tested by the analytic solver.
        tilt = normalView.xy / max(max(0.0001, normalView.z), length(normalView.xy) / 1.25);
        vec3 rigView = normalize(vec3(tilt, 1.0));
        vec3 filmX = normalize(filmRight - rigView * dot(filmRight, rigView) + 0.000001 * right);
        vec3 filmY = cross(rigView, filmX);
        vec3 centerEye = rigOrigin(view * 2.0, right, up, -view, 2.0);
        origin = centerEye + rigFov() * (filmX * dot(origin, right) + filmY * dot(origin, up));
        view = rigView;
    }
    vec2 drift = vec2(0.74 * swing, 0.53 * sway + 0.046 * travelAmount() * sin(2.0 * t));
    vec2 baseXY = origin.xy - origin.z * tilt + drift;
    float w = max(0.00015, px() * 1.52);
    vec4 ball = vec4(0.0);
    float zHit = -3.0;
    float depth = 0.0;
    float coverage = 0.0;
    // At each layer's mean depth the sphere and its excursion project less
    // than one pitch along either axis. Test all four bracketing sites.
    for (int layer = 0; layer < 3; layer++) {
        float tier = float(layer);
        float shifted = min(tier, 1.0);
        float bed = min(0.0, 1.0 - tier) * 1.24;
        vec2 offset = vec2(0.5 * shifted);
        vec2 cellId = floor(baseXY + tilt * bed - offset) + offset;
        for (int j = 0; j < 4; j++) {
            vec2 id = cellId + vec2(fract(0.5 * float(j)) * 2.0, floor(0.5 * float(j)));
            vec4 b = packedSphere(id, tier, t);
            vec3 delta = b.xyz - vec3(baseXY, 0.0);
            float projection = dot(delta, view);
            vec3 radial = delta - projection * view;
            float r2 = dot(radial, radial);
            float chord = b.w * b.w - r2;
            if (chord >= -2.0 * b.w * w) {
                float z = view.z * (projection + sqrt(max(chord, 0.0)));
                if (z > zHit) {
                    ball = b;
                    depth = tier;
                    zHit = z;
                    coverage = aa(sqrt(r2) - b.w, w);
                }
            }
        }
    }
    vec3 ground = vec3(0.008, 0.012, 0.029);
    if (zHit < -2.0) { return sqrt(ground); }
    vec3 pos = vec3(baseXY + zHit * tilt, zHit);
    vec3 n = normalize(pos - ball.xyz);
    vec3 mirror = reflect(-view, n);
    vec3 sun = normalize(vec3(-0.673 + 0.191 * swing, 0.682, 0.92));
    vec3 base = sphereDye(ball.xy, depth, t);
    float exposure = 1.0;
    float occlusion = 0.0;
    float reflectionDepth = 0.0;
    vec3 reflected = vec3(0.0);
    // Integrate the solid angles of nearby spheres for contact and reflections.
    for (int layer = 0; layer < 2; layer++) {
        float tier = float(layer);
        vec2 offset = vec2(0.5 * tier);
        vec2 corner = floor(pos.xy - offset) + offset;
        for (int j = 0; j < 4; j++) {
            vec2 id = corner + vec2(fract(0.5 * float(j)) * 2.0, floor(0.5 * float(j)));
            vec4 b = packedSphere(id, tier, t);
            vec3 diff = b.xyz - pos;
            float dist = max(length(diff), 0.001);
            vec3 dir = diff / dist;
            float width = b.w / dist;
            float facing = dot(dir, n);
            float visible = smoothstep(-0.93, 0.08, facing);
            float cover = max(0.0, 1.0 - width * width);
            float cut = sqrt(cover);
            float shadow = smoothstep(cut - 0.131, cut + 0.043, dot(dir, sun));
            exposure *= 1.0 - 0.92 * shadow * visible;
            occlusion += width * width * max(0.0, facing + 0.28 * width);
            float shine = visible * smoothstep(cut - 0.039, cut + 0.022, dot(dir, mirror));
            reflected += shine * sphereDye(id, tier, t);
            reflectionDepth += shine;
        }
    }
    float fine = 1.0 - step(0.5, abs(depth - 1.0));
    float facing = max(0.0, dot(view, n));
    float fresnel = (1.0 - facing) * (1.0 - facing);
    float shade = 0.051 + 0.96 * exposure * max(0.0, dot(n, sun));
    float contact = 1.0 / (1.0 + 1.56 * occlusion);
    float lobe = max(0.0, dot(sun, mirror));
    float strip = bell(6.73 * (mirror.y + 0.213 * mirror.x - 0.481));
    float glass = smoothstep(0.02, 0.27, mirror.z) * strip;
    float softbox = aa(box2(mirror.xy - vec2(0.439, 0.289), vec2(0.087, 0.259)), 0.046);
    float edgeLight = bell(11.0 * (mirror.x + 0.87));
    float glint = lobe * lobe * lobe * lobe;
    glint *= glint;
    glint *= glint;
    vec3 studio = vec3(1.0, 0.863, 0.627) * (0.31 * glass + exposure * 2.46 * glint * glint);
    studio += vec3(0.438, 0.71, 1.0) * (1.07 * softbox + 0.53 * edgeLight);
    studio += vec3(0.101, 0.283, 0.368) * smoothstep(-0.7, 0.06, mirror.y);
    vec3 reflection = mix(studio, reflected / max(reflectionDepth, 1.0), min(0.798, reflectionDepth));
    vec3 color = base * mix(0.64, shade, relief);
    color += relief * reflection * (vec3(0.221 + 0.867 * fresnel) + base * (0.59 + 0.37 * fine));
    color *= mix(1.0, contact, relief);
    color *= mix(1.0, 0.191, step(1.5, depth));
    vec3 mapped = vec3(1.0) - exp(-1.53 * mix(ground, color, coverage));
    if (nmExtendedColor) {
        return sqrt(max(mapped, vec3(0.0))) + nmHighlight(1.53 * mix(ground, color, coverage));
    }
    return sqrt(max(mapped, vec3(0.0)));
}

void main() {
    vec2 p = (2.0 * (gl_FragCoord.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    float t = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    vec3 color = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    vec3 axis = vec3(0.57735026919);
    float a = TAU * (hueRotation / 360.0);
    vec3 shifted = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { fragColor = vec4(nmP3ToWorking(shifted), 1.0); return; }
    fragColor = vec4(clamp(shifted, vec3(0.0), vec3(1.0)), 1.0);
}
