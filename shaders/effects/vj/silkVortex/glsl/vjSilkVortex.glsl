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

    // The vortices pull the upper and lower faces of the weave in opposite directions.
    vec2 pole = vec2(0.482 + 0.152 * cos(2.0 * t), 0.391 * sin(t + 0.39 * sin(3.0 * t)));
    float warp = 3.78 + 1.24 * 0.18 + 0.49 * cos(3.0 * t);
    vec2 eye = rot(p, 0.14 * cos(2.0 * t));
    col = pigment(-0.209) * (0.043 + 0.28 * bell(3.9 * length(p + pole)));
    col += pigment(0.113) * 0.262 * bell(3.6 * length(p - pole));
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        float depth = 0.33333 * k;
        float clock = 2.0 * t + k * 1.52;
        float drag = warp * (0.69 + 0.31 * depth);
        vec2 q = rot(eye, 0.12 * sin(clock) + 0.18 * 0.24) * (1.28 - 0.29 * depth);
        q = rot(q - pole, drag * bell(2.42 * length(q - pole))) + pole;
        q = rot(q + pole, -drag * bell(2.19 * length(q + pole))) - pole;
        float ripple = sin(3.85 * q.x + clock) + 0.23 * sin(8.32 * q.x - 3.0 * t);
        float width = 0.277 + 0.117 * cos(3.8 * q.x - clock) + 0.039 * 0.18;
        float along = (q.y + 0.198 * ripple + 0.33 * cos(clock)) / width;
        float d = abs(along) - 1.0;
        float turn = 2.9 * along + 1.64 * sin(4.72 * q.x - clock);
        float lobe = ridge(cos(turn + 0.69 * cos(clock + q.x)));
        float sheen = ridge(cos(2.2 * q.x - 3.0 * t + turn * 0.24));
        float yarn = cell(8.6 * along + 0.079 * sin(9.5 * q.x - 2.0 * t));
        float weave = bell(6.81 * yarn) * (1.0 - smoothstep(0.02, 0.084, fwidth(along)));
        float dye = 0.126 * sin(2.88 * depth + q.x + clock) - 0.054;
        vec3 fabric = pigment(dye) * (0.19 + 0.29 * pulse(turn) + 0.53 * lobe);
        fabric *= 0.71 + 0.47 * weave;
        fabric += pigment(0.222) * (0.073 + 0.56 * lobe + 0.32 * weave) * sheen;
        fabric += vec3(0.67, 0.45, 0.48) * (0.82 * lobe * sheen + 0.14 * weave);
        float cover = 1.0 - smoothstep(-0.021, 0.023, d);
        col *= 0.47 + 0.53 * smoothstep(0.0, 0.36, d);
        col = mix(col, fabric * (0.6 + 0.41 * depth), cover);
        col += neon(d, 0.018, 0.161) * (0.19 + 0.31 * 0.16 + 0.25 * sheen);
        col += neon(d - 0.143 - 0.041 * ripple, 0.007, -0.338) * (0.16 + 0.41 * sheen);
    }

    // The two swimmers bank through the cloth, turning the dorsal line away from the lens.
    vec3 rd = normalize(vec3(eye,3.19));
    vec3 rayEye = vec3(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.19);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 key = normalize(vec3(-0.59,0.61,-0.57));
    float nearest = 90.0;
    for (int j = 0; j < 2; j++) {
        float side = 1.0-2.0*float(j);
        float beat = 4.0*t+side;
        vec3 pos = vec3(pole*side,3.18+0.52*side*cos(2.0*t));
        if (rigChanged()) { pos -= rayEye; }
        vec3 axis = side*normalize(vec3(-0.37*sin(t),0.51+0.18*sin(3.0*t),-0.46*sin(2.0*t)));
        vec3 base = normalize(cross(vec3(0.0,0.0,1.0),axis));
        float roll = 0.61*sin(3.0*t+side)+0.24*0.24;
        vec3 across = base*cos(roll)+cross(axis,base)*sin(roll);
        vec3 dorsal = -cross(axis,across);
        float tint = 0.092+0.128*side;
        vec3 radii = vec3(0.347,0.145+0.016*0.18,0.161);
        vec4 body = ovalHit(rd,pos,axis,across,radii);
        if (body.w<nearest) {
            nearest = body.w;
            vec3 n = ovalNormal(body.xyz,axis,across,radii);
            float a = atan(body.y,-body.z+0.00001);
            float scales = ridge(cos(49.0*body.x+1.89*cos(12.0*a)));
            float cloud = sin(7.31*body.x+sin(a*3.0))+0.37*sin(19.0*body.x+2.0*a);
            vec3 skin = mix(pigment(tint),vec3(0.96,0.74,0.57),smoothstep(-0.18,0.25,cloud));
            col = glazeSurface(skin*(0.44+0.23*scales),n,rd,key,scales);
            col += pigment(0.176)*bell(a*12.0)*(0.31+0.16);
        }
        for (int k = 0; k < 2; k++) {
            float signFin = float(k)*2.0-1.0;
            float swish = 0.47*sin(beat+0.84*sin(t-side))+0.159*sin(7.0*t+side);
            vec3 heel = pos-0.295*axis;
            vec3 finAxis = normalize(-axis+across*(swish+0.43*signFin));
            vec3 rib = normalize(cross(dorsal,finAxis));
            vec3 finSize = vec3(0.157,0.055,0.035);
            vec4 fin = ovalHit(rd,heel+finAxis*0.126,finAxis,rib,finSize);
            if (fin.w<nearest) {
                nearest = fin.w;
                vec3 n = ovalNormal(fin.xyz,finAxis,rib,finSize);
                float vein = ridge(cos(18.7*fin.y+1.7*fin.x));
                col = glazeSurface(pigment(tint)*(0.43+vein),n,rd,key,vein);
            }
            vec3 lens = pos+0.238*axis+0.08*across*signFin+0.073*dorsal;
            vec4 pearl = ovalHit(rd,lens,axis,across,vec3(0.031));
            if (pearl.w<nearest) {
                nearest = pearl.w;
                col = vec3(0.034,0.017,0.053)+vec3(0.82)*bell(length(pearl.xy-vec2(-0.18,0.31))*6.4);
            }
        }
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 fleckWindow = eye;
        if (rigChanged()) { fleckWindow = rigLayerUV(eye, 3.19, 1.85 + depth); }
        vec2 stream = fleckWindow + 0.16 * vec2(sin(2.0 * t + depth), cos(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(0.62, 1.18)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.203) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.07;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
