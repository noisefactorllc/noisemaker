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
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float grainHash(ivec2 tile) {
    uint bits = uint(tile.x)*1597334677u + uint(tile.y)*3812015801u;
    bits = (bits ^ (bits >> 16u))*2246822519u;
    bits = (bits ^ (bits >> 13u))*3266489917u;
    return float((bits ^ (bits >> 16u)) & 16777215u)/16777216.0;
}
float gNoise(vec2 q) {
    vec2 i = floor(q);
    vec2 u = fract(q);
    vec2 w = u*u*(vec2(3.0)-2.0*u);
    float a = mix(grainHash(ivec2(i)),grainHash(ivec2(i+vec2(1.0,0.0))),w.x);
    float b = mix(grainHash(ivec2(i+vec2(0.0,1.0))),grainHash(ivec2(i+vec2(1.0))),w.x);
    return mix(a,b,w.y);
}
vec2 twistXY(vec2 q,float a) {
    return q*cos(a)+vec2(-q.y,q.x)*sin(a);
}
float crest(float d,float w) {
    float k = d/w;
    return exp(-k*k);
}
float bead(float d,float w) {
    float k = d/w;
    return sqrt(max(0.0,1.0-k*k));
}
float groove(float d) {
    return abs(fract(d+0.5)-0.5);
}
float edgeCut(float d,float w) {
    return smoothstep(-w,w,d);
}
float capCenter(vec2 q,float w) { return bead(length(q),w); }
float angleOf(vec2 q) { return atan(q.y,q.x+0.000001); }
float stitching(float u,float d,float rate) {
    vec2 p = vec2(2.31*groove(u*rate),d*rate*6.9);
    return bead(length(p),1.0);
}
float oblong(vec2 q,vec2 wh,float w) {
    vec2 d = abs(q)-wh;
    return length(max(vec2(0.0),d))+min(0.0,max(d.x,d.y))-w;
}
vec3 mCell(vec2 q) {
    vec2 p = fract(q);
    float nearest = 9.0;
    float nextD = 9.0;
    float marker = 0.0;
    for(int j=0;j<9;j++){
        vec2 offset = vec2(float(j%3),float(j/3))-vec2(1.0);
        vec2 addr = floor(q)+offset;
        float ra = grainHash(ivec2(addr));
        vec2 d = offset+vec2(0.106)+0.788*vec2(ra,grainHash(ivec2(addr+vec2(11.0,8.0))))-p;
        float dd = dot(d,d);
        if(dd<nearest) {
            nextD=nearest;
            nearest=dd;
            marker=ra;
        } else {
            nextD=min(nextD,dd);
        }
    }
    return vec3(sqrt(nearest),sqrt(nextD)-sqrt(nearest),marker);
}
vec3 skin(float elevation,float dye,float accent) {
    return clamp(vec3(elevation,dye,accent),vec3(0.0),vec3(1.0));
}

vec3 substrate(vec2 q) {
    vec2 p = twistXY(q,0.51);
    float layer = 24.0*p.y + 3.16*sin(13.0*p.x+8.0*p.y)+11.0*gNoise(p*6.6);
    float sheet = 0.5+0.5*cos(layer+0.73*gNoise(p*47.0));
    float scaleLine = crest(groove(0.97*layer+0.53*gNoise(p*33.0)),0.124);
    float crystal = gNoise(q*167.0);
    return vec3(0.14*scaleLine+0.21*sheet+0.103*crystal,sheet,scaleLine);
}
vec3 profile(vec2 q,float t) {
    float x = q.x;
    float y = q.y;
    float arrival = 12.1*length(q-vec2(-0.24,-0.67));
    float localPhase = t - arrival;
    float u = motion * sin(localPhase);
    float v = motion * cos(2.0 * t - 0.61 * arrival + 0.35);
    vec2 d = q-vec2(-0.24,-0.67);
    float a = angleOf(d);
    float r = length(d)+0.023*cos(22.0*a+u)+0.013*sin(39.0*a+v);
    float l = groove(4.3*r);
    float fan = 0.5+0.5*cos(52.0*a+r);
    return skin(0.27+0.34*fract(4.3*r)+0.16*bead(l,0.084)+0.074*fan,fan,crest(l,0.045));
}
vec3 probe(vec2 q,float t) {
    vec3 baseLayer = profile(q,t);

    vec2 coord = q*vec2(6.8,6.95)+vec2(0.07*sin(5.0*q.y),0.16*motion*cos(t+3.1*q.x));
    vec2 cell = floor(coord);
    float ra = grainHash(ivec2(cell));
    vec2 local = fract(coord)-vec2(0.5)-0.29*(vec2(ra,grainHash(ivec2(cell+vec2(1.0))))-vec2(0.5));
    float radius = (0.042+0.226*ra*ra)*(1.0 - 0.43 * motion * (1.0 + sin(t + TAU * ra - 0.81 * cell.x)))*0.71000;
    float rain = bead(length(local),radius)*smoothstep(0.29,0.54,ra);
    return vec3(baseLayer.x+0.53*radius*rain,baseLayer.y,baseLayer.z+1.75*rain);
}
// Continue the perspective divide smoothly through grazing angles.
float sheetFront(float z, float edge) {
    if (z >= edge) { return z; }
    return 0.5 * edge * (1.0 + 1.0 / (3.0 - 2.0 * z / edge));
}

