import type { LayerTable, LinetypeId, Point2DMm } from "@/types/cad";
import type { ToolOverlaySegment } from "@/types/tools";
import type { GeometryStoreSnapshot } from "./geometryStore";
import { RtcRebaser } from "./rtcTransform";
import type { SnapCandidate } from "./spatialIndex";

const LAYER_TEX_W = 256;
const LAYER_TEX_H = 16; // 4,096 layers
const MAX_LUT_LAYERS = LAYER_TEX_W * LAYER_TEX_H;
const ENTITY_TEX_W = 1024;
const ENTITY_TEX_MAX_H = 4096;

function linetypeToCode(lt: LinetypeId): number {
  switch (lt) {
    case "Hidden":
      return 1;
    case "Center":
      return 2;
    case "Phantom":
      return 3;
    case "Section":
      return 4;
    default:
      return 0;
  }
}

const LINE_VERT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aEndpoints;
layout(location = 2) in uint aRgba;
layout(location = 3) in uint aLayerId;
layout(location = 4) in uint aStyleFlags;
layout(location = 5) in uint aEntityId;

uniform vec2 uViewportSizePx;
uniform vec2 uCameraOffsetRtc;
uniform float uPxPerMm;
uniform usampler2D uLayerLutTex;
uniform usampler2D uEntityStateTex;
uniform uint uEntityMaxId;
uniform usampler2D uEntityOverrideTex;
uniform uint uEntityOverrideMaxId;
uniform int uIsOverlay;

out vec4 vColor;
out float vAlongPx;
out float vCrossPx;
out float vHalfWidthPx;
flat out uint vFlags;
flat out uint vLinetype;

vec4 unpackRgba(uint c) {
  float r = float(c & 255u) / 255.0;
  float g = float((c >> 8u) & 255u) / 255.0;
  float b = float((c >> 16u) & 255u) / 255.0;
  float a = float((c >> 24u) & 255u) / 255.0;
  return vec4(r, g, b, a);
}

