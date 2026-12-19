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
float abNoise(vec2 p){
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f*f*f*(f*(f*6.0-vec2(15.0))+vec2(10.0));
    uvec3 loPhase = latticePhase(ivec2(i));
    uvec3 hiPhase = latticePhase(ivec2(i) + ivec2(1));
    float a = mix(phaseMix(loPhase),phaseMix(uvec3(hiPhase.x, loPhase.y, hiPhase.z)),u.x);
    float b = mix(phaseMix(uvec3(loPhase.x, hiPhase.y, loPhase.z)),phaseMix(hiPhase),u.x);
    return mix(a,b,u.y);
}
float abCloud(vec2 p){
    vec2 u = abRotate(p*2.12,0.72)+vec2(3.7,8.1);
    vec2 v = abRotate(u*2.07,-0.43)+vec2(8.6,4.3);
    return abNoise(p)*0.537+abNoise(u)*0.267+abNoise(v)*0.131+abNoise(v*2.11)*0.065;
}
vec2 abCurl(vec2 p,float a){
    vec2 flow = vec2(0.52*sin(2.0*a+2.3*p.y)+0.28*cos(a-1.1*p.x),0.66*cos(a+1.2*p.x));
    float x = abCloud(p+flow*0.54+vec2(11.4,3.7));
    float y = abCloud(abRotate(p,1.81)-flow*0.46);
    return vec2(y-0.5,0.5-x);
}
float abFog(vec2 p,float a){
    vec2 f = p;
    float strength = 0.5;
    float total = 0.0;
    for(int j=0;j<5;j++){
        float k = float(j);
        f += 0.66*vec2(cos(f.y+a+k),sin(f.x-2.0*a+k+0.36*sin(a-k)));
        total += strength*abNoise(f+vec2(4.51,1.59));
        strength *= 0.51;
        f = abRotate(f*2.07,0.82);
    }
    return total;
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
    vec3 A = vec3(0.88588,0.81116,0.61135);
    vec3 B = vec3(0.05873,0.13100,0.29191);
    vec3 C = vec3(0.24425,0.40856,0.53772);
    vec3 D = vec3(0.04066,0.17369,0.32586);
    vec3 E = vec3(1.00000,1.00000,0.97811);
    float t = cyclePhase - (1.36*p.x+0.56*sin(4.3*p.y))*0.835;
    vec2 l = vec2(0.52*sin(2.0*t+2.3*p.y)+0.28*cos(t-1.1*p.x),0.66*cos(t+1.2*p.x));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(-0.17000,0.06000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q += abCurl(q*1.14000,t)*(0.46000*gain);
    {
        float trans = 1.0;
        vec3 fogColor = vec3(0.0);
        float focusW = 0.0;
        for(int j=0;j<16;j++){
            float section = (float(j)+0.5)/16.0;
            vec3 pos = vec3(q*(0.88+0.27*section),section*1.70000-0.71);
            pos += vec3(0.11*l*(1.0-section),0.23*sin(t-5.33*section));
            float valueV = abVolume(pos*2.24000,t-2.6*section);
            float extinction = smoothstep(-0.01000-0.11,-0.01000+0.41*soft,valueV);
            float weightV = (1.0-exp(-extinction*0.61000))*trans;
            vec3 albedo = abShade(0.44+0.38*valueV+0.35*section,D,C,B);
            fogColor += albedo*weightV*(0.68+0.53*lighting);
            focusW += weightV*(0.2+0.61*section);
            trans *= 1.0-weightV/max(trans,0.00001);
        }
        float gate = 1.0;
        float cover = max(0.00001,1.0-trans);
        ink = abOver(ink,fogColor/cover,cover*gate,focusW/cover);
    }
    {
        vec2 rel = abRotate(q-vec2(0.53000,-0.21000),0.00000)/(vec2(0.66000,0.59000)*soft);
        float energy = 0.61000*abPulse(rel);
        ink = abGlow(ink,E,energy,0.38000);
    }
    q = abRotate(p-vec2(0.24000,0.06000),0.42000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q += abCurl(q*1.63000,t)*(0.47000*gain);
    {
        vec2 u = abRotate(q,-0.34000)*1.32000;
        float delta = .046+.04*soft;
        vec2 shiftX = vec2(delta,0.0);
        vec2 shiftY = vec2(0.0,delta);
        float surfaceV = abFog(u,t);
        float dx = abFog(u+shiftX,t)-abFog(u-shiftX,t);
        float dy = abFog(u+shiftY,t)-abFog(u-shiftY,t);
        vec3 normalV = normalize(vec3(dx*gain,dy*gain,delta*1.21));
        float glint = pow(max(0.0,dot(normalV,normalize(vec3(.62,.74,.87)))),8.3);
        vec3 tintV = abShade(surfaceV+.38*normalV.y,B,C,A);
        ink = abOver(ink,tintV,.83,.74-.45*surfaceV);
        ink = abGlow(ink,E,glint*detail,.34);
    }
    {
        vec2 rel = abRotate(q-vec2(0.41000,0.09000),0.00000)/(vec2(0.37000,0.66000)*soft);
        float energy = 0.73000*abPulse(rel);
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
