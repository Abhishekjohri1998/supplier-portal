import { CameraControls } from '@react-three/drei';
import { Canvas, type ThreeEvent, useFrame, useLoader, useThree } from '@react-three/fiber';
import { Component, memo, type ReactNode, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Box3, BufferGeometry, CanvasTexture, DoubleSide, Group, type Intersection, type Material, Matrix3, Mesh, Object3D, Plane, PMREMGenerator, type Side, Sphere, type Sprite, SRGBColorSpace, Vector3,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { type GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Anchor } from '../api';
import { type Pin, useReview } from './store';

/** Everything runs from our own server: the decoder is bundled and the light is computed, so no CDN is needed. */
const withMeshopt = (loader: GLTFLoader) => void loader.setMeshoptDecoder(MeshoptDecoder);

interface Props { url: string }

/** Loaded on demand and never re-rendered by the page. See store.ts for how the two talk to each other. */
const Viewer = memo(function Viewer({ url }: Props) {
  const [progress, setProgress] = useState(0);
  const load = useRef<Load>({ started: performance.now(), bytes: 0 }); // kept here because Part starts again each time it waits for the file
  const done = useReview((s) => s.info !== null);
  return (
    <div className="stage">
      <ViewerBoundary>
        {/* "demand" draws a frame only when something moves, so an open tab costs an office laptop nothing. */}
        <Canvas frameloop="demand" dpr={[1, 1.5]} camera={{ fov: 40, near: 0.05, far: 200, position: [4, 2.5, 5] }} onPointerMissed={() => useReview.getState().set({ draft: null })}>
          <Light />
          <Suspense fallback={null}><Part url={url} load={load.current} onProgress={setProgress} /></Suspense>
        </Canvas>
      </ViewerBoundary>
      {!done && <div className="loading" role="progressbar" aria-valuenow={progress} aria-label="Loading 3D model"><i style={{ width: `${progress}%` }} /><span>Loading 3D model… {progress}%</span></div>}
    </div>
  );
});
export default Viewer;

class ViewerBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render() {
    return this.state.failed ? <p className="problem">The 3D model could not be shown. You can still read and answer the comments. Reload the page to try again.</p> : this.props.children;
  }
}

function Light() {
  const { gl, scene, invalidate } = useThree();
  useEffect(() => {
    const generator = new PMREMGenerator(gl);
    const target = generator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = target.texture;
    scene.environmentIntensity = 0.8;
    invalidate();
    return () => {
      scene.environment = null;
      target.dispose();
      generator.dispose();
    };
  }, [gl, scene, invalidate]);
  return <directionalLight position={[4, 8, 5]} intensity={1.2} />;
}

/** Named parts of the CAD tree, by name. Compression may add unnamed nodes in between; pins ignore those. */
function namedParts(gltf: GLTF): Map<string, Object3D> {
  const names = (gltf.parser.json.nodes as { name?: string }[]).map((n) => n.name);
  const found = new Map<string, Object3D>();
  gltf.scene.traverse((object) => {
    const index = (gltf.parser.associations.get(object) as { nodes?: number } | undefined)?.nodes;
    const name = index === undefined ? undefined : names[index];
    if (name && !found.has(name)) found.set(name, object);
  });
  return found;
}

interface Load { started: number; bytes: number }

function Part({ url, load, onProgress }: { url: string; load: Load; onProgress: (percent: number) => void }) {
  const gltf = useLoader(GLTFLoader, url, withMeshopt, (event) => {
    load.bytes = event.loaded;
    if (event.total) onProgress(Math.round((event.loaded / event.total) * 100));
  });
  const { invalidate, gl } = useThree();
  const controls = useRef<CameraControls>(null);
  const parts = useMemo(() => namedParts(gltf), [gltf]);
  const nameOf = useMemo(() => new Map([...parts].map(([name, object]) => [object, name])), [parts]);
  const box = useMemo(() => {
    gltf.scene.updateMatrixWorld(true);
    return new Box3().setFromObject(gltf.scene);
  }, [gltf]);
  const plane = useMemo(() => new Plane(new Vector3(0, 0, -1), 0), []);

  useLayoutEffect(() => {
    let triangles = 0;
    gltf.scene.traverse((o) => {
      if (o instanceof Mesh) triangles += ((o.geometry as BufferGeometry).index?.count ?? o.geometry.attributes.position.count) / 3;
    });
    const set = useReview.getState().set;
    // Counted after the first frame has been drawn, so it is the time until the reviewer sees the part.
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => set({ info: { triangles, bytes: load.bytes, loadMs: Math.round(performance.now() - load.started), nodes: new Set(parts.keys()) } })));
    invalidate();
    return () => cancelAnimationFrame(frame);
  }, [gltf, parts, load, invalidate]);

  // Fit to view: once when the model arrives, then on request. It measures the parts where they are now, so it also fits an exploded view.
  const fitRequest = useReview((s) => s.fitRequest);
  useEffect(() => {
    const sphere = new Box3().setFromObject(gltf.scene).getBoundingSphere(new Sphere());
    const from = sphere.center.clone().add(new Vector3(1, 0.55, 1.15).normalize().multiplyScalar(sphere.radius * 2.15));
    void controls.current?.setLookAt(...from.toArray(), ...sphere.center.toArray(), fitRequest > 0);
    invalidate();
  }, [gltf, fitRequest, invalidate]);

  useExplode(gltf.scene, box);
  useSection(gltf.scene, box, plane);

  const placePin = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 5) return; // the end of a drag, not a click
    const cutting = useReview.getState().section !== null;
    const hit = event.intersections.find((i) => i.object instanceof Mesh && !(cutting && plane.distanceToPoint(i.point) < 0)); // skip what the section has cut away
    const anchor = hit && anchorAt(hit, nameOf);
    if (anchor) useReview.getState().set({ draft: anchor, selected: null });
  };

  return (
    <>
      <primitive object={gltf.scene} onClick={placePin} />
      <Pins parts={parts} cut={plane} />
      <FocusSelected parts={parts} controls={controls} radius={box.getSize(new Vector3()).length() / 2} />
      <Benchmark controls={controls} pixelRatio={gl.getPixelRatio()} />
      <CameraControls ref={controls} makeDefault minDistance={0.3} maxDistance={40} smoothTime={0.25} />
    </>
  );
}

