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
    float id = abHash(cell);
    vec2 offset = 0.186*vec2(cos(a+id*17.3),sin(a+id*15.1));
    float sizeV = softness*(0.04+0.11*id);
    return abPulse((u-offset)/sizeV)*smoothstep(0.48,0.96,id);
}
vec4 scene(vec2 p,float t){
    vec3 A = vec3(0.00042,0.00090,0.02706);
    vec3 B = vec3(0.00856,0.04752,0.31292);
    vec3 C = vec3(0.01828,0.19368,0.65884);
    vec3 D = vec3(0.02571,0.73952,0.81116);
    vec3 E = vec3(0.97811,0.83124,0.37537);
    vec2 l = vec2(cos(t),sin(t));
    float gain = 0.54+0.92*form;
    float soft = 0.58+0.84*spread;
    vec2 q = p*(0.82+0.36*form);
    vec4 ink = vec4(A,0.8);
    q = abRotate(p-vec2(-0.29000,0.09000),0.24000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q += abCurl(q*2.44000,t)*(0.12000*gain);
    {
        float valueV = 0.0;
        for(int j=0;j<5;j++){
            float k = float(j);
            vec2 v = q-vec2(.42*cos(k*1.64+t),.49*sin(k*2.87-t));
            float r = sqrt(dot(v,v)+.002);
            valueV += sin(r*23.00000-2.0*t+k)*exp(-r*1.43);
        }
        ink = abOver(ink,abShade(.48+valueV*.33,B,C,D),abPulse(q*1.66),.49+.12*sin(valueV));
    }
    {
        float motes = abDust(q*24.00000+0.34*l,t,soft)*(abPulse(q*1.26));
        ink = abGlow(ink,E,motes*0.71000*detail,0.26000);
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
