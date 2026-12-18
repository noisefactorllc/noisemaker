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
uniform float angle;
uniform float phase;
uniform float motion;
uniform float form;
uniform float spread;
uniform float detail;
uniform float lighting;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 abRotate(vec2 u,float a){
    return cos(a)*u+sin(a)*vec2(-u.y,u.x);
}
float abHash(vec2 p){
    vec3 u = fract(p.xyx*vec3(0.1031,0.1030,0.0973));
    u += vec3(dot(u,u.yzx+vec3(39.17)));
    return fract((u.x+u.y)*u.z);
}
float abNoise(vec2 p){
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f*f*f*(f*(f*6.0-vec2(15.0))+vec2(10.0));
    float a = mix(abHash(i),abHash(i+vec2(1.0,0.0)),u.x);
    float b = mix(abHash(i+vec2(0.0,1.0)),abHash(i+vec2(1.0)),u.x);
    return mix(a,b,u.y);
}
float abCloud(vec2 p){
    vec2 u = abRotate(p*2.12,0.72)+vec2(3.7,8.1);
    vec2 v = abRotate(u*2.07,-0.43)+vec2(8.6,4.3);
    return abNoise(p)*0.537+abNoise(u)*0.267+abNoise(v)*0.131+abNoise(v*2.11)*0.065;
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
    return abRotate(p,power/(1.0+m*4.21)+0.23*sin(a+m*2.41));
}
vec4 scene(vec2 p,float t){
    vec3 A = vec3(0.00042,0.00703,0.04066);
    vec3 B = vec3(0.00632,0.05299,0.24046);
    vec3 C = vec3(0.01300,0.10914,0.38472);
    vec3 D = vec3(0.00064,0.47367,0.66489);
    vec3 E = vec3(0.65884,0.93501,0.97811);
    vec2 l = vec2(cos(t),sin(t));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(-0.33000,0.02000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    {
        vec2 u = abRotate(q,0.00000);
        float amountV = 0.20000*gain;
        for(int k=0;k<3;k++){
            float stepV = float(k);
            u += amountV*vec2(sin(3.1*u.y+t+stepV),cos(2.6*u.x-t+0.7*stepV));
            u = abRotate(u,0.53);
            amountV *= 0.71;
        }
        q = u;
    }
    q = abSwirl(q,t,1.50000*gain);
    {
        float field = abCloud(q*1.71+.39*l);
        ink = abOver(ink,abShade(field,A,B,C),1.00000,0.70000);
    }
    {
        vec2 rel = abRotate(q-vec2((.18*l.x),(.26*l.y)),-0.77000)/(vec2(0.59000,0.33000)*soft);
        float energy = 0.78000*abPulse(rel);
        ink = abGlow(ink,D,energy,0.38000);
    }
    {
        vec2 rel = abRotate(q-vec2(0.20000,0.13000),0.00000)/(vec2(0.26000,0.18000)*soft);
        float energy = 0.82000*abPulse(rel);
        ink = abGlow(ink,E,energy,0.38000);
    }
    float luminanceV = 0.56+0.77*lighting;
    float grain = (abHash(floor(p*fullResolution.y))-0.5)*0.006*detail;
    vec3 col = max(ink.rgb*luminanceV,vec3(0.0));
    if (nmExtendedColor) { return vec4(max(vec3(0.0), pow(vec3(1.0)-exp(-1.57*col),vec3(0.53)) + nmHighlight(1.57 * col) + vec3(grain)), clamp(ink.w,0.06,0.98)); }
    col = pow(vec3(1.0)-exp(-1.57*col),vec3(0.53));
    return vec4(clamp(col+vec3(grain),vec3(0.0),vec3(1.0)),clamp(ink.w,0.06,0.98));
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = TAU * angle;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
