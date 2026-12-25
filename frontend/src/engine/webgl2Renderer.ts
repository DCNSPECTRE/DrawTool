import type { LayerTable } from "@/types/cad";
import type { Point2DMm } from "@/types/cad";
import type { ToolOverlaySegment } from "@/types/tools";
import type { GeometryStoreSnapshot } from "./geometryStore";
import { RtcRebaser } from "./rtcTransform";
import type { SnapCandidate } from "./spatialIndex";

const MAX_LUT_LAYERS = 64;

const LINE_VERT_SHADER = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aEndpoints;
layout(location = 2) in uint aRgba;
layout(location = 3) in uint aLayerId;
layout(location = 4) in uint aStyleFlags;

uniform vec2 uViewportSizePx;
uniform vec2 uCameraOffsetRtc;
uniform float uPxPerMm;
uniform uint uLayerVisible[${MAX_LUT_LAYERS}];
uniform uint uLayerColorOverride[${MAX_LUT_LAYERS}];
uniform float uLayerWidthPx[${MAX_LUT_LAYERS}];
uniform uint uSelectedEntityFlag; // unused placeholder for future highlight pass

out vec4 vColor;
out float vAlongPx;
out float vCrossPx;
out float vHalfWidthPx;
flat out uint vFlags;

vec4 unpackRgba(uint c) {
  float r = float(c & 255u) / 255.0;
  float g = float((c >> 8u) & 255u) / 255.0;
  float b = float((c >> 16u) & 255u) / 255.0;
  float a = float((c >> 24u) & 255u) / 255.0;
  return vec4(r, g, b, a);
}

void main() {
  uint lid = min(aLayerId, uint(${MAX_LUT_LAYERS - 1}));
  if (uLayerVisible[lid] == 0u) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    vAlongPx = 0.0;
    vCrossPx = 0.0;
    vHalfWidthPx = 0.0;
    vFlags = 0u;
    return;
  }

  vec2 p0Px = (aEndpoints.xy - uCameraOffsetRtc) * uPxPerMm;
  vec2 p1Px = (aEndpoints.zw - uCameraOffsetRtc) * uPxPerMm;
  vec2 delta = p1Px - p0Px;
  float lenPx = length(delta);
  vec2 tangent = lenPx > 1e-4 ? (delta / lenPx) : vec2(1.0, 0.0);
  vec2 normal = vec2(-tangent.y, tangent.x);

  float lwIdx = float((aStyleFlags >> 8u) & 255u);
  float baseWidth = max(uLayerWidthPx[lid], 1.0 + lwIdx * 0.25);
  float halfWidth = 0.5 * baseWidth;
  float halfExpand = halfWidth + 0.85;

  vec2 posPx = mix(p0Px, p1Px, aCorner.x)
             + tangent * ((aCorner.x - 0.5) * 0.75)
             + normal * (aCorner.y * halfExpand);

  vec2 ndc = posPx / (0.5 * uViewportSizePx);
  gl_Position = vec4(ndc, 0.0, 1.0);

  uint ov = uLayerColorOverride[lid];
  vColor = ov != 0u ? unpackRgba(ov) : unpackRgba(aRgba);
  vAlongPx = aCorner.x * lenPx;
  vCrossPx = aCorner.y * halfExpand;
  vHalfWidthPx = halfWidth;
  vFlags = aStyleFlags;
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

out vec4 fragColor;

