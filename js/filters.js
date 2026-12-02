// Ajustes de color y nitidez en la GPU (WebGL2).
const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uBright;   // -1..1
uniform float uContrast; // -1..1
uniform float uSat;      // -1..1
uniform float uSharp;    //  0..1
uniform float uWarm;     // -1..1
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 px(vec2 o) { return texture(uTex, vUv + o * uTexel).rgb; }

void main() {
  vec3 c = px(vec2(0.0));
  if (uSharp > 0.0) {
    // Máscara de enfoque sobre la luminancia (evita halos de color).
    vec3 blur = c * 4.0
      + (px(vec2(-1.0, 0.0)) + px(vec2(1.0, 0.0)) + px(vec2(0.0, -1.0)) + px(vec2(0.0, 1.0))) * 2.0
      + px(vec2(-1.0, -1.0)) + px(vec2(1.0, -1.0)) + px(vec2(-1.0, 1.0)) + px(vec2(1.0, 1.0));
    blur /= 16.0;
    float detail = dot(c - blur, LUMA);
    c += clamp(detail * uSharp * 2.5, -0.15, 0.15);
  }
  // Brillo como curva (protege altas luces y sombras).
  if (uBright != 0.0) {
    float g = pow(2.0, -uBright);
    c = pow(clamp(c, 0.0, 1.0), vec3(g));
  }
  // Contraste en curva S suave.
  if (uContrast != 0.0) {
    float k = 1.0 + uContrast;
    c = clamp((c - 0.5) * k + 0.5, 0.0, 1.0);
  }
  // Temperatura de color.
  c.r *= 1.0 + 0.08 * uWarm;
  c.b *= 1.0 - 0.08 * uWarm;
  // Saturación (con un toque de "vibrance": satura más lo poco saturado).
  if (uSat != 0.0) {
    float l = dot(c, LUMA);
    float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
    float amt = uSat > 0.0 ? uSat * (1.0 - 0.5 * (mx - mn)) : uSat;
    c = mix(vec3(l), c, 1.0 + amt);
  }
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export const DEFAULT_ADJUST = { bright: 0, contrast: 0, sat: 0, sharp: 0, warm: 0 };

export function isNeutral(a) {
  return !a || Object.keys(DEFAULT_ADJUST).every((k) => !a[k]);
}

let ctx = null;

function init() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
  if (!gl) throw new Error('WebGL2 no disponible');
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
  const u = (n) => gl.getUniformLocation(prog, n);
  ctx = { canvas, gl, u: {
    texel: u('uTexel'), bright: u('uBright'), contrast: u('uContrast'),
    sat: u('uSat'), sharp: u('uSharp'), warm: u('uWarm'),
  } };
  return ctx;
}

/** Aplica los ajustes a `canvas` (2D) en el sitio. */
export function applyAdjust(canvas, adj) {
  if (isNeutral(adj)) return canvas;
  const { canvas: glc, gl, u } = ctx || init();
  const w = canvas.width, h = canvas.height;
  if (glc.width !== w || glc.height !== h) { glc.width = w; glc.height = h; }
  gl.viewport(0, 0, w, h);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.uniform2f(u.texel, 1 / w, 1 / h);
  gl.uniform1f(u.bright, adj.bright || 0);
  gl.uniform1f(u.contrast, adj.contrast || 0);
  gl.uniform1f(u.sat, adj.sat || 0);
  gl.uniform1f(u.sharp, adj.sharp || 0);
  gl.uniform1f(u.warm, adj.warm || 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const c2 = canvas.getContext('2d');
  c2.clearRect(0, 0, w, h);
  c2.drawImage(glc, 0, 0);
  return canvas;
}
