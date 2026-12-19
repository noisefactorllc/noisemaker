#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Extend the highlight shoulder smoothly above diffuse white.
vec3 nmHighlight(vec3 light) {
    vec3 excess = max(light - vec3(1.0), vec3(0.0));
    return sqrt(vec3(1.0) + excess * (excess / (vec3(1.0) + excess))) - vec3(1.0);
}


uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float motion;
uniform float orbitTilt;
uniform float lacquer;
uniform float detail;
uniform float lighting;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the opening shot.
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

// Glossy rings and a lacquered marble, lit by the curved strip of sky.
// The distance field used for shadows is also used for reflected rays.
vec2 plazaTorus(vec3 p, vec3 axis, float r, float w, float mat) {
    float h = dot(p, axis);
    vec2 q = vec2(length(p - axis * h) - r, h);
    return vec2(length(q) - w, mat);
}

vec2 plazaSurface(vec3 point, vec2 wave) {
    vec3 q = point - vec3(-0.36, 2.274 + 0.143 * wave.y, 3.02);
    vec2 hit = vec2(length(q) - 0.783, 1.0);
    vec2 band = plazaTorus(q, normalize(vec3(0.431 + 2.47 * (orbitTilt - 0.5) + 0.42 * wave.x, 1.0, 0.513 + 0.42 * wave.y)), 1.189 + 0.106 * wave.x, 0.128, 2.0);
    if (band.x < hit.x) { hit = band; }
    vec2 outer = plazaTorus(q, normalize(vec3(-0.917, 0.323 + 0.718 * wave.y, 0.573 + 0.681 * wave.x)), 1.674 + 0.091 * wave.x, 0.205 + 0.036 * wave.y, 3.0);
    if (outer.x < hit.x) { hit = outer; }
    vec2 orbit = plazaTorus(q, normalize(vec3(0.389 + 0.48 * wave.y, -0.233, 1.0)), 2.217 + 0.136 * wave.y, 0.044, 2.0);
    if (orbit.x < hit.x) { hit = orbit; }
    // Receding staggered aisles share the vanishing point.
    vec3 row = vec3(abs(point.x) - 4.68, point.y, 0.0);
    row.z = min(point.z - 3.0, 0.0) + 3.3 * (fract((max(point.z - 3.0, 0.0) / 3.3) + 0.5) - 0.5);
    float distanceAlong = 0.442 * (point.z - row.z) + 0.17 * point.x;
    float rise = 0.66 * (wave.x * sin(distanceAlong) + wave.y * cos(distanceAlong));
    float column = max(length(row.xz) - 0.568, point.y - 2.736 - rise);
    if (column < hit.x) { hit = vec2(column, 4.0); }
    float planet = length(row - vec3(0.0, 3.53 + rise, 0.0)) - 0.723;
    if (planet < hit.x) { hit = vec2(planet, 3.0); }
    return hit;
}

vec3 plazaSky(vec3 d, vec3 sun) {
    float planet = length(d - sun);
    float mask = 1.0 - smoothstep(0.202, 0.204, planet);
    float line = 1.0 - smoothstep(0.3, 0.318, abs(fract(d.y * 31.0) - 0.5));
    vec3 sky = mix(vec3(0.716, 0.241, 0.357), vec3(0.009, 0.017, 0.218), smoothstep(0.005, 0.47, d.y));
    sky += vec3(0.087, 0.081, 0.222) * (1.0 - smoothstep(0.16, 0.41, d.y)) * line * detail;
    sky += vec3(1.6, 0.81, 0.28) * (mask * mix(line, 1.0, smoothstep(0.06, 0.26, d.y)) + 0.046 / (planet * planet + 0.054)) * lighting;
    sky += vec3(0.24, 0.22, 0.18) * smoothstep(0.63, 1.0, d.y);
    return sky;
}