void main() {
  if (vColor.a <= 0.001) discard;
  if ((vFlags & 1u) != 0u) {
    // Screen-space dashed pattern for hidden edges
    if (mod(vAlongPx, 12.0) > 7.5) discard;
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
  private readonly overlayVao: WebGLVertexArrayObject;
  private readonly overlayEndpointsVbo: WebGLBuffer;
  private readonly overlayRgbaVbo: WebGLBuffer;
  private readonly overlayLayerVbo: WebGLBuffer;
  private readonly overlayStyleVbo: WebGLBuffer;

  private readonly rebaser = new RtcRebaser();
  private uploadedCount = 0;

  private readonly uViewportSizePx: WebGLUniformLocation | null;
  private readonly uCameraOffsetRtc: WebGLUniformLocation | null;
  private readonly uPxPerMm: WebGLUniformLocation | null;
  private readonly uLayerVisible: WebGLUniformLocation | null;
  private readonly uLayerColorOverride: WebGLUniformLocation | null;
  private readonly uLayerWidthPx: WebGLUniformLocation | null;

  private readonly layerVisibleArr = new Uint32Array(MAX_LUT_LAYERS);
  private readonly layerColorArr = new Uint32Array(MAX_LUT_LAYERS);
  private readonly layerWidthArr = new Float32Array(MAX_LUT_LAYERS);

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
    this.uLayerVisible = gl.getUniformLocation(this.program, "uLayerVisible");
    this.uLayerColorOverride = gl.getUniformLocation(this.program, "uLayerColorOverride");
    this.uLayerWidthPx = gl.getUniformLocation(this.program, "uLayerWidthPx");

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
    this.bindInstancedVao(
      this.vao,
      this.endpointsVbo,
      this.rgbaVbo,
      this.layerVbo,
      this.styleVbo
    );

    // Overlay / tool / snap reticle instanced VAO
    this.overlayVao = gl.createVertexArray()!;
    this.overlayEndpointsVbo = gl.createBuffer()!;
    this.overlayRgbaVbo = gl.createBuffer()!;
    this.overlayLayerVbo = gl.createBuffer()!;
    this.overlayStyleVbo = gl.createBuffer()!;
    this.bindInstancedVao(
      this.overlayVao,
      this.overlayEndpointsVbo,
      this.overlayRgbaVbo,
      this.overlayLayerVbo,
      this.overlayStyleVbo
    );

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private bindInstancedVao(
    vao: WebGLVertexArrayObject,
    epBuf: WebGLBuffer,
    rgbaBuf: WebGLBuffer,
    layerBuf: WebGLBuffer,
    styleBuf: WebGLBuffer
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

    gl.bindVertexArray(null);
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
    gl.clearColor(0.051, 0.067, 0.09, 1.0); // #0d1117 CAD dark background
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (
      this.rebaser.needsRebase(cameraCenterXMm, cameraCenterYMm, snapshot.revision)
    ) {
      const gpu = this.rebaser.rebase(snapshot, cameraCenterXMm, cameraCenterYMm);
      this.uploadedCount = gpu.segmentCount;

      gl.bindBuffer(gl.ARRAY_BUFFER, this.endpointsVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.endpointsF32, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.rgbaVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.rgba, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.layerVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.layerIds, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.styleVbo);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.styleFlags, gl.STATIC_DRAW);
    }

    // Update layer LUT uniforms (sub-millisecond toggle across 1M+ segments)
    this.layerVisibleArr.fill(1);
    this.layerColorArr.fill(0);
    this.layerWidthArr.fill(1.5);
    for (const entry of Object.values(layers)) {
      if (entry.id >= 0 && entry.id < MAX_LUT_LAYERS) {
        this.layerVisibleArr[entry.id] = entry.visible && !entry.frozen ? 1 : 0;
        this.layerColorArr[entry.id] = entry.colorOverrideRgba ?? 0;
        this.layerWidthArr[entry.id] = Math.max(1.25, entry.lineweightMm * 4.0);
      }
    }

    gl.useProgram(this.program);
    gl.uniform2f(this.uViewportSizePx, viewportWidthPx, viewportHeightPx);
    gl.uniform2f(
      this.uCameraOffsetRtc,
      cameraCenterXMm - this.rebaser.originX,
      cameraCenterYMm - this.rebaser.originY
    );
    gl.uniform1f(this.uPxPerMm, pxPerMm);
    gl.uniform1uiv(this.uLayerVisible, this.layerVisibleArr);
    gl.uniform1uiv(this.uLayerColorOverride, this.layerColorArr);
    gl.uniform1fv(this.uLayerWidthPx, this.layerWidthArr);

    if (this.uploadedCount > 0) {
      gl.bindVertexArray(this.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.uploadedCount);
    }

    this.renderOverlays(params.overlaySegments, params.snapCandidate, pxPerMm);
    gl.bindVertexArray(null);
  }

  private renderOverlays(
    toolSegments: ToolOverlaySegment[],
    snap: SnapCandidate | null,
    pxPerMm: number
  ): void {
    const extraSegs: Array<{ p0: Point2DMm; p1: Point2DMm; rgba: number; flags: number }> =
      [];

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
          : 0xff38bdf8;
      // Square reticle for endpoint/midpoint/nearest
      extraSegs.push(
        { p0: { x: x - rMm, y: y - rMm }, p1: { x: x + rMm, y: y - rMm }, rgba: col, flags: 5 << 8 },
        { p0: { x: x + rMm, y: y - rMm }, p1: { x: x + rMm, y: y + rMm }, rgba: col, flags: 5 << 8 },
        { p0: { x: x + rMm, y: y + rMm }, p1: { x: x - rMm, y: y + rMm }, rgba: col, flags: 5 << 8 },
        { p0: { x: x - rMm, y: y + rMm }, p1: { x: x - rMm, y: y - rMm }, rgba: col, flags: 5 << 8 }
      );
    }

    if (extraSegs.length === 0) return;

    const gl = this.gl;
    const n = extraSegs.length;
    const ep = new Float32Array(n * 4);
    const rgba = new Uint32Array(n);
    const layerIds = new Uint32Array(n);
    const styles = new Uint32Array(n);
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
    }

    // Ensure overlay layer 0 is visible even if user hid layer 0
    this.layerVisibleArr[0] = 1;
    this.layerColorArr[0] = 0;
    gl.uniform1uiv(this.uLayerVisible, this.layerVisibleArr);
    gl.uniform1uiv(this.uLayerColorOverride, this.layerColorArr);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayEndpointsVbo);
    gl.bufferData(gl.ARRAY_BUFFER, ep, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayRgbaVbo);
    gl.bufferData(gl.ARRAY_BUFFER, rgba, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayLayerVbo);
    gl.bufferData(gl.ARRAY_BUFFER, layerIds, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayStyleVbo);
    gl.bufferData(gl.ARRAY_BUFFER, styles, gl.DYNAMIC_DRAW);

    gl.bindVertexArray(this.overlayVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.quadVbo);
    gl.deleteBuffer(this.endpointsVbo);
    gl.deleteBuffer(this.rgbaVbo);
    gl.deleteBuffer(this.layerVbo);
    gl.deleteBuffer(this.styleVbo);
    gl.deleteBuffer(this.overlayEndpointsVbo);
    gl.deleteBuffer(this.overlayRgbaVbo);
    gl.deleteBuffer(this.overlayLayerVbo);
    gl.deleteBuffer(this.overlayStyleVbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.overlayVao);
    gl.deleteProgram(this.program);
  }
}