vec3 sheetRay(vec3 ray, vec3 eye) {
    // Extend along the authored optical axis to keep the same film coordinates.
    float axial = -ray.z / eye.z;
    if (axial >= 0.2) { return ray; }
    return ray - eye * (sheetFront(axial, 0.2) - axial);
}

struct SheetView { vec3 eye; vec3 ray; vec3 ahead; };

SheetView sheetView(vec3 eye, vec3 ray, vec3 up, float distanceToSheet) {
    // The effect's own rotation has already been applied to the film.
    float roll = rotation * PI / 180.0;
    vec3 cameraRight = vec3(cos(roll), sin(roll) * up.yz);
    vec3 cameraUp = vec3(-sin(roll), cos(roll) * up.yz);
    vec3 ahead = -eye / distanceToSheet;
    vec3 movedEye = rigOrigin(eye, cameraRight, cameraUp, ahead, distanceToSheet);
    movedEye.z = sheetFront(movedEye.z, 0.5 * eye.z);
    vec3 filmRay = (ray + eye) * rigFov() - eye;
    vec3 movedRay = sheetRay(rigDirection(filmRay, cameraRight, cameraUp, ahead), eye);
    vec3 forward = rigDirection(ahead, cameraRight, cameraUp, ahead);
    return SheetView(movedEye, movedRay, forward);
}

