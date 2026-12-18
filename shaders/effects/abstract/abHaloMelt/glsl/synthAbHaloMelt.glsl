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
vec2 abCurl(vec2 p,float a){
    vec2 flow = vec2(cos(a),sin(a));
    float x = abCloud(p+flow*0.54+vec2(11.4,3.7));
    float y = abCloud(abRotate(p,1.81)-flow*0.46);
    return vec2(y-0.5,0.5-x);
}
float abVelvet(float h,float widthV){
    float v = h/max(0.00001,widthV);
    return exp(-v*v);
}
float abPulse(vec2 p){
    return exp(-dot(p,p));
}
vec4 abOver(vec4 under,vec3 tint,float alpha,float z){
    float w = clamp(alpha,0.0,1.0);
    return mix(under,vec4(tint,z),w);
}
vec4 abGlow(vec4 under,vec3 tint,float amount,float z){
    float intensity = max(0.0,amount);
    return vec4(under.rgb+tint*intensity,mix(under.w,z,1.0-exp(-intensity)));
}
vec4 scene(vec2 p,float t){
    vec3 A = vec3(0.00064,0.00280,0.00778);
    vec3 B = vec3(0.02310,0.04402,0.07761);
    vec3 C = vec3(0.73952,0.94214,0.88588);
    vec3 D = vec3(0.04752,0.24046,0.29191);
    vec3 E = vec3(1.00000,0.99268,0.55432);
    vec2 l = vec2(cos(t),sin(t));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(0.21000,-0.06000),0.19000)*0.86000*((0.89+0.11*gain)/(0.77+0.23*soft));
    {
        vec2 u = abRotate(q,0.00000);
        float amountV = 0.16000*gain;
        for(int k=0;k<2;k++){
            float stepV = float(k);
            u += amountV*vec2(sin(3.1*u.y+t+stepV),cos(2.6*u.x-t+0.7*stepV));
            u = abRotate(u,0.53);
            amountV *= 0.71;
        }
        q = u;
    }
    {
        vec2 u = q*1.32000;
        vec2 fieldV = abCurl(u,t);
        vec2 deltaV = abCurl(u+2.06000*gain*fieldV,-t+1.79);
        float border = length(deltaV+fieldV*0.42)-0.19;
        float fraction = smoothstep(-0.13*soft,0.14*soft,border);
        ink = abOver(ink,mix(B,D,fraction),0.86,0.7-0.34*fraction);
        ink = abGlow(ink,E,abVelvet(border,0.021*soft)*0.80000*detail,0.38000);
    }
    {
        float delayV = 3.4*length(q)+.53*sin(t)+1.72*q.y;
        vec3 fringe = 0.5*vec3(1.0)+0.5*cos(vec3(1.12,1.61,2.13)*delayV+vec3(0.0,1.96,4.12));
        vec3 film = mix(B,C,fringe.x)*0.49+D*fringe.y*0.37+fringe*fringe*0.39;
        ink = abOver(ink,film*0.79000,(.41*abPulse(q*2.0)),0.47);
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
