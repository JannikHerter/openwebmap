import type { StreetPicture } from "@openwebmap/shared";
import { useEffect, useRef } from "react";
import { visibleTiles } from "./walk.ts";

/**
 * A 360° picture on the inside of a sphere: drag to look around, wheel or pinch to zoom.
 * Our own few lines of WebGL instead of a viewer library (Photo Sphere Viewer with three.js is
 * ~200 kB gzipped; this is ~4 kB): one quad, and a fragment shader that turns each pixel's
 * direction into a spot on the equirectangular image. Loaded only when a 360° picture opens.
 *
 * The 2048 px picture shows at once; then, if Panoramax has the full resolution as tiles,
 * the tiles in view are drawn into a 4096 px texture (the sharpest that fits every GPU's
 * limit and a phone's memory: 32 MB).
 */

export interface View {
  /** Degrees clockwise from north. */
  yaw: number;
  /** Degrees up from the horizon. */
  pitch: number;
  /** Vertical field of view in degrees. */
  fov: number;
}

/** How far a picture is: the sharp tiles come first, then whatever else there is to load. */
export interface Rest {
  id: string;
  /** Drawn, and the view rests (at `yaw`). */
  still: boolean;
  yaw: number;
  /** The sharp tiles of the view are here, as far as there are any. */
  sharp: boolean;
  /** The server was too busy for one of the picture's tiles (which may come later). */
  refused: boolean;
}

const VERT = `attribute vec2 p; varying vec2 v; void main() { v = p; gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D img;
uniform vec2 look;    // yaw, pitch (radians)
uniform vec2 scale;   // tan(fov / 2) * aspect, tan(fov / 2)
uniform float heading; // bearing of the picture's centre column (radians)
uniform float vspan;   // vertical extent of the picture (radians, pi for a full sphere)
varying vec2 v;
const float PI = 3.14159265;
void main() {
  vec3 d = normalize(vec3(v.x * scale.x, v.y * scale.y, 1.0));
  float cp = cos(look.y), sp = sin(look.y);
  d = vec3(d.x, d.y * cp + d.z * sp, -d.y * sp + d.z * cp);
  float cy = cos(look.x), sy = sin(look.x);
  d = vec3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy);
  float lon = atan(d.x, d.z);
  float lat = asin(clamp(d.y, -1.0, 1.0));
  float t = 0.5 - lat / vspan;
  if (t < 0.0 || t > 1.0) { gl_FragColor = vec4(0.07, 0.07, 0.07, 1.0); return; }
  gl_FragColor = texture2D(img, vec2(fract(0.5 + (lon - heading) / (2.0 * PI)), t));
}`;

const MIN_FOV = 25;
const MAX_FOV = 100;
const HD_WIDTH = 4096;
const HD_DELAY_MS = 350;
const PARALLEL_TILES = 4;
const rad = Math.PI / 180;

export const clampView = (v: View): View => ({
  yaw: ((v.yaw % 360) + 360) % 360,
  pitch: Math.max(-85, Math.min(85, v.pitch)),
  fov: Math.max(MIN_FOV, Math.min(MAX_FOV, v.fov)),
});

interface Gl {
  gl: WebGLRenderingContext;
  uniforms: Record<"look" | "scale" | "heading" | "vspan", WebGLUniformLocation | null>;
  maxTexture: number;
}

function setup(canvas: HTMLCanvasElement): Gl | undefined {
  const gl = canvas.getContext("webgl", { antialias: false, preserveDrawingBuffer: false });
  if (!gl) return undefined;
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return undefined;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : undefined;
  };
  const vs = shader(gl.VERTEX_SHADER, VERT);
  const fs = shader(gl.FRAGMENT_SHADER, FRAG);
  const program = gl.createProgram();
  if (!vs || !fs || !program) return undefined;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const p = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
  const at = (name: string) => gl.getUniformLocation(program, name);
  return {
    gl,
    uniforms: { look: at("look"), scale: at("scale"), heading: at("heading"), vspan: at("vspan") },
    maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
  };
}

function texture(gl: WebGLRenderingContext, source: TexImageSource): WebGLTexture | null {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // no mipmaps: they'd need power-of-two sizes in WebGL 1, and show a seam at the wrap
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
  return tex;
}

