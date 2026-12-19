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

float fbm(vec2 p) {
    vec2 q = p;
    float value = 0.0;
    float scale = 0.5333333;
    for (int i = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
}

float box2(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float angleOf(vec2 p) {
    return atan(p.y, p.x + 0.0000001);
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

vec3 lacquer(float h) {
    vec3 a = vec3(0.5) + 0.5 * cos(TAU * (vec3(h) + vec3(0.0, -0.33333, 0.33333)));
    return a * a + vec3(0.022, 0.012, 0.031);
}

float crest(float x) {
    float a = clamp(x, 0.0, 1.0);
    float b = a * a;
    return b * b * b;
}

float stripe(float x, float softness) {
    return bell(cell(x) / softness);
}

vec3 deepSea(vec3 d, float t, float h) {
    vec2 uv = vec2(d.x + d.y * 0.49, d.y);
    float ray = fbm(uv * vec2(8.61, 1.06) + vec2(0.47 * sin(3.0 * t - uv.y), cos(t - 3.1 * uv.x)));
    float fall = smoothstep(-0.63, 0.83, d.y);
    return lacquer(h + 0.1) * (0.043 + 0.13 * ray) + lacquer(h) * (0.11 + 1.81 * ray * ray) * fall;
}

vec3 sparks(vec2 p, float t, float h) {
    vec2 cellP = p + vec2(0.22 * sin(t - 0.74 * p.y), 0.27 * cos(2.0 * t - 0.31 * p.x));
    vec2 id = floor(cellP);
    float z = hash21(ivec2(floor(id + vec2(7.1, 31.3))));
    vec2 seed = vec2(hash21(ivec2(floor(id))), hash21(ivec2(floor(id + vec2(6.0, 27.0)))));
    vec2 u = fract(cellP) - vec2(0.21) - 0.58 * seed;
    float d = length(u);
    float pulseLight = 0.18 + 1.43 * crest(cos(seed.x * TAU + t * 3.0));
    float glint = bell(d * 47.0) + 0.47 * bell(d * 21.0);
    float star = bell(u.x * 92.0) + bell(u.y * 92.0);
    return (lacquer(h + 0.18 * seed.y) + vec3(0.43)) * (glint + 0.21 * star) * z * z * pulseLight * aa(d - 0.14, 0.058);
}

vec3 lensRay(vec2 p, float lens, vec3 forward) {
    vec3 w = normalize(forward);
    vec3 u = normalize(cross(w, vec3(0.0, 1.0, 0.0)));
    return normalize(u * p.x + cross(u, w) * p.y + lens * w);
}

float tileField(vec3 point, float t) {
    vec2 plan = wrap2(point.xz / 2.16) * 2.16;
    float arch = length(vec2(plan.x, max(0.0, point.y - 0.203 - 0.086 * sin(TAU * point.z / 6.48 - 2.0 * t + 1.22 * point.x)))) - (0.54 + 0.37 * shape);
    float pier = max(-arch, abs(plan.y) - 0.18);
    float beam = max(abs(point.y - 1.12) - 0.137, abs(abs(plan.x) - 0.88) - 0.069);
    float water = point.y + 0.711 + 0.009 * sin(9.0 * point.x + sin(5.0 * point.z / 2.16 * TAU + 4.0 * t));
    return min(min(pier, beam), water);
}

vec3 pattern(vec2 p, float t) {
    float swing = travelAmount() * (0.23 * sin(t + 0.49 * sin(2.0 * t)));
    float sway = travelAmount() * (0.86 + 0.14 * cos(2.0 * t));
    vec2 film = rot(p, 0.073 * sway);
    vec3 ro = vec3(0.31 * swing, 0.03 + 0.16 * sway, 0.77 - 6.48 * t / TAU);
    vec3 forward = vec3(-0.15 * swing, 0.087 + 0.18 * sway, -1.0);
    vec3 rd = lensRay(film, 1.39, forward);
    float focalLength = 1.39;
    if (rigChanged()) {
        vec3 ahead = normalize(forward);
        vec3 right = normalize(cross(ahead, vec3(0.0, 1.0, 0.0)));
        vec3 up = cross(right, ahead);
        ro = rigOrigin(ro, right, up, ahead, 1.0);
        rd = rigDirection(normalize(rd * rigFov() + ahead * dot(rd, ahead) * (1.0 - rigFov())), right, up, ahead);
        focalLength /= rigFov();
    }
    vec3 sun = normalize(vec3(-0.63, 0.81, -0.21));
    float tone = 0.546;
    vec3 sky = 0.49 * (deepSea(rd, t, 0.498) + vec3(1.0, 0.49, 0.27) * bell(7.0 * length(rd.xy)));
    float travel = 0.013;
    float epsilon = 0.001;
    float closest = 2.0;
    float volume = 0.0;
    float distanceToTile = 1.0;
    for (int i = 0; i < 64; i++) {
        distanceToTile = tileField(ro + rd * travel, t);
        epsilon = max(0.00074, 0.467 * px() * travel / focalLength);
        closest = min(closest, distanceToTile / epsilon);
        if (i == 63 || distanceToTile <= epsilon || travel > 13.0) { break; }
        float d = distanceToTile * 11.0;
        volume += d * bell(d) / (1.0 + 0.15 * travel * travel);
        travel += distanceToTile * 0.78;
    }
    vec3 col = sky;
    if (distanceToTile < 1.43 * epsilon && travel < 13.0) {
        vec3 pos = ro + rd * travel;
        vec2 e = vec2(1.0, -1.0) * clamp(epsilon * 1.27, 0.0011, 0.014);
        vec3 g = e.xyy * tileField(pos + e.xyy, t) + e.yyx * tileField(pos + e.yyx, t)
            + e.yxy * tileField(pos + e.yxy, t) + e.xxx * tileField(pos + e.xxx, t);
        vec3 n = g / max(length(g), 0.000001);
        vec3 mirror = reflect(rd, n);
        float facing = max(0.0, dot(-rd, n));
        float rim = 1.0 - min(facing, 1.0);
        float footprint = travel * px() / focalLength;
        float detail = 1.0 - smoothstep(0.012, 0.051, footprint);
        // Compensate for conservative field scaling on unobstructed faces.
        float slope = clamp(length(g) / (4.0 * e.x), 0.46, 1.0);
        float contact = clamp((0.62 * tileField(pos + 0.062 * n, t) / 0.062
            + 0.38 * tileField(pos + 0.179 * n, t) / 0.179) / slope, 0.0, 1.0);
        float vis = min(tileField(pos + 0.048 * n + 0.154 * sun, t) * 8.0,
            tileField(pos + 0.074 * n + 0.41 * sun, t) * 4.8);
        // Sample the short occluders nearest a seam before the distant key.
        float k0 = tileField(pos + n * 0.016 + 0.071 * sun, t);
        float k1 = tileField(pos + n * 0.051 + 0.264 * sun, t);
        vis = min(vis, min(21.0 * k0, 7.1 * k1));
        float diffuse = max(0.0, dot(sun, n));
        float key = diffuse * (0.21 + 0.79 * clamp(vis, 0.0, 1.0));
        float fill = max(0.0, dot(n, vec3(-0.47, 0.37, 0.79)));
        float highlight = crest(dot(sun, mirror));
        vec2 panel = rot(mirror.xy, 0.33 * sway + 1.73 * tone);
        float strip = panel.y + 0.127 * panel.x - 0.21 * sin(2.0 * t) - 0.219 * mirror.z;
        float reflection = bell(23.0 * strip) + 0.41 * bell(44.0 * (strip + 0.087)) + 0.37 * bell(16.0 * (mirror.x + 0.36));
        vec2 pane = vec2(panel.x - 0.46 * swing, panel.y - 0.37);
        float trimD = box2(pane, vec2(0.44, 0.132));
        float frameLight = bell(57.0 * trimD) + 0.49 * aa(trimD, 0.018) * stripe(pane.x * 6.0, 0.162);
        float reflectedRoom = tileField(pos + 0.046 * n + 0.186 * mirror, t);
        float openRay = smoothstep(0.0, 0.13, reflectedRoom);
        reflection *= 0.32 + 0.68 * openRay;
        vec3 base = lacquer(tone);
        vec3 lit = vec3(0.0);
        float gloss = 0.69;
        float row = cell(pos.z / 2.16);
        float x = cell(pos.x / 2.16) * 2.16;
        float arch = length(vec2(x, max(0.0, pos.y - 0.203))) - 0.54 - 0.37 * shape;
        float voussoir = stripe(18.0 * angleOf(vec2(x, pos.y - 0.203)) / TAU, 0.053);
        float edge = bell(61.0 * (arch - 0.049));
        float blocks = stripe(pos.y * 5.1, 0.046);
        float wet = aa(pos.y + 0.678, 0.009);
        float stone = noise2(vec2(17.0 * pos.x + 2.3 * pos.y, 32.0 * row + pos.y * 3.0));
        base = lacquer(0.553 + 0.078 * stone) * (0.38 + stone - 0.34 * blocks) * (1.0 - 0.86 * wet);
        float path = bell(3.3 * (mirror.x - 0.28 * swing)) * wet;
        lit = vec3(0.02, 0.82, 0.93) * (edge * (0.72 + 2.1 * voussoir) + 0.12 * path);
        lit += vec3(1.0, 0.52, 0.17) * (0.11 + 0.57 * crest(cos(9.0 * mirror.y))) * path;
        float voussoirEdge = bell(76.0 * (arch - 0.136));
        lit += vec3(1.0, 0.47, 0.09) * voussoirEdge * (0.17 + 0.61 * voussoir);
        base *= 0.67 + 0.29 * stone;
        if (wet > 0.01) {
            float fade = smoothstep(0.025, 0.16, -mirror.z);
            for (int j = 0; j < 3; j++) {
                float plane = 2.16 * (floor(pos.z / 2.16) - float(j));
                // Weight each reflection by physical depth so that changing
                // the nearest arch does not boost its successor.
                float depth = (pos.z - plane) / 2.16;
                float enter = smoothstep(0.0, 0.16, depth);
                float weight = enter * (1.0 - smoothstep(2.0, 3.0, depth)) * exp(-0.49 * depth);
                float span = (pos.z - plane) / max(0.051, -mirror.z);
                vec2 tileUV = pos.xy + mirror.xy * span;
                float arc = length(vec2(2.16 * cell(tileUV.x / 2.16), max(0.0, tileUV.y - 0.203)));
                float bounce = arc - 0.589 - 0.37 * shape;
                float gap = bell(27.0 * bounce) + 0.49 * bell(43.0 * (bounce - 0.084));
                lit += vec3(0.039, 0.61, 0.94) * fade * weight * gap * (0.23 + 0.67 * wet);
                fade *= mix(1.0, aa(bounce, 0.033), enter);
            }
        }
        gloss = 0.41 + 0.25 * wet;
        float shade = mix(0.49, 0.043 + 1.41 * key + 0.29 * fill, relief);
        float shine = relief * gloss * (1.58 * highlight * highlight + (0.34 + 1.23 * rim) * reflection);
        vec3 surface = base * shade + (vec3(0.53) + 0.62 * base) * shine;
        surface += (vec3(0.41) + lacquer(tone + 0.143)) * frameLight * (0.31 + 0.68 * openRay) * relief * gloss * detail;
        surface += lacquer(tone + 0.22) * gloss * relief * rim * rim * (0.39 + 0.74 * fill);
        // A cool bounce on the reverse faces separates overlapping layers.
        float back = max(0.0, dot(n, -sun));
        surface += relief * (0.026 + 0.26 * back) * lacquer(tone - 0.37) * (base + vec3(0.17));
        surface *= 1.0 - relief * 0.83 * (1.0 - contact);
        surface += lit * (0.61 + 0.58 * relief);
        float grazing = 1.0 - smoothstep(0.0, 0.17, facing);
        float edgeFade = 1.0 - smoothstep(1.0 - 0.48 * grazing, 1.43, distanceToTile / epsilon);
        float veil = exp(-0.46 * 0.086 * travel);
        vec3 haze = mix(sky * 0.28, sky, smoothstep(0.42, 0.86, 1.0 - veil));
        col = mix(sky, mix(haze, surface, veil), edgeFade * (1.0 - smoothstep(0.77 * 13.0, 13.0, travel)));
    }
    col += lacquer(tone + 0.09) * 0.084 * (0.041 * volume + 0.11 * bell(closest));

    col += 0.082 * sparks(film * 6.1, t, tone + 0.178);
    vec3 mapped = clamp(vec3(1.0) - exp(-1.18 * max(col, vec3(0.0))), vec3(0.0), vec3(1.0));
    if (nmExtendedColor) {
        return sqrt(mapped) * (vec3(0.67) + 0.4 * smoothstep(vec3(0.014), vec3(0.63), mapped)) + nmHighlight(1.18 * col);
    }
    return sqrt(mapped) * (vec3(0.67) + 0.4 * smoothstep(vec3(0.014), vec3(0.63), mapped));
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
