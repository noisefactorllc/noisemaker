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


const float TAU = 6.28318530718;

const float PI = 3.14159265359;
float px() {
    return 2.0 / (fullResolution.y * zoom);
}

vec2 rot(vec2 p, float a) {
    return cos(a) * p + sin(a) * vec2(-p.y, p.x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

vec2 wrap2(vec2 p) {
    return fract(p + vec2(0.5)) - vec2(0.5);
}

float hash21(ivec2 id) {
    uint x = uint(id.x) * 1597334677u + uint(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float noise2(vec2 p) {
    ivec2 a = ivec2(floor(p));
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float b = mix(hash21(a), hash21(a + ivec2(1, 0)), u.x);
    float c = mix(hash21(a + ivec2(0, 1)), hash21(a + ivec2(1)), u.x);
    return mix(b, c, u.y);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
}

float angleOf(vec2 p) {
    return atan(p.y, p.x + 0.0000001);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec2 honey(vec2 p) {
    vec2 period = vec2(1.0, 1.73205081);
    vec2 a = wrap2(p / period) * period;
    vec2 b = (fract(p / period) - vec2(0.5)) * period;
    if (dot(a, a) < dot(b, b)) { return a; }
    return b;
}

float honeyEdge(vec2 p) {
    vec2 q = abs(p);
    return max(q.x, dot(q, vec2(0.5, 0.8660254))) - 0.5;
}

vec3 vertexAt(vec2 id, float t) {
    float wave = 1.679 * id.x + 0.786 * id.y - 2.0 * t + 1.48 * sin(t + 1.63 * id.y - 0.85 * id.x);
    float height = 0.201 + 0.39 * shape + 0.241 * pulse(wave);
    vec2 wobble = 0.062 * travelAmount() * vec2(cos(wave + t), sin(2.0 * wave - id.x));
    return vec3(wobble, height);
}

vec3 gemColor(float h) {
    vec3 c = vec3(0.5) + 0.5 * cos(TAU * (vec3(h) + vec3(0.0, -0.33333, 0.33333)));
    return c * c + vec3(0.034, 0.013, 0.093);
}

vec3 pattern(vec2 p, float t) {
    float swing = travelAmount() * (0.17 * sin(t));
    float sway = travelAmount() * (0.93 + 0.07 * cos(2.0 * t));
    vec2 tilt = 0.416 * vec2(cos(0.61 + 0.56 * swing), sin(0.61 + 0.56 * swing));
    vec3 view = normalize(vec3(tilt, 1.0));
    vec3 right = normalize(vec3(1.0, 0.0, -tilt.x));
    vec3 up = cross(view, right);
    vec2 imageUV = rot(p, -0.289 + 0.196 * sway);
    vec3 origin = 2.117 * (imageUV.x * right + imageUV.y * up);
    if (rigChanged()) {
        vec3 filmRight = normalize(rigDirection(right, right, up, -view));
        vec3 normalView = -rigDirection(-view, right, up, -view);
        // Keep the projected footprint within the cells tested by the analytic solver.
        tilt = normalView.xy / max(max(0.0001, normalView.z), length(normalView.xy) / 0.50);
        vec3 rigView = normalize(vec3(tilt, 1.0));
        vec3 filmX = normalize(filmRight - rigView * dot(filmRight, rigView) + 0.000001 * right);
        vec3 filmY = cross(rigView, filmX);
        vec3 centerEye = rigOrigin(view * 2.0, right, up, -view, 2.0);
        origin = centerEye + rigFov() * (filmX * dot(origin, right) + filmY * dot(origin, up));
        view = rigView;
    }
    vec2 baseXY = origin.xy - origin.z * tilt + vec2(0.841 * swing, 0.697 * sway);
    vec2 rayFoot = honey(baseXY);
    vec2 id = baseXY - rayFoot;
    vec3 peak = vertexAt(id, t);
    float zHit = 2.0;
    float second = 2.0;
    vec3 normal = vec3(0.0, 0.0, 1.0);
    // The apex projects strictly inside its own hexagon even at maximum tilt.
    // Intersect the six half-spaces from the footprint in the base plane.
    for (int i = 0; i < 6; i++) {
        vec2 axis = rot(vec2(1.0, 0.0), float(i) * PI / 3.0);
        float span = 0.5 - dot(axis, peak.xy);
        float z = peak.z * (0.5 - dot(axis, rayFoot)) / (span + peak.z * dot(axis, tilt));
        if (z < zHit) {
            second = zHit;
            zHit = z;
            normal = normalize(vec3(axis * peak.z, span));
        } else {
            second = min(second, z);
        }
    }
    vec2 uv = rayFoot + zHit * tilt;
    vec3 sunRay = vec3(-1.11 + 0.22 * swing, 0.479 + 0.318 * sway, 1.0);
    vec3 key = normalize(sunRay);
    vec3 mirror = reflect(-view, normal);
    float shadow = 1.0;
    float cavity = 0.0;
    // Clip the path to the light against the adjacent pyramids.
    for (int j = 0; j < 6; j++) {
        vec2 offset = rot(vec2(1.0, 0.0), float(j) * PI / 3.0);
        vec3 adjacent = vertexAt(id + offset, t);
        vec3 toTip = vec3(offset + adjacent.xy - uv, adjacent.z - zHit);
        cavity += max(0.0, dot(normal, toTip)) / (0.19 + dot(toTip, toTip));
        if (dot(offset - uv, sunRay.xy) > -0.07 && adjacent.z > zHit - 0.05) {
            float first = 0.0;
            float last = adjacent.z - zHit;
            for (int i = 0; i < 6; i++) {
                vec2 axis = rot(vec2(1.0, 0.0), float(i) * PI / 3.0);
                float span = 0.5 - dot(axis, adjacent.xy);
                float den = span + adjacent.z * dot(axis, sunRay.xy);
                float num = adjacent.z * (0.5 - dot(axis, uv - offset)) - span * zHit;
                if (den < 0.0) {
                    first = max(first, num / min(-0.00001, den));
                } else {
                    last = min(last, num / max(0.00001, den));
                }
            }
            shadow *= 1.0 - 0.897 * smoothstep(-0.041, 0.036, last - first);
        }
    }
    float w = max(0.001, 2.44 * px());
    float seam = max(0.0, -honeyEdge(rayFoot));
    float cut = second - zHit;
    float swingLight = 1.679 * id.x + 0.786 * id.y - 2.0 * t + 1.48 * sin(t + 1.63 * id.y - 0.85 * id.x);
    float hueGem = 0.571 + 0.149 * sin(swingLight) + 0.088 * (normal.x - normal.y);
    vec3 crystal = gemColor(hueGem);
    vec3 caustic = gemColor(hueGem + 0.156);
    vec3 glass = refract(-view, normal, 0.648);
    vec2 inside = uv + glass.xy * (1.86 * zHit / max(0.01, -glass.z));
    vec2 fold = honey(inside);
    float ridge = abs(abs(fold.x) * 0.5 - abs(fold.y) * 0.8660254);
    float line = min(ridge, min(abs(fold.x), -honeyEdge(fold)));
    float flange = bell(line / (0.0086 + w));
    float angleV = floor(0.5 + angleOf(fold) * 3.0 / PI) * PI / 3.0;
    float flash = pulse(angleV + swingLight + 3.1 * fold.y);
    float grain = noise2(inside * vec2(19.2, 8.1) + vec2(0.62 * sin(t), 0.71 * cos(t)));
    float cleavage = 0.048 * grain + dot(inside, vec2(0.726, -0.439)) + 0.319 * zHit;
    float strata = bell(cell(8.6 * cleavage) / (0.043 + 3.0 * w));
    float sparkle = pulse(31.6 * cleavage + 2.0 * t + id.y);
    float fill = 0.081 + 0.739 * max(0.0, dot(normal, key)) * shadow;
    float contact = 1.0 / (1.0 + 0.611 * cavity);
    vec3 base = crystal * (0.049 + 0.127 * grain + 0.508 * flash);
    base += caustic * (0.096 + 0.328 * flange) * (0.183 + sparkle);
    base += vec3(0.647, 0.854, 1.0) * (0.039 + 0.192 * flash * flash) * strata;
    vec3 shade = base * mix(0.791, 0.053 + 1.791 * fill, relief);
    float strip = bell(8.7 * (mirror.y + 0.339 * mirror.z + 0.223 * swing));
    float pin = max(0.0, dot(key, mirror));
    pin *= pin;
    pin *= pin;
    pin *= pin;
    float fresnel = 1.0 - clamp(dot(view, normal), 0.0, 1.0);
    vec3 bounce = mix(vec3(0.347, 0.831, 1.01), vec3(1.0, 0.419, 0.747), pulse(3.79 * mirror.z + t));
    shade += relief * bounce * (0.29 * strip + 0.682 * fresnel * fresnel);
    shade += relief * vec3(1.23, 0.968, 0.762) * pin * pin * shadow;
    float prism = bell(cut / (0.006 + w * 1.16));
    shade += (vec3(0.483, 0.61, 0.658) + caustic) * prism * (0.18 + 0.831 * sparkle);
    shade *= (0.177 + 0.823 * smoothstep(0.007, 0.078, seam)) * mix(1.0, contact, relief);
    shade += caustic * (0.11 + sparkle * flash) * bell((seam - 0.016) / (0.004 + w));
    vec3 mapped = vec3(1.0) - exp(-1.54 * max(vec3(0.0), shade));
    if (nmExtendedColor) {
        return sqrt(mapped) * (vec3(0.742) + 0.318 * mapped) + nmHighlight(1.54 * shade);
    }
    return sqrt(mapped) * (vec3(0.742) + 0.318 * mapped);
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