function loadImage(src: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image ${src}`));
    signal.addEventListener("abort", () => {
      img.src = "";
      reject(new DOMException("aborted", "AbortError"));
    });
    img.src = src;
  });
}

/** A sharp tile; a number if the server is too busy for it: ask again in that many ms. */
async function loadTile(src: string, signal: AbortSignal): Promise<ImageBitmap | number> {
  const res = await fetch(src, { signal });
  if (res.status === 503 || res.status === 429)
    return (Number(res.headers.get("retry-after")) || 5) * 1000;
  if (!res.ok) throw new Error(`tile ${src}: HTTP ${res.status}`);
  return createImageBitmap(await res.blob());
}

export default function SphereView({
  picture,
  waitingForTiles,
  view,
  onView,
  label,
  onUnsupported,
  onError,
  onKey,
  onRest,
}: {
  picture: StreetPicture;
  waitingForTiles: boolean;
  view: View;
  onView: (view: View) => void;
  label: string;
  /** No WebGL: the caller shows the picture flat. */
  onUnsupported: () => void;
  /** The picture didn't load. */
  onError: () => void;
  onKey?: (e: React.KeyboardEvent) => void;
  /** The picture is drawn (a moment later), the view turns or rests, its tiles are here. */
  onRest?: (rest: Rest) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<Gl | undefined>(undefined);
  const viewRef = useRef(view);
  const shown = useRef<{ tex: WebGLTexture | null; heading: number; vspan: number } | undefined>(
    undefined,
  );
  const frame = useRef(0);
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const onRestRef = useRef(onRest);
  onRestRef.current = onRest;
  /** Set while a picture is shown: loads the full-resolution tiles of a new view. */
  const viewTurned = useRef<(() => void) | undefined>(undefined);

  const draw = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const ctx = glRef.current;
      const canvas = canvasRef.current;
      if (!ctx || !canvas || !shown.current) return;
      const { gl, uniforms } = ctx;
      const v = viewRef.current;
      const t = Math.tan((v.fov * rad) / 2);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindTexture(gl.TEXTURE_2D, shown.current.tex);
      gl.uniform2f(uniforms.look, v.yaw * rad, v.pitch * rad);
      gl.uniform2f(uniforms.scale, (t * canvas.width) / Math.max(1, canvas.height), t);
      gl.uniform1f(uniforms.heading, shown.current.heading * rad);
      gl.uniform1f(uniforms.vspan, shown.current.vspan);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
  };

  // the view from outside (arrow keys, a new place): redraw
  useEffect(() => {
    viewRef.current = view;
    draw();
  });

  // WebGL, canvas size, dragging, zooming
  // biome-ignore lint/correctness/useExhaustiveDependencies: set up once per canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = setup(canvas);
    if (!ctx) {
      onUnsupported();
      return;
    }
    glRef.current = ctx;
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const update = (next: View) => {
      viewRef.current = clampView(next);
      onViewRef.current(viewRef.current);
      draw();
    };
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch = 0;
    const down = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()] as [
          { x: number; y: number },
          { x: number; y: number },
        ];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
      }
    };
    const move = (e: PointerEvent) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const v = viewRef.current;
      if (pointers.size === 1) {
        // the picture follows the finger: degrees per pixel from the field of view
        const perPx = v.fov / Math.max(1, canvas.clientHeight);
        update({
          ...v,
          yaw: v.yaw - (e.clientX - last.x) * perPx,
          pitch: v.pitch + (e.clientY - last.y) * perPx,
        });
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()] as [
          { x: number; y: number },
          { x: number; y: number },
        ];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch > 0) update({ ...v, fov: (v.fov * pinch) / Math.max(1, dist) });
        pinch = dist;
      }
    };
    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      pinch = 0;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = viewRef.current;
      update({ ...v, fov: v.fov * Math.exp(e.deltaY * 0.0015) });
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", wheel, { passive: false });
    // a phone may take the GPU away (app in the background): show the picture flat then
    const lost = (e: Event) => {
      e.preventDefault();
      onUnsupported();
    };
    canvas.addEventListener("webglcontextlost", lost);
    return () => {
      canvas.removeEventListener("webglcontextlost", lost);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      // no loseContext(): a canvas has one context, and React's dev mode sets up twice
      glRef.current = undefined;
      shown.current = undefined;
    };
  }, []);

  // The tile grid can come later than the preview. Keep the same download in either case.
  const preview = useRef<Promise<HTMLImageElement> | undefined>(undefined);
  useEffect(() => {
    if (!glRef.current) return;
    const abort = new AbortController();
    preview.current = loadImage(picture.url, abort.signal);
    return () => {
      abort.abort();
      preview.current = undefined;
    };
  }, [picture.url]);

  // the picture: 2048 px at once, the tiles in view once it stays a moment
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the picture and its grid affect drawing
  useEffect(() => {
    const ctx = glRef.current;
    if (!ctx || !preview.current) return;
    const { gl } = ctx;
    const abort = new AbortController();
    const heading = picture.azimuth ?? 0;
    let hd: { tex: WebGLTexture | null; width: number; height: number } | undefined;
    const loaded = new Set<string>();
    const askedAgain = new Set<string>();
    let active = 0;
    const queue: Array<[number, number]> = [];
    /** Drawn, and its sharp tiles asked for (a moment later). */
    let settled = false;
    let turning = false;
    let refused = false;
    const report = () => {
      if (!settled || abort.signal.aborted) return;
      onRestRef.current?.({
        id: picture.id,
        still: !turning,
        yaw: viewRef.current.yaw,
        sharp: !active && !queue.length && !refused,
        refused,
      });
    };

    /** The tiles in view that aren't here yet, or only that one of them. */
    const loadTiles = (only?: string) => {
      if (!hd || !picture.tiles || abort.signal.aborted) return;
      const grid = picture.tiles;
      const canvas = canvasRef.current;
      const v = viewRef.current;
      const aspect = canvas ? canvas.clientWidth / Math.max(1, canvas.clientHeight) : 1.5;
      const hfov = (2 * Math.atan(Math.tan((v.fov * rad) / 2) * aspect)) / rad;
      for (const [col, row] of visibleTiles({ ...v, hfov, vfov: v.fov }, heading, grid)) {
        const key = `${col},${row}`;
        if (loaded.has(key) || (only && key !== only)) continue;
        loaded.add(key);
        queue.push([col, row]);
      }
      pump();
    };
    const pump = () => {
      while (
        !abort.signal.aborted &&
        active < PARALLEL_TILES &&
        queue.length &&
        hd &&
        picture.tiles
      ) {
        const [col, row] = queue.shift() as [number, number];
        const target = hd;
        const grid = picture.tiles;
        active += 1;
        loadTile(
          `/api/places/v1/street/${picture.collection}/${picture.id}/tiles/${col}/${row}`,
          abort.signal,
        )
          .then((img) => {
            if (typeof img === "number") {
              refused = true;
              // later it may be asked for again: once by itself, then when the view turns
              const key = `${col},${row}`;
              setTimeout(() => {
                loaded.delete(key);
                if (askedAgain.has(key)) return;
                askedAgain.add(key);
                loadTiles(key);
              }, img);
              return;
            }
            if (abort.signal.aborted || glRef.current?.gl !== gl) return;
            const w = Math.round(target.width / grid.cols);
            const h = Math.round(target.height / grid.rows);
            const cell = document.createElement("canvas");
            cell.width = w;
            cell.height = h;
            cell.getContext("2d")?.drawImage(img, 0, 0, w, h);
            img.close();
            gl.bindTexture(gl.TEXTURE_2D, target.tex);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, col * w, row * h, gl.RGB, gl.UNSIGNED_BYTE, cell);
            draw();
          })
          .catch(() => {})
          .finally(() => {
            active -= 1;
            pump();
            if (!active) report();
          });
      }
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    preview.current
      .then((img) => {
        if (abort.signal.aborted || glRef.current?.gl !== gl) return;
        const previous = shown.current?.tex;
        // an image wider than tall by less than 2:1 doesn't reach the poles
        const vspan = Math.min(Math.PI, (2 * Math.PI * img.naturalHeight) / img.naturalWidth);
        // Commons' 3840 px pictures on a GPU that takes less: scaled down
        let source: TexImageSource = img;
        if (img.naturalWidth > ctx.maxTexture) {
          const small = document.createElement("canvas");
          small.width = ctx.maxTexture;
          small.height = Math.round((ctx.maxTexture * img.naturalHeight) / img.naturalWidth);
          small.getContext("2d")?.drawImage(img, 0, 0, small.width, small.height);
          source = small;
        }
        shown.current = { tex: texture(gl, source), heading, vspan };
        if (previous) gl.deleteTexture(previous);
        draw();
        if (waitingForTiles) return;
        timer = setTimeout(() => {
          if (abort.signal.aborted || !shown.current) return;
          settled = true;
          if (!picture.tiles || ctx.maxTexture < HD_WIDTH) return report();
          const width = HD_WIDTH;
          const height = Math.round((HD_WIDTH * img.naturalHeight) / img.naturalWidth);
          // start from the small picture, scaled up: tiles replace it where they arrive
          const base = document.createElement("canvas");
          base.width = width;
          base.height = height;
          base.getContext("2d")?.drawImage(img, 0, 0, width, height);
          const tex = texture(gl, base);
          base.width = 0;
          gl.deleteTexture(shown.current.tex);
          shown.current = { ...shown.current, tex };
          hd = { tex, width, height };
          loadTiles();
          report();
        }, HD_DELAY_MS);
      })
      .catch((err: Error) => {
        if (abort.signal.aborted || err.name === "AbortError") return;
        // not the last picture under this one's credit
        if (shown.current?.tex) gl.deleteTexture(shown.current.tex);
        shown.current = undefined;
        gl.clear(gl.COLOR_BUFFER_BIT);
        onError();
      });
    // more tiles when the view turns (and rests a moment)
    let viewTimer: ReturnType<typeof setTimeout> | undefined;
    viewTurned.current = () => {
      clearTimeout(viewTimer);
      turning = true;
      report();
      viewTimer = setTimeout(() => {
        turning = false;
        loadTiles();
        report();
      }, 150);
    };
    return () => {
      abort.abort();
      clearTimeout(timer);
      clearTimeout(viewTimer);
      viewTurned.current = undefined;
    };
  }, [
    picture.id,
    picture.collection,
    picture.url,
    picture.azimuth,
    picture.tiles?.cols,
    picture.tiles?.rows,
    waitingForTiles,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the view changes
  useEffect(() => {
    viewTurned.current?.();
  }, [view.yaw, view.pitch, view.fov]);

  return (
    <canvas
      ref={canvasRef}
      className="street-sphere"
      role="img"
      aria-label={label}
      // focusable, so the arrow keys turn and walk
      tabIndex={0}
      onKeyDown={onKey}
    />
  );
}
