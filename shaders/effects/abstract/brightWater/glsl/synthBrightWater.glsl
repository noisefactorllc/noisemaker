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
float abVelvet(float h,float widthV){
    float v = h/max(0.00001,widthV);
    return exp(-v*v);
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
vec4 scene(vec2 p,float cyclePhase){
    vec3 A = vec3(0.87207,0.94928,0.79791);
    vec3 B = vec3(0.33022,0.80452,0.76521);
    vec3 C = vec3(0.07761,0.32586,0.55432);
    vec3 D = vec3(0.02310,0.08678,0.33904);
    vec3 E = vec3(1.00000,0.85835,0.33022);
    float t = cyclePhase - (1.36*p.x+0.56*sin(4.3*p.y))*0.560;
    vec2 l = vec2(0.52*sin(2.0*t+2.3*p.y)+0.28*cos(t-1.1*p.x),0.66*cos(t+1.2*p.x));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(0.14000,-0.24000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q += gain*vec2(.12*sin(t+5.4*q.y),.047*sin(6.1*q.x-t));
    {
        float field = smoothstep(-.19,.76,q.y);
        ink = abOver(ink,abShade(field,D,C,B),1.00000,0.70000);
    }
    {
        vec2 u = q*6.40000;
        vec3 waves = vec3(0.0);
        float weight = 1.0;
        for(int j=0;j<4;j++){
            float k = float(j);
            u += (1.03000*gain)*vec2(cos(u.y+t+0.61*k),sin(u.x-2.0*t+1.4*k));
            float focusV = cos(u.x+0.8*cos(u.y+t))+cos(u.y-0.57*sin(u.x-t));
            float strand = abVelvet(focusV,0.17*soft);
            waves += weight*abShade(0.5+0.5*cos(k+u.y*0.34),B,C,E)*(0.35*exp(-abs(focusV))+strand*detail);
            u = abRotate(u,0.93)*1.33;
            weight *= 0.72;
        }
        ink = abGlow(ink,waves,(.61*smoothstep(-.4,.67,q.y)),0.41000);
    }
    q = abRotate(p-vec2(0.51000,0.14000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    {
        vec2 u = abRotate(q,0.41000);
        vec2 wind = abCurl(u*2.42000+l*.23,t);
        float slope = u.y+.51*gain*wind.y+.13*sin(u.x*3.17-t);
        float edgeV = abVelvet(slope,.033*soft);
        float upper = 1.0-exp(-max(0.0,slope)*3.32);
        vec3 densityV = abShade(.47+wind.x+upper*.44,D,C,A);
        float curlV = abFog(3.21*u+wind*1.23,-t);
        ink = abOver(ink,densityV,0.71000*(upper+.42*curlV),.51);
        ink = abGlow(ink,E,.39*edgeV*curlV*detail,.31);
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