/**
 * Turns a click into a point stored relative to a named part, in that part's own space.
 * So the pin moves with the part in the exploded view, and still fits after the model is compressed again.
 */
function anchorAt(hit: Intersection, nameOf: Map<Object3D, string>): Anchor | null {
  let part: Object3D | null = hit.object;
  while (part && !nameOf.has(part)) part = part.parent;
  if (!part || !hit.face) return null;
  const position = part.worldToLocal(hit.point.clone());
  const toWorld = new Matrix3().getNormalMatrix(hit.object.matrixWorld);
  const world = hit.face.normal.clone().applyMatrix3(toWorld).normalize();
  const normal = world.transformDirection(part.matrixWorld.clone().invert());
  return { node: nameOf.get(part)!, position: position.toArray(), normal: normal.toArray() };
}

/** Moves each main part away from the middle. The original places are kept, so zero is always exact. */
function useExplode(scene: Object3D, box: Box3) {
  const amount = useReview((s) => s.explode);
  const invalidate = useThree((s) => s.invalidate);
  const moves = useMemo(() => {
    let root: Object3D = scene;
    while (root.children.length === 1) root = root.children[0]!;
    const middle = box.getCenter(new Vector3());
    const length = box.getSize(new Vector3()).length();
    const toRoot = root.matrixWorld.clone().invert();
    return root.children.map((part) => {
      const away = new Box3().setFromObject(part).getCenter(new Vector3()).sub(middle);
      const distance = away.length();
      if (distance > 0) away.multiplyScalar((0.35 * length) / (distance + 0.35 * length) + 0.25); // outer parts travel further, inner ones still separate
      const origin = root.localToWorld(new Vector3());
      return { part, home: part.position.clone(), offset: away.add(origin).applyMatrix4(toRoot) };
    });
  }, [scene, box]);
  useLayoutEffect(() => {
    for (const { part, home, offset } of moves) part.position.copy(home).addScaledVector(offset, amount);
    scene.updateMatrixWorld(true);
    invalidate();
  }, [moves, amount, scene, invalidate]);
  useEffect(() => () => {
    for (const { part, home } of moves) part.position.copy(home); // the loader caches the scene, so hand it back as it was
  }, [moves]);
}

/** Cuts the model with a plane. Only while it is on are both sides drawn, so the inside of a shell is visible. */
function useSection(scene: Object3D, box: Box3, plane: Plane) {
  const at = useReview((s) => s.section);
  const on = at !== null;
  const { gl, invalidate } = useThree();
  useLayoutEffect(() => {
    if (!on) return;
    const before = new Map<Material, Side>();
    scene.traverse((o) => {
      if (o instanceof Mesh) for (const m of [o.material].flat() as Material[]) if (!before.has(m)) before.set(m, m.side);
    });
    gl.localClippingEnabled = true;
    for (const m of before.keys()) Object.assign(m, { clippingPlanes: [plane], side: DoubleSide, needsUpdate: true });
    invalidate();
    return () => {
      for (const [m, side] of before) Object.assign(m, { clippingPlanes: null, side, needsUpdate: true });
      invalidate();
    };
  }, [on, scene, plane, gl, invalidate]);
  useLayoutEffect(() => {
    if (at === null) return;
    plane.constant = box.min.z + (box.max.z - box.min.z) * at;
    invalidate();
  }, [at, box, plane, invalidate]);
}