vec4 scene(vec2 p, float t) {
    vec2 wind = motion * vec2(0.28 * cos(2.0 * t - 0.57), 0.41 * sin(t));
    float lens = (0.69 + 0.62*spread)/sheetFront(1.0-0.14800*p.y, 0.2);
    float heading = -0.33161;
    vec2 plane = twistXY(p*lens,heading);
    float thickness = 0.14200*(0.43+1.11*form);
    vec2 slant = twistXY(vec2(0.19,-0.381),heading);
    float focusShift = 0.0;
    if (rigChanged()) {
        // Calibrate the tilted sheet to its authored projection p / (1 - tilt * p.y).
        float span = 0.69 + 0.62 * spread;
        float tiltRatio = 1.88 * 0.14800;
        float cs = 1.0 / sqrt(1.0 + tiltRatio * tiltRatio);
        float sn = tiltRatio * cs;
        float distanceToSheet = span * 1.88 * cs;
        vec3 eye = distanceToSheet * vec3(0.0, -sn, cs);
        vec3 up = vec3(0.0, cs, sn);
        vec3 ray = span * (vec3(p.x, 0.0, 0.0) + up * (cs * p.y)) - eye;
        SheetView camera = sheetView(eye, ray, up, distanceToSheet);
        float along = camera.eye.z / -camera.ray.z;
        vec2 hit = camera.eye.xy + along * camera.ray.xy;
        plane = twistXY(hit, heading);

        // Keep the painted relief bias and add the incidence change at the same hit.
        vec2 oldSlope = (eye.xy - hit) / eye.z;
        vec2 newSlope = camera.ray.xy / camera.ray.z;
        slant += twistXY(newSlope - oldSlope, heading);
        lens = span * rigFov() * along;

        // The objective consumes a private, normalized focus channel.
        float offsetY = 0.14800 * p.y;
        float reference = distanceToSheet * (1.0 + offsetY / sheetFront(1.0 - offsetY, 0.2));
        focusShift = (along * dot(camera.ray, camera.ahead) - reference) / span;
    }
    vec2 travel = slant*thickness;
    float ceilingH = 1.15;
    float floorH = 0.0;
    // Find the first height crossing from above, then refine inside it.
    for(int ix=0;ix<10;ix++) {
        float testH = 1.15-0.115*float(ix+1);
        float surfaceH = probe(plane+travel*(testH-0.5),t).x;
        if(surfaceH>=testH) {
            floorH=testH;
            break;
        }
        ceilingH=testH;
    }
    for(int iz=0;iz<4;iz++) {
        float checkH = 0.5*(ceilingH+floorH);
        if(probe(plane+travel*(checkH-0.5),t).x>=checkH) {
            floorH=checkH;
        } else {
            ceilingH=checkH;
        }
    }
    vec2 q = plane+travel*(0.5*(ceilingH+floorH)-0.5);
    vec3 sampleAt = probe(q,t);
    float h = sampleAt.x;
    float matte = sampleAt.y;
    float mark = min(1.0,sampleAt.z);
    float droplet = smoothstep(0.01,0.59,sampleAt.z-profile(q,t).z);
    float e = max(0.00076,0.78*lens/(fullResolution.y*zoom));
    vec2 dx = vec2(e,0.0);
    vec2 dy = vec2(0.0,e);
    float x1 = probe(q-dx,t).x;
    float x2 = probe(q+dx,t).x;
    float y1 = probe(q-dy,t).x;
    float y2 = probe(q+dy,t).x;
    vec2 gradient = 0.5*thickness*vec2(x2-x1,y2-y1);
    float wear = clamp((4.0*h-x1-x2-y1-y2)*0.75,0.0,1.0);
    vec2 grainCoord = twistXY(q,-0.70300)*0.74000;
    vec3 grain = substrate(grainCoord);
    vec2 tooth = vec2(substrate(grainCoord+twistXY(dx,-0.70300)).x-grain.x,substrate(grainCoord+twistXY(dy,-0.70300)).x-grain.x);
    vec2 slope = (gradient+(1.0-droplet)*tooth*(0.00054+0.0035*detail))/e;
    vec3 normalV = normalize(vec3(-slope,1.0));
    vec3 eyeDir = normalize(vec3(slant,1.0));
    vec2 lamp = twistXY(vec2(-0.78,0.59),heading+0.26661)+0.54*wind;
    vec3 keyDir = normalize(vec3(lamp,0.56+0.19*wind.y));
    vec3 sideDir = normalize(vec3(-keyDir.y,keyDir.x,0.0));
    vec3 fillDir = normalize(vec3(-keyDir.xy,0.34));
    vec3 halfV = normalize(keyDir+eyeDir);
    float nv = clamp(dot(normalV,eyeDir),0.0,1.0);
    float nl = clamp(dot(normalV,keyDir),0.0,1.0);
    float nh = clamp(dot(normalV,halfV),0.0,1.0);
    float horizon = 0.0;
    float cavity = 0.0;
    float reach = 0.009;
    for(int im=0;im<5;im++){
        float occluder = probe(q+reach*keyDir.xy,t).x;
        float offsetH = thickness*(occluder-h)/reach;
        horizon=max(horizon,offsetH-keyDir.z);
        cavity+=max(0.0,occluder-h);
        reach*=2.081;
    }
    float occlusion = clamp(0.53+0.63*h-0.29*cavity,0.13,1.0);
    float visibility = 1.0-0.91*smoothstep(-0.03,0.336,horizon);
    vec3 lightTone = vec3(0.24460, 0.76744, 0.66526);
    vec3 trimTone = vec3(1.00000, 0.82796, 0.54737);
    float pigment = clamp(0.027+0.49*matte+0.32*h+0.22*grain.y+0.12*wear,0.0,1.0);
    vec3 albedo = mix(vec3(0.00701, 0.02131, 0.09172),lightTone,pigment*pigment);
    albedo = mix(albedo,trimTone,0.87*mark*(1.0-droplet));
    float liquid = clamp(0.71000*(0.22+0.5*grain.y+0.41*(1.0-h))+droplet,0.0,1.0);
    float rough = clamp(0.24500+0.19*(grain.x-0.23)-0.26*liquid-0.072*mark,0.098,0.86);
    float fresnel = pow(1.0-nv,4.0);
    float spec = pow(nh,3.7/(rough*rough));
    vec3 reflection = reflect(-eyeDir,normalV);
    float windowLight = crest(dot(reflection,sideDir)-0.11*wind.x,0.029+0.53*rough)*smoothstep(-0.04,0.64,dot(reflection,keyDir));
    float rim = pow(max(0.0,dot(reflection,fillDir)),13.0);
    vec3 reflectance = mix(vec3(0.079+0.24*fresnel+0.063*liquid),albedo,0.29000);
    vec3 shine = reflectance*(3.32*spec+1.38*windowLight*(1.0-rough));

    float prism = 1.9*(1.0-nv)+0.61*grain.y+0.19*matte+0.11*grain.z+0.12*nl;
    vec3 film = vec3(0.72)+0.28*cos(TAU*(vec3(prism)+vec3(0.12,0.42,0.71)));
    albedo *= 1.32*film;
    shine += film*0.59*pow(nh,21.0)*(0.41+grain.y);
    albedo *= 1.0-0.32*liquid;
    shine += liquid*vec3(0.953,0.977,1.0)*(0.29*windowLight+0.45*rim+0.41*spec);
    float bounce = max(0.0,dot(normalV,fillDir));
    vec3 fill = albedo*(0.113+0.29*bounce)*vec3(0.77,0.88,1.2);
    vec3 keyLight = visibility*vec3(1.0,0.934,0.824)*(albedo*nl*1.09470+shine);
    vec3 edgeLight = vec3(0.53,0.73,1.0)*rim*(0.049+0.26*fresnel+0.12180);
    vec3 lit = occlusion*(fill+(0.26+1.46*lighting)*(keyLight+edgeLight));
    vec3 color = sqrt(max(vec3(0.0),vec3(1.0)-exp(-1.56*lit)));
    float zDepth = clamp(0.574 + 0.25600*p.y+0.041*p.x-1.16*h*thickness + focusShift,0.0,1.0);
    if (nmExtendedColor) { return vec4(color + nmHighlight(1.56 * lit), zDepth); }
    return vec4(color,zDepth);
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
