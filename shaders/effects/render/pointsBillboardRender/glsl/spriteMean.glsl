#version 300 es
precision highp float;
precision highp int;
uniform sampler2D tilesTex;
uniform int shapeMode;
uniform float aperture;
uniform int viewMode;
out vec4 fragColor;

float proceduralCoverage() {
    // Unit-square integrals of the sharp coverage functions in deposit.frag.
    // The pixel-filtered circle conserves the area of the underlying disc.
    if (shapeMode == 1) return 0.636172512;
    if (shapeMode == 2) return 0.351858377;
    if (shapeMode == 3) return 0.640320005;
    if (shapeMode == 4) return 0.405159995;
    if (shapeMode == 5) return 0.108586684;
    if (shapeMode == 6) return 0.144569251;
    return 0.288160070;
}

void main() {
    if (aperture <= 0.0 || viewMode == 0) { fragColor = vec4(0.0); return; }
    if (shapeMode != 0) {
        fragColor = vec4(proceduralCoverage());
        return;
    }
    ivec2 origin = ivec2(gl_FragCoord.xy) * 32;
    vec4 total = vec4(0.0);
    for (int y = 0; y < 32; y++) {
        for (int x = 0; x < 32; x++) {
            total += texelFetch(tilesTex, origin + ivec2(x, y), 0);
        }
    }
    fragColor = total;
}
