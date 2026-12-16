/**
 * Imperative three.js scene for the asset map. React owns the DOM chrome; this
 * class owns the canvas, camera, controls and every GPU resource.
 *
 * - Renders on demand: a frame is drawn only when the camera moves, data
 *   changes, the intro plays, or LNG flows are animating.
 * - One InstancedMesh per kind per layer (ghost, core, estimated core, fill
 *   plate, stop marker); data refreshes rewrite instance matrices/colours in
 *   place.
 * - `dispose()` releases every geometry, material, texture, listener and the
 *   WebGL context.
 */

import * as THREE from "three";
import { MapControls } from "three/addons/controls/MapControls.js";

import { JAPAN_AREAS } from "./japan-geo";
import { KIND_COLOR, KIND_ORDER, STORAGE_KINDS, isEstimate, isStopped, plantState } from "./model";
import { kmPerUnitAt, project, unproject } from "./projection";
import type { Lang } from "./strings";
import type { AreaCode, Asset, AssetKind, AssetMapSnapshot, LngTerminal } from "./types";

// ---------- look ----------

const COLORS = {
  bgTop: "#3a4553",
  bgBottom: "#1e252d",
  fog: "#2c3744",
  sea: "#2b394b",
  land: "#1c2533",
  border: "#c3d0df",
  ghostDrained: "#8b94a0",
  pumping: "#8cc8f2",
  plate: "#eef5ff",
  forced: "#e2735c",
  planned: "#b8c2cf",
  label: "#f4f6f8",
  pin: "#e9ecf0",
  flow: "#e9ecf0",
  highlight: "#ffffff",
} as const;

const LAND_H = 3.2; // slab thickness, world units (km)
const MIN_W = 1.3;
const W_PER_SQRT_MW = 0.22;
const H_BASE = 2;
const H_PER_SQRT_MW = 0.85;
const LARGE_MW = 500;

export function footprint(capMw: number): number {
  return Math.max(MIN_W, W_PER_SQRT_MW * Math.sqrt(Math.max(capMw, 0)));
}
export function columnHeight(capMw: number): number {
  return H_BASE + H_PER_SQRT_MW * Math.sqrt(Math.max(capMw, 0));
}

/** Hand-placed sea positions for area labels (lon, lat). */
const AREA_LABEL_POS: Record<AreaCode, [number, number]> = {
  HK: [144.5, 41.6],
  TH: [143.2, 38.9],
  TK: [141.7, 34.3],
  CB: [137.6, 33.7],
  HR: [135.9, 37.7],
  KS: [135.4, 33.0],
  CG: [132.3, 36.0],
  SK: [133.0, 32.4],
  KY: [128.6, 32.4],
  OK: [129.6, 25.6],
};

/**
 * Landmarks (lon, lat) used to fit the home view. Only their screen positions
 * are used.
 */
const FRAME = {
  /** Westernmost land: Yonaguni and Hateruma. */
  west: [
    [122.93, 24.45],
    [123.79, 24.05],
  ],
  /** Outline of the four main islands with their near islands, clockwise from
   *  the north: Soya, Shiretoko, Nemuro, Erimo, Choshi, Shionomisaki, Ashizuri,
   *  Sata, Koshikijima, Goto, Tsushima, Oki, Noto, Sado, Oga, Okushiri, Rebun. */
  main: [
    [141.94, 45.52],
    [145.36, 44.34],
    [145.82, 43.38],
    [143.25, 41.92],
    [140.87, 35.7],
    [135.76, 33.43],
    [133.02, 32.72],
    [130.66, 31.0],
    [129.7, 31.7],
    [128.6, 32.7],
    [129.2, 34.15],
    [133.3, 36.3],
    [137.33, 37.53],
    [138.25, 38.3],
    [139.7, 39.9],
    [139.45, 42.15],
    [141.0, 45.45],
  ],
} as const;
const FRAME_MARGIN_PX = 28;
const FRAME_MARGIN_NARROW_PX = 14;

/** Landmarks that have to lie inside a band of the canvas (CSS px). */
type FrameBox = {
  points: readonly (readonly [number, number])[];
  x0: number;
  x1: number;
  y0?: number;
  y1?: number;
};

const AREA_NAMES: Record<Lang, Record<AreaCode, string>> = {
  en: {
    HK: "HOKKAIDO",
    TH: "TOHOKU",
    TK: "TOKYO",
    CB: "CHUBU",
    HR: "HOKURIKU",
    KS: "KANSAI",
    CG: "CHUGOKU",
    SK: "SHIKOKU",
    KY: "KYUSHU",
    OK: "OKINAWA",
  },
  ja: {
    HK: "北海道",
    TH: "東北",
    TK: "東京",
    CB: "中部",
    HR: "北陸",
    KS: "関西",
    CG: "中国",
    SK: "四国",
    KY: "九州",
    OK: "沖縄",
  },
};

// ---------- public types ----------

export type PickResult =
  | { type: "asset"; asset: Asset }
  | { type: "terminal"; terminal: LngTerminal }
  | { type: "area"; code: AreaCode }
  | null;

export type OffscreenDir = "top" | "bottom" | "left" | "right";

export type CameraInfo = {
  scaleKm: number;
  scalePx: number;
  /** Camera azimuth around the vertical axis, radians (0 = looking north). */
  azimuth: number;
  offscreen: Record<OffscreenDir, { count: number; targetId: string | null }>;
};

export type SceneOptions = {
  reducedMotion: boolean;
  lang: Lang;
  /** Width in CSS px of a panel covering the left edge of the canvas. The
   *  home view fits Japan into the width to its right. Default 0. */
  leftInsetPx?: number;
  /** Height in CSS px taken by the title at the top and by the bars at the
   *  bottom. A portrait home view fits the main islands between them. */
  topInsetPx?: number;
  bottomInsetPx?: number;
  onCamera: (info: CameraInfo) => void;
  onIntroEnd: () => void;
};

