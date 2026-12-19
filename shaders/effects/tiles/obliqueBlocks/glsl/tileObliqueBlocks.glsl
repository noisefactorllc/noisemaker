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

float solidBox(vec3 v, vec3 size) {
    vec3 d = abs(v) - size;
    return min(max(max(d.x, d.y), d.z), 0.0) + length(max(d, vec3(0.0)));
}

vec3 sunset(vec3 d, float t, float h) {
    vec3 star = normalize(vec3(0.39 + 0.29 * sin(t), 0.143 + 0.067 * cos(t * 2.0), -1.0));
    float r = length(d - star);
    vec2 uv = vec2(d.x + 0.31 * d.z, d.y) * vec2(2.6, 11.0);
    float cloud = fbm(uv + vec2(0.47 * sin(t), 0.41 * cos(t)));
    float air = bell(3.1 * (d.y - 0.12));
    vec3 haze = lacquer(h - 0.186) * (0.043 + 0.32 * cloud);
    haze += lacquer(h) * (0.29 + 1.41 * cloud * cloud) * air;
    vec3 light = lacquer(h + 0.066) + vec3(0.64, 0.42, 0.19);
    float halo = 0.56 * bell(r * 4.1) + 0.29 * bell(64.0 * (d.y - star.y));
    return haze + light * (halo * (0.38 + 0.62 * cloud));
}

vec3 lensRay(vec2 p, float lens, vec3 forward) {
    vec3 w = normalize(forward);
    vec3 u = normalize(cross(w, vec3(0.0, 1.0, 0.0)));
    return normalize(u * p.x + cross(u, w) * p.y + lens * w);
}

// Cell boundaries limit the ray step but have no material or shadow.
vec2 tileSample(vec3 point, float t) {
    float lean = 0.19 + 0.94 * shape;
    float y = point.y + 0.135 * point.z;
    float row = floor(y / 0.67 + 0.5);
    float u = point.z * 0.69 - 0.5 * row;
    float lift = sin(row * 1.72 + 1.37 * floor(u + 0.5) - 3.0 * t + 1.46 * sin(t + row - 0.77 * floor(u + 0.5)));
    vec3 v = vec3(abs(point.x) - 1.65 - 0.229 * lift, cell(y / 0.67) * 0.67, cell(u) / 0.69);
    v.x += v.y * lean;
    float brick = solidBox(v, vec3(0.449, 0.252, 0.646)) - 0.036;
    float boundD = max(0.031, 0.335 - abs(v.y));
    float d = min(brick * 0.602, min(boundD, max(0.041, 0.72 - abs(v.z))));
    float surface = min(max(brick * 0.602, 0.641 - abs(point.x)), point.y + 1.041);
    return vec2(surface, min(max(d, 0.641 - abs(point.x)), point.y + 1.041));
}

float tileField(vec3 point, float t) {
    return tileSample(point, t).x;
}

vec3 pattern(vec2 p, float t) {
    float swing = travelAmount() * (0.76 * sin(t + 0.28 * sin(2.0 * t)));
    float sway = travelAmount() * (0.89 + 0.11 * cos(2.0 * t));
    vec2 film = rot(p, -0.31 + 0.24 * swing);
    vec3 ro = vec3(0.18 * swing, 0.23 * sway, 0.44 + 2.12 * swing);
    vec3 forward = vec3(0.13 * sway, -0.085 + 0.31 * swing, -1.0);
    vec3 rd = lensRay(film, 1.23, forward);
    float focalLength = 1.23;
    if (rigChanged()) {
        vec3 ahead = normalize(forward);
        vec3 right = normalize(cross(ahead, vec3(0.0, 1.0, 0.0)));
        vec3 up = cross(right, ahead);
        ro = rigOrigin(ro, right, up, ahead, 1.0);
        rd = rigDirection(normalize(rd * rigFov() + ahead * dot(rd, ahead) * (1.0 - rigFov())), right, up, ahead);
        focalLength /= rigFov();
    }
    vec3 sun = normalize(vec3(0.19, 0.29, 0.87));
    float tone = 0.019;
    vec3 sky = 0.64 * (sunset(rd, t, 0.047));
    float travel = 0.013;
    float epsilon = 0.001;
    float closest = 2.0;
    float volume = 0.0;
    float distanceToTile = 1.0;
    for (int i = 0; i < 69; i++) {
        vec2 samplePair = tileSample(ro + rd * travel, t);
        distanceToTile = samplePair.x;
        epsilon = max(0.00074, 0.467 * px() * travel / focalLength);
        closest = min(closest, distanceToTile / epsilon);
        if (i == 68 || distanceToTile <= epsilon || travel > 8.5) { break; }
        float d = distanceToTile * 11.0;
        volume += (samplePair.y * 11.0) * bell(d) / (1.0 + 0.15 * travel * travel);
        travel += samplePair.y * 0.97;
    }
    vec3 col = sky;
    if (distanceToTile < 1.43 * epsilon && travel < 8.5) {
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
        float y = pos.y + 0.135 * pos.z;
        float slot = cell(y / 0.67);
        float stripeLight = bell(55.0 * (abs(slot) - 0.369));
        float plate = noise2(pos.zy * vec2(11.0, 83.0) + pos.xy);
        float seam = stripe(pos.z * 6.0 + 0.31 * pos.y - 3.0 * t / TAU, 0.053);
        float floorCut = aa(pos.y + 1.024, 0.007);
        float u = pos.z * 0.69 - 0.5 * floor(y / 0.67 + 0.5);
        float bolts = bell(72.0 * box2(vec2(cell(u), slot), vec2(0.331, 0.177)));
        float studs = bell(53.0 * length(abs(vec2(cell(u), slot)) - vec2(0.392, 0.277)));
        base = lacquer(0.018 + 0.11 * plate) * (0.091 + 0.64 * plate);
        gloss = 0.36 + 0.89 * smoothstep(0.0, 0.36, slot);
        lit = vec3(0.071, 0.69, 0.97) * (stripeLight * (0.142 + 0.72 * seam) + 0.73 * bolts);
        lit += vec3(1.0, 0.52, 0.13) * studs * 1.86;
        float along = footprint / max(0.055, abs(rd.y));
        float grid = mix(stripe(pos.x * 2.16, 0.029), 0.087, smoothstep(0.017, 0.14, footprint));
        grid += 0.32 * mix(stripe(pos.z * 1.38, 0.048), 0.142, smoothstep(0.029, 0.18, along));
        lit = mix(lit, vec3(0.047, 0.35, 0.57) * grid, floorCut);
        float reflectionD = abs(pos.x) - 0.74 - 0.21 * sin(2.9 * pos.z + t);
        float reflectionRows = pulse(4.97 * pos.z - 0.47 * cos(3.0 * t));
        lit += vec3(0.019, 0.26, 0.53) * floorCut * bell(7.1 * reflectionD) * reflectionRows;
        base = mix(base, vec3(0.019, 0.031, 0.054) * (0.76 + plate), floorCut);
        gloss = mix(gloss, 0.28 + 0.16 * plate, floorCut);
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
        float veil = exp(-0.46 * 0.121 * travel);
        vec3 haze = mix(sky * 0.28, sky, smoothstep(0.42, 0.86, 1.0 - veil));
        col = mix(sky, mix(haze, surface, veil), edgeFade * (1.0 - smoothstep(0.77 * 8.5, 8.5, travel)));
    }
    col += lacquer(tone + 0.09) * 0.088 * (0.041 * volume + 0.11 * bell(closest));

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
