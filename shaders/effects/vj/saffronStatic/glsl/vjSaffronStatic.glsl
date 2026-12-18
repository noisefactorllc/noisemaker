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

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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

// Ray parameter and local coordinates on the nearest face of an oriented ellipsoid.
vec4 ovalHit(vec3 rayDir, vec3 center, vec3 axis, vec3 flank, vec3 radii) {
    vec3 up = cross(axis,flank);
    vec3 o = -vec3(dot(center,axis),dot(center,flank),dot(center,up))/radii;
    vec3 d = vec3(dot(rayDir,axis),dot(rayDir,flank),dot(rayDir,up))/radii;
    float inv = 1.0/dot(d,d);
    float closeT = -dot(o,d)*inv;
    vec3 foot = o+closeT*d;
    float delta = 1.0-dot(foot,foot);
    if (delta <= 0.0) {
        return vec4(0.0,0.0,0.0,99.0);
    }
    float nearT = closeT-sqrt(delta*inv);
    return vec4(o+d*nearT,nearT);
}

vec3 ovalNormal(vec3 localPos, vec3 axis, vec3 flank, vec3 radii) {
    vec3 v = localPos/radii;
    return normalize(axis*v.x+flank*v.y+cross(axis,flank)*v.z);
}

vec3 glazeSurface(vec3 tint, vec3 n, vec3 rayDir, vec3 key, float grain) {
    vec3 view = reflect(rayDir,n);
    float rim = 1.0-clamp(-dot(rayDir,n),0.0,1.0);
    float lamp = ridge(max(dot(view,key),0.0));
    float panel = bell(21.0*(view.y+0.29*view.x-0.43));
    vec3 enamelLight = tint*(0.29+0.97*max(0.0,dot(n,key))+0.37*grain);
    enamelLight += (vec3(0.22)+tint)*(rim*rim*1.27+0.41*panel);
    return enamelLight+vec3(1.4*lamp*lamp*lamp+0.181*panel);
}
void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Gather the cloth toward a moving pinch. The outer hems peel back at different rates.
    vec2 eye = rot(p, 0.347 + 0.238 * sin(2.0 * t));
    float ray = bell(4.2 * (eye.y - 0.31 * sin(2.2 * eye.x - 2.0 * t)));
    col = pigment(-0.114) * (0.041 + 0.272 * ray);
    col += pigment(0.482) * 0.145 * bell(2.3 * length(p + vec2(0.58, 0.0)));
    vec2 sunCenter = vec2(0.269*cos(t),0.151+0.082*sin(2.0*t));
    vec2 sky = eye-sunCenter;
    vec3 gold = pigment(0.047)+vec3(0.36,0.208,0.056);
    vec3 rd = normalize(vec3(eye,3.0));
    vec3 rayEye = vec3(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 key = normalize(vec3(-0.61,0.61,-0.36+0.27*cos(t)));
    vec3 axis = vec3(cos(t),0.0,sin(t));
    vec3 flank = vec3(-sin(t)*sin(2.0*t),cos(2.0*t),cos(t)*sin(2.0*t));
    vec3 extent = vec3(0.396,0.32+0.046*bass,0.36);
    vec3 sunPos = vec3(sunCenter, 3.0);
    if (rigChanged()) { sunPos -= rayEye; }
    vec4 gem = ovalHit(rd,sunPos,axis,flank,extent);
    col += gold*(0.092+0.42*bell(2.1*sky.y)+1.1*bell(9.1*(length(sky)-0.34)));
    if (gem.w<90.0) {
        vec3 normal = ovalNormal(gem.xyz,axis,flank,extent);
        float seam = bell(17.0*sin(15.0*gem.y+2.3*sin(6.0*gem.z+2.0*t)));
        float spark = ridge(cos(15.0*gem.x+7.0*gem.z));
        col = glazeSurface(gold*(0.62+0.52*spark),normal,rd,key,seam);
        col += (gold+vec3(0.41))*seam*(1.61+treble);
    }
    for (int i = 0; i < 5; i++) {
        float k = float(i);
        float side = cos(k * TAU * 0.5);
        float z = k * 0.25;
        float clock = 2.0 * t + 1.53 * k;
        vec2 planeUV = eye*(1.12-0.26*z)/(1.0+0.33*sin(clock)*eye.x/sqrt(1.0+eye.x*eye.x));
        vec2 q = rot(planeUV,0.21*sin(clock)+0.17*mid*side);
        float x = q.x * (1.13 - 0.39 * z) + 0.33 * cos(clock - 0.4 * q.y);
        float pinch = bell(1.91 * (x - 0.61 * cos(2.0 * t - z)));
        float width = 0.338 - 0.14 * pinch + 0.133 * bass + 0.058 * sin(4.2 * x + clock);
        float arc = (0.138 + 0.29 * z) * sin(2.37 * x + clock) + 0.078 * cos(5.0 * x - 3.0 * t);
        float parting = 0.43 * bell(1.34 * (x - sunCenter.x));
        float y = (q.y - arc + side * (0.408 + 0.49 * z + parting)) / width;
        float d = abs(y) - 1.0;
        float pleat = 6.6 * y + 0.94 * sin(x * 2.77 - 3.0 * t + k) + 0.37 * cos(5.0 * y + clock);
        float trough = pulse(pleat);
        float foldLight = pulse(pleat + 0.71 * cos(clock + x));
        float sheen = ridge(cos(pleat - 0.74 + 0.44 * sin(3.0 * t + k + x)));
        float fiber = 94.0 * y + 2.3 * cos(4.0 * x - clock);
        float yarn = (0.5 + 0.5 * sin(fiber)) * (1.0 - smoothstep(1.1, 3.4, fwidth(fiber)));
        float shuttle = ridge(cos(3.74 * x + 0.19 * y - 4.0 * t));
        float stitch = bell(9.2 * cell(11.6 * x + 0.4 * y - 2.0 * t / TAU));
        float edge = bell(36.0 * (d + 0.087));
        vec3 silk = pigment(-0.089 + 0.101 * foldLight + 0.039 * z) * (0.25 + 1.08 * trough);
        silk *= 0.39 + 0.22 * yarn + 0.51 * foldLight;
        silk += (pigment(0.056) + vec3(0.38, 0.27, 0.16)) * sheen * (0.24 + 0.91 * shuttle);
        silk += vec3(0.72, 0.82, 0.91) * edge * (0.32 + (0.81 + treble) * stitch);
        float motif = abs(cell(2.6 * x)) + abs(abs(y) - 0.62) * 0.69;
        float embroidery = bell((motif - 0.227) * 57.0) + 0.48 * bell((motif - 0.143) * 43.0);
        silk += gold * embroidery * (0.29 + 0.41 * foldLight);
        float dome = sqrt(max(0.0,1.0-y*y));
        vec3 twist = normalize(vec3(0.49*cos(2.37*x+clock),y+0.51*sin(pleat),-0.13-dome));
        silk *= 0.46+0.2*z+0.67*max(0.0,dot(key,twist));
        silk += gold*0.71*bell(21.0*(reflect(rd,twist).y-0.52));
        float cover = 1.0 - smoothstep(-0.012, 0.012, d);
        col *= 0.38 + 0.62 * smoothstep(0.0, 0.25, d);
        col = mix(col, silk * (0.62 + 0.38 * z), cover);
        col += neon(d, 0.009, 0.476) * (0.117 + 0.44 * shuttle);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 fleckWindow = eye;
        if (rigChanged()) { fleckWindow = rigLayerUV(eye, 3.0, 1.85 + depth); }
        vec2 stream = fleckWindow + vec2(0.39 * sin(t + depth), 0.16 * cos(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(0.53, 1.39)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.062) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.25;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
