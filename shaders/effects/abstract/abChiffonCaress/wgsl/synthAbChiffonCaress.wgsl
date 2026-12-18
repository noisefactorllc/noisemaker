const nmExtendedColor: bool = false;

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> angle: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> form: f32;
@group(0) @binding(7) var<uniform> spread: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;

const TAU: f32 = 6.28318530718;

fn abRotate(u: vec2f, a: f32) -> vec2f {
    return cos(a)*u+sin(a)*vec2f(-u.y,u.x);
}
fn abHash(p: vec2f) -> f32 {
    var u: vec3f = fract(p.xyx*vec3f(0.1031,0.1030,0.0973));
    u += vec3f(dot(u,u.yzx+vec3f(39.17)));
    return fract((u.x+u.y)*u.z);
}
fn abPulse(p: vec2f) -> f32 {
    return exp(-dot(p,p));
}
fn abShade(d: f32, a: vec3f, b: vec3f, c: vec3f) -> vec3f {
    var mid: vec3f = mix(a,b,smoothstep(0.04,0.62,d));
    return mix(mid,c,smoothstep(0.58,1.0,d));
}
fn abOver(under: vec4f, tint: vec3f, alpha: f32, z: f32) -> vec4f {
    var w: f32 = clamp(alpha,0.0,1.0);
    return mix(under,vec4f(tint,z),w);
}
fn abGlow(under: vec4f, tint: vec3f, amount: f32, z: f32) -> vec4f {
    var intensity: f32 = max(0.0,amount);
    return vec4f(under.rgb+tint*intensity,mix(under.w,z,1.0-exp(-intensity)));
}
fn scene(p: vec2f, t: f32) -> vec4f {
    var A: vec3f = vec3f(0.07539,0.04066,0.07986);
    var B: vec3f = vec3f(0.36612,0.18691,0.24807);
    var C: vec3f = vec3f(0.75875,0.40374,0.33462);
    var D: vec3f = vec3f(0.95645,0.77822,0.50522);
    var E: vec3f = vec3f(1.00000,0.97087,0.68936);
    var l: vec2f = vec2f(cos(t),sin(t));
    var gain: f32 = 0.54+0.92*form;
    var soft: f32 = 0.58+0.84*spread;
    var q: vec2f = p*(0.82+0.36*form);
    var ink: vec4f = vec4f(A,0.8);
    q = abRotate(p-vec2f(0.14000,-0.19000),0.42000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    {
        var field: f32 = 0.47+0.24*cos(q.x*3.2+l.x)+0.61*q.y;
        ink = abOver(ink,abShade(field,B,C,D),1.00000,0.70000);
    }
    {
        var u: vec2f = abRotate(q,0.00000);
        var amountV: f32 = 0.11000*gain;
        for(var k: i32 =0;k<2;k++){
            var stepV: f32 = f32(k);
            u += amountV*vec2f(sin(3.1*u.y+t+stepV),cos(2.6*u.x-t+0.7*stepV));
            u = abRotate(u,0.53);
            amountV *= 0.71;
        }
        q = u;
    }
    {
        var angleV: f32 = (q.x+0.21*sin(4.4*q.y+t))*128.00000;
        var strand: f32 = 0.5+0.5*sin(angleV+0.61*cos(0.39*angleV+q.x*13.61));
        var hot: f32 = pow(strand,5.0+14.0*detail)*(1.0);
        ink = abGlow(ink,E,hot*0.20000*detail,0.39000);
    }
    {
        var rel: vec2f = abRotate(q-vec2f(0.00000,-0.03000),0.00000)/(vec2f(0.96000,0.27000)*soft);
        var energy: f32 = 0.23000*abPulse(rel);
        ink = abGlow(ink,E,energy,0.38000);
    }
    var luminanceV: f32 = 0.56+0.77*lighting;
    var grain: f32 = (abHash(floor(p*fullResolution.y))-0.5)*0.006*detail;
    var col: vec3f = max(ink.rgb*luminanceV,vec3f(0.0));
    if (nmExtendedColor) { return vec4f(max(vec3f(0.0), pow(vec3f(1.0)-exp(-1.57*col),vec3f(0.53)) + nmHighlight(1.57 * col) + vec3f(grain)), clamp(ink.w,0.06,0.98)); }
    col = pow(vec3f(1.0)-exp(-1.57*col),vec3f(0.53));
    return vec4f(clamp(col+vec3f(grain),vec3f(0.0),vec3f(1.0)),clamp(ink.w,0.06,0.98));
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = TAU * angle;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
