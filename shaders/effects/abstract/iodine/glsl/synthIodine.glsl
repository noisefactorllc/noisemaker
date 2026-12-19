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
vec3 abShade(float d,vec3 a,vec3 b,vec3 c){
    vec3 mid = mix(a,b,smoothstep(0.04,0.62,d));
    return mix(mid,c,smoothstep(0.58,1.0,d));
}
vec4 abOver(vec4 under,vec3 tint,float alpha,float z){
    float w = clamp(alpha,0.0,1.0);
    return mix(under,vec4(tint,z),w);
}
vec4 scene(vec2 p,float cyclePhase){
    vec3 A = vec3(0.00120,0.00938,0.02986);
    vec3 B = vec3(0.01024,0.06892,0.12259);
    vec3 C = vec3(0.02571,0.33022,0.32586);
    vec3 D = vec3(0.67097,0.13100,0.02844);
    vec3 E = vec3(1.00000,0.67097,0.24807);
    float t = cyclePhase - (1.7*p.x-1.43*p.y+0.41*sin(4.6*p.x+2.4*p.y))*0.890;
    vec2 l = vec2(0.58*sin(t-0.93*p.y),0.61*cos(2.0*t+1.2*p.x-1.3*p.y));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(-0.11000,-0.08000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    {
        vec2 u = abRotate(q,-1.20000);
        float amountV = 0.13000*gain;
        for(int k=0;k<2;k++){
            float stepV = float(k);
            u += amountV*vec2(sin(3.1*u.y+t+stepV),0.63*cos(2.6*u.x-2.0*t+0.7*stepV));
            u = abRotate(u,0.53);
            amountV *= 0.71;
        }
        q = u;
    }
    {
        float field = .42+.44*cos(5.61*q.y-l.y);
        ink = abOver(ink,abShade(field,B,D,D),1.00000,0.70000);
    }
    {
        float signal = 0.0;
        vec2 directionV = vec2(0.85,0.52);
        for(int j=0;j<5;j++){
            float k = float(j);
            directionV = abRotate(directionV,1.78+0.19*sin(k+t));
            float x = dot(directionV,q);
            float y = dot(directionV.yx*vec2(1.0,-1.0),q);
            signal += sin(26.00000*(x+.61*x*y)+k*1.69+sin(t+k)*1.61);
        }
        signal *= 0.44721;
        vec3 dye = abShade(0.46+0.39*signal,B,C,E);
        ink = abOver(ink,dye,abVelvet(q.y,.29),0.47+0.14*sin(signal));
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