void main() {
  uint entityState = 0u;
  if (uIsOverlay == 0 && aEntityId <= uEntityMaxId) {
    ivec2 ec = ivec2(int(aEntityId & 1023u), int(aEntityId >> 10u));
    entityState = texelFetch(uEntityStateTex, ec, 0).r;
    if ((entityState & 1u) != 0u) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vColor = vec4(0.0);
      vAlongPx = 0.0;
      vCrossPx = 0.0;
      vHalfWidthPx = 0.0;
      vFlags = 0u;
      vLinetype = 0u;
      return;
    }
  }

  uvec4 ov = uvec4(0u);
  if (uIsOverlay == 0 && aEntityId <= uEntityOverrideMaxId) {
    ivec2 oc = ivec2(int(aEntityId & 1023u), int(aEntityId >> 10u));
    ov = texelFetch(uEntityOverrideTex, oc, 0);
  }

  uint effectiveLayerId = (uIsOverlay == 0 && ov.r != 0u) ? ov.g : aLayerId;
  uint lid = min(effectiveLayerId, uint(${MAX_LUT_LAYERS - 1}));
  ivec2 lc = ivec2(int(lid & 255u), int(lid >> 8u));
  uvec4 lut = texelFetch(uLayerLutTex, lc, 0);

  if (uIsOverlay == 0 && lut.r == 0u) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    vAlongPx = 0.0;
    vCrossPx = 0.0;
    vHalfWidthPx = 0.0;
    vFlags = 0u;
    vLinetype = 0u;
    return;
  }

  vec2 p0Px = (aEndpoints.xy - uCameraOffsetRtc) * uPxPerMm;
  vec2 p1Px = (aEndpoints.zw - uCameraOffsetRtc) * uPxPerMm;
  vec2 delta = p1Px - p0Px;
  float lenPx = length(delta);
  vec2 tangent = lenPx > 1e-4 ? (delta / lenPx) : vec2(1.0, 0.0);
  vec2 normal = vec2(-tangent.y, tangent.x);

  float lwIdx = float((aStyleFlags >> 8u) & 255u);
  float layerWidth = uintBitsToFloat(lut.b);
  float baseWidth = uIsOverlay != 0 ? (1.0 + lwIdx * 0.25) : max(layerWidth, 1.0 + lwIdx * 0.25);
  if ((aStyleFlags & 4u) != 0u) baseWidth = max(baseWidth, 2.5); // Section cut bold
  else if ((aStyleFlags & 2u) != 0u) baseWidth = max(baseWidth, 1.8); // Silhouette boost

  bool highlighted = (entityState & 2u) != 0u;
  if (highlighted) {
    baseWidth += 1.6;
  }

  float halfWidth = 0.5 * baseWidth;
  float halfExpand = halfWidth + 0.85;

  vec2 posPx = mix(p0Px, p1Px, aCorner.x)
             + tangent * ((aCorner.x - 0.5) * 0.75)
             + normal * (aCorner.y * halfExpand);

  vec2 ndc = posPx / (0.5 * uViewportSizePx);
  gl_Position = vec4(ndc, 0.0, 1.0);

  if (highlighted) {
    vColor = vec4(0.22, 0.85, 0.98, 1.0);
  } else if (uIsOverlay == 0 && ov.b != 0u) {
    vColor = unpackRgba(ov.a);
  } else if (uIsOverlay == 0 && lut.g != 0u) {
    vColor = unpackRgba(lut.g);
  } else {
    vColor = unpackRgba(aRgba);
  }

  uint lt = uIsOverlay != 0 ? 0u : lut.a;
  if ((aStyleFlags & 1u) != 0u) lt = 1u;      // Hidden dashed
  else if ((aStyleFlags & 4u) != 0u) lt = 0u; // Section cut solid bold

  vAlongPx = aCorner.x * lenPx;
  vCrossPx = aCorner.y * halfExpand;
  vHalfWidthPx = halfWidth;
  vFlags = aStyleFlags;
  vLinetype = lt;
}
`;

const LINE_FRAG_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec4 vColor;
in float vAlongPx;
in float vCrossPx;
in float vHalfWidthPx;
flat in uint vFlags;
flat in uint vLinetype;

out vec4 fragColor;

void main() {
  if (vColor.a <= 0.001) discard;
  if (vLinetype == 1u) {
    // Hidden dashed
    if (mod(vAlongPx, 12.0) > 7.5) discard;
  } else if (vLinetype == 2u) {
    // Center long-short-long
    float p = mod(vAlongPx, 24.0);
    if ((p > 12.0 && p < 15.0) || (p > 18.0 && p < 24.0)) discard;
  } else if (vLinetype == 3u) {
    // Phantom long-short-short
    float p = mod(vAlongPx, 30.0);
    if ((p > 12.0 && p < 15.0) || (p > 18.0 && p < 21.0) || (p > 24.0 && p < 30.0)) discard;
  } else if (vLinetype == 4u) {
    // Section dash-dot
    float p = mod(vAlongPx, 20.0);
    if ((p > 11.0 && p < 14.0) || (p > 16.5 && p < 20.0)) discard;
  }
  float dist = abs(vCrossPx);
  float alpha = 1.0 - smoothstep(max(0.0, vHalfWidthPx - 0.5), vHalfWidthPx + 0.85, dist);
  if (alpha <= 0.01) discard;
  fragColor = vec4(vColor.rgb, vColor.a * alpha);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to allocate WebGL2 shader");
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || "Unknown shader error";
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile error: ${info}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error("Failed to allocate WebGL2 program");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || "Unknown link error";
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link error: ${info}`);
  }
  return prog;
}

export interface SheetViewportTransform {
  originMm: Point2DMm;
  scale: number;
  clipRectMm?: [number, number, number, number];
}

