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

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
vec2 rigLayerUV(vec2 film, float lens, float depth) {
    vec3 right = vec3(1.0, 0.0, 0.0);
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec3 ahead = vec3(0.0, 0.0, -1.0);
    vec3 eye = rigOrigin(vec3(0.0), right, up, ahead, 5.0);
    vec3 ray = rigDirection(vec3(film * rigFov(), -lens), right, up, ahead);
    float slope = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, 0.24 * 0.83 + 0.19 * sin(2.0 * t)), point.z);
    q = vec3(q.x, rot(q.yz, 0.69 * cos(2.0 * t) + 0.38));
    vec3 swirl = vec3(rot(q.xy, 1.17 * sin(t) + 1.42 * 0.24), q.z);
    swirl = vec3(swirl.x, rot(swirl.yz, 1.37 * sin(2.0 * t + 0.37 * sin(t)) + 0.25));
    vec3 iris = vec3(rot(q.xy, -1.21 * sin(t + 0.5 * sin(2.0 * t))), q.z);
    iris = vec3(iris.x, rot(iris.yz, 1.37 * sin(3.0 * t)));
    float swell = 0.061 * sin(4.0 * t - dot(q, vec3(1.92, -1.71, 0.61)));
    float a = length(vec2(length(q.xy) - 0.84, q.z)) - 0.076;
    float b = length(vec2(length(swirl.yz) - 0.595 - swell, swirl.x)) - 0.08;
    float c = length(vec2(length(iris.zx) - 0.319 + swell, iris.y)) - 0.064;
    float d = min(min(a, b), c) - 0.037 * 0.18;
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

float stormWake(vec2 q, float t) {
    float swell = sin(2.1*q.y+0.78*sin(2.0*q.x-2.0*t)+3.0*t);
    return (0.082+0.048*0.18)*swell+0.047*cos(3.4*q.x+3.71*q.y-4.0*t)+0.018*sin(8.7*q.x-7.1*q.y-6.0*t);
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
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float reach = 1.23;
    float aim = -dot(origin, ray);
    float entry = reach * reach - dot(origin, origin) + aim * aim;
    float travel = aim - sqrt(max(0.0, entry));
    if (rigChanged()) { travel = max(0.001, travel); }
    float cone = 1.0 / (lens * zoom * resolution.y);
    float farDepth = 5.5;
    if (rigChanged()) {
        cone *= rigFov();
        farDepth = length(origin) + 1.95;
    }
    float closest = 1.0;
    float gapPixels = 1.55;
    float surfaceTravel = travel;
    vec2 surfaceHit = vec2(1.0);
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        // A grazing ray can enter the antialiasing band and leave it again.
        // Keep the field and depth of the same sample in screen space.
        float separation = hit.x / max(0.0005, cone * travel);
        if (separation < gapPixels) {
            gapPixels = separation;
            surfaceTravel = travel;
            surfaceHit = hit;
        }
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > farDepth) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, gapPixels);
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
    vec2 stormWindow = vista;
    if (rigChanged()) { stormWindow = rigLayerUV(vista, 2.96 + 0.25 * sin(3.0 * t), 18.0); }
    float mist = vaporAt(2.36*stormWindow+vec2(0.97*cos(t-1.91*stormWindow.y),1.18*sin(2.0*t+1.61*stormWindow.x)));
    float flash = ridge(cos(6.0*t));
    float lightning = bell(113.0*(stormWindow.x+0.81+0.64*mist-0.19*stormWindow.y));
    vec3 tideSky = pigment(0.169)*(0.091+0.72*flash)*mist+vec3((0.32+5.4*flash)*lightning);
    float elev = vista.y+0.28+0.035*sin(t);
    tideSky += pigment(0.074)*(0.13+0.83*mist)*bell(3.0*elev);
    if (elev<-0.01) {
        vec2 v = vec2(vista.x,1.57);
        float d = -0.64/elev;
        vec2 hull = vec2(0.19*sin(2.0*t),0.57*cos(t));
        for (int j = 0; j < 4; j++) {
            float h = stormWake(v*d+hull,t)*smoothstep(0.06,0.47,-elev);
            d = mix(d,(h-0.64)/elev,0.71);
        }
        vec2 q = v*d+hull;
        float height = stormWake(q,t);
        vec2 grad = vec2(stormWake(q+vec2(0.03,0.0),t),stormWake(q+vec2(0.0,0.03),t))-vec2(height);
        vec3 n = normalize(vec3(-grad.x,0.03,-grad.y));
        vec3 reflection = reflect(normalize(vec3(v.x,elev,v.y)),n);
        float band = bell(14.0*(length(reflection.xy-vec2(drift.x,0.71))-0.39));
        float foam = smoothstep(0.049,0.135,height)*densityAt(17.1*q);
        vec3 surface = pigment(0.177)*(0.17+0.56*abs(reflection.y));
        surface += pigment(0.621)*(0.23+2.8*band)*bell(1.44*reflection.x);
        surface += vec3(0.46,0.86,0.98)*(1.96+flash)*foam;
        tideSky = mix(tideSky,surface,smoothstep(0.018,0.21,-elev));
    }
    col = tideSky+0.56*col;
    vec3 haze = col;
    if (coverage > 0.0) {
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
        float line = bell(cut / (0.019 + 0.048 * 0.16 + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.05 * s - 0.42 * (1.0 - smoothstep(0.36, 0.75, radius));
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * 0.16) * line);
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
        col += pigment(0.64) * (0.31 + 0.88 * scroll) * copper * (1.0 + 0.16);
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

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / 1.38, windowUV.y), 2.96 + 0.25 * sin(3.0 * t), 2.9) * vec2(1.38, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / 1.38, windowUV.y), 2.96 + 0.25 * sin(3.0 * t), 4.35) * vec2(1.38, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