function Pins({ parts, cut }: { parts: Map<string, Object3D>; cut: Plane }) {
  const { pins, draft, selected } = useReview();
  return (
    <>
      {pins.map((pin) => <PinMark key={pin.id} pin={pin} part={parts.get(pin.anchor.node)} cut={cut} selected={pin.id === selected} />)}
      {draft && <PinMark pin={{ id: 'draft', label: '+', anchor: draft }} part={parts.get(draft.node)} cut={cut} selected />}
    </>
  );
}

function PinMark({ pin, part, cut, selected }: { pin: Pin; part: Object3D | undefined; cut: Plane; selected: boolean }) {
  const group = useRef<Group>(null);
  const solid = useRef<Sprite>(null);
  const invalidate = useThree((s) => s.invalidate);
  const texture = useMemo(() => pinTexture(pin.label, selected), [pin.label, selected]);
  useEffect(() => {
    invalidate();
    return () => {
      texture.dispose();
      invalidate();
    };
  }, [texture, invalidate]);
  useFrame(() => {
    if (!group.current || !part) return;
    part.updateWorldMatrix(true, false);
    group.current.position.fromArray(pin.anchor.position).applyMatrix4(part.matrixWorld);
    const lift = new Vector3().fromArray(pin.anchor.normal).transformDirection(part.matrixWorld);
    group.current.position.addScaledVector(lift, 0.012); // just off the surface, so the mark does not flicker in it
    if (solid.current) solid.current.visible = useReview.getState().section === null || cut.distanceToPoint(group.current.position) >= 0;
  });
  if (!part) return null; // the part is not in this version of the model; the comment list says so
  const select = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta <= 5 && pin.id !== 'draft') useReview.getState().set({ selected: pin.id, draft: null });
  };
  const scale = selected ? 0.062 : 0.05;
  return (
    <group ref={group}>
      {/* Drawn twice: solid where it is in view, faint where the model hides it or the section has cut it away. */}
      <sprite scale={scale} renderOrder={10} raycast={() => null}><spriteMaterial map={texture} sizeAttenuation={false} depthTest={false} depthWrite={false} transparent opacity={0.28} /></sprite>
      <sprite ref={solid} scale={scale} renderOrder={11} onClick={select}><spriteMaterial map={texture} sizeAttenuation={false} depthWrite={false} transparent /></sprite>
    </group>
  );
}

function pinTexture(label: string, selected: boolean): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const draw = canvas.getContext('2d')!;
  draw.beginPath();
  draw.arc(48, 48, 40, 0, Math.PI * 2);
  draw.fillStyle = selected ? '#d9480f' : '#0b4f8a';
  draw.fill();
  draw.lineWidth = 7;
  draw.strokeStyle = '#fff';
  draw.stroke();
  draw.fillStyle = '#fff';
  draw.font = '600 44px system-ui, sans-serif';
  draw.textAlign = 'center';
  draw.textBaseline = 'middle';
  draw.fillText(label, 48, 51);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** Choosing a comment moves the camera in front of its pin, looking at the surface from outside. */
function FocusSelected({ parts, controls, radius }: { parts: Map<string, Object3D>; controls: React.RefObject<CameraControls | null>; radius: number }) {
  const selected = useReview((s) => s.selected);
  useEffect(() => {
    const pin = useReview.getState().pins.find((p) => p.id === selected);
    const part = pin && parts.get(pin.anchor.node);
    if (!pin || !part) return;
    part.updateWorldMatrix(true, false);
    const target = new Vector3().fromArray(pin.anchor.position).applyMatrix4(part.matrixWorld);
    const out = new Vector3().fromArray(pin.anchor.normal).transformDirection(part.matrixWorld);
    out.y = Math.max(out.y, 0.25); // a little from above, and never from under the floor
    const from = target.clone().addScaledVector(out.normalize(), radius * 0.75);
    void controls.current?.setLookAt(...from.toArray(), ...target.toArray(), true);
  }, [selected, parts, controls, radius]);
  return null;
}

/** Turns the model once in five seconds, drawing as fast as the screen allows, and reports what was reached. */
function Benchmark({ controls, pixelRatio }: { controls: React.RefObject<CameraControls | null>; pixelRatio: number }) {
  const running = useReview((s) => s.benchmark === 'running');
  const invalidate = useThree((s) => s.invalidate);
  const run = useRef<{ start: number; last: number; frames: number[] } | null>(null);
  useEffect(() => {
    run.current = null;
    if (running) invalidate();
  }, [running, invalidate, pixelRatio]);
  useFrame(() => {
    if (!running) return;
    const now = performance.now();
    if (!run.current) run.current = { start: now, last: now, frames: [] };
    else {
      const step = now - run.current.last;
      run.current.frames.push(step);
      run.current.last = now;
      void controls.current?.rotate((step / 5000) * Math.PI * 2, 0, false);
    }
    const { start, frames } = run.current;
    if (now - start < 5000) return invalidate();
    const sorted = [...frames].sort((a, b) => a - b);
    useReview.getState().set({ benchmark: { fps: Math.round((frames.length * 1000) / (now - start)), slowest: Math.round(sorted[Math.floor(sorted.length * 0.95)]!) } });
  });
  return null;
}
