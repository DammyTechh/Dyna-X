'use client';

import {
  useImperativeHandle, useRef, useEffect, useState, useCallback,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';

export interface ViewerParams {
  wireframe: boolean;
  modelColor: string;     // hex e.g. #64748b
  opacity: number;        // 0..1
  scale: number;          // multiplier
  rotationY: number;      // radians (manual turntable)
  autoRotate: boolean;
  background: string;     // hex
  showGrid: boolean;
  lightIntensity: number; // 0..2
}

export interface ViewerHandle {
  resetView: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  exportGLB: (filename?: string) => void;
  snapshot: (filename?: string) => void;
  getSnapshotDataUrl: () => string | null;
  startDistanceMeasurement: () => void;
  startCircumferenceMeasurement: () => void;
  stopMeasurementMode: () => void;
  clearMeasurements: () => void;
  removeMeasurement: (id: string) => void;
  getMeasurements: () => Measurement[];
  startAnnotationMode: () => void;
  cancelPendingAnnotation: () => void;
  confirmPendingAnnotation: (id: string) => void;
  removeAnnotationPin: (id: string) => void;
  flyToAnnotation: (id: string) => void;
}

export type MeasureMode = 'none' | 'distance' | 'circumference' | 'annotate';

export interface Measurement {
  id: string;
  type: 'distance' | 'circumference';
  color: string;
  valueMm: number;
}

export interface Vec3Like { x: number; y: number; z: number }

// A comment/annotation record with enough spatial data to render as a pin —
// matches the position_x/y/z + normal_x/y/z fields the backend now stores.
export interface AnnotationPinSource {
  id: string;
  position_x?: number | null;
  position_y?: number | null;
  position_z?: number | null;
  normal_x?: number | null;
  normal_y?: number | null;
  normal_z?: number | null;
}

const MEASUREMENT_COLORS = ['#f97316', '#3b82f6', '#22c55e', '#eab308', '#ec4899', '#06b6d4', '#a855f7', '#f43f5e'];
const PENDING_POINT_COLOR = '#f97316';
const CIRCUMFERENCE_COLOR = '#3b82f6';
const ANNOTATION_COLOR = '#eab308';
const MARKER_PIXEL_RADIUS = 3;
const PIN_HEIGHT = 6;

interface Props {
  uploadedFile?: File | null;
  modelUrl?: string;
  readOnly?: boolean;
  params?: Partial<ViewerParams>;
  onLoaded?: (info: { vertices: number; triangles: number }) => void;
  onMeasurementsChange?: (measurements: Measurement[]) => void;
  onMeasureModeChange?: (mode: MeasureMode) => void;
  onAnnotationPlaced?: (position: Vec3Like, normal: Vec3Like) => void;
  // Existing comments with spatial data to render as pins (e.g. loaded from
  // the server). Re-synced whenever the array identity or the model changes.
  annotations?: AnnotationPinSource[];
  // Imperative handle passed as a normal prop (not React `ref`) so the
  // component can be loaded with next/dynamic({ ssr: false }).
  apiRef?: React.MutableRefObject<ViewerHandle | null>;
}

const DEFAULTS: ViewerParams = {
  wireframe: false,
  modelColor: '#94a3b8',
  opacity: 1,
  scale: 1,
  rotationY: 0,
  autoRotate: false,
  background: '#0f172a',
  showGrid: false,
  lightIntensity: 1,
};

export default function ModelViewer({
  uploadedFile, modelUrl, readOnly = false, params, onLoaded,
  onMeasurementsChange, onMeasureModeChange, onAnnotationPlaced, annotations, apiRef,
}: Props) {
  const p: ViewerParams = { ...DEFAULTS, ...params };

  const mountRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const lightsRef = useRef<THREE.Light[]>([]);
  const modelRef = useRef<THREE.Object3D | null>(null);
  const materialsRef = useRef<THREE.MeshStandardMaterial[]>([]);
  const baseScaleRef = useRef<number>(1);
  const frameRef = useRef<number>(0);

  // ── Raycasting foundation (measurement/annotation tooling) ──────────────────
  const raycasterRef = useRef<THREE.Raycaster>(new THREE.Raycaster());
  const measureModeRef = useRef<MeasureMode>('none');
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const CLICK_MOVE_THRESHOLD_PX = 5;

  // Latest params/callbacks, readable from stable (mount-once) closures — the
  // init effect's listeners are created once, so anything from props must be
  // read through a ref kept fresh every render, not captured directly.
  const paramsRef = useRef<ViewerParams>(p);
  const onMeasurementsChangeRef = useRef(onMeasurementsChange);
  const onMeasureModeChangeRef = useRef(onMeasureModeChange);
  const onAnnotationPlacedRef = useRef(onAnnotationPlaced);
  const annotationsRef = useRef(annotations);
  useEffect(() => {
    paramsRef.current = p;
    onMeasurementsChangeRef.current = onMeasurementsChange;
    onMeasureModeChangeRef.current = onMeasureModeChange;
    onAnnotationPlacedRef.current = onAnnotationPlaced;
    annotationsRef.current = annotations;
  });

  // ── Measurement tooling state ────────────────────────────────────────────────
  const css2dRendererRef = useRef<CSS2DRenderer | null>(null);
  const viewportSizeRef = useRef<{ w: number; h: number }>({ w: 800, h: 600 });
  const markerObjectsRef = useRef<THREE.Object3D[]>([]);
  const measurementsRef = useRef<{ id: string; type: 'distance' | 'circumference'; color: string; valueMm: number; objects: THREE.Object3D[] }[]>([]);
  const measurementColorIndexRef = useRef(0);
  const pendingDistancePointRef = useRef<{ point: THREE.Vector3; marker: THREE.Mesh } | null>(null);

  // ── Annotation tooling state ─────────────────────────────────────────────────
  interface AnnotationPin {
    marker: THREE.Mesh;
    line: THREE.Line;
    label: CSS2DObject | null;
    localPosition: THREE.Vector3;
    localNormal: THREE.Vector3;
  }
  const pinsRef = useRef<Map<string, AnnotationPin>>(new Map());
  const pendingAnnotationRef = useRef<AnnotationPin | null>(null);

  const [loadError, setLoadError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadProgress, setLoadProgress] = useState<{ pct: number | null; sizeWarning: boolean }>({
    pct: null, sizeWarning: false,
  });

  // Above this, an ASCII/text format (OBJ, non-binary glTF) is heavy enough
  // on mobile that it's worth telling people it may take a while, rather
  // than letting a stalled parse look identical to "nothing is happening".
  const LARGE_TEXT_MODEL_BYTES = 25 * 1024 * 1024;

  // ── Imperative API ─────────────────────────────────────────────────────────
  const resetView = useCallback(() => {
    const model = modelRef.current;
    const cam = cameraRef.current;
    const ctr = controlsRef.current;
    if (!cam || !ctr) return;
    if (model) {
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z) || 60;
      cam.position.set(0, maxDim * 0.7, maxDim * 1.6);
    } else {
      cam.position.set(0, 50, 100);
    }
    cam.lookAt(0, 0, 0);
    ctr.target.set(0, 0, 0);
    ctr.update();
  }, []);

  const dolly = useCallback((factor: number) => {
    const cam = cameraRef.current;
    const ctr = controlsRef.current;
    if (!cam || !ctr) return;
    const dir = new THREE.Vector3().subVectors(cam.position, ctr.target);
    dir.multiplyScalar(factor);
    const next = new THREE.Vector3().addVectors(ctr.target, dir);
    const dist = next.distanceTo(ctr.target);
    if (dist > ctr.minDistance && dist < ctr.maxDistance) {
      cam.position.copy(next);
      ctr.update();
    }
  }, []);

  const exportGLB = useCallback((filename = 'dynax-model.glb') => {
    const model = modelRef.current;
    if (!model) return;
    const exporter = new GLTFExporter();
    exporter.parse(
      model,
      (result) => {
        const blob = new Blob([result as ArrayBuffer], { type: 'model/gltf-binary' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename; a.click();
        URL.revokeObjectURL(url);
      },
      () => setLoadError('Export failed'),
      { binary: true },
    );
  }, []);

  const getSnapshotDataUrl = useCallback((): string | null => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const cam = cameraRef.current;
    if (!renderer || !scene || !cam) return null;
    renderer.render(scene, cam);

    // CSS2DRenderer content lives in a separate HTML overlay, not the WebGL
    // canvas, so measurement labels have to be redrawn onto the snapshot
    // manually — project each label's world position to screen space and
    // paint a matching pill + text.
    const canvas = renderer.domElement;
    const width = canvas.width;
    const height = canvas.height;
    const composite = document.createElement('canvas');
    composite.width = width;
    composite.height = height;
    const ctx = composite.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(canvas, 0, 0, width, height);

    const pixelRatio = renderer.getPixelRatio();
    measurementsRef.current.forEach((m) => {
      const label = m.objects.find((o) => o instanceof CSS2DObject) as CSS2DObject | undefined;
      if (!label) return;
      const ndc = label.position.clone().project(cam);
      if (ndc.z > 1) return; // behind camera
      const x = (ndc.x * 0.5 + 0.5) * width;
      const y = (-ndc.y * 0.5 + 0.5) * height;

      const text = `${m.valueMm.toFixed(1)} mm`;
      const fontSize = 11 * pixelRatio;
      ctx.font = `600 ${fontSize}px ui-sans-serif, system-ui, sans-serif`;
      const padX = 6 * pixelRatio;
      const padY = 3 * pixelRatio;
      const boxW = ctx.measureText(text).width + padX * 2;
      const boxH = fontSize + padY * 2;
      const boxX = x - boxW / 2;
      const boxY = y - boxH * 1.4;

      ctx.fillStyle = m.color;
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 6 * pixelRatio);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, boxX + padX, boxY + boxH / 2);
    });

    return composite.toDataURL('image/png');
  }, []);

  const snapshot = useCallback((filename = 'dynax-snapshot.png') => {
    const url = getSnapshotDataUrl();
    if (!url) return;
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
  }, [getSnapshotDataUrl]);

  useImperativeHandle(apiRef, () => ({
    resetView,
    zoomIn: () => dolly(0.82),
    zoomOut: () => dolly(1.22),
    exportGLB,
    snapshot,
    getSnapshotDataUrl,
    startDistanceMeasurement,
    startCircumferenceMeasurement,
    stopMeasurementMode,
    clearMeasurements,
    removeMeasurement,
    getMeasurements,
    startAnnotationMode,
    cancelPendingAnnotation,
    confirmPendingAnnotation,
    removeAnnotationPin,
    flyToAnnotation,
  }), [resetView, dolly, exportGLB, snapshot, getSnapshotDataUrl]);

  // Raycasts against the loaded model only (not the grid, not future markers)
  // and returns the world-space hit point + face normal.
  function raycastModel(clientX: number, clientY: number): { point: THREE.Vector3; normal: THREE.Vector3 } | null {
    const camera = cameraRef.current;
    const model = modelRef.current;
    const renderer = rendererRef.current;
    if (!camera || !model || !renderer) return null;

    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );

    const raycaster = raycasterRef.current;
    raycaster.setFromCamera(ndc, camera);
    const intersects = raycaster.intersectObject(model, true);
    if (intersects.length === 0) return null;

    const hit = intersects[0];
    const point = hit.point.clone();
    const normal = hit.face
      ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
      : new THREE.Vector3(0, 1, 0);

    return { point, normal };
  }

  // ── Measurement helpers ──────────────────────────────────────────────────────
  function createMarkerMesh(color: string): THREE.Mesh {
    const geo = new THREE.SphereGeometry(1, 16, 16);
    const mat = new THREE.MeshBasicMaterial({ color, depthTest: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 999;
    return mesh;
  }

  // Keeps marker spheres a constant on-screen pixel size regardless of camera
  // distance/zoom, since their world scale would otherwise shrink/grow.
  function updateMarkerScreenScale(marker: THREE.Object3D, camera: THREE.PerspectiveCamera, viewportHeight: number) {
    const dist = camera.position.distanceTo(marker.position);
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const worldPerPixel = (2 * Math.tan(vFov / 2) * dist) / (viewportHeight || 1);
    marker.scale.setScalar(worldPerPixel * MARKER_PIXEL_RADIUS);
  }

  function nextMeasurementColor(): string {
    const color = MEASUREMENT_COLORS[measurementColorIndexRef.current % MEASUREMENT_COLORS.length];
    measurementColorIndexRef.current += 1;
    return color;
  }

  function disposeObject(o: THREE.Object3D) {
    sceneRef.current?.remove(o);
    if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }

  function clearPendingPoint() {
    const pending = pendingDistancePointRef.current;
    if (pending) {
      disposeObject(pending.marker);
      markerObjectsRef.current = markerObjectsRef.current.filter((m) => m !== pending.marker);
    }
    pendingDistancePointRef.current = null;
  }

  // World-space distance is measured in the scene's normalised display
  // units (see fitAndScale) — divide out that normalisation + the live
  // scale slider to recover the original file units, which the STL/OBJ
  // pipeline already produces in millimetres.
  function worldDistanceToMm(worldDistance: number): number {
    const factor = baseScaleRef.current * paramsRef.current.scale;
    return factor > 0 ? worldDistance / factor : worldDistance;
  }

  function getMeasurements(): Measurement[] {
    return measurementsRef.current.map(({ id, type, color, valueMm }) => ({ id, type, color, valueMm }));
  }

  function emitMeasurementsChange() {
    onMeasurementsChangeRef.current?.(getMeasurements());
  }

  function createLabel(text: string, color: string, position: THREE.Vector3): CSS2DObject {
    const div = document.createElement('div');
    div.textContent = text;
    div.style.cssText = `background:${color};color:#0f172a;font:600 11px/1.4 ui-sans-serif,system-ui,sans-serif;`
      + 'padding:2px 6px;border-radius:6px;white-space:nowrap;transform:translate(-50%,-140%);pointer-events:none;';
    const label = new CSS2DObject(div);
    label.position.copy(position);
    return label;
  }

  function placeDistancePoint(hit: { point: THREE.Vector3; normal: THREE.Vector3 }) {
    const scene = sceneRef.current;
    if (!scene) return;

    if (!pendingDistancePointRef.current) {
      // Point A — orange marker, wait for Point B.
      const marker = createMarkerMesh(PENDING_POINT_COLOR);
      marker.position.copy(hit.point);
      scene.add(marker);
      markerObjectsRef.current.push(marker);
      pendingDistancePointRef.current = { point: hit.point.clone(), marker };
      return;
    }

    // Point B — complete the measurement.
    const a = pendingDistancePointRef.current;
    const color = nextMeasurementColor();

    const markerB = createMarkerMesh(color);
    markerB.position.copy(hit.point);
    scene.add(markerB);
    markerObjectsRef.current.push(markerB);
    (a.marker.material as THREE.MeshBasicMaterial).color.set(color);

    const lineGeo = new THREE.BufferGeometry().setFromPoints([a.point, hit.point.clone()]);
    const lineMat = new THREE.LineBasicMaterial({ color, depthTest: false });
    const line = new THREE.Line(lineGeo, lineMat);
    line.renderOrder = 998;
    scene.add(line);

    const valueMm = worldDistanceToMm(a.point.distanceTo(hit.point));
    const midpoint = new THREE.Vector3().addVectors(a.point, hit.point).multiplyScalar(0.5);
    const label = createLabel(`${valueMm.toFixed(1)} mm`, color, midpoint);
    scene.add(label);

    measurementsRef.current.push({
      id: `dist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type: 'distance',
      color,
      valueMm,
      objects: [a.marker, markerB, line, label],
    });

    pendingDistancePointRef.current = null;
    emitMeasurementsChange();
  }

  function startDistanceMeasurement() {
    resetActiveTool();
    measureModeRef.current = 'distance';
    onMeasureModeChangeRef.current?.('distance');
  }

  // Walks every mesh under `root` and finds where its triangle edges cross the
  // horizontal (world-Y) plane at `worldY`, returning the crossing points in
  // world space. The app only ever rotates the model about Y and otherwise
  // translates/uniformly-scales it, so a world-Y-constant plane always maps
  // back to a local-Y-constant plane — no need for a general plane transform.
  function collectCrossSectionPoints(root: THREE.Object3D, worldY: number): THREE.Vector3[] {
    const points: THREE.Vector3[] = [];
    const invMatrix = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();

    root.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      const posAttr = mesh.geometry.getAttribute('position');
      if (!posAttr) return;
      const index = mesh.geometry.getIndex();

      invMatrix.copy(mesh.matrixWorld).invert();
      const localY = new THREE.Vector3(0, worldY, 0).applyMatrix4(invMatrix).y;

      const triCount = index ? index.count / 3 : posAttr.count / 3;
      for (let i = 0; i < triCount; i++) {
        const ia = index ? index.getX(i * 3) : i * 3;
        const ib = index ? index.getX(i * 3 + 1) : i * 3 + 1;
        const ic = index ? index.getX(i * 3 + 2) : i * 3 + 2;
        a.fromBufferAttribute(posAttr, ia);
        b.fromBufferAttribute(posAttr, ib);
        c.fromBufferAttribute(posAttr, ic);

        ([[a, b], [b, c], [c, a]] as [THREE.Vector3, THREE.Vector3][]).forEach(([p1, p2]) => {
          if ((p1.y - localY) * (p2.y - localY) < 0) {
            const t = (localY - p1.y) / (p2.y - p1.y);
            const localPoint = new THREE.Vector3().lerpVectors(p1, p2, t);
            points.push(localPoint.applyMatrix4(mesh.matrixWorld));
          }
        });
      }
    });
    return points;
  }

  function sortRingPointsByAngle(points: THREE.Vector3[]): THREE.Vector3[] {
    if (points.length < 3) return points;
    const centroid = points
      .reduce((acc, pt) => acc.add(pt), new THREE.Vector3())
      .multiplyScalar(1 / points.length);
    return [...points].sort((p1, p2) => {
      const a1 = Math.atan2(p1.z - centroid.z, p1.x - centroid.x);
      const a2 = Math.atan2(p2.z - centroid.z, p2.x - centroid.x);
      return a1 - a2;
    });
  }

  function ringPerimeterWorld(points: THREE.Vector3[]): number {
    let total = 0;
    for (let i = 0; i < points.length; i++) {
      total += points[i].distanceTo(points[(i + 1) % points.length]);
    }
    return total;
  }

  function measureCircumference(root: THREE.Object3D, worldY: number): { points: THREE.Vector3[]; circumferenceMm: number } {
    const sorted = sortRingPointsByAngle(collectCrossSectionPoints(root, worldY));
    return { points: sorted, circumferenceMm: worldDistanceToMm(ringPerimeterWorld(sorted)) };
  }

  function placeCircumferenceMeasurement(hit: { point: THREE.Vector3; normal: THREE.Vector3 }) {
    const scene = sceneRef.current;
    const model = modelRef.current;
    if (!scene || !model) return;

    const { points, circumferenceMm } = measureCircumference(model, hit.point.y);
    if (points.length < 3) return; // no closed ring at this height

    const ringGeo = new THREE.BufferGeometry().setFromPoints(points);
    const ringMat = new THREE.LineBasicMaterial({ color: CIRCUMFERENCE_COLOR, depthTest: false });
    const ring = new THREE.LineLoop(ringGeo, ringMat);
    ring.renderOrder = 998;
    scene.add(ring);

    const label = createLabel(`${circumferenceMm.toFixed(1)} mm`, CIRCUMFERENCE_COLOR, hit.point.clone());
    scene.add(label);

    measurementsRef.current.push({
      id: `circ_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type: 'circumference',
      color: CIRCUMFERENCE_COLOR,
      valueMm: circumferenceMm,
      objects: [ring, label],
    });
    emitMeasurementsChange();
  }

  function startCircumferenceMeasurement() {
    resetActiveTool();
    measureModeRef.current = 'circumference';
    onMeasureModeChangeRef.current?.('circumference');
  }

  function stopMeasurementMode() {
    resetActiveTool();
    measureModeRef.current = 'none';
    onMeasureModeChangeRef.current?.('none');
  }

  function clearMeasurements() {
    measurementsRef.current.forEach((m) => m.objects.forEach(disposeObject));
    measurementsRef.current = [];
    clearPendingPoint();
    markerObjectsRef.current = [];
    emitMeasurementsChange();
  }

  function removeMeasurement(id: string) {
    const idx = measurementsRef.current.findIndex((m) => m.id === id);
    if (idx === -1) return;
    const [removed] = measurementsRef.current.splice(idx, 1);
    removed.objects.forEach(disposeObject);
    markerObjectsRef.current = markerObjectsRef.current.filter((o) => !removed.objects.includes(o));
    emitMeasurementsChange();
  }

  // ── Annotation helpers ───────────────────────────────────────────────────────
  // Positions/normals are stored relative to the model root (in its original
  // file units — mm) rather than world space, so a pin stays correctly placed
  // on the mesh regardless of the live scale slider or camera movement.
  function worldToLocalPoint(v: THREE.Vector3): THREE.Vector3 {
    const model = modelRef.current;
    return model ? model.worldToLocal(v.clone()) : v.clone();
  }

  function worldToLocalDirection(v: THREE.Vector3): THREE.Vector3 {
    const model = modelRef.current;
    if (!model) return v.clone().normalize();
    const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
    return v.clone().transformDirection(inv).normalize();
  }

  function localToWorldPoint(v: THREE.Vector3): THREE.Vector3 {
    const model = modelRef.current;
    return model ? model.localToWorld(v.clone()) : v.clone();
  }

  function disposePin(pin: AnnotationPin) {
    disposeObject(pin.marker);
    disposeObject(pin.line);
    if (pin.label) disposeObject(pin.label);
    markerObjectsRef.current = markerObjectsRef.current.filter((o) => o !== pin.marker);
  }

  function cancelPendingAnnotation() {
    if (pendingAnnotationRef.current) {
      disposePin(pendingAnnotationRef.current);
      pendingAnnotationRef.current = null;
    }
  }

  // Distance/circumference and annotation placement are mutually exclusive —
  // switching tools discards any not-yet-confirmed state from the others.
  function resetActiveTool() {
    clearPendingPoint();
    cancelPendingAnnotation();
  }

  function buildPinVisual(worldPoint: THREE.Vector3, color: string): { marker: THREE.Mesh; line: THREE.Line } {
    const marker = createMarkerMesh(color);
    marker.position.copy(worldPoint);

    const top = worldPoint.clone().add(new THREE.Vector3(0, PIN_HEIGHT, 0));
    const lineGeo = new THREE.BufferGeometry().setFromPoints([worldPoint, top]);
    const lineMat = new THREE.LineBasicMaterial({ color, depthTest: false });
    const line = new THREE.Line(lineGeo, lineMat);
    line.renderOrder = 998;

    return { marker, line };
  }

  function placeAnnotation(hit: { point: THREE.Vector3; normal: THREE.Vector3 }) {
    const scene = sceneRef.current;
    if (!scene || pendingAnnotationRef.current) return; // one pending pin at a time

    const { marker, line } = buildPinVisual(hit.point, ANNOTATION_COLOR);
    scene.add(marker, line);
    markerObjectsRef.current.push(marker);

    const localPosition = worldToLocalPoint(hit.point);
    const localNormal = worldToLocalDirection(hit.normal);
    pendingAnnotationRef.current = { marker, line, label: null, localPosition, localNormal };

    onAnnotationPlacedRef.current?.(
      { x: localPosition.x, y: localPosition.y, z: localPosition.z },
      { x: localNormal.x, y: localNormal.y, z: localNormal.z },
    );
  }

  function startAnnotationMode() {
    resetActiveTool();
    measureModeRef.current = 'annotate';
    onMeasureModeChangeRef.current?.('annotate');
  }

  // Called once the parent has successfully saved the pending pin as a
  // server-side comment — turns it into a permanent, numbered pin.
  function confirmPendingAnnotation(id: string) {
    const pending = pendingAnnotationRef.current;
    if (!pending) return;
    const worldPoint = localToWorldPoint(pending.localPosition);
    const label = createLabel(String(pinsRef.current.size + 1), ANNOTATION_COLOR, worldPoint);
    sceneRef.current?.add(label);
    pending.label = label;
    pinsRef.current.set(id, pending);
    pendingAnnotationRef.current = null;
  }

  function removeAnnotationPin(id: string) {
    const pin = pinsRef.current.get(id);
    if (!pin) return;
    disposePin(pin);
    pinsRef.current.delete(id);
  }

  function clearAnnotationPins() {
    pinsRef.current.forEach(disposePin);
    pinsRef.current.clear();
    cancelPendingAnnotation();
  }

  // Renders pins for any server-loaded comments that carry position data and
  // aren't already shown; existing pins are left untouched (stable numbering).
  function syncAnnotationPins(sources: AnnotationPinSource[]) {
    const model = modelRef.current;
    const scene = sceneRef.current;
    if (!model || !scene) return;
    sources.forEach((s) => {
      if (pinsRef.current.has(s.id)) return;
      if (s.position_x == null || s.position_y == null || s.position_z == null) return;
      const localPosition = new THREE.Vector3(s.position_x, s.position_y, s.position_z);
      const worldPoint = localToWorldPoint(localPosition);
      const { marker, line } = buildPinVisual(worldPoint, ANNOTATION_COLOR);
      scene.add(marker, line);
      markerObjectsRef.current.push(marker);
      const label = createLabel(String(pinsRef.current.size + 1), ANNOTATION_COLOR, worldPoint);
      scene.add(label);
      const localNormal = new THREE.Vector3(s.normal_x ?? 0, s.normal_y ?? 1, s.normal_z ?? 0);
      pinsRef.current.set(s.id, { marker, line, label, localPosition, localNormal });
    });
  }

  // Animates the camera toward a pin, preserving the current viewing
  // angle/distance (offset from target), rather than snapping instantly.
  function flyToAnnotation(id: string) {
    const pin = pinsRef.current.get(id);
    const cam = cameraRef.current;
    const ctr = controlsRef.current;
    if (!pin || !cam || !ctr) return;

    const targetWorld = localToWorldPoint(pin.localPosition);
    const offset = new THREE.Vector3().subVectors(cam.position, ctr.target);
    const endCamPos = new THREE.Vector3().addVectors(targetWorld, offset);
    const startTarget = ctr.target.clone();
    const startCamPos = cam.position.clone();
    const duration = 500;
    const t0 = performance.now();

    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / duration);
      const ease = 1 - (1 - t) * (1 - t);
      ctr.target.lerpVectors(startTarget, targetWorld, ease);
      cam.position.lerpVectors(startCamPos, endCamPos, ease);
      ctr.update();
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ── Init scene (once) ────────────────────────────────────────────────────────
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const w = mount.clientWidth || 800;
    const h = mount.clientHeight || 600;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(p.background);
    sceneRef.current = scene;

    const grid = new THREE.GridHelper(200, 40, 0x334155, 0x1e293b);
    grid.visible = p.showGrid;
    scene.add(grid);
    gridRef.current = grid;

    const ambient = new THREE.AmbientLight(0xffffff, 0.6 * p.lightIntensity);
    const dir1 = new THREE.DirectionalLight(0xffffff, 1.2 * p.lightIntensity);
    dir1.position.set(5, 10, 5);
    const dir2 = new THREE.DirectionalLight(0x3b82f6, 0.4 * p.lightIntensity);
    dir2.position.set(-5, -5, -5);
    scene.add(ambient, dir1, dir2);
    lightsRef.current = [ambient, dir1, dir2];

    const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 2000);
    camera.position.set(0, 50, 100);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    mount.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Renders HTML measurement labels on top of the WebGL canvas — crisp text
    // that doesn't scale/blur with camera zoom, and doesn't interfere with
    // Three.js rendering. pointer-events: none so clicks pass through to the
    // canvas beneath for raycasting.
    const labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(w, h);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0';
    labelRenderer.domElement.style.left = '0';
    labelRenderer.domElement.style.pointerEvents = 'none';
    mount.appendChild(labelRenderer.domElement);
    css2dRendererRef.current = labelRenderer;
    viewportSizeRef.current = { w, h };

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 5;
    controls.maxDistance = 1000;
    controls.enabled = !readOnly ? true : true; // pan/zoom allowed even in read-only
    controlsRef.current = controls;

    // Demo capsule until a model is loaded.
    const geo = new THREE.CylinderGeometry(8, 8, 40, 32);
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(p.modelColor), roughness: 0.3, metalness: 0.15 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'demo_mesh';
    mesh.castShadow = true;
    scene.add(mesh);
    modelRef.current = mesh;
    materialsRef.current = [mat];
    baseScaleRef.current = 1;

    const animate = () => {
      frameRef.current = requestAnimationFrame(animate);
      controls.update();
      markerObjectsRef.current.forEach((m) => updateMarkerScreenScale(m, camera, viewportSizeRef.current.h));
      renderer.render(scene, camera);
      labelRenderer.render(scene, camera);
    };
    animate();

    const applySize = () => {
      const nw = mount.clientWidth;
      const nh = mount.clientHeight;
      if (nw === 0 || nh === 0) return; // container not laid out yet
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh, false);
      labelRenderer.setSize(nw, nh);
      viewportSizeRef.current = { w: nw, h: nh };
    };
    // Run once after layout, and whenever the container resizes (flex, sidebars,
    // mobile rotation, panel open/close). This fixes a blank canvas when the
    // container has 0 height at mount.
    applySize();
    const ro = new ResizeObserver(() => applySize());
    ro.observe(mount);
    window.addEventListener('resize', applySize);

    // ── Click-to-point-on-mesh (measurement/annotation foundation) ────────────
    // A plain click can't be distinguished from the start of an orbit drag by
    // event type alone, so we track pointer movement between down/up: under
    // the threshold is a click, at/over it is a drag and gets ignored.
    const onPointerDown = (e: PointerEvent) => {
      pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    };
    const onPointerUp = (e: PointerEvent) => {
      const down = pointerDownPosRef.current;
      pointerDownPosRef.current = null;
      if (!down) return;
      const dx = e.clientX - down.x;
      const dy = e.clientY - down.y;
      if (Math.sqrt(dx * dx + dy * dy) >= CLICK_MOVE_THRESHOLD_PX) return; // was a drag/orbit

      if (measureModeRef.current === 'none') {
        // No tool active — clicking an existing annotation pin flies the
        // camera to it instead of doing nothing.
        const cam = cameraRef.current;
        const activeRenderer = rendererRef.current;
        if (!cam || !activeRenderer || pinsRef.current.size === 0) return;
        const rect = activeRenderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(
          ((e.clientX - rect.left) / rect.width) * 2 - 1,
          -((e.clientY - rect.top) / rect.height) * 2 + 1,
        );
        raycasterRef.current.setFromCamera(ndc, cam);
        const pins = Array.from(pinsRef.current.entries());
        const pinHit = raycasterRef.current.intersectObjects(pins.map(([, pin]) => pin.marker), false)[0];
        if (!pinHit) return;
        const match = pins.find(([, pin]) => pin.marker === pinHit.object);
        if (match) flyToAnnotation(match[0]);
        return;
      }

      // Orbit controls are only suspended for the synchronous placement step
      // below, then immediately restored — normal orbit/pan/zoom is otherwise
      // untouched, including while a measurement mode is active.
      const ctr = controlsRef.current;
      if (ctr) ctr.enabled = false;
      const hit = raycastModel(e.clientX, e.clientY);
      if (ctr) ctr.enabled = true;
      if (!hit) return;

      if (measureModeRef.current === 'distance') {
        placeDistancePoint(hit);
      } else if (measureModeRef.current === 'circumference') {
        placeCircumferenceMeasurement(hit);
      } else if (measureModeRef.current === 'annotate') {
        placeAnnotation(hit);
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    return () => {
      window.removeEventListener('resize', applySize);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      cancelAnimationFrame(frameRef.current);
      controls.dispose();
      renderer.dispose();
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement);
      if (mount.contains(labelRenderer.domElement)) mount.removeChild(labelRenderer.domElement);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Apply visual params reactively ───────────────────────────────────────────
  useEffect(() => {
    if (sceneRef.current) sceneRef.current.background = new THREE.Color(p.background);
  }, [p.background]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = p.showGrid;
  }, [p.showGrid]);

  useEffect(() => {
    const [ambient, dir1, dir2] = lightsRef.current;
    if (ambient) ambient.intensity = 0.6 * p.lightIntensity;
    if (dir1) dir1.intensity = 1.2 * p.lightIntensity;
    if (dir2) dir2.intensity = 0.4 * p.lightIntensity;
  }, [p.lightIntensity]);

  useEffect(() => {
    materialsRef.current.forEach((m) => {
      m.wireframe = p.wireframe;
      m.color.set(p.modelColor);
      m.opacity = p.opacity;
      m.transparent = p.opacity < 1;
      m.needsUpdate = true;
    });
  }, [p.wireframe, p.modelColor, p.opacity]);

  useEffect(() => {
    const model = modelRef.current;
    if (model) {
      const s = baseScaleRef.current * p.scale;
      model.scale.setScalar(s);
    }
  }, [p.scale]);

  useEffect(() => {
    const model = modelRef.current;
    if (model) model.rotation.y = p.rotationY;
  }, [p.rotationY]);

  useEffect(() => {
    if (controlsRef.current) {
      controlsRef.current.autoRotate = p.autoRotate;
      controlsRef.current.autoRotateSpeed = 2.0;
    }
  }, [p.autoRotate]);

  // ── Loading ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!uploadedFile || !sceneRef.current) return;
    loadFile(uploadedFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadedFile]);

  useEffect(() => {
    if (!modelUrl || !sceneRef.current) return;
    loadRemote(modelUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelUrl]);

  useEffect(() => {
    if (!annotations || !modelRef.current) return;
    syncAnnotationPins(annotations);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotations]);

  function clearScene() {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.children
      .filter((c) => c.name === 'loaded_model' || c.name === 'demo_mesh')
      .forEach((c) => scene.remove(c));
    materialsRef.current = [];
    clearMeasurements();
    clearAnnotationPins();
  }

  function fitAndScale(object: THREE.Object3D) {
    const box = new THREE.Box3().setFromObject(object);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    // Normalise large/small scans into a comfortable ~60-unit view.
    const norm = 60 / maxDim;
    baseScaleRef.current = norm;
    object.position.sub(center.multiplyScalar(norm));
    object.scale.setScalar(norm * p.scale);
    object.rotation.y = p.rotationY;
  }

  function reportStats(object: THREE.Object3D) {
    let verts = 0; let tris = 0;
    object.traverse((c) => {
      const m = c as THREE.Mesh;
      if (m.isMesh && m.geometry) {
        const pos = m.geometry.getAttribute('position');
        if (pos) verts += pos.count;
        const idx = m.geometry.getIndex();
        tris += idx ? idx.count / 3 : (pos ? pos.count / 3 : 0);
      }
    });
    onLoaded?.({ vertices: Math.round(verts), triangles: Math.round(tris) });
  }

  function addToScene(object: THREE.Object3D) {
    clearScene();
    object.name = 'loaded_model';
    const mats: THREE.MeshStandardMaterial[] = [];
    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh) {
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(p.modelColor),
          roughness: 0.45,
          metalness: 0.18,
          wireframe: p.wireframe,
          opacity: p.opacity,
          transparent: p.opacity < 1,
        });
        mesh.material = mat;
        mesh.castShadow = true;
        mats.push(mat);
      }
    });
    materialsRef.current = mats;
    fitAndScale(object);
    sceneRef.current!.add(object);
    modelRef.current = object;
    reportStats(object);
    setIsLoading(false);
    setLoadFailed(false);
    setLoadProgress({ pct: null, sizeWarning: false });
    resetView();
    if (annotationsRef.current) syncAnnotationPins(annotationsRef.current);
  }

  // A failed load must not leave the previous mesh (or the initial demo
  // capsule) sitting on screen looking like "the model" — that's what made
  // a broken OBJ load indistinguishable from "wrong mesh loaded" in the
  // field. Clearing the scene and flipping loadFailed makes the failure an
  // unmissable dedicated state instead of a small toast over a stale mesh.
  function failLoad(msg: string) {
    setLoadError(msg);
    setIsLoading(false);
    setLoadFailed(true);
    setLoadProgress({ pct: null, sizeWarning: false });
    clearScene();
    modelRef.current = null;
  }

  function loadFile(file: File) {
    setIsLoading(true);
    setLoadError('');
    setLoadFailed(false);
    const url = URL.createObjectURL(file);
    const ext = file.name.split('.').pop()?.toLowerCase();
    const fail = (msg: string) => { failLoad(msg); URL.revokeObjectURL(url); };

    if (ext === 'stl') {
      new STLLoader().load(url, (geo) => {
        addToScene(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()));
        URL.revokeObjectURL(url);
      }, undefined, () => fail('STL load failed'));
    } else if (ext === 'obj') {
      new OBJLoader().load(url, (obj) => { addToScene(obj); URL.revokeObjectURL(url); }, undefined, () => fail('OBJ load failed'));
    } else if (ext === 'glb' || ext === 'gltf') {
      new GLTFLoader().load(url, (gltf) => { addToScene(gltf.scene); URL.revokeObjectURL(url); }, undefined, () => fail('GLTF load failed'));
    } else {
      fail('Unsupported format');
    }
  }

  async function loadRemote(url: string) {
    setIsLoading(true);
    setLoadError('');
    setLoadFailed(false);
    setLoadProgress({ pct: null, sizeWarning: false });

    // Parse the extension from the URL's *path*, not the raw string — a
    // signed URL's query string (e.g. a Supabase/JWT token) can itself
    // contain dots, which previously got picked up by a naive
    // `url.split('.').pop()` and misidentified the format entirely.
    let ext: string | undefined;
    try {
      ext = new URL(url).pathname.split('.').pop()?.toLowerCase();
    } catch {
      ext = url.split('?')[0].split('.').pop()?.toLowerCase();
    }

    const isTextFormat = ext === 'obj' || ext === 'gltf';
    if (isTextFormat) {
      // Best-effort: a HEAD request tells us how big the file is before we
      // commit to parsing it. Some storage hosts don't expose Content-Length
      // on HEAD (or block HEAD via CORS) — if so, this just silently no-ops
      // and we fall back to progress-based feedback during the GET.
      try {
        const head = await fetch(url, { method: 'HEAD' });
        const len = Number(head.headers.get('content-length'));
        if (len && len > LARGE_TEXT_MODEL_BYTES) {
          setLoadProgress({ pct: 0, sizeWarning: true });
        }
      } catch {
        /* HEAD unsupported/blocked — no size warning, not fatal */
      }
    }

    const onProgress = (evt: ProgressEvent) => {
      if (!evt.lengthComputable || evt.total === 0) return;
      setLoadProgress((prev) => ({ pct: Math.round((evt.loaded / evt.total) * 100), sizeWarning: prev.sizeWarning }));
    };
    const fail = () => failLoad('Failed to load model');

    if (ext === 'stl') {
      new STLLoader().load(url, (geo) => addToScene(new THREE.Mesh(geo, new THREE.MeshStandardMaterial())), onProgress, fail);
    } else if (ext === 'obj') {
      new OBJLoader().load(url, (obj) => addToScene(obj), onProgress, fail);
    } else if (ext === 'glb' || ext === 'gltf') {
      new GLTFLoader().load(url, (gltf) => addToScene(gltf.scene), onProgress, fail);
    } else {
      failLoad('Unsupported remote format');
    }
  }

  return (
    <div className="relative w-full h-full">
      <div ref={mountRef} className="relative w-full h-full" />
      {isLoading && !loadFailed && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm">
          <div className="text-center max-w-xs px-4">
            <div className="w-12 h-12 rounded-full border-4 border-blue-500 border-t-transparent animate-spin mx-auto mb-3" />
            <p className="text-white text-sm font-medium">
              {loadProgress.pct !== null ? `Loading model… ${loadProgress.pct}%` : 'Loading model…'}
            </p>
            {loadProgress.sizeWarning && (
              <p className="text-slate-400 text-xs mt-1.5">
                This is a large scan — it may take a while on a slow connection.
              </p>
            )}
          </div>
        </div>
      )}
      {loadFailed && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-900/80 backdrop-blur-sm">
          <div className="text-center max-w-xs px-4">
            <div className="w-12 h-12 rounded-full bg-red-900/60 border border-red-700 flex items-center justify-center mx-auto mb-3">
              <span className="text-red-300 text-xl">!</span>
            </div>
            <p className="text-white text-sm font-medium mb-1">Couldn&apos;t load this model</p>
            <p className="text-slate-400 text-xs">{loadError || 'The file may be too large or in an unsupported format.'}</p>
          </div>
        </div>
      )}
      {!uploadedFile && !modelUrl && (
        <div className="absolute bottom-4 right-4 bg-slate-800/90 text-slate-300 text-xs px-3 py-2 rounded-xl border border-slate-700 pointer-events-none">
          🖱 Drag to rotate · Scroll to zoom · Right-click to pan
        </div>
      )}
    </div>
  );
}
