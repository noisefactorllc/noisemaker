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
    vec2 flow = vec2(0.41*sin(2.0*a+1.36*p.y),0.52*sin(a+0.82*p.x+1.64*p.y));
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
float abDust(vec2 p,float a,float softness){
    vec2 cell = floor(p);
    vec2 u = fract(p)-vec2(0.5);
    float id = abHash(ivec2(cell));
    vec2 offset = vec2(0.063*sin(a+id*17.3),0.16*cos(a+0.38*cell.x+id));
    float sizeV = softness*(0.04+0.11*id)*(0.81+0.38*sin(2.0*a+0.42*cell.y+6.3*id));
    return abPulse((u-offset)/sizeV)*smoothstep(0.48,0.96,id);
}
vec2 abSwirl(vec2 p,float a,float power){
    float m = dot(p,p);
    return abRotate(p,(power+0.34*sin(a-5.8*m+1.6*p.y))/(1.0+m*4.21));
}
vec4 scene(vec2 p,float cyclePhase){
    vec3 A = vec3(0.01112,0.00120,0.02185);
    vec3 B = vec3(0.15471,0.02571,0.15165);
    vec3 C = vec3(0.89282,0.11712,0.05113);
    vec3 D = vec3(0.00025,0.57115,0.51595);
    vec3 E = vec3(0.98538,0.91381,0.58251);
    float t = cyclePhase - (-1.53*p.y+1.22*sin(2.0*p.x))*0.725;
    vec2 l = vec2(0.41*sin(2.0*t+1.36*p.y),0.52*sin(t+0.82*p.x+1.64*p.y));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(-0.11000,0.06000),0.56000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q += abCurl(q*1.60000,t)*(0.26000*gain);
    {
        vec2 rel = abRotate(q-vec2((-.27+.22*l.x),-0.11000),0.40000)/(vec2(0.31000,0.43000)*soft);
        float energy = 0.97000*abPulse(rel);
        ink = abGlow(ink,C,energy,0.38000);
    }
    {
        vec2 rel = abRotate(q-vec2((.18-.13*l.x),0.08000),0.29000)/(vec2(0.34000,0.51000)*soft);
        float energy = 0.98000*abPulse(rel);
        ink = abGlow(ink,D,energy,0.38000);
    }
    {
        float delta = q.x+.19*sin(q.y*3.2+t);
        float w = 0.03400*soft;
        float radiance = 0.67000*abVelvet(delta,w);

        ink = abGlow(ink,E,radiance,0.40000);
    }
    q = abRotate(p-vec2(0.16000,-0.17000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,0.72000*gain);
    {
        vec2 s = q*2.47000;
        float cloud = abFog(s+gain*abCurl(s*0.66,t)*1.46,-t);
        vec3 vapor = abShade((cloud-0.48)*1.94+0.5,A,C,B);
        ink = abOver(ink,vapor,0.63000*(smoothstep(-.01,.51,q.y)),0.78-cloud*0.55);
    }
    {
        float motes = abDust(q*21.00000,t,soft)*(abPulse(q*2.91));
        ink = abGlow(ink,E,motes*0.68000*detail,0.26000);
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
