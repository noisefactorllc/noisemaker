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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, t + mid * 0.83), point.z);
    q = vec3(q.x, rot(q.yz, 0.69 * cos(2.0 * t) + 0.38));
    vec3 swirl = vec3(rot(q.xy, 3.0 * t + 1.42 * mid), q.z);
    swirl = vec3(swirl.x, rot(swirl.yz, t + 0.25));
    vec3 iris = vec3(rot(q.xy, -2.0 * t), q.z);
    iris = vec3(iris.x, rot(iris.yz, 4.0 * t));
    float swell = 0.047 * sin(5.0 * t);
    float a = length(vec2(length(q.xy) - 0.84, q.z)) - 0.076;
    float b = length(vec2(length(swirl.yz) - 0.595 - swell, swirl.x)) - 0.08;
    float c = length(vec2(length(iris.zx) - 0.319 + swell, iris.y)) - 0.064;
    float d = min(min(a, b), c) - 0.037 * bass;
    float stripe = q.x + q.y - q.z;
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
    float path = 0.67 * sin(t + 0.00) + 0.14 * cos(2.0 * t);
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

// Foreshortened ripples interrupt the pillars of light at the waterline.
vec3 inlet(vec3 sky, vec2 view, float t, float tint, float lamp) {
    float sea = max(0.0, -view.y);
    float z = 1.0 / (0.09 + sea);
    vec2 p = vec2(view.x * z, z);
    float swell = sin(3.6 * p.x - 3.0 * t + 4.72 * z) + 0.39 * sin(9.41 * p.x + 7.0 * t);
    float chop = sin(24.0 * z + 2.3 * swell + 5.0 * t) + 0.58 * sin(33.2 * z + 4.0 * p.x - 4.0 * t);
    float x = view.x - 0.088 * swell - 0.041 * chop;
    float caustic = ridge(clamp(0.7 * chop, 0.0, 1.0));
    float lampPath = bell((x - lamp) * (4.27 + 0.51 * z));
    float bounce = bell(2.36 * (x + 0.18 * sin(2.0 * t)));
    float foil = bell(5.64 * (chop - 0.39)) * smoothstep(0.02, 0.18, sea);
    vec3 surface = pigment(tint - 0.16) * (0.045 + 0.126 * caustic + 0.17 * bounce);
    surface += pigment(tint) * (0.09 + 1.62 * lampPath + 0.87 * bounce) * (0.14 + foil + 1.14 * caustic);
    surface += vec3(0.67 * lampPath * caustic);
    return mix(sky, surface, smoothstep(0.0, 0.077, sea)) + pigment(tint) * 0.31 * bell(26.0 * view.y);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * 1.38;

    vec2 drift = vec2(0.23 * sin(2.0 * t), 0.11 + 0.041 * cos(4.0 * t));
    p -= drift;
    float lens = 2.96 + 0.25 * sin(3.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    float reach = 1.23;
    float aim = -dot(origin, ray);
    float entry = reach * reach - dot(origin, origin) + aim * aim;
    float travel = aim - sqrt(max(0.0, entry));
    float cone = 1.0 / (lens * zoom * resolution.y);
    float closest = 1.0;
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > 5.5) { break; }
        travel += hit.x * 0.74;
    }
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    // Thin bands of reflected fire track the rotating gimbal.
    vec2 sea = p + 0.73 * drift;
    float tide = sea.y + 0.51;
    float ripple = 0.038 * sin(41.0 * tide + 4.6 * sea.x + 4.0 * t) + 0.013 * sin(82.0 * tide - 5.0 * t);
    float mirror = length(vec2(sea.x + 2.0 * ripple, tide * 1.48 + ripple));
    float lava = bell((mirror - 0.76 + 0.15 * sin(4.0 * t)) * 12.0);
    col = pigment(0.22) * (0.059 + 0.27 * bell(tide * 2.18));
    col += pigment(0.62) * (0.14 + 1.43 * lava) * (1.0 - smoothstep(-0.06, -0.01, tide));
    col += pigment(0.07) * (0.15 + 0.64 * glow) * bell(24.0 * tide) * bell(sea.x);
    col += pigment(0.48) * (0.35 + 1.5 * ridge(cos(5.0 * t))) * bell(6.2 * length(p));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // The molten rings are suspended over a storm surge.
    vec3 tideSky = basin(windowUV, t, 0.116, -0.51, 0.31);
    float mist = vaporAt(2.36 * vista + vec2(0.97 * cos(t), 1.18 * sin(t)));
    float flash = ridge(cos(6.0 * t));
    float lightning = bell(113.0 * (vista.x + 0.81 + 0.64 * mist - 0.19 * vista.y));
    tideSky += pigment(0.169) * (0.091 + 0.72 * flash) * mist;
    tideSky += vec3((0.32 + 5.4 * flash) * lightning);
    vec2 beacon = vista - vec2(-1.19 + 0.092 * cos(t), 0.364);
    float column = max(abs(beacon.x) - 0.059 + 0.081 * beacon.y, beacon.y);
    float gallery = max(abs(beacon.x) - 0.117, abs(beacon.y + 0.049) - 0.013);
    float roof = max(abs(beacon.x) + 1.21 * beacon.y - 0.164, 0.051 - beacon.y);
    float tower = min(min(column, roof), gallery);
    float panes = max(abs(beacon.x) - 0.062, abs(beacon.y - 0.008) - 0.041);
    float paint = step(0.52, fract(beacon.y * 4.76 + beacon.x));
    float glass = bell(15.0 * sin(71.0 * beacon.x - 0.94));
    vec3 stone = pigment(0.28 - 0.23 * paint) * (0.04 + 0.31 * paint + 0.36 * bell(125.0 * tower)) * smoothstep(-0.138, 0.12, beacon.x);
    tideSky = mix(tideSky, stone, 1.0 - smoothstep(-0.003, 0.005, tower));
    vec3 lantern = pigment(-0.311) + vec3(0.33);
    tideSky += lantern * (1.82 - glass) * (1.0 - smoothstep(-0.003, 0.005, panes));
    float lampRay = beacon.y - beacon.x * (0.076 + 0.29 * sin(2.0 * t));
    float hazeRay = bell(lampRay / (0.034 + 0.15 * abs(beacon.x))) * smoothstep(0.0, 0.19, beacon.x);
    tideSky += lantern * (1.52 * bell(9.72 * length(beacon)) + hazeRay * (0.26 + 0.81 * mist) * bell(1.23 * beacon.x));
    col = inlet(tideSky, vista + vec2(0.0, 0.28), t, -0.382, drift.x) + 0.48 * col;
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
        float s = v.z - v.y * 0.38;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(2.7 * hit.y - 5.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.05 * s - 0.42 * (1.0 - smoothstep(0.36, 0.75, radius));
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * treble) * line);
        col += vec3(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        float fresnel = 0.05 + 0.95 * rim * rim * rim * rim;
        float horizonLight = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        float aperture = 0.026 + 3.7 * pixel;
        vec3 dispersion = (vec3(horizonLight) + vec3(-0.022, 0.0, 0.031) * rim) / aperture;
        vec3 skylight = vec3(1.0) / (vec3(1.0) + dispersion * dispersion);
        float stripFlash = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.470 + 0.22 * diffuse;
        col += 1.380 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float copper = 1.0 - smoothstep(0.36, 0.75, radius);
        float scroll = ridge(cos(32.0 * hit.y + 7.0 * t));
        col += pigment(0.64) * (0.31 + 0.88 * scroll) * copper * (1.0 + treble);
        col += vec3(0.65 * bell(21.0 * (s - 0.36)) * (0.55 + diffuse));
        // Slotted bands mark the moving tangent planes.
        float notch = cell(7.18 * hit.y + 0.12 * v.y);
        float slot = 1.0 - smoothstep(0.05, 0.096 + 10.0 * pixel, abs(notch));
        float lip = bell((abs(notch) - 0.125) / (0.038 + 7.0 * pixel));
        float steel = bell(6.0 * v.z - 2.15 * sin(3.0 * t));
        col *= 1.0 - 0.69 * slot;
        col += pigment(-0.22) * (0.14 + 0.6 * steel) * lip;
        col += vec3(0.29 * steel + 0.98 * scroll * lip);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.54 + 0.42 * steel;
        col += pigment(0.146) * (0.28 + 1.76 * flash) * (rim * rim + mist * lip);
        col = mix(haze, col * 0.72, coverage);
    }

    float spray = densityAt(vista * vec2(6.28, 13.0) + vec2(sin(t), cos(2.0 * t)));
    float breakers = vista.y + 1.107 - 0.31 * spray - 0.12 * sin(9.0 * vista.x + 4.0 * t);
    col = mix(pigment(0.176) * 0.076, col, smoothstep(-0.007, 0.032, breakers));
    col += (vec3(0.28) + pigment(0.054)) * bell(52.0 * breakers) * (0.33 + 1.54 * spray);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
