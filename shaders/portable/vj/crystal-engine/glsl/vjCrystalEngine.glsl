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

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, mid * 0.34 - 0.6 * cos(t)), point.z);
    q = vec3(q.x, rot(q.yz, t + 0.44 * sin(3.0 * q.x - 2.0 * t)));
    vec2 v = fold(q.yz, 6.0);
    float lift = 0.56 + 0.17 * bass + 0.19 * cos(q.x * 4.0 - 3.0 * t);
    float beam = box(v - vec2(lift, 0.0), vec2(0.11, 0.135));
    float d = max(max(beam, abs(q.x) - 1.09), 0.049 - abs(cell(q.x * 2.0)) * 0.5) - 0.032;
    d = min(d * 0.58, max(length(q.yz) - 0.157, abs(q.x) - 1.16));
    float stripe = q.x + length(q.yz);
    return vec2(d, stripe);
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
    for (int j = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
vec3 pinlights(vec2 uv, float scale, float t, float tint, float defocus) {
    vec2 q = uv * scale;
    vec2 id = floor(q);
    float depth = seedAt(id);
    float orbit = TAU * seedAt(id + vec2(11.0, 27.0));
    vec2 center = vec2(0.17) + 0.66 * vec2(seedAt(id + vec2(97.0, 0.0)), seedAt(id - vec2(23.0, 79.0)));
    vec2 wind = vec2(cos(orbit + t), sin(orbit + 2.0 * t));
    vec2 delta = fract(q) - center - 0.076 * wind;
    float d = length(delta);
    float dotSize = 0.013 + 0.012 * depth;
    float aperture = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    float normalized = d / aperture;
    float transmission = dotSize / aperture;
    float glint = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    float brightness = 8.0 * depth * depth * depth * glint * transmission * transmission;
    float light = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    float rays = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3(0.32)) * light * brightness;
}

// Project a series of ridges through moving haze. Near spires cross the distant light.
vec3 basin(vec2 uv, float t, float tint, float horizon, float spires) {
    float path = 0.67 * sin(t + 5.85) + 0.14 * cos(2.0 * t);
    vec2 sky = vec2(uv.x + 0.14 * path, uv.y - horizon);
    vec2 lamp = sky - vec2(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    float ray = length(lamp);
    float wisps = vaporAt(sky * vec2(1.81, 8.14) + vec2(0.32 * cos(t), 0.24 * sin(t)));
    float sun = 1.0 - smoothstep(0.146, 0.155, ray);
    vec3 glowColor = pigment(tint + 0.33) + vec3(0.23, 0.12, 0.09);
    vec3 air = pigment(tint) * (0.028 + 0.52 * bell(2.76 * sky.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(sky, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, sky.y);
    for (int j = 0; j < 4; j++) {
        float z = float(j) / 3.0;
        float x = uv.x + (0.21 + z * z) * path + 18.16 * z;
        float stepX = 15.0 - z * 10.0;
        float hill = 0.0;
        float amp = 0.31 + 0.13 * z;
        for (int k = 0; k < 6; k++) {
            hill += amp * abs(2.0 * densityAt(vec2(x, z + 0.57)) - 1.0);
            x = x * 2.13 + 9.14;
            amp *= 0.54;
        }
        float column = (uv.x + path * (0.21 + z * z)) * stepX;
        float height = seedAt(vec2(floor(column), 17.0 + float(j)));
        float y = sky.y + 0.23 * z + 0.09 - hill;
        float tower = abs(fract(column + 0.17 * y) - 0.5) - 0.21 * height;
        float cut = min(y, max(tower / stepX, sky.y - spires * height * height * height + 0.31 * z));
        float fade = 0.72 - 0.63 * z;
        float edge = bell(112.0 * cut);
        float strata = densityAt(vec2(x * 0.041, y * 87.0));
        vec3 rock = pigment(tint + 0.073) * (fade * 0.54 + 0.21 * strata * strata + 0.019);
        rock += glowColor * (0.16 + edge * 0.36) * bell(2.3 * ray) * fade;
        float lit = smoothstep(0.84, 0.93, seedAt(floor(vec2(column * 12.0, sky.y * 123.0))));
        rock += glowColor * lit * (0.48 + treble) * smoothstep(0.027, 0.04, y);
        air = mix(air, rock, 1.0 - smoothstep(-0.004, 0.002, cut));
        air += glowColor * edge * strata * 0.22;
    }
    return air;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;
    windowUV.x = windowUV.x * -1.14;
    p *= 1.13;

    // Orbit the axle so each row of prisms can occlude the next.
    float yaw = 0.96 * sin(t);
    vec3 view = normalize(vec3(p, -2.86));
    vec2 direction = rot(view.xz, yaw);
    vec3 ray = vec3(direction.x, view.y, direction.y);
    vec3 origin = vec3(-sin(yaw), 0.0, cos(yaw)) * 3.55;
    float travel = 1.94;
    float cone = 1.0 / (2.86 * zoom * resolution.y);
    float closest = 1.0;
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > 5.5) { break; }
        travel += hit.x * 0.74;
    }
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    col = pigment(0.07) * (0.046 + 0.29 * glow) * bell(closest * 13.0);
    col += pigment(0.22) * (0.037 + 0.045 * glow) * bell(2.2 * (length(p) - 0.74));
    vec2 track = rot(p, 0.6 * cos(t));
    float rail = cell(track.y * 3.5 + 0.31 * sin(4.0 * track.x - 2.0 * t));
    float flash = ridge(cos(4.0 * track.x - 6.0 * t));
    col += pigment(0.38) * (0.04 + 0.34 * flash) * bell(7.0 * rail) * bell(1.5 * track.y);
    col += pigment(0.05) * (0.13 + 0.62 * flash) * bell(4.0 * track.y);
    col = 0.52 * col + 0.79 * basin(windowUV, t, 0.08, -0.51, 0.94);
    vec3 haze = col;
    if (coverage > 0.0 && hit.x < 2.0 * pixel) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        vec2 e = vec2(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 n = grad / max(length(grad), 0.000001);
        vec3 v = reflect(ray, n);
        float rim = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        float s = v.z - v.x;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.48 + 0.21 * cos(t), 0.71, 0.67));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(5.5 * (s - 0.44)) + 0.49 * bell(7.0 * (v.y + 0.36));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(hit.y * 2.0 - 4.0 * t / TAU);
        float line = bell(cut / (0.038 + 0.048 * treble + pixel * 3.0));
        float shade = smoothstep(-1.18, 0.66, pos.z);
        col = pigment(0.19 * hit.y + 0.061 * s) * (0.27 + 0.83 * diffuse + 1.85 * sheen);
        col += pigment(0.39 + 0.1 * s) * (1.7 * rim * rim + (1.06 + treble) * line);
        col += vec3(1.16 * specular * specular + 0.33 * sheen * sheen + 0.31 * line * line);
        col += pigment(0.2) * (0.32 + 0.73 * treble) * ridge(cos(11.0 * hit.y - 3.0 * t));
        col *= (0.2 + 0.88 * shade) * (0.32 + 0.9 * contact) * (0.8 + 0.56 * glow);
        col = mix(haze, col * 0.72, coverage);
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