vec4 scene(vec2 p, float t) {
    vec2 wave = motion * vec2(cos(t - 0.34 * sin(t)), sin(2.0 * t - 0.72));
    vec3 eye = vec3(2.29 * motion, 1.704, -4.71);
    vec3 front = normalize(vec3(0.0, 1.708, 3.013) - eye);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), front));
    vec3 rd = normalize(front * 1.29 + right * p.x + cross(front, right) * p.y);
    if (rigChanged()) {
        eye = rigOrigin(eye, right, cross(front, right), front, length(vec3(0.0, 1.708, 3.013) - eye));
        vec3 rigAxial = front * dot(rd, front);
        rd = rigDirection(normalize(rigAxial + (rd - rigAxial) * rigFov()), right, cross(front, right), front);
    }
    vec3 sun = normalize(vec3(0.332, 0.19 + 0.083 * wave.y, 1.0));
    vec3 light = normalize(vec3(-0.51, 0.741, -0.425));
    float depth = 0.96;
    vec3 rgb = vec3(0.0);
    vec3 energy = vec3(1.0);
    for (int bounce = 0; bounce < 3; bounce++) {
        float planeD = 42.0;
        if (rd.y < -0.0001) { planeD = min(42.0, -eye.y / rd.y); }
        if (rigChanged()) {
            if (planeD <= 0.0) { planeD = 42.0; }
        }
        float travel = 0.005;
        vec2 hit = vec2(999.0);
        for (int stepP = 0; stepP < 69; stepP++) {
            hit = plazaSurface(eye + travel * rd, wave);
            if (hit.x < 0.0012 || travel >= planeD) { break; }
            travel += hit.x;
        }
        if (travel >= planeD || hit.x > 0.0012) {
            if (planeD >= 41.99) {
                rgb += energy * plazaSky(rd, sun);
                break;
            }
            travel = planeD;
            hit = vec2(0.0);
        }
        if (bounce == 0) { depth = clamp(0.061 * travel, 0.07, 0.96); }
        vec3 q = eye + travel * rd;
        vec3 normal = vec3(0.0, 1.0, 0.0);
        vec3 paint = vec3(0.89, 0.062, 0.047);
        float gloss = 0.126;
        if (hit.y == 0.0) {
            vec2 square = q.xz * 0.933;
            float footprint = travel / (fullResolution.y * zoom * max(0.014, abs(rd.y)));
            if (bounce > 0) { footprint *= 2.7; }
            float feather = clamp(0.62 * footprint, 0.014, 0.49);
            vec2 edgeD = abs(fract(square * 0.5) - vec2(0.5)) - vec2(0.25);
            vec2 tone = smoothstep(vec2(-feather), vec2(feather), 2.0 * edgeD);
            float tile = tone.x + tone.y - 2.0 * tone.x * tone.y;
            float filterSize = smoothstep(0.174, 1.35, footprint);
            float mask = mix(tile, 0.5, filterSize);
            paint = mix(vec3(0.024, 0.018, 0.054), vec3(0.733, 0.788, 0.948), mask);
            gloss = 0.474 * lacquer;
        } else {
            vec2 h = vec2(0.0014, -0.0014);
            vec3 gradient = h.xyy * plazaSurface(q + h.xyy, wave).x
                + h.yyx * plazaSurface(q + h.yyx, wave).x
                + h.yxy * plazaSurface(q + h.yxy, wave).x
                + h.xxx * plazaSurface(q + h.xxx, wave).x;
            normal = gradient / max(0.000001, length(gradient));
            if (hit.y == 2.0) { paint = vec3(1.0, 0.503, 0.043); gloss = 0.679; }
            if (hit.y == 3.0) { paint = vec3(0.664, 0.829, 0.962); gloss = 0.856; }
            if (hit.y == 4.0) {
                float veins = 0.5 + 0.5 * cos(32.0 * q.y + 1.577 * sin(8.0 * q.z) + 1.268 * sin(16.7 * q.x));
                paint = mix(vec3(0.023, 0.091, 0.188), vec3(0.18, 0.797, 0.667), veins * veins);
                gloss = 0.221;
            }
        }
        vec3 nextD = reflect(rd, normal);
        float sunlit = max(0.0, dot(normal, light));
        float shadow = 1.0;
        float s = 0.017;
        for (int i = 0; i < 19; i++) {
            if (sunlit < 0.002 || s > 9.0 || shadow <= 0.0) { break; }
            float d = plazaSurface(q + normal * 0.008 + light * s, wave).x;
            shadow = min(shadow, clamp(13.1 * d / s, 0.0, 1.0));
            s += max(d, 0.016);
        }
        vec3 local = paint * (vec3(0.092, 0.094, 0.173) + vec3(1.0, 0.892, 0.72) * sunlit * shadow * 1.67 * lighting);
        local += vec3(2.39) * shadow * pow(max(0.0, dot(nextD, light)), 62.0) * lighting;
        float fresnel = pow(clamp(1.0 + dot(normal, rd), 0.0, 1.0), 4.0);
        float reflectivity = gloss + (0.81 - gloss) * fresnel;
        vec3 reflectance = mix(vec3(1.0), paint, smoothstep(0.45, 0.74, gloss));
        float fog = 1.0 - exp(-0.00037 * travel * travel);
        rgb += energy * mix(local * (1.0 - reflectivity), vec3(0.76, 0.312, 0.43), fog);
        energy *= reflectivity * reflectance * (1.0 - fog);
        eye = q + normal * 0.005;
        rd = nextD;
        if (bounce == 2) { rgb += energy * plazaSky(rd, sun); }
    }
    if (nmExtendedColor) { return vec4(sqrt(vec3(1.0) - exp(-rgb * 1.339)) + nmHighlight(rgb * 1.339), depth); }
    return vec4(sqrt(vec3(1.0) - exp(-rgb * 1.339)), depth);
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = rotation * PI / 180.0;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