export interface RenderParams {
  snapshot: GeometryStoreSnapshot;
  layers: LayerTable;
  cameraCenterXMm: number;
  cameraCenterYMm: number;
  pxPerMm: number;
  viewportWidthPx: number;
  viewportHeightPx: number;
  snapCandidate: SnapCandidate | null;
  overlaySegments: ToolOverlaySegment[];
  hiddenNodeIds?: readonly number[];
  highlightedNodeIds?: readonly number[];
  selectedEntityId?: number | null;
  nodeLayerOverrides?: Record<number, number>;
  nodeColorOverrides?: Record<number, number>;
  backgroundColor?: [number, number, number, number];
  viewTransform?: SheetViewportTransform | null;
}

export class WebGL2CadRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly quadVbo: WebGLBuffer;
  private readonly endpointsVbo: WebGLBuffer;
  private readonly rgbaVbo: WebGLBuffer;
  private readonly layerVbo: WebGLBuffer;
  private readonly styleVbo: WebGLBuffer;
  private readonly entityVbo: WebGLBuffer;

  private readonly overlayVao: WebGLVertexArrayObject;
  private readonly overlayEndpointsVbo: WebGLBuffer;
  private readonly overlayRgbaVbo: WebGLBuffer;
  private readonly overlayLayerVbo: WebGLBuffer;
  private readonly overlayStyleVbo: WebGLBuffer;
  private readonly overlayEntityVbo: WebGLBuffer;

  private readonly layerLutTex: WebGLTexture;
  private readonly layerLutData = new Uint32Array(MAX_LUT_LAYERS * 4);
  private readonly f32Scratch = new Float32Array(1);
  private readonly u32Scratch = new Uint32Array(this.f32Scratch.buffer);

  private readonly entityStateTex: WebGLTexture;
  private entityStateHeight = 1;
  private entityStateMaxId = 0;
  private lastEntityKey = "";

  private readonly entityOverrideTex: WebGLTexture;
  private entityOverrideHeight = 1;
  private entityOverrideMaxId = 0;
  private lastOverrideKey = "";

  private readonly rebaser = new RtcRebaser();
  private uploadedCount = 0;

  private readonly uViewportSizePx: WebGLUniformLocation | null;
  private readonly uCameraOffsetRtc: WebGLUniformLocation | null;
  private readonly uPxPerMm: WebGLUniformLocation | null;
  private readonly uLayerLutTex: WebGLUniformLocation | null;
  private readonly uEntityStateTex: WebGLUniformLocation | null;
  private readonly uEntityMaxId: WebGLUniformLocation | null;
  private readonly uEntityOverrideTex: WebGLUniformLocation | null;
  private readonly uEntityOverrideMaxId: WebGLUniformLocation | null;
  private readonly uIsOverlay: WebGLUniformLocation | null;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: true,
      desynchronized: true,
      powerPreference: "high-performance",
    });
    if (!gl) {
      throw new Error("WebGL2 context unavailable in current webview");
    }
    this.gl = gl;
    this.program = linkProgram(gl, LINE_VERT_SHADER, LINE_FRAG_SHADER);

    this.uViewportSizePx = gl.getUniformLocation(this.program, "uViewportSizePx");
    this.uCameraOffsetRtc = gl.getUniformLocation(this.program, "uCameraOffsetRtc");
    this.uPxPerMm = gl.getUniformLocation(this.program, "uPxPerMm");
    this.uLayerLutTex = gl.getUniformLocation(this.program, "uLayerLutTex");
    this.uEntityStateTex = gl.getUniformLocation(this.program, "uEntityStateTex");
    this.uEntityMaxId = gl.getUniformLocation(this.program, "uEntityMaxId");
    this.uEntityOverrideTex = gl.getUniformLocation(this.program, "uEntityOverrideTex");
    this.uEntityOverrideMaxId = gl.getUniformLocation(this.program, "uEntityOverrideMaxId");
    this.uIsOverlay = gl.getUniformLocation(this.program, "uIsOverlay");

    const quadCorners = new Float32Array([
      0, -1,
      1, -1,
      1, 1,
      0, -1,
      1, 1,
      0, 1,
    ]);
    this.quadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quadCorners, gl.STATIC_DRAW);

    // Main geometry instanced VAO
    this.vao = gl.createVertexArray()!;
    this.endpointsVbo = gl.createBuffer()!;
    this.rgbaVbo = gl.createBuffer()!;
    this.layerVbo = gl.createBuffer()!;
    this.styleVbo = gl.createBuffer()!;
    this.entityVbo = gl.createBuffer()!;
    this.bindInstancedVao(
      this.vao,
      this.endpointsVbo,
      this.rgbaVbo,
      this.layerVbo,
      this.styleVbo,
      this.entityVbo
    );

    // Overlay / tool / snap reticle instanced VAO
    this.overlayVao = gl.createVertexArray()!;
    this.overlayEndpointsVbo = gl.createBuffer()!;
    this.overlayRgbaVbo = gl.createBuffer()!;
    this.overlayLayerVbo = gl.createBuffer()!;
    this.overlayStyleVbo = gl.createBuffer()!;
    this.overlayEntityVbo = gl.createBuffer()!;
    this.bindInstancedVao(
      this.overlayVao,
      this.overlayEndpointsVbo,
      this.overlayRgbaVbo,
      this.overlayLayerVbo,
      this.overlayStyleVbo,
      this.overlayEntityVbo
    );

    // RGBA32UI 2D Layer LUT texture (4,096 layers)
    this.layerLutTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.layerLutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32UI,
      LAYER_TEX_W,
      LAYER_TEX_H,
      0,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      this.layerLutData
    );

    // R8UI 2D Entity State texture (bit0 = hidden, bit1 = highlighted/selected)
    this.entityStateTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.entityStateTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8UI,
      ENTITY_TEX_W,
      1,
      0,
      gl.RED_INTEGER,
      gl.UNSIGNED_BYTE,
      new Uint8Array(ENTITY_TEX_W)
    );

    // RGBA32UI 2D Entity Override texture (r=hasLayer, g=layerId, b=hasColor, a=packedRgba)
    this.entityOverrideTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.entityOverrideTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32UI,
      ENTITY_TEX_W,
      1,
      0,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      new Uint32Array(ENTITY_TEX_W * 4)
    );

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private bindInstancedVao(
    vao: WebGLVertexArrayObject,
    epBuf: WebGLBuffer,
    rgbaBuf: WebGLBuffer,
    layerBuf: WebGLBuffer,
    styleBuf: WebGLBuffer,
    entityBuf: WebGLBuffer
  ): void {
    const gl = this.gl;
    gl.bindVertexArray(vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, epBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, rgbaBuf);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, layerBuf);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(3, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, styleBuf);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(4, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, entityBuf);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(5, 1);

    gl.bindVertexArray(null);
  }

  private uploadLayerLut(layers: LayerTable): void {
    const defaultWidthBits = (() => {
      this.f32Scratch[0] = 1.5;
      return this.u32Scratch[0];
    })();
    for (let i = 0; i < MAX_LUT_LAYERS; i++) {
      const o = i * 4;
      this.layerLutData[o] = 1;
      this.layerLutData[o + 1] = 0;
      this.layerLutData[o + 2] = defaultWidthBits;
      this.layerLutData[o + 3] = 0;
    }
    for (const entry of Object.values(layers)) {
      if (entry.id >= 0 && entry.id < MAX_LUT_LAYERS) {
        const o = entry.id * 4;
        this.layerLutData[o] = entry.visible && !entry.frozen ? 1 : 0;
        this.layerLutData[o + 1] = (entry.colorOverrideRgba ?? 0) >>> 0;
        this.f32Scratch[0] = Math.max(1.25, entry.lineweightMm * 4.0);
        this.layerLutData[o + 2] = this.u32Scratch[0];
        this.layerLutData[o + 3] = linetypeToCode(entry.linetype);
      }
    }
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.layerLutTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      LAYER_TEX_W,
      LAYER_TEX_H,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      this.layerLutData
    );
  }

  private uploadEntityStates(
    hidden: readonly number[],
    highlighted: readonly number[],
    selected: number | null
  ): void {
    const key = `${hidden.join(",")}|${highlighted.join(",")}|${selected ?? ""}`;
    if (key === this.lastEntityKey) return;
    this.lastEntityKey = key;

    let maxId = 0;
    for (const id of hidden) {
      if (id >= 0 && id < ENTITY_TEX_W * ENTITY_TEX_MAX_H && id > maxId) maxId = id;
    }
    for (const id of highlighted) {
      if (id >= 0 && id < ENTITY_TEX_W * ENTITY_TEX_MAX_H && id > maxId) maxId = id;
    }
    if (selected !== null && selected >= 0 && selected < ENTITY_TEX_W * ENTITY_TEX_MAX_H && selected > maxId) {
      maxId = selected;
    }

    const needH = Math.min(ENTITY_TEX_MAX_H, Math.max(1, Math.ceil((maxId + 1) / ENTITY_TEX_W)));
    const buf = new Uint8Array(ENTITY_TEX_W * needH);
    for (const id of hidden) {
      if (id >= 0 && id < buf.length) buf[id] |= 1;
    }
    for (const id of highlighted) {
      if (id >= 0 && id < buf.length) buf[id] |= 2;
    }
    if (selected !== null && selected >= 0 && selected < buf.length) {
      buf[selected] |= 2;
    }

    this.entityStateMaxId = buf.length - 1;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.entityStateTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (needH !== this.entityStateHeight) {
      this.entityStateHeight = needH;
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8UI,
        ENTITY_TEX_W,
        needH,
        0,
        gl.RED_INTEGER,
        gl.UNSIGNED_BYTE,
        buf
      );
    } else {
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        ENTITY_TEX_W,
        needH,
        gl.RED_INTEGER,
        gl.UNSIGNED_BYTE,
        buf
      );
    }
  }

  private uploadEntityOverrides(
    layerOverrides: Record<number, number> | undefined,
    colorOverrides: Record<number, number> | undefined
  ): void {
    const lEntries = layerOverrides ? Object.entries(layerOverrides) : [];
    const cEntries = colorOverrides ? Object.entries(colorOverrides) : [];
    const key =
      lEntries.map(([k, v]) => `${k}:${v}`).join(",") +
      "|" +
      cEntries.map(([k, v]) => `${k}:${v >>> 0}`).join(",");
    if (key === this.lastOverrideKey) return;
    this.lastOverrideKey = key;

    let maxId = 0;
    const maxCap = ENTITY_TEX_W * ENTITY_TEX_MAX_H;
    for (const [k] of lEntries) {
      const id = Number(k);
      if (Number.isFinite(id) && id >= 0 && id < maxCap && id > maxId) maxId = id;
    }
    for (const [k] of cEntries) {
      const id = Number(k);
      if (Number.isFinite(id) && id >= 0 && id < maxCap && id > maxId) maxId = id;
    }

    const needH = Math.min(ENTITY_TEX_MAX_H, Math.max(1, Math.ceil((maxId + 1) / ENTITY_TEX_W)));
    const buf = new Uint32Array(ENTITY_TEX_W * needH * 4);
    for (const [k, v] of lEntries) {
      const id = Number(k);
      if (Number.isFinite(id) && id >= 0 && id < ENTITY_TEX_W * needH) {
        const o = id * 4;
        buf[o] = 1;
        buf[o + 1] = v >>> 0;
      }
    }
    for (const [k, v] of cEntries) {
      const id = Number(k);
      if (Number.isFinite(id) && id >= 0 && id < ENTITY_TEX_W * needH) {
        const o = id * 4;
        buf[o + 2] = 1;
        buf[o + 3] = v >>> 0;
      }
    }

    this.entityOverrideMaxId = ENTITY_TEX_W * needH - 1;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.entityOverrideTex);
    if (needH !== this.entityOverrideHeight) {
      this.entityOverrideHeight = needH;
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32UI,
        ENTITY_TEX_W,
        needH,
        0,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_INT,
        buf
      );
    } else {
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        ENTITY_TEX_W,
        needH,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_INT,
        buf
      );
    }
  }

  render(params: RenderParams): void {
    const gl = this.gl;
    const {
      snapshot,
      layers,
      cameraCenterXMm,
      cameraCenterYMm,
      pxPerMm,
      viewportWidthPx,
      viewportHeightPx,
    } = params;

    gl.viewport(0, 0, viewportWidthPx, viewportHeightPx);
    const bg = params.backgroundColor ?? [0.051, 0.067, 0.09, 1.0];
    gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const vt = params.viewTransform ?? null;
    const modelOriginX = vt ? vt.originMm.x : 0;
    const modelOriginY = vt ? vt.originMm.y : 0;
    const modelScale = vt ? Math.max(vt.scale, 1e-6) : 1;
    const effectiveCamX = (cameraCenterXMm - modelOriginX) / modelScale;
    const effectiveCamY = (cameraCenterYMm - modelOriginY) / modelScale;

    if (this.rebaser.needsRebase(effectiveCamX, effectiveCamY, snapshot.revision)) {
      const gpu = this.rebaser.rebase(snapshot, effectiveCamX, effectiveCamY);
      this.uploadedCount = gpu.segmentCount;

      gl.bindBuffer(gl.ARRAY_BUFFER, this.endpointsVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.endpointsF32, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.rgbaVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.rgba, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.layerVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.layerIds, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.styleVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.styleFlags, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.entityVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.entityIds, gl.STATIC_DRAW);
    }

    this.uploadLayerLut(layers);
    this.uploadEntityStates(
      params.hiddenNodeIds ?? [],
      params.highlightedNodeIds ?? [],
      params.selectedEntityId ?? null
    );
    this.uploadEntityOverrides(params.nodeLayerOverrides, params.nodeColorOverrides);

    gl.useProgram(this.program);
    gl.uniform1i(this.uLayerLutTex, 0);
    gl.uniform1i(this.uEntityStateTex, 1);
    gl.uniform1ui(this.uEntityMaxId, this.entityStateMaxId);
    gl.uniform1i(this.uEntityOverrideTex, 2);
    gl.uniform1ui(this.uEntityOverrideMaxId, this.entityOverrideMaxId);
    gl.uniform2f(this.uViewportSizePx, viewportWidthPx, viewportHeightPx);
    gl.uniform2f(
      this.uCameraOffsetRtc,
      effectiveCamX - this.rebaser.originX,
      effectiveCamY - this.rebaser.originY
    );
    gl.uniform1f(this.uPxPerMm, pxPerMm * modelScale);
    gl.uniform1i(this.uIsOverlay, 0);

    let scissored = false;
    if (vt?.clipRectMm) {
      const [x0, y0, x1, y1] = vt.clipRectMm;
      const sx0 = Math.floor((Math.min(x0, x1) - cameraCenterXMm) * pxPerMm + viewportWidthPx * 0.5);
      const sx1 = Math.ceil((Math.max(x0, x1) - cameraCenterXMm) * pxPerMm + viewportWidthPx * 0.5);
      const sy0 = Math.floor((Math.min(y0, y1) - cameraCenterYMm) * pxPerMm + viewportHeightPx * 0.5);
      const sy1 = Math.ceil((Math.max(y0, y1) - cameraCenterYMm) * pxPerMm + viewportHeightPx * 0.5);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(
        Math.max(0, sx0),
        Math.max(0, sy0),
        Math.max(0, sx1 - sx0),
        Math.max(0, sy1 - sy0)
      );
      scissored = true;
    }

    if (this.uploadedCount > 0) {
      gl.bindVertexArray(this.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.uploadedCount);
    }

    if (scissored) {
      gl.disable(gl.SCISSOR_TEST);
    }

    // Overlays always render in world/active camera space with entity state disabled
    gl.uniform2f(
      this.uCameraOffsetRtc,
      cameraCenterXMm - this.rebaser.originX,
      cameraCenterYMm - this.rebaser.originY
    );
    gl.uniform1f(this.uPxPerMm, pxPerMm);
    gl.uniform1i(this.uIsOverlay, 1);
    this.renderOverlays(params.overlaySegments, params.snapCandidate, pxPerMm);
    gl.bindVertexArray(null);
  }

  private renderOverlays(
    toolSegments: ToolOverlaySegment[],
    snap: SnapCandidate | null,
    pxPerMm: number
  ): void {
    const extraSegs: Array<{ p0: Point2DMm; p1: Point2DMm; rgba: number; flags: number }> = [];

    for (const seg of toolSegments) {
      extraSegs.push({
        p0: seg.p0,
        p1: seg.p1,
        rgba: seg.rgba,
        flags: (seg.dashed ? 1 : 0) | (4 << 8),
      });
    }

    if (snap) {
      const rMm = 7.0 / Math.max(pxPerMm, 1e-6);
      const { x, y } = snap.pointMm;
      const col =
        snap.kind === "endpoint"
          ? 0xff22c55e
          : snap.kind === "midpoint"
          ? 0xfff59e0b
          : snap.kind === "center"
          ? 0xffe879f9
          : 0xff38bdf8;
      if (snap.kind === "center") {
        extraSegs.push(
          { p0: { x: x - rMm, y }, p1: { x: x + rMm, y }, rgba: col, flags: 5 << 8 },
          { p0: { x, y: y - rMm }, p1: { x, y: y + rMm }, rgba: col, flags: 5 << 8 }
        );
      } else {
        extraSegs.push(
          { p0: { x: x - rMm, y: y - rMm }, p1: { x: x + rMm, y: y - rMm }, rgba: col, flags: 5 << 8 },
          { p0: { x: x + rMm, y: y - rMm }, p1: { x: x + rMm, y: y + rMm }, rgba: col, flags: 5 << 8 },
          { p0: { x: x + rMm, y: y + rMm }, p1: { x: x - rMm, y: y + rMm }, rgba: col, flags: 5 << 8 },
          { p0: { x: x - rMm, y: y + rMm }, p1: { x: x - rMm, y: y - rMm }, rgba: col, flags: 5 << 8 }
        );
      }
    }

    if (extraSegs.length === 0) return;

    const gl = this.gl;
    const n = extraSegs.length;
    const ep = new Float32Array(n * 4);
    const rgba = new Uint32Array(n);
    const layerIds = new Uint32Array(n);
    const styles = new Uint32Array(n);
    const entities = new Uint32Array(n);
    const ox = this.rebaser.originX;
    const oy = this.rebaser.originY;

    for (let i = 0; i < n; i++) {
      const s = extraSegs[i];
      ep[i * 4 + 0] = s.p0.x - ox;
      ep[i * 4 + 1] = s.p0.y - oy;
      ep[i * 4 + 2] = s.p1.x - ox;
      ep[i * 4 + 3] = s.p1.y - oy;
      rgba[i] = s.rgba;
      layerIds[i] = 0;
      styles[i] = s.flags;
      entities[i] = 0;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayEndpointsVbo);
    gl.bufferData(gl.ARRAY_BUFFER, ep, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayRgbaVbo);
    gl.bufferData(gl.ARRAY_BUFFER, rgba, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayLayerVbo);
    gl.bufferData(gl.ARRAY_BUFFER, layerIds, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayStyleVbo);
    gl.bufferData(gl.ARRAY_BUFFER, styles, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayEntityVbo);
    gl.bufferData(gl.ARRAY_BUFFER, entities, gl.DYNAMIC_DRAW);

    gl.bindVertexArray(this.overlayVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.layerLutTex);
    gl.deleteTexture(this.entityStateTex);
    gl.deleteTexture(this.entityOverrideTex);
    gl.deleteBuffer(this.quadVbo);
    gl.deleteBuffer(this.endpointsVbo);
    gl.deleteBuffer(this.rgbaVbo);
    gl.deleteBuffer(this.layerVbo);
    gl.deleteBuffer(this.styleVbo);
    gl.deleteBuffer(this.entityVbo);
    gl.deleteBuffer(this.overlayEndpointsVbo);
    gl.deleteBuffer(this.overlayRgbaVbo);
    gl.deleteBuffer(this.overlayLayerVbo);
    gl.deleteBuffer(this.overlayStyleVbo);
    gl.deleteBuffer(this.overlayEntityVbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.overlayVao);
    gl.deleteProgram(this.program);
  }
}
