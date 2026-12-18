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
float abVelvet(float h,float widthV){
    float v = h/max(0.00001,widthV);
    return exp(-v*v);
}
float abPulse(vec2 p){
    return exp(-dot(p,p));
}
vec4 abGlow(vec4 under,vec3 tint,float amount,float z){
    float intensity = max(0.0,amount);
    return vec4(under.rgb+tint*intensity,mix(under.w,z,1.0-exp(-intensity)));
}
vec4 scene(vec2 p,float t){
    vec3 A = vec3(0.00564,0.00632,0.01607);
    vec3 B = vec3(0.06892,0.00632,0.05113);
    vec3 C = vec3(0.53772,0.02986,0.05873);
    vec3 D = vec3(0.94214,0.13387,0.02986);
    vec3 E = vec3(1.00000,0.65884,0.49989);
    vec2 l = vec2(cos(t),sin(t));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(-0.21000,0.13000),-0.31000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    {
        vec2 u = abRotate(q,-1.61000);
        float amountV = 0.14000*gain;
        for(int k=0;k<3;k++){
            float stepV = float(k);
            u += amountV*vec2(sin(3.1*u.y+t+stepV),cos(2.6*u.x-t+0.7*stepV));
            u = abRotate(u,0.53);
            amountV *= 0.71;
        }
        q = u;
    }
    {
        vec2 rel = abRotate(q-vec2(-0.21000,0.00000),0.00000)/(vec2(1.00000,0.31000)*soft);
        float energy = 0.87000*abPulse(rel);
        ink = abGlow(ink,B,energy,0.38000);
    }
    {
        float angleV = (q.y/(.36+q.x*q.x)+.49*cos(t+q.x*4.0))*63.00000;
        float strand = 0.5+0.5*sin(angleV+0.61*cos(0.39*angleV+q.x*13.61));
        float hot = pow(strand,5.0+14.0*detail)*(abVelvet(q.y,.21));
        ink = abGlow(ink,D,hot*1.09000*detail,0.39000);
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