type KindLayer = {
  kind: AssetKind;
  assets: Asset[];
  idKey: string;
  group: THREE.Group;
  ghost: THREE.InstancedMesh;
  core: THREE.InstancedMesh;
  coreEst: THREE.InstancedMesh;
  plate: THREE.InstancedMesh;
  marker: THREE.InstancedMesh;
  /** Per instance: x, z, footprint, column height. */
  geom: Float32Array;
};

type Tween = {
  start: number;
  duration: number;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromSph: THREE.Spherical;
  toSph: THREE.Spherical;
  onDone?: () => void;
};

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

function worldOf(lon: number, lat: number): [number, number] {
  const [x, y] = project(lon, lat);
  return [x, -y];
}

/** Ray-casting point-in-ring test in projected plane coordinates. */
function inRing(x: number, y: number, ring: Float32Array): boolean {
  let c = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[2 * i]!;
    const yi = ring[2 * i + 1]!;
    const xj = ring[2 * j]!;
    const yj = ring[2 * j + 1]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

export class AssetMapScene {
  private container: HTMLElement;
  private opts: SceneOptions;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: MapControls;
  private raycaster = new THREE.Raycaster();
  private resizeObserver: ResizeObserver;
  private frameId = 0;
  private disposed = false;
  private fontFamily: string;

  private unitBox: THREE.BoxGeometry;
  private plateBox: THREE.BoxGeometry;
  private ghostMat: THREE.MeshLambertMaterial;
  private coreMat: THREE.MeshLambertMaterial;
  private coreEstMat: THREE.MeshLambertMaterial;
  private plateMat: THREE.MeshLambertMaterial;
  private markerMat: THREE.MeshBasicMaterial;
  private hatch = { value: 6 };

  private landRings: Float32Array[] = []; // projected outer rings (x, y north)
  private landHoles: Float32Array[] = [];
  private layers = new Map<AssetKind, KindLayer>();
  private assetRoot = new THREE.Group();
  private labelRoot = new THREE.Group();
  private pinRoot = new THREE.Group();
  private labelMeshes = new Map<AreaCode, THREE.Mesh>();
  private labelAzimuth = 0;
  private pinTexture: THREE.CanvasTexture | null = null;
  private pinMaterial: THREE.SpriteMaterial | null = null;
  private terminals: LngTerminal[] = [];
  private flow: THREE.LineSegments | null = null;
  private flowMat: THREE.ShaderMaterial | null = null;
  private hoverBox: THREE.LineSegments;
  private selectBox: THREE.LineSegments;
  private visibleKinds = new Set<AssetKind>(KIND_ORDER);
  private showTerminals = true;
  private byId = new Map<string, { layer: KindLayer; index: number }>();

  private tween: Tween | null = null;
  private introPlaying = false;
  private lastCameraEmit = 0;
  private cameraEmitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(container: HTMLElement, opts: SceneOptions) {
    this.container = container;
    this.opts = opts;
    this.fontFamily = getComputedStyle(container).fontFamily || "sans-serif";

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 1, container.clientHeight || 1, false);
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.domElement.style.touchAction = "none";
    container.appendChild(this.renderer.domElement);
    this.hatch.value = 5 * this.renderer.getPixelRatio();

    const aspect = (container.clientWidth || 1) / (container.clientHeight || 1);
    this.camera = new THREE.PerspectiveCamera(34, aspect, 1, 30000);

    // Background gradient + distance fog.
    this.scene.background = this.makeGradientTexture();
    this.scene.fog = new THREE.Fog(COLORS.fog, 2000, 8000);

    // Lights: soft sky fill plus a warm key from the south-west.
    const hemi = new THREE.HemisphereLight(0xdfe7f2, 0x27303c, 1.55);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff1e4, 1.5);
    key.position.set(-0.55, 1, 0.75);
    this.scene.add(key);

    // Shared geometry/materials.
    this.unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.plateBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.ghostMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
    });
    this.coreMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.coreEstMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const hatch = this.hatch;
    this.coreEstMat.onBeforeCompile = (shader) => {
      shader.uniforms.uHatch = hatch;
      shader.fragmentShader =
        "uniform float uHatch;\n" +
        shader.fragmentShader.replace(
          "#include <clipping_planes_fragment>",
          "#include <clipping_planes_fragment>\n  if (mod(gl_FragCoord.x + gl_FragCoord.y, uHatch) < uHatch * 0.45) discard;",
        );
    };
    this.coreEstMat.customProgramCacheKey = () => "assetmap-hatch";
    this.plateMat = new THREE.MeshLambertMaterial({ color: COLORS.plate });
    this.markerMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    this.buildSea();
    this.buildLand();
    this.scene.add(this.assetRoot, this.labelRoot, this.pinRoot);
    this.buildLabels();

    const edges = new THREE.EdgesGeometry(this.unitBox);
    this.hoverBox = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: COLORS.highlight, transparent: true, opacity: 0.55, depthTest: false }),
    );
    this.selectBox = new THREE.LineSegments(
      edges.clone(),
      new THREE.LineBasicMaterial({ color: COLORS.highlight, transparent: true, opacity: 1, depthTest: false }),
    );
    this.hoverBox.visible = false;
    this.selectBox.visible = false;
    this.hoverBox.renderOrder = 10;
    this.selectBox.renderOrder = 11;
    this.scene.add(this.hoverBox, this.selectBox);

    // Controls.
    this.controls = new MapControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = opts.reducedMotion ? 0.25 : 0.085;
    this.controls.screenSpacePanning = false;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 6500;
    this.controls.minPolarAngle = 0.05;
    this.controls.maxPolarAngle = 1.2;
    this.controls.zoomToCursor = true;
    this.controls.zoomSpeed = 1.1;
    this.controls.addEventListener("change", this.onControlsChange);

    this.applyView(this.defaultView());
    this.controls.update();
    this.orientLabels();
    this.updateFog();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!this.disposed) {
          this.buildLabels();
          this.requestRender();
        }
      });
    }
    this.requestRender();
  }

  // ---------- world building ----------

  private makeGradientTexture(): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = 4;
    c.height = 256;
    const ctx = c.getContext("2d")!;
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, COLORS.bgTop);
    g.addColorStop(1, COLORS.bgBottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 4, 256);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  private buildSea() {
    const geo = new THREE.PlaneGeometry(14000, 14000).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: COLORS.sea });
    const sea = new THREE.Mesh(geo, mat);
    sea.position.set(0, -0.05, 0);
    this.scene.add(sea);
  }

  private buildLand() {
    const landMat = new THREE.MeshLambertMaterial({ color: COLORS.land });
    const borderPts: number[] = [];
    for (const area of JAPAN_AREAS) {
      const shapes: THREE.Shape[] = [];
      for (const poly of area.polygons) {
        const rings = poly.map((ring) => {
          const flat = new Float32Array(ring.length * 2);
          ring.forEach(([lon, lat], i) => {
            const [x, y] = project(lon, lat);
            flat[2 * i] = x;
            flat[2 * i + 1] = y;
          });
          return flat;
        });
        const [outer, ...holes] = rings;
        if (!outer) continue;
        this.landRings.push(outer);
        this.landHoles.push(...holes);
        const toVecs = (f: Float32Array) => {
          const v: THREE.Vector2[] = [];
          for (let i = 0; i < f.length; i += 2) v.push(new THREE.Vector2(f[i]!, f[i + 1]!));
          return v;
        };
        const shape = new THREE.Shape(toVecs(outer));
        for (const h of holes) shape.holes.push(new THREE.Path(toVecs(h)));
        shapes.push(shape);
        for (const f of rings) {
          const n = f.length / 2;
          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            borderPts.push(f[2 * i]!, LAND_H + 0.08, -f[2 * i + 1]!, f[2 * j]!, LAND_H + 0.08, -f[2 * j + 1]!);
          }
        }
      }
      if (!shapes.length) continue;
      const geo = new THREE.ExtrudeGeometry(shapes, { depth: LAND_H, bevelEnabled: false, steps: 1 });
      geo.rotateX(-Math.PI / 2); // shape (x, y-north) -> world (x, depth-up, -y)
      const mesh = new THREE.Mesh(geo, landMat);
      mesh.userData.area = area.code;
      this.scene.add(mesh);
    }
    const bgeo = new THREE.BufferGeometry();
    bgeo.setAttribute("position", new THREE.Float32BufferAttribute(borderPts, 3));
    const borders = new THREE.LineSegments(
      bgeo,
      new THREE.LineBasicMaterial({ color: COLORS.border, transparent: true, opacity: 0.38 }),
    );
    this.scene.add(borders);
  }

  private isLand(x: number, y: number): boolean {
    for (const r of this.landRings) {
      if (inRing(x, y, r)) {
        for (const h of this.landHoles) if (inRing(x, y, h)) return false;
        return true;
      }
    }
    return false;
  }

  private makeTextTexture(text: string, spacingEm: number): { tex: THREE.CanvasTexture; aspect: number } {
    const px = 96;
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d")!;
    const font = `600 ${px}px ${this.fontFamily}`;
    ctx.font = font;
    const chars = Array.from(text);
    const spacing = px * spacingEm;
    const widths = chars.map((ch) => ctx.measureText(ch).width);
    const textW = widths.reduce((a, b) => a + b, 0) + spacing * Math.max(0, chars.length - 1);
    const pad = px * 0.3;
    c.width = Math.ceil(textW + pad * 2);
    c.height = Math.ceil(px * 1.5);
    ctx.font = font;
    ctx.fillStyle = COLORS.label;
    ctx.textBaseline = "middle";
    let x = pad;
    chars.forEach((ch, i) => {
      ctx.fillText(ch, x, c.height / 2);
      x += (widths[i] ?? 0) + spacing;
    });
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return { tex, aspect: c.width / c.height };
  }

  private buildLabels() {
    for (const m of Array.from(this.labelMeshes.values())) {
      this.labelRoot.remove(m);
      m.geometry.dispose();
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    this.labelMeshes.clear();
    const lang = this.opts.lang;
    for (const code of Object.keys(AREA_LABEL_POS) as AreaCode[]) {
      const [lon, lat] = AREA_LABEL_POS[code];
      const { tex, aspect } = this.makeTextTexture(AREA_NAMES[lang][code], lang === "en" ? 0.42 : 0.3);
      const h = lang === "en" ? 36 : 42;
      const geo = new THREE.PlaneGeometry(h * aspect, h).rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.86,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      const [x, z] = worldOf(lon, lat);
      mesh.position.set(x, LAND_H + 0.25, z);
      mesh.rotation.y = this.labelAzimuth;
      mesh.userData.area = code;
      mesh.renderOrder = 2;
      this.labelRoot.add(mesh);
      this.labelMeshes.set(code, mesh);
    }
  }

  setLang(lang: Lang) {
    if (lang === this.opts.lang) return;
    this.opts.lang = lang;
    this.buildLabels();
    this.requestRender();
  }

  // ---------- data ----------

  setSnapshot(s: AssetMapSnapshot) {
    const byKind = new Map<AssetKind, Asset[]>();
    for (const a of s.assets) {
      let arr = byKind.get(a.kind);
      if (!arr) byKind.set(a.kind, (arr = []));
      arr.push(a);
    }
    // Drop layers whose kind vanished.
    for (const [kind, layer] of Array.from(this.layers)) {
      if (!byKind.has(kind)) {
        this.disposeLayer(layer);
        this.layers.delete(kind);
      }
    }
    this.byId.clear();
    for (const [kind, assets] of Array.from(byKind)) {
      // Draw small assets last so large columns do not hide them in picking order.
      assets.sort((a, b) => b.capacity_mw - a.capacity_mw);
      const idKey = assets.map((a) => a.id).join("|");
      let layer = this.layers.get(kind);
      if (!layer || layer.idKey !== idKey) {
        if (layer) this.disposeLayer(layer);
        layer = this.createLayer(kind, assets, idKey);
        this.layers.set(kind, layer);
      } else {
        layer.assets = assets;
      }
      this.writeLayer(layer);
      layer.group.visible = this.visibleKinds.has(kind);
      layer.assets.forEach((a, i) => this.byId.set(a.id, { layer: layer!, index: i }));
    }
    this.setTerminals(s.lng.terminals);
    this.requestRender();
    this.emitCamera(true);
  }

  private createLayer(kind: AssetKind, assets: Asset[], idKey: string): KindLayer {
    const n = assets.length;
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, role: string) => {
      const m = new THREE.InstancedMesh(geo, mat, n);
      m.frustumCulled = false;
      m.userData = { kind, role };
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      return m;
    };
    const group = new THREE.Group();
    const layer: KindLayer = {
      kind,
      assets,
      idKey,
      group,
      ghost: mk(this.unitBox, this.ghostMat, "ghost"),
      core: mk(this.unitBox, this.coreMat, "core"),
      coreEst: mk(this.unitBox, this.coreEstMat, "coreEst"),
      plate: mk(this.plateBox, this.plateMat, "plate"),
      marker: mk(this.plateBox, this.markerMat, "marker"),
      geom: new Float32Array(n * 4),
    };
    layer.ghost.renderOrder = 3;
    group.add(layer.core, layer.coreEst, layer.plate, layer.marker, layer.ghost);
    this.assetRoot.add(group);
    return layer;
  }

  private disposeLayer(layer: KindLayer) {
    this.assetRoot.remove(layer.group);
    for (const m of [layer.ghost, layer.core, layer.coreEst, layer.plate, layer.marker]) m.dispose();
  }

  private writeLayer(layer: KindLayer) {
    const m4 = new THREE.Matrix4();
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const col = new THREE.Color();
    const base = new THREE.Color(KIND_COLOR[layer.kind]);
    const drained = new THREE.Color(COLORS.ghostDrained);
    const pumping = new THREE.Color(COLORS.pumping);
    const forced = new THREE.Color(COLORS.forced);
    const planned = new THREE.Color(COLORS.planned);
    const isStorage = STORAGE_KINDS.has(layer.kind);

    const setBox = (mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, w: number, h: number) => {
      if (h <= 0 || w <= 0) {
        mesh.setMatrixAt(i, zero);
        return;
      }
      m4.makeScale(w, h, w).setPosition(x, y, z);
      mesh.setMatrixAt(i, m4);
    };

    layer.assets.forEach((a, i) => {
      const [x, z] = worldOf(a.lon, a.lat);
      const w = footprint(a.capacity_mw);
      const H = columnHeight(a.capacity_mw);
      layer.geom.set([x, z, w, H], i * 4);
      const state = plantState(a);
      const stopped = isStopped(state);
      const dormant = state === "construction" || state === "mothballed";

      // Ghost: full capacity envelope.
      setBox(layer.ghost, i, x, LAND_H, z, w, H);
      if (stopped || state === "mothballed") col.copy(drained);
      else if (state === "construction") col.copy(base).lerp(drained, 0.5);
      else col.copy(base);
      layer.ghost.setColorAt(i, col);

      // Core: current output (|output| / capacity). Pumping uses a cool tint.
      const frac =
        a.output_mw === null || a.capacity_mw <= 0 || dormant
          ? null
          : Math.min(1, Math.abs(a.output_mw) / a.capacity_mw);
      const coreW = w * 0.72;
      const est = isEstimate(a.output_basis);
      const coreH = frac === null ? 0 : Math.max(frac * H, frac > 0 ? 0.25 : 0);
      setBox(est ? layer.coreEst : layer.core, i, x, LAND_H, z, coreW, coreH);
      setBox(est ? layer.core : layer.coreEst, i, x, LAND_H, z, 0, 0);
      col.copy(a.output_mw !== null && a.output_mw < 0 ? pumping : base);
      layer.core.setColorAt(i, col);
      layer.coreEst.setColorAt(i, col);

      // Storage fill: a bright level plate inside the column.
      if (isStorage && a.fill !== null && !dormant) {
        const f = Math.max(0, Math.min(1, a.fill));
        setBox(layer.plate, i, x, LAND_H + f * H - 0.35, z, w * 1.04, 0.7);
      } else {
        setBox(layer.plate, i, x, 0, z, 0, 0);
      }
      layer.plate.setColorAt(i, col.set(COLORS.plate));

      // Stop marker: a cap on the drained column.
      if (stopped) {
        const m = Math.max(1.2, w * 0.3);
        setBox(layer.marker, i, x, LAND_H + H + m * 0.4, z, m, m);
        layer.marker.setColorAt(i, state === "forced_outage" ? forced : planned);
      } else {
        setBox(layer.marker, i, x, 0, z, 0, 0);
        layer.marker.setColorAt(i, planned);
      }
    });

    for (const m of [layer.ghost, layer.core, layer.coreEst, layer.plate, layer.marker]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
    }
  }

  private setTerminals(terminals: LngTerminal[]) {
    this.terminals = terminals;
    for (const c of [...this.pinRoot.children]) this.pinRoot.remove(c);
    if (this.flow) {
      this.scene.remove(this.flow);
      this.flow.geometry.dispose();
      this.flow = null;
    }
    if (!terminals.length) return;
    if (!this.pinTexture) this.pinTexture = this.makePinTexture();
    if (!this.pinMaterial) {
      this.pinMaterial = new THREE.SpriteMaterial({
        map: this.pinTexture,
        sizeAttenuation: false,
        depthTest: false,
        transparent: true,
      });
    }
    const flowPos: number[] = [];
    const flowU: number[] = [];
    const flowA: number[] = [];
    const maxSend = Math.max(1, ...terminals.map((t) => t.sendout_t_per_h ?? 0));
    terminals.forEach((t, i) => {
      const sp = new THREE.Sprite(this.pinMaterial!);
      const [x, z] = worldOf(t.lon, t.lat);
      sp.position.set(x, LAND_H + 1, z);
      sp.center.set(0.5, 0);
      sp.scale.set(0.017, 0.0234, 1);
      sp.renderOrder = 20;
      sp.userData = { terminal: i };
      this.pinRoot.add(sp);

      if (t.sendout_t_per_h !== null && t.sendout_t_per_h > 0) {
        const dir = this.seaDirection(x, -z);
        if (dir) {
          const len = 70;
          const sx = x + dir[0] * len;
          const sz = z - dir[1] * len;
          flowPos.push(sx, 0.6, sz, x, LAND_H + 0.3, z);
          flowU.push(0, 1);
          const a = 0.25 + 0.75 * (t.sendout_t_per_h / maxSend);
          flowA.push(a, a);
        }
      }
    });
    this.pinRoot.visible = this.showTerminals;
    if (flowPos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(flowPos, 3));
      geo.setAttribute("u", new THREE.Float32BufferAttribute(flowU, 1));
      geo.setAttribute("a", new THREE.Float32BufferAttribute(flowA, 1));
      if (!this.flowMat) {
        this.flowMat = new THREE.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(COLORS.flow) } },
          vertexShader: `attribute float u; attribute float a; varying float vU; varying float vA;
            void main(){ vU=u; vA=a; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
          fragmentShader: `uniform float uTime; uniform vec3 uColor; varying float vU; varying float vA;
            void main(){ float d = fract(vU*6.0 - uTime); float on = smoothstep(0.0,0.15,d)*(1.0-smoothstep(0.35,0.5,d));
              gl_FragColor = vec4(uColor, on*vA*0.7*smoothstep(0.0,0.25,vU)); }`,
        });
      }
      this.flow = new THREE.LineSegments(geo, this.flowMat);
      this.flow.renderOrder = 5;
      this.flow.visible = this.showTerminals;
      this.scene.add(this.flow);
    }
  }

  /** Unit vector (x, y-north) pointing from a coastal point to open sea. */
  private seaDirection(px: number, py: number): [number, number] | null {
    let best: [number, number] | null = null;
    let bestScore = 0;
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const dx = Math.cos(ang);
      const dy = Math.sin(ang);
      let score = 0;
      for (const r of [6, 12, 24, 40, 60]) if (!this.isLand(px + dx * r, py + dy * r)) score++;
      if (score > bestScore) {
        bestScore = score;
        best = [dx, dy];
      }
    }
    return bestScore >= 3 ? best : null;
  }

  private makePinTexture(): THREE.CanvasTexture {
    const W = 96;
    const Hh = 132;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = Hh;
    const ctx = c.getContext("2d")!;
    const cx = W / 2;
    const cy = 44;
    const r = 34;
    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = COLORS.pin;
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI * 0.82, Math.PI * 0.18);
    ctx.quadraticCurveTo(cx + r * 0.55, cy + r * 1.35, cx, Hh - 8);
    ctx.quadraticCurveTo(cx - r * 0.55, cy + r * 1.35, cx + r * Math.cos(Math.PI * 0.82), cy + r * Math.sin(Math.PI * 0.82));
    ctx.closePath();
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.38, 0, Math.PI * 2);
    ctx.fill();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  setVisibility(kinds: ReadonlySet<AssetKind>, terminals: boolean) {
    this.visibleKinds = new Set(kinds);
    for (const [kind, layer] of Array.from(this.layers)) layer.group.visible = this.visibleKinds.has(kind);
    this.showTerminals = terminals;
    this.pinRoot.visible = terminals;
    if (this.flow) this.flow.visible = terminals;
    this.requestRender();
    this.emitCamera(true);
  }

  setHover(id: string | null) {
    this.placeBox(this.hoverBox, id);
  }
  setSelected(id: string | null) {
    this.placeBox(this.selectBox, id);
  }
  private placeBox(box: THREE.LineSegments, id: string | null) {
    const hit = id ? this.byId.get(id) : undefined;
    if (!hit || !hit.layer.group.visible) {
      if (box.visible) {
        box.visible = false;
        this.requestRender();
      }
      return;
    }
    const g = hit.layer.geom;
    const i = hit.index * 4;
    const w = g[i + 2]! * 1.08;
    box.position.set(g[i]!, LAND_H, g[i + 1]!);
    box.scale.set(w, g[i + 3]! * 1.02, w);
    box.visible = true;
    this.requestRender();
  }

  // ---------- picking ----------

  pick(clientX: number, clientY: number): PickResult {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    const targets: THREE.Object3D[] = [];
    if (this.showTerminals) targets.push(...this.pinRoot.children);
    for (const layer of Array.from(this.layers.values())) if (layer.group.visible) targets.push(layer.ghost);
    const hits = this.raycaster.intersectObjects(targets, false);
    for (const h of hits) {
      const ud = h.object.userData as { terminal?: number; kind?: AssetKind };
      if (typeof ud.terminal === "number") {
        const t = this.terminals[ud.terminal];
        if (t) return { type: "terminal", terminal: t };
      }
      if (ud.kind && h.instanceId !== undefined) {
        const a = this.layers.get(ud.kind)?.assets[h.instanceId];
        if (a) return { type: "asset", asset: a };
      }
    }

    // Screen-space fallback for tiny blocks: nearest column top within 9 px.
    const near = this.nearestOnScreen(clientX - rect.left, clientY - rect.top, rect.width, rect.height, 9);
    if (near) return { type: "asset", asset: near };

    const labelHits = this.raycaster.intersectObjects(Array.from(this.labelMeshes.values()), false);
    const lh = labelHits[0];
    if (lh) return { type: "area", code: lh.object.userData.area as AreaCode };
    return null;
  }

  private nearestOnScreen(px: number, py: number, w: number, h: number, radius: number): Asset | null {
    const v = new THREE.Vector3();
    let best: Asset | null = null;
    let bestD = radius * radius;
    for (const layer of Array.from(this.layers.values())) {
      if (!layer.group.visible) continue;
      const g = layer.geom;
      for (let i = 0; i < layer.assets.length; i++) {
        v.set(g[i * 4]!, LAND_H + g[i * 4 + 3]! * 0.5, g[i * 4 + 1]!).project(this.camera);
        if (v.z > 1) continue;
        const sx = (v.x * 0.5 + 0.5) * w;
        const sy = (-v.y * 0.5 + 0.5) * h;
        const d = (sx - px) ** 2 + (sy - py) ** 2;
        if (d < bestD) {
          bestD = d;
          best = layer.assets[i] ?? null;
        }
      }
    }
    return best;
  }

  // ---------- camera ----------

  private defaultView(): { target: THREE.Vector3; sph: THREE.Spherical } {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    const aspect = w / h;
    const portrait = aspect < 0.85;
    // Japan's main islands run SW-NE (~2,100 km by ~500 km). Rotate the view
    // so that axis lies along the longer screen dimension: landscape looks
    // north-west (Hokkaido right, Kyushu left); portrait looks north-east.
    const [tx, tz] = worldOf(portrait ? 137.2 : 135.7, portrait ? 37.4 : 37.5);
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
    const along = 2350;
    const across = 760;
    const fitW = portrait ? across : along;
    const fitH = portrait ? along : across;
    const dVertical = (fitH * 0.72) / 2 / Math.tan(vfov / 2);
    const d = Math.max(fitW / 2 / Math.tan(hfov / 2), dVertical);
    const theta = portrait ? -0.7 : 0.6;
    const view = {
      target: new THREE.Vector3(tx, LAND_H, tz),
      sph: new THREE.Spherical(d, THREE.MathUtils.degToRad(48), theta),
    };
    const inset = Math.min(Math.max(this.opts.leftInsetPx ?? 0, 0), w * 0.4);
    if (portrait) {
      // The main islands, whole, between the title and the bottom bars.
      const m = FRAME_MARGIN_NARROW_PX;
      const top = Math.min(Math.max(this.opts.topInsetPx ?? 0, 0), h * 0.3);
      const bottom = Math.min(Math.max(this.opts.bottomInsetPx ?? 0, 0), h * 0.3);
      this.fitFrame(view, w, h, [{ points: FRAME.main, x0: m, x1: w - m, y0: top + m, y1: h - bottom - m }], 0);
    } else if (inset > 0) {
      // The whole country inside the canvas (the Ryukyu chain may run under
      // the panel) and the main islands between the panel and the right edge.
      const m = FRAME_MARGIN_PX;
      this.fitFrame(
        view,
        w,
        h,
        [
          { points: [...FRAME.west, ...FRAME.main], x0: m, x1: w - m },
          { points: FRAME.main, x0: inset + m, x1: w - m },
        ],
        dVertical,
      );
    }
    return view;
  }

  /**
   * Move and zoom a home view until every box holds its landmarks, as large
   * as the boxes allow and never closer than `minRadius`. It works on the
   * projected landmarks, so it holds for any canvas size; a few passes absorb
   * the perspective.
   */
  private fitFrame(
    view: { target: THREE.Vector3; sph: THREE.Spherical },
    w: number,
    h: number,
    boxes: FrameBox[],
    minRadius: number,
  ) {
    const cam = new THREE.PerspectiveCamera(this.camera.fov, w / h, this.camera.near, this.camera.far);
    const theta = view.sph.theta;
    const right = new THREE.Vector3(Math.cos(theta), 0, -Math.sin(theta));
    const forward = new THREE.Vector3(-Math.sin(theta), 0, -Math.cos(theta));
    const v = new THREE.Vector3();
    const measure = () => {
      cam.position.setFromSpherical(view.sph).add(view.target);
      cam.lookAt(view.target);
      cam.updateMatrixWorld();
      return boxes.map((b) => {
        const e = { xMin: Infinity, xMax: -Infinity, yMin: Infinity, yMax: -Infinity };
        for (const [lon, lat] of b.points) {
          const [x, z] = worldOf(lon, lat);
          v.set(x, LAND_H, z).project(cam);
          const sx = ((v.x + 1) / 2) * w;
          const sy = ((1 - v.y) / 2) * h;
          e.xMin = Math.min(e.xMin, sx);
          e.xMax = Math.max(e.xMax, sx);
          e.yMin = Math.min(e.yMin, sy);
          e.yMax = Math.max(e.yMax, sy);
        }
        return e;
      });
    };
    for (let pass = 0; pass < 5; pass++) {
      // Distance: the tightest box decides.
      let extents = measure();
      let scale = 0;
      boxes.forEach((b, i) => {
        const e = extents[i]!;
        scale = Math.max(scale, (e.xMax - e.xMin) / (b.x1 - b.x0));
        if (b.y0 !== undefined && b.y1 !== undefined) {
          scale = Math.max(scale, (e.yMax - e.yMin) / (b.y1 - b.y0));
        }
      });
      view.sph.radius = Math.max(view.sph.radius * scale, minRadius);
      // Position: the middle of what the boxes allow, per axis.
      extents = measure();
      let xLeast = -Infinity;
      let xMost = Infinity;
      let yLeast = -Infinity;
      let yMost = Infinity;
      boxes.forEach((b, i) => {
        const e = extents[i]!;
        xLeast = Math.max(xLeast, b.x0 - e.xMin);
        xMost = Math.min(xMost, b.x1 - e.xMax);
        if (b.y0 !== undefined && b.y1 !== undefined) {
          yLeast = Math.max(yLeast, b.y0 - e.yMin);
          yMost = Math.min(yMost, b.y1 - e.yMax);
        }
      });
      const worldPerPx = (2 * view.sph.radius * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / h;
      // Content moves right when the look-at point moves left, and down the
      // screen when it moves forward (a ground step shows as cos(polar) of it).
      const px = xLeast <= xMost ? (xLeast + xMost) / 2 : xLeast;
      view.target.addScaledVector(right, -px * worldPerPx);
      if (Number.isFinite(yLeast)) {
        const py = yLeast <= yMost ? (yLeast + yMost) / 2 : yLeast;
        view.target.addScaledVector(forward, (py * worldPerPx) / Math.cos(view.sph.phi));
      }
    }
  }

  private applyView(v: { target: THREE.Vector3; sph: THREE.Spherical }) {
    this.controls.target.copy(v.target);
    this.camera.position.setFromSpherical(v.sph).add(v.target);
    this.camera.lookAt(v.target);
  }

  private currentSpherical(): THREE.Spherical {
    return new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
  }

  private animateTo(target: THREE.Vector3, sph: THREE.Spherical, duration: number, onDone?: () => void) {
    if (this.opts.reducedMotion || duration <= 0) {
      this.applyView({ target, sph });
      this.controls.update();
      onDone?.();
      this.requestRender();
      return;
    }
    const from = this.currentSpherical();
    // Take the short way round in azimuth.
    let toTheta = sph.theta;
    while (toTheta - from.theta > Math.PI) toTheta -= 2 * Math.PI;
    while (toTheta - from.theta < -Math.PI) toTheta += 2 * Math.PI;
    this.tween = {
      start: performance.now(),
      duration,
      fromTarget: this.controls.target.clone(),
      toTarget: target.clone(),
      fromSph: from,
      toSph: new THREE.Spherical(sph.radius, sph.phi, toTheta),
      onDone,
    };
    this.requestRender();
  }

  resetView() {
    const v = this.defaultView();
    this.animateTo(v.target, v.sph, 1100);
  }

  flyToAsset(id: string) {
    const hit = this.byId.get(id);
    if (!hit) return;
    const g = hit.layer.geom;
    const i = hit.index * 4;
    const target = new THREE.Vector3(g[i]!, LAND_H, g[i + 1]!);
    const cur = this.currentSpherical();
    const radius = Math.max(90, Math.min(cur.radius, 60 + g[i + 3]! * 6));
    this.animateTo(target, new THREE.Spherical(radius, Math.min(cur.phi, 0.95), cur.theta), 1200);
  }

  flyToArea(code: AreaCode) {
    const pos = AREA_LABEL_POS[code];
    const area = JAPAN_AREAS.find((a) => a.code === code);
    let lon = pos[0];
    let lat = pos[1];
    if (area) {
      // Centre on the area's largest polygon centroid.
      let best: [number, number][] | null = null;
      for (const p of area.polygons) if (p[0] && (!best || p[0].length > best.length)) best = p[0];
      if (best) {
        lon = best.reduce((s, q) => s + q[0], 0) / best.length;
        lat = best.reduce((s, q) => s + q[1], 0) / best.length;
      }
    }
    const [x, z] = worldOf(lon, lat);
    const cur = this.currentSpherical();
    this.animateTo(new THREE.Vector3(x, LAND_H, z), new THREE.Spherical(Math.min(cur.radius, 1300), cur.phi, cur.theta), 1200);
  }

  playIntro() {
    if (this.opts.reducedMotion) {
      this.opts.onIntroEnd();
      return;
    }
    const v = this.defaultView();
    this.introPlaying = true;
    this.controls.enabled = false;
    this.applyView({
      target: v.target.clone().add(new THREE.Vector3(260, 0, -520)),
      sph: new THREE.Spherical(v.sph.radius * 2.6, 0.12, v.sph.theta + 0.9),
    });
    this.controls.update();
    this.animateTo(v.target, v.sph, 5200, () => this.endIntro());
  }

  skipIntro() {
    if (!this.introPlaying) return;
    this.tween = null;
    this.applyView(this.defaultView());
    this.controls.update();
    this.endIntro();
    this.requestRender();
  }

  private endIntro() {
    this.introPlaying = false;
    this.controls.enabled = true;
    this.opts.onIntroEnd();
  }

  // ---------- frame loop (on demand) ----------

  requestRender = () => {
    if (this.disposed || this.frameId) return;
    this.frameId = requestAnimationFrame(this.frame);
  };

  private onControlsChange = () => {
    this.clampTarget();
    this.updateFog();
    this.orientLabels();
    this.requestRender();
    this.emitCamera(false);
  };

  private clampTarget() {
    const t = this.controls.target;
    const [minX, minZ] = worldOf(122, 46.5);
    const [maxX, maxZ] = worldOf(150, 23.5);
    const cx = THREE.MathUtils.clamp(t.x, minX, maxX);
    const cz = THREE.MathUtils.clamp(t.z, minZ, maxZ);
    if (cx !== t.x || cz !== t.z) {
      const dx = cx - t.x;
      const dz = cz - t.z;
      t.x = cx;
      t.z = cz;
      this.camera.position.x += dx;
      this.camera.position.z += dz;
    }
  }

  /** Keep flat area labels reading left-to-right as the camera turns. */
  private orientLabels() {
    const theta = this.currentSpherical().theta;
    if (Math.abs(theta - this.labelAzimuth) < 1e-4) return;
    this.labelAzimuth = theta;
    for (const m of Array.from(this.labelMeshes.values())) m.rotation.y = theta;
  }

  private updateFog() {
    const fog = this.scene.fog as THREE.Fog;
    const d = this.camera.position.distanceTo(this.controls.target);
    fog.near = d * 1.05;
    fog.far = d * 3.4;
  }

  private frame = (now: number) => {
    this.frameId = 0;
    if (this.disposed) return;
    let keepGoing = false;

    if (this.tween) {
      const tw = this.tween;
      const k = Math.min(1, (now - tw.start) / tw.duration);
      const e = easeInOutCubic(k);
      const target = tw.fromTarget.clone().lerp(tw.toTarget, e);
      const sph = new THREE.Spherical(
        THREE.MathUtils.lerp(tw.fromSph.radius, tw.toSph.radius, e),
        THREE.MathUtils.lerp(tw.fromSph.phi, tw.toSph.phi, e),
        THREE.MathUtils.lerp(tw.fromSph.theta, tw.toSph.theta, e),
      );
      this.applyView({ target, sph });
      this.updateFog();
      this.orientLabels();
      this.emitCamera(false);
      if (k >= 1) {
        this.tween = null;
        tw.onDone?.();
      } else keepGoing = true;
    }

    // Damping: update() fires "change" (which re-requests a frame) while moving.
    if (this.controls.enabled) this.controls.update();

    if (this.flow && this.flow.visible && this.flowMat) {
      if (!this.opts.reducedMotion) {
        this.flowMat.uniforms.uTime!.value = (now / 1000) * 0.35;
        keepGoing = true;
      }
    }

    this.renderer.render(this.scene, this.camera);
    if (keepGoing) this.requestRender();
  };

  private emitCamera(force: boolean) {
    const now = performance.now();
    const run = () => {
      this.lastCameraEmit = performance.now();
      this.cameraEmitTimer = null;
      if (!this.disposed) this.opts.onCamera(this.cameraInfo());
    };
    if (force || now - this.lastCameraEmit > 120) {
      if (this.cameraEmitTimer) clearTimeout(this.cameraEmitTimer);
      run();
    } else if (!this.cameraEmitTimer) {
      this.cameraEmitTimer = setTimeout(run, 130);
    }
  }

  private cameraInfo(): CameraInfo {
    const h = this.container.clientHeight || 1;
    const w = this.container.clientWidth || 1;
    // Ground distance per pixel at the screen centre.
    const d = this.camera.position.distanceTo(this.controls.target);
    const unitsPerPx = (2 * d * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) / h;
    const [, lat] = unproject(this.controls.target.x, -this.controls.target.z);
    const kmPerPx = unitsPerPx * kmPerUnitAt(lat);
    const maxPx = 110;
    const raw = kmPerPx * maxPx;
    const pow = 10 ** Math.floor(Math.log10(raw));
    const nice = [5, 2, 1].map((m) => m * pow).find((v) => v <= raw) ?? pow;
    const scalePx = nice / kmPerPx;

    const off: CameraInfo["offscreen"] = {
      top: { count: 0, targetId: null },
      bottom: { count: 0, targetId: null },
      left: { count: 0, targetId: null },
      right: { count: 0, targetId: null },
    };
    const bestCap: Record<OffscreenDir, number> = { top: 0, bottom: 0, left: 0, right: 0 };
    const v = new THREE.Vector3();
    const margin = 0.02;
    for (const layer of Array.from(this.layers.values())) {
      if (!layer.group.visible) continue;
      const g = layer.geom;
      for (let i = 0; i < layer.assets.length; i++) {
        const a = layer.assets[i]!;
        if (a.capacity_mw < LARGE_MW) break; // sorted by capacity desc
        v.set(g[i * 4]!, LAND_H, g[i * 4 + 1]!).project(this.camera);
        let x = v.x;
        let y = v.y;
        if (v.z > 1) {
          x = -x;
          y = -y;
        } else if (Math.abs(x) <= 1 - margin && Math.abs(y) <= 1 - margin) continue;
        const dir: OffscreenDir =
          Math.abs(x) * (w / h) > Math.abs(y) ? (x < 0 ? "left" : "right") : y < 0 ? "bottom" : "top";
        off[dir].count++;
        if (a.capacity_mw > bestCap[dir]) {
          bestCap[dir] = a.capacity_mw;
          off[dir].targetId = a.id;
        }
      }
    }
    return { scaleKm: nice, scalePx, azimuth: this.currentSpherical().theta, offscreen: off };
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.hatch.value = 5 * this.renderer.getPixelRatio();
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
    this.emitCamera(true);
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Mean frame time over `frames` forced renders (diagnostics). */
  measureFrameMs(frames = 30): number {
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    }
    this.renderer.getContext().finish();
    return (performance.now() - t0) / frames;
  }

  dispose() {
    this.disposed = true;
    if (this.frameId) cancelAnimationFrame(this.frameId);
    if (this.cameraEmitTimer) clearTimeout(this.cameraEmitTimer);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener("change", this.onControlsChange);
    this.controls.dispose();
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.scene.traverse((o) => {
      const any = o as THREE.Mesh;
      if (any.geometry) geos.add(any.geometry);
      const m = any.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(m)) m.forEach((x) => mats.add(x));
      else if (m) mats.add(m);
      if (o instanceof THREE.InstancedMesh) o.dispose();
    });
    for (const layer of Array.from(this.layers.values())) this.disposeLayer(layer);
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => {
      const mm = m as THREE.MeshBasicMaterial;
      mm.map?.dispose();
      m.dispose();
    });
    for (const m of [this.ghostMat, this.coreMat, this.coreEstMat, this.plateMat, this.markerMat]) m.dispose();
    this.unitBox.dispose();
    this.plateBox.dispose();
    this.pinTexture?.dispose();
    this.pinMaterial?.dispose();
    this.flowMat?.dispose();
    (this.scene.background as THREE.Texture | null)?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.layers.clear();
    this.byId.clear();
  }
}
