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
uniform float form;
uniform float spread;
uniform float detail;
uniform float lighting;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

vec2 abRotate(vec2 u,float a){
    return cos(a)*u+sin(a)*vec2(-u.y,u.x);
}
// Preserve the original lattice phases with Q24 fixed-point products.
// Split the operands so both backends need only unsigned 32-bit arithmetic.
uint phaseProduct(uint a, uint b) {
    uint ah = a >> 16u;
    uint bh = b >> 16u;
    uint al = a & 65535u;
    uint bl = b & 65535u;
    // Overflow in the final mix discards only whole cycles.
    return ((ah * bh) << 8u) + ((ah * bl + al * bh + ((al * bl) >> 16u) + 128u) >> 8u);
}

float phaseMix(uvec3 p) {
    uvec3 q = p.yzx + uvec3(657163520u);
    uint d = phaseProduct(p.x, q.x) + phaseProduct(p.y, q.y) + phaseProduct(p.z, q.z);
    return float(phaseProduct(p.x + p.y + d + d, p.z + d) & 16777215u) / 16777216.0;
}

uvec3 latticePhase(ivec2 cell) {
    uvec3 key = uvec3(13837848u, 13824426u, 13059385u);
    uvec3 r = uvec3(cell.xyx) * key;
    // Retain the original phase spacing farther from the image center.
    uvec3 mask = (uvec3(abs(cell.xyx)) * (key >> uvec3(8u))) >> uvec3(16u);
    mask |= mask >> uvec3(1u);
    mask |= mask >> uvec3(2u);
    mask |= mask >> uvec3(4u);
    mask |= mask >> uvec3(8u);
    uvec3 odd = min(min(mask, r & (mask + uvec3(1u))), uvec3(1u));
    r = (r + (mask >> uvec3(1u)) + odd) & ~mask;
    return ((r + uvec3(3u) + ((r >> uvec3(3u)) & uvec3(1u))) >> uvec3(3u)) & uvec3(16777215u);
}

float abHash(ivec2 cell) {
    return phaseMix(latticePhase(cell));
}
float abVelvet(float h,float widthV){
    float v = h/max(0.00001,widthV);
    return exp(-v*v);
}
float abPulse(vec2 p){
    return exp(-dot(p,p));
}
vec3 abShade(float d,vec3 a,vec3 b,vec3 c){
    vec3 mid = mix(a,b,smoothstep(0.04,0.62,d));
    return mix(mid,c,smoothstep(0.58,1.0,d));
}
vec4 abOver(vec4 under,vec3 tint,float alpha,float z){
    float w = clamp(alpha,0.0,1.0);
    return mix(under,vec4(tint,z),w);
}
vec4 abGlow(vec4 under,vec3 tint,float amount,float z){
    float intensity = max(0.0,amount);
    return vec4(under.rgb+tint*intensity,mix(under.w,z,1.0-exp(-intensity)));
}
vec2 abSwirl(vec2 p,float a,float power){
    float m = dot(p,p);
    return abRotate(p,(power+0.34*sin(a-5.8*m+1.6*p.y))/(1.0+m*4.21));
}
float abVolume(vec3 pos,float angleV){
    vec3 f = pos;
    float pattern = 0.0;
    float weight = 0.56;
    for(int i=0;i<4;i++){
        f += 0.74*cos(f.yzx+vec3(angleV,-angleV,angleV));
        float densityV = dot(sin(f),cos(f.zxy+vec3(0.62)))*0.48;
        pattern += weight*densityV;
        f = vec3(abRotate(f.yz,0.76),f.x)*1.87+vec3(1.67,3.93,0.67);
        weight *= 0.51;
    }
    return pattern;
}
vec4 scene(vec2 p,float cyclePhase){
    vec3 A = vec3(0.01204,0.00012,0.01204);
    vec3 B = vec3(0.13968,0.00064,0.01204);
    vec3 C = vec3(0.66489,0.01716,0.02185);
    vec3 D = vec3(0.99268,0.22557,0.00564);
    vec3 E = vec3(1.00000,0.92792,0.58251);
    float t = cyclePhase - (2.77*p.y+0.47*sin(p.x*5.0))*0.615;
    vec2 l = vec2(0.4*cos(2.0*t-1.17*p.y),0.83*sin(t-1.9*p.y));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(-0.05000,-0.11000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,1.62000*gain);
    {
        float trans = 1.0;
        vec3 fogColor = vec3(0.0);
        float focusW = 0.0;
        for(int j=0;j<16;j++){
            float section = (float(j)+0.5)/16.0;
            vec3 pos = vec3(q*(0.88+0.27*section),section*1.08000-0.71);
            pos += vec3(0.11*l*(1.0-section),0.23*sin(t-3.61*section));
            float valueV = abVolume(pos*3.76000,t-2.6*section);
            float extinction = smoothstep(-0.04000-0.11,-0.04000+0.41*soft,valueV);
            float weightV = (1.0-exp(-extinction*0.44000))*trans;
            vec3 albedo = abShade(0.44+0.38*valueV+0.35*section,B,C,D);
            fogColor += albedo*weightV*(0.68+0.53*lighting);
            focusW += weightV*(0.2+0.61*section);
            trans *= 1.0-weightV/max(trans,0.00001);
        }
        float gate = abPulse(q*1.26);
        float cover = max(0.00001,1.0-trans);
        ink = abOver(ink,fogColor/cover,cover*gate,focusW/cover);
    }
    {
        vec2 u = q*3.73000;
        vec3 waves = vec3(0.0);
        float weight = 1.0;
        for(int j=0;j<3;j++){
            float k = float(j);
            u += (0.97000*gain)*vec2(cos(u.y+t+0.61*k),sin(u.x-2.0*t+1.4*k));
            float focusV = cos(u.x+0.8*cos(u.y+t))+cos(u.y-0.57*sin(u.x-t));
            float strand = abVelvet(focusV,0.17*soft);
            waves += weight*abShade(0.5+0.5*cos(k+u.y*0.34),C,C,E)*(0.35*exp(-abs(focusV))+strand*detail);
            u = abRotate(u,0.93)*1.33;
            weight *= 0.72;
        }
        ink = abGlow(ink,waves,(abPulse(q*2.86)),0.41000);
    }
    {
        vec2 rel = abRotate(q-vec2(0.03000,0.07000),0.00000)/(vec2(0.24000,0.19000)*soft);
        float energy = 0.93000*abPulse(rel);
        ink = abGlow(ink,E,energy,0.38000);
    }
    float luminanceV = 0.56+0.77*lighting;
    float grain = (abHash(ivec2(floor(p*fullResolution.y)))-0.5)*0.006*detail;
    vec3 col = max(ink.rgb*luminanceV,vec3(0.0));
    if (nmExtendedColor) { return vec4(max(vec3(0.0), pow(vec3(1.0)-exp(-1.57*col),vec3(0.53)) + nmHighlight(1.57 * col) + vec3(grain)), clamp(ink.w,0.06,0.98)); }
    col = pow(vec3(1.0)-exp(-1.57*col),vec3(0.53));
    return vec4(clamp(col+vec3(grain),vec3(0.0),vec3(1.0)),clamp(ink.w,0.06,0.98));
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
