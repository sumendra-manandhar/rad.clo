"use client";

import React, { useRef, Suspense, useEffect, useMemo, useState, useCallback } from "react";
import { Canvas, useFrame, useThree, createPortal } from "@react-three/fiber";
import {
  useGLTF,
  Decal,
  OrbitControls,
  Environment,
  Lightformer,
  ContactShadows,
} from "@react-three/drei";
import * as THREE from "three";
import { getLocation, placementOverflows } from "@/lib/print-locations";

// Small safety net: if projecting a decal onto a particular shirt panel
// fails for any reason, swallow it and just skip that panel instead of
// breaking the rest of the viewer.
class DecalBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(err) {
    console.warn("[TShirtViewer] skipped a decal panel:", err);
  }
  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

// Artwork with a solid white background (e.g. the gallery JPGs) would show as
// a white square on coloured shirts. For images with no transparency, make
// the white that touches the image border transparent with a flood fill —
// white *inside* the artwork (eyes, letter holes) is left alone.
function knockOutBackground(img) {
  const max = 1024;
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * s));
  const h = Math.max(1, Math.round(img.height * s));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;

  for (let i = 3; i < px.length; i += 4) if (px[i] < 250) return canvas; // already has transparency

  const isBg = (i) => px[i] > 235 && px[i + 1] > 235 && px[i + 2] > 235;
  const seen = new Uint8Array(w * h);
  const stack = [];
  for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
  while (stack.length) {
    const p = stack.pop();
    if (seen[p]) continue;
    seen[p] = 1;
    if (!isBg(p * 4)) continue;
    px[p * 4 + 3] = 0;
    const x = p % w;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (p >= w) stack.push(p - w);
    if (p < w * (h - 1)) stack.push(p + w);
  }
  ctx.putImageData(data, 0, 0);
  return canvas;
}

// Loads a texture manually (instead of drei's Suspense-coupled useTexture)
// so a failed load is logged clearly instead of the design just silently
// never appearing. Returns null until the texture is ready.
function useDecalTexture(src, knockout = true) {
  const [texture, setTexture] = useState(null);

  useEffect(() => {
    if (!src) {
      setTexture(null);
      return;
    }
    let cancelled = false;
    setTexture(null);

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      let source = img;
      try {
        if (knockout) source = knockOutBackground(img);
      } catch (err) {
        // Cross-origin image without CORS headers: use it as-is.
        console.warn("[TShirtViewer] couldn't process design background:", err);
      }
      const tex = new THREE.CanvasTexture(source);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      setTexture(tex);
    };
    img.onerror = (err) => console.error("[TShirtViewer] failed to load design image:", src, err);
    img.src = src;

    return () => {
      cancelled = true;
    };
  }, [src, knockout]);

  return texture;
}

// A design scaled past its print area is printed cropped to the area. Draw
// the visible part onto an area-sized canvas (after the background
// knock-out, so white JPG backgrounds still disappear) and project that.
function useCroppedTexture(texture, crop) {
  const cropped = useMemo(() => {
    const img = texture?.image;
    if (!img?.width || !img?.height || !crop) return null;
    const { pl, inches } = crop;
    const w = pl.w * inches.w; // design width in inches
    const h = w / (img.width / img.height);
    // Keep about the source resolution, within a sensible canvas size.
    const k = Math.min(Math.max(img.width / w, 40), 1024 / Math.max(inches.w, inches.h)); // px per inch
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(inches.w * k));
    canvas.height = Math.max(1, Math.round(inches.h * k));
    const ctx = canvas.getContext("2d");
    ctx.translate(pl.x * inches.w * k, pl.y * inches.h * k);
    ctx.rotate(pl.rotation || 0);
    ctx.drawImage(img, (-w * k) / 2, (-h * k) / 2, w * k, h * k);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }, [texture, crop]);
  useEffect(() => () => cropped?.dispose(), [cropped]);
  return crop ? cropped : texture;
}

// ── One print, projected onto every shirt panel it overlaps ───────────────────
// Each Decal is rendered *inside* its panel mesh (via createPortal) because
// drei's Decal builds geometry in the mesh's own local space. This model's
// panels are stored Z-up and stood upright by a -90° parent rotation, so a
// decal attached anywhere else misses that rotation and lies flat under the
// shirt.
function PrintDecal({ id, src, knockout = true, placement, crop, hidden = false, onLoaded, onSelect, order = 0 }) {
  const loaded = useDecalTexture(src, knockout);
  // Runs after the decals below have been built onto the fabric
  useEffect(() => {
    if (loaded) onLoaded(src, id);
  }, [loaded, src, id, onLoaded]);
  const texture = useCroppedTexture(loaded, crop);

  // Artwork width comes from the placement; height follows its aspect ratio.
  const fit = useMemo(() => {
    const img = texture?.image;
    const aspect = img?.width && img?.height ? img.width / img.height : 1;
    return [placement.width, placement.width / aspect];
  }, [texture, placement]);

  if (!texture) return null;

  return placement.panels.map(({ mesh, position, rotation, unit }) => (
    <React.Fragment key={mesh.uuid}>
      {createPortal(
        <DecalBoundary>
          <PanelDecal
            mesh={mesh}
            position={position}
            rotation={rotation}
            scale={[fit[0] * unit, fit[1] * unit, placement.depth * unit]}
            texture={texture}
            order={order}
            visible={!hidden}
            onSelect={onSelect}
          />
        </DecalBoundary>,
        mesh
      )}
    </React.Fragment>
  ));
}

function PanelDecal({ mesh, position, rotation, scale, texture, order, visible = true, onSelect }) {
  const meshRef = useMemo(() => ({ current: mesh }), [mesh]);
  // Later prints draw on top of earlier ones; tapping a print selects it.
  const events = onSelect
    ? {
        onClick: (e) => {
          e.stopPropagation();
          onSelect();
        },
        onPointerOver: () => (document.body.style.cursor = "pointer"),
        onPointerOut: () => (document.body.style.cursor = ""),
      }
    : {};
  return (
    <Decal mesh={meshRef} position={position} rotation={rotation} scale={scale} renderOrder={1 + order} visible={visible} {...events}>
      <meshStandardMaterial
        map={texture}
        transparent
        // drei defaults depthTest to false, which draws the print through the
        // fabric from every angle. Keep it on so the shirt hides it correctly.
        depthTest
        polygonOffset
        polygonOffsetFactor={-4}
        roughness={0.85}
        toneMapped={false}
      />
    </Decal>
  );
}

// Dyed cotton never looks pitch black: the fibres scatter light, so folds
// and knit stay visible. Lift very dark colours slightly (in linear space,
// darkest colours the most) and add a soft fabric sheen. Only the 3D preview
// changes; orders keep the exact colour picked.
const WHITE = new THREE.Color(1, 1, 1);
function fabricColor(hex) {
  const c = new THREE.Color(hex);
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const lift = 0.035 * (1 - Math.min(1, lum / 0.2));
  c.r = lift + c.r * (1 - lift);
  c.g = lift + c.g * (1 - lift);
  c.b = lift + c.b * (1 - lift);
  return c;
}
function sheenFor(hex) {
  return new THREE.Color(hex).lerp(WHITE, 0.55).multiplyScalar(0.3);
}

const UP = new THREE.Vector3(0, 1, 0);
const OUTWARD = {
  front: new THREE.Vector3(0, 0, 1),
  back: new THREE.Vector3(0, 0, -1),
  left: new THREE.Vector3(1, 0, 0), // wearer's left = +X when the front faces +Z
  right: new THREE.Vector3(-1, 0, 0),
};

// ── Garment models ───────────────────────────────────────────────────────────
// lengthIn:  shoulder-to-hem length the model represents, in inches
// shoulderY: height of the shoulder line in model units (default: the top of
//            the model — the hoodie's hood rises above its shoulders)
// depth:     how deep a front/back print projects, as a share of the model's
//            front-to-back thickness
// frontLiftIn: inches to raise front prints by on this model (the hoodie's
//            chest sits higher relative to its shoulder line than the tee's)
// maxExtent: largest width/height on screen (default MAX_EXTENT); higher lets
//            a wide model (the hoodie's outstretched sleeves) show closer to
//            the tee's size, cuffs nearer the frame edge
// dyeable:   the model's colour map is near-black, so drop it (keeping its
//            normal/roughness detail) and colour the fabric directly
export const MODELS = {
  tee: { url: "/tshirt.glb", lengthIn: 31, depth: 0.35 },
  hoodie: { url: "/hoodie.glb", lengthIn: 27, shoulderY: 1.64, depth: 0.5, frontLiftIn: 2, dyeable: true, maxExtent: 3.5 },
};

// ── The actual GLB model ──────────────────────────────────────────────────────
const SPIN_SECONDS = 1.1;
const TURN = Math.PI * 2;
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

function TShirtModel({ model = "tee", studio = false, showcase = 0, onShowcaseEnd, onPrintLoaded, view = null, aimIn = null, slant = 0, restDistance = null, spinDistance = null, color, prints, autoRotate = true, onReady, spin = 0, onSpinHalfway, onSelectPrint }) {
  const cfg = MODELS[model] ?? MODELS.tee;
  const group = useRef();
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls);
  // Resting angle: the garment faces the viewer turned by `slant` degrees
  const rest = THREE.MathUtils.degToRad(slant);

  // One full turn each time `spin` changes, ending at the resting angle.
  // onSpinHalfway fires when the back faces the camera, so the caller can
  // swap the print out of sight. If the visitor had dragged the view round,
  // the camera glides back to the front during the turn.
  const spinAnim = useRef(null);
  useEffect(() => {
    if (group.current && !spinAnim.current) group.current.rotation.y = rest;
  }, [rest]);
  // Resting camera distance (closer than the default view when set)
  const restR = restDistance ?? HOME_DISTANCE;
  // Distance the camera passes through mid-spin (closer = zooms in during the turn)
  const midR = spinDistance ?? HOME_DISTANCE;
  useEffect(() => {
    if (!controls || restDistance == null) return;
    const offset = camera.position.clone().sub(controls.target).setLength(restDistance);
    camera.position.copy(controls.target).add(offset);
  }, [controls, camera, restDistance]);
  const lastSpin = useRef(spin);
  const halfway = useRef(onSpinHalfway);
  useEffect(() => {
    halfway.current = onSpinHalfway;
  });
  useEffect(() => {
    if (spin === lastSpin.current) return;
    lastSpin.current = spin;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      halfway.current?.();
      return;
    }
    const from = group.current?.rotation.y ?? rest;
    // Always finish at the resting angle, even if a new spin starts mid-turn.
    const to = Math.ceil((from - rest + Math.PI) / TURN) * TURN + rest;
    let cam = null;
    if (controls) {
      const start = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
      const theta = VIEW_ANGLE[view] ?? 0;
      cam = { start, turn: Math.atan2(Math.sin(theta - start.theta), Math.cos(theta - start.theta)) };
    }
    spinAnim.current = { t: 0, from, to, swapped: false, cam };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spin]);
  // Artwork images that have finished loading (see the ready check below)
  const [loadedSrcs, setLoadedSrcs] = useState(() => new Set());
  const printLoaded = useRef(onPrintLoaded);
  useEffect(() => {
    printLoaded.current = onPrintLoaded;
  });
  const markLoaded = useCallback((src, id) => {
    setLoadedSrcs((prev) => (prev.has(src) ? prev : new Set(prev).add(src)));
    if (id) printLoaded.current?.(id);
  }, []);
  const { scene } = useGLTF(cfg.url);

  // Clone so color changes don't mutate the cached asset
  const cloned = useMemo(() => scene.clone(true), [scene]);

  // Collect the shirt panels once, before any decal meshes are attached to
  // them, with each panel's transform and bounds relative to the model root.
  const { panels, rootBox } = useMemo(() => {
    cloned.updateWorldMatrix(true, true);
    const rootInv = cloned.matrixWorld.clone().invert();
    const panels = [];
    const rootBox = new THREE.Box3();
    cloned.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      obj.material = obj.material.clone();
      if (cfg.dyeable) obj.material.map = null;
      // Soft cotton sheen (the model's material is MeshPhysicalMaterial)
      if ("sheen" in obj.material) {
        obj.material.sheen = 1;
        obj.material.sheenRoughness = 0.85;
      }
      obj.castShadow = true;
      obj.receiveShadow = true;
      if (!obj.geometry.attributes.normal) obj.geometry.computeVertexNormals();
      if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
      const toRoot = rootInv.clone().multiply(obj.matrixWorld);
      const box = obj.geometry.boundingBox.clone().applyMatrix4(toRoot);
      rootBox.union(box);
      panels.push({ mesh: obj, box, fromRoot: toRoot.clone().invert() });
    });
    return { panels, rootBox };
  }, [cloned, cfg]);

  useEffect(() => {
    const base = fabricColor(color);
    const sheen = sheenFor(color);
    panels.forEach(({ mesh }) => {
      mesh.material.color.copy(base);
      if (mesh.material.sheenColor) mesh.material.sheenColor.copy(sheen);
      mesh.material.needsUpdate = true;
    });
  }, [color, panels]);

  // Gentle auto-rotation (paused when user is dragging via OrbitControls)
  useFrame((_, delta) => {
    if (!group.current) return;
    const a = spinAnim.current;
    if (a) {
      // A slow frame slows the turn a touch instead of making it jump
      a.t = Math.min(1, a.t + Math.min(delta, 1 / 30) / SPIN_SECONDS);
      const e = easeInOutCubic(a.t);
      const angle = a.from + (a.to - a.from) * e;
      group.current.rotation.y = angle;
      if (a.cam && controls) {
        const { start, turn } = a.cam;
        // One continuous move: from where the camera was to the resting
        // distance, bowing towards the mid-spin distance on the way.
        const base = start.radius + (restR - start.radius) * e;
        const radius = base + (midR - base) * Math.sin(Math.PI * e);
        const sph = new THREE.Spherical(
          radius,
          start.phi + (HOME_PHI - start.phi) * e,
          start.theta + turn * e
        );
        camera.position.setFromSpherical(sph).add(controls.target);
        camera.lookAt(controls.target);
      }
      if (!a.swapped && angle >= a.to - Math.PI) {
        a.swapped = true;
        halfway.current?.();
      }
      if (a.t >= 1) {
        group.current.rotation.y = a.to % TURN;
        spinAnim.current = null;
      }
      return;
    }
    if (autoRotate) group.current.rotation.y += delta * 0.2; // Adjust rotation speed here
  });

  // Scale every garment by its body (shoulder to hem), not its overall size,
  // so print areas show at the same size on every garment — unless that
  // would push a hood or outstretched sleeves out of frame.
  const { scale, center, chestY, yAt } = useMemo(() => {
    const box = new THREE.Box3().setFromObject(cloned);
    const size = box.getSize(new THREE.Vector3());
    const top = cfg.shoulderY ?? box.max.y;
    const body = top - box.min.y || 1;
    const s = Math.min(BODY_LENGTH / body, (cfg.maxExtent ?? MAX_EXTENT) / Math.max(size.x, size.y));
    const c = box.getCenter(new THREE.Vector3());
    // Where close zoom aims: the upper part of the full front/back print
    const chestY = (top - CHEST_IN * (body / cfg.lengthIn) - c.y) * s;
    // Height for `inches` below the shoulder line (front prints sit `frontLiftIn` higher)
    const yAt = (inches, front) => (top - (inches - (front ? cfg.frontLiftIn ?? 0 : 0)) * (body / cfg.lengthIn) - c.y) * s;
    return { scale: s, center: c, chestY, yAt };
  }, [cloned, cfg]);
  // Close zoom aims at the picked print area (e.g. the upper back), or the chest
  const aimY = aimIn == null ? chestY : yAt(aimIn, view === "front");

  // Front-to-back extent of the fabric in 1-inch cells across the garment
  // (root space, x/y), built once per model from its vertices. Front and back
  // prints use it to fit their projection to the fabric's curve: far cheaper
  // than raycasting the (up to ~400k triangle) model while a design is dragged.
  const surface = useMemo(() => {
    if (rootBox.isEmpty()) return null;
    const top = cfg.shoulderY ?? rootBox.max.y;
    const cell = (top - rootBox.min.y) / cfg.lengthIn;
    const cols = Math.ceil((rootBox.max.x - rootBox.min.x) / cell) + 1;
    const rows = Math.ceil((rootBox.max.y - rootBox.min.y) / cell) + 1;
    const minZ = new Float32Array(cols * rows).fill(Infinity);
    const maxZ = new Float32Array(cols * rows).fill(-Infinity);
    const v = new THREE.Vector3();
    for (const { mesh, fromRoot } of panels) {
      const toRoot = fromRoot.clone().invert();
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(toRoot);
        const c = Math.floor((v.x - rootBox.min.x) / cell);
        const r = Math.floor((v.y - rootBox.min.y) / cell);
        if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
        const k = r * cols + c;
        if (v.z < minZ[k]) minZ[k] = v.z;
        if (v.z > maxZ[k]) maxZ[k] = v.z;
      }
    }
    // Fabric facing `side` (+1 front, -1 back) at root (x, y), and the
    // opposite panel's fabric there (depths along that side's outward normal)
    return (x, y, side) => {
      const c = Math.floor((x - rootBox.min.x) / cell);
      const r = Math.floor((y - rootBox.min.y) / cell);
      if (c < 0 || r < 0 || c >= cols || r >= rows) return null;
      const k = r * cols + c;
      if (minZ[k] === Infinity) return null;
      return side > 0 ? { near: maxZ[k], far: minZ[k] } : { near: -minZ[k], far: -maxZ[k] };
    };
  }, [panels, rootBox, cfg]);

  // Resolve each print (area in inches from lib/print-locations + the
  // customer's placement inside it) to a point on the fabric, then into
  // every overlapping panel's local space.
  const placements = useMemo(() => {
    if (!prints?.length || rootBox.isEmpty()) return [];
    const size = rootBox.getSize(new THREE.Vector3());
    const mid = rootBox.getCenter(new THREE.Vector3());
    // Shoulder line, and model units per inch of the shoulder-to-hem length
    const top = cfg.shoulderY ?? rootBox.max.y;
    const inch = (top - rootBox.min.y) / cfg.lengthIn;

    cloned.updateWorldMatrix(true, true);
    const rootToWorld = cloned.matrixWorld.clone();
    const worldToRoot = rootToWorld.clone().invert();
    const raycaster = new THREE.Raycaster();
    const meshes = panels.map((p) => p.mesh);

    return prints
      .map((print) => {
        // The hoodie has its own full front (above the pocket); placements are relative to it
        const loc = getLocation(print.location, model === "hoodie" ? "hoodie" : "tee");
        if (!loc || !print.src) return null;
        const given = print.placement ?? { x: 0.5, y: 0.3, w: 0.5, rotation: 0 };
        // Cropped designs are drawn onto the whole area, which is projected as one.
        const crop = print.aspect && placementOverflows(loc, given, print.aspect) ? { pl: given, inches: loc.inches } : null;
        const pl = crop ? { x: 0.5, y: 0.5, w: 1, rotation: 0 } : given;
        const normal = OUTWARD[loc.view];
        const sleeve = loc.view === "left" || loc.view === "right";
        // Viewer's right when looking at this side of the shirt.
        const right = UP.clone().cross(normal).normalize();

        // Artwork centre, in inches from the centre line (the area's own
        // offset, e.g. left chest, plus its spot inside the area) and from the
        // top of the shoulders.
        const dx = ((loc.cx ?? 0) + (pl.x - 0.5) * loc.inches.w) * inch;
        const lift = loc.view === "front" ? cfg.frontLiftIn ?? 0 : 0;
        const down = (loc.top + pl.y * loc.inches.h - lift) * inch;
        const aim = new THREE.Vector3(mid.x, top - down, mid.z).addScaledVector(right, dx);

        // Fire a ray at the shirt from outside to find the fabric surface.
        const far = Math.max(size.x, size.z) * 4;
        raycaster.set(
          aim.clone().addScaledVector(normal, far).applyMatrix4(rootToWorld),
          normal.clone().negate().transformDirection(rootToWorld)
        );
        const hit = raycaster.intersectObjects(meshes, false)[0];
        const point = hit
          ? hit.point.clone().applyMatrix4(worldToRoot)
          : aim.clone().addScaledVector(normal, (sleeve ? size.x : size.z) / 2);

        const width = pl.w * loc.inches.w * inch;
        const aspect = crop ? loc.inches.w / loc.inches.h : print.aspect || 0.5;
        // Shallow projection: deep enough to wrap the curve of the fabric,
        // too shallow to reach the opposite side of the shirt.
        let depth = sleeve ? size.x * 0.12 : size.z * cfg.depth;
        let centre = point;

        // Front/back prints: the chest curves back towards the collar and
        // sides, so a fixed depth can leave the top corners of a big print
        // behind the projection and cut them off. Sample the fabric across
        // the artwork and stretch the projection to cover all of it, while
        // stopping short of the opposite panel.
        if (!sleeve && hit && surface) {
          const atPoint = point.dot(normal);
          const side = normal.z > 0 ? 1 : -1;
          const h = width / aspect;
          const cos = Math.cos(pl.rotation || 0);
          const sin = Math.sin(pl.rotation || 0);
          const pad = size.z * 0.04;
          let near = atPoint + depth / 2;
          let back = atPoint - depth / 2;
          let fabricMin = Infinity;
          let behind = -Infinity; // nearest fabric of the opposite panel
          const N = 8;
          for (let i = 0; i <= N; i++) {
            for (let k = 0; k <= N; k++) {
              const u = (i / N - 0.5) * width;
              const v = (k / N - 0.5) * h;
              // Clockwise rotation as seen from this side
              const sx = u * cos + v * sin;
              const sy = -u * sin + v * cos;
              const at = surface(point.x + right.x * sx, point.y + sy, side);
              if (!at) continue;
              fabricMin = Math.min(fabricMin, at.near);
              near = Math.max(near, at.near + pad);
              if (at.far < at.near - pad) behind = Math.max(behind, at.far);
            }
          }
          if (fabricMin < Infinity) {
            back = Math.min(back, fabricMin - pad);
            // Grow by at most 30% of the usual depth each way, so things
            // standing off the fabric (drawstrings, a pocket's edge) can't
            // stretch the projection across the garment
            const grow = depth * 0.3;
            near = Math.min(near, atPoint + depth / 2 + grow);
            back = Math.max(back, atPoint - depth / 2 - grow);
            // Keep clear of the opposite panel so the print doesn't show through
            if (behind > -Infinity) back = Math.max(back, Math.min(behind + pad, fabricMin - pad / 2));
            depth = near - back;
            centre = point.clone().addScaledVector(normal, (near + back) / 2 - atPoint);
          }
        }

        // Bounds of the projection: the rotated artwork across the fabric
        // (tall artwork assumed when its shape isn't known), `depth` through it.
        const reach = Math.hypot(width, width / aspect);
        const extent = new THREE.Vector3(reach, reach, reach);
        if (normal.x) extent.x = depth;
        else extent.z = depth;
        const decalBox = new THREE.Box3().setFromCenterAndSize(centre, extent);

        const panelPlacements = panels
          .filter((p) => p.box.intersectsBox(decalBox))
          .map(({ mesh, fromRoot }) => {
            const rot = new THREE.Matrix4().extractRotation(fromRoot);
            const z = normal.clone().applyMatrix4(rot).normalize();
            const yAxis = UP.clone().applyMatrix4(rot).normalize();
            const xAxis = yAxis.clone().cross(z).normalize();
            yAxis.copy(z).cross(xAxis);
            // The studio's rotation is clockwise as seen by the customer.
            const basis = new THREE.Matrix4()
              .makeBasis(xAxis, yAxis, z)
              .multiply(new THREE.Matrix4().makeRotationZ(-(pl.rotation || 0)));
            const e = new THREE.Euler().setFromRotationMatrix(basis);
            const s = new THREE.Vector3();
            fromRoot.decompose(new THREE.Vector3(), new THREE.Quaternion(), s);
            return {
              mesh,
              position: centre.clone().applyMatrix4(fromRoot).toArray(),
              rotation: [e.x, e.y, e.z],
              unit: s.x,
            };
          });

        return {
          key: print.id ?? print.location,
          id: print.id,
          src: print.src,
          knockout: print.knockout !== false,
          hidden: !!print.hidden,
          crop,
          placement: { width, depth, panels: panelPlacements },
        };
      })
      .filter(Boolean);
  }, [prints, panels, rootBox, cloned, cfg, surface, model]);

  // Ready once the shirt and every print's artwork are loaded.
  const allLoaded = placements.every((p) => loadedSrcs.has(p.src));

  return (
    <group ref={group}>
      {allLoaded && <ReadySignal onReady={onReady} />}
      {studio && showcase === 0 && <ChestZoom chestY={aimY} />}
      {showcase > 0 && <ShowcaseCamera key={showcase} chestY={chestY} onEnd={onShowcaseEnd} />}
      <primitive
        object={cloned}
        scale={scale}
        // position computed from the model center so the model stays fixed
        position={[-center.x * scale, -center.y * scale, -center.z * scale]}
      />
      {placements.map((p, i) => (
        <PrintDecal
          key={`${p.key}:${p.src.slice(-40)}`}
          id={p.id}
          src={p.src}
          knockout={p.knockout}
          hidden={p.hidden}
          placement={p.placement}
          crop={p.crop}
          onLoaded={markLoaded}
          order={i}
          onSelect={onSelectPrint && p.id ? () => onSelectPrint(p.id) : undefined}
        />
      ))}
    </group>
  );
}

// ── Camera framing ──────────────────────────────────────────────────────────
// The view aims at the middle of the garment's body, so it sits centred.
const TARGET_Y = 0;
const CAMERA_POSITION = [0, TARGET_Y + 0.8, 3.2];
const HOME_DISTANCE = Math.hypot(CAMERA_POSITION[1] - TARGET_Y, CAMERA_POSITION[2]);
/** Home camera angle down from overhead */
const HOME_PHI = Math.acos((CAMERA_POSITION[1] - TARGET_Y) / HOME_DISTANCE);
/** Closest zoom (camera distance) with close zoom on, and without */
const NEAR_CLOSE = 1.1;
const NEAR_DEFAULT = 2.2;
/** Every garment's shoulder-to-hem length on screen, in scene units */
const BODY_LENGTH = 2.6;
/** Largest width or height (hood, sleeves included) that fits the frame */
const MAX_EXTENT = 2.9;
/** Inches below the shoulder line that close zoom aims at */
const CHEST_IN = 11;

// ── Showcase: a 10-second cinematic camera move ─────────────────────────────
// Keyframes: [seconds, angle round the garment (° — 0 = front, 90 = its left
// side), angle down from overhead (°), distance, aim height (0 = body
// centre, 1 = chest)]. It pushes in on the front print, sweeps round a side,
// the back and the other side at changing heights, and ends where it began.
export const SHOWCASE_SECONDS = 10;
const SHOT = [
  [0, 0, 74, 3.3, 0],
  [1.8, 22, 68, 2.0, 1],
  [3.4, 95, 80, 2.7, 0.3],
  [5.2, 180, 66, 2.2, 0.8],
  [6.8, 262, 82, 2.8, 0.2],
  [8.6, 338, 64, 2.1, 1],
];

/** Catmull-Rom between b and c (a, d are the neighbours) — smooth through every keyframe. */
const spline = (a, b, c, d, t) =>
  0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);

/** Camera at `time` seconds into the loop: { azimuth, polar } (radians), distance, aim height. */
function showcaseAt(time) {
  const n = SHOT.length;
  // The end of the loop is its start, one turn later
  if (time >= SHOWCASE_SECONDS) time = 0;
  const t = Math.max(0, time);
  let i = n - 1;
  while (SHOT[i][0] > t) i--;
  // Keyframe k, wrapping round the loop (angles keep turning, times keep going)
  const key = (k) => {
    const lap = Math.floor(k / n);
    const [at, az, ...rest] = SHOT[((k % n) + n) % n];
    return [at + lap * SHOWCASE_SECONDS, az + lap * 360, ...rest];
  };
  const [a, b, c, d] = [key(i - 1), key(i), key(i + 1), key(i + 2)];
  const u = (t - b[0]) / (c[0] - b[0]);
  const v = (j) => spline(a[j], b[j], c[j], d[j], u);
  return { azimuth: THREE.MathUtils.degToRad(v(1)), polar: THREE.MathUtils.degToRad(v(2)), distance: v(3), aim: v(4) };
}

// Drives the camera through the showcase once (the customer's orbit controls
// are paused), then calls onEnd; it finishes on the front view it began with.
function ShowcaseCamera({ chestY, onEnd }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls);
  const time = useRef(0);
  const sph = useMemo(() => new THREE.Spherical(), []);
  const ended = useRef(false);
  useFrame((_, dt) => {
    if (ended.current) return;
    time.current = Math.min(SHOWCASE_SECONDS, time.current + Math.min(dt, 0.1));
    if (time.current >= SHOWCASE_SECONDS) {
      ended.current = true;
      onEnd?.();
    }
    const { azimuth, polar, distance, aim } = showcaseAt(time.current);
    const target = new THREE.Vector3(0, TARGET_Y + (chestY - TARGET_Y) * aim, 0);
    sph.set(distance, polar, azimuth);
    camera.position.setFromSpherical(sph).add(target);
    camera.lookAt(target);
    controls?.target.copy(target);
  });
  return null;
}

// As the customer zooms in, glide the view up to the chest so the print
// stays in frame; zooming back out returns to the full-garment view. Target
// and camera move together, so the angle and distance don't change.
function ChestZoom({ chestY }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls);
  useFrame(() => {
    if (!controls) return;
    const d = camera.position.distanceTo(controls.target);
    const t = THREE.MathUtils.smoothstep(d, NEAR_CLOSE, HOME_DISTANCE);
    const y = chestY + (TARGET_Y - chestY) * t;
    const dy = y - controls.target.y;
    if (Math.abs(dy) < 1e-4) return;
    controls.target.setY(y);
    camera.position.setY(camera.position.y + dy);
  });
  return null;
}

// On tall, narrow screens (a phone in full screen) widen the view so the
// garment's full width still fits; otherwise keep the 60° field of view.
const FOV = 60;
const MIN_ASPECT = 0.75;
function FitFov() {
  const camera = useThree((s) => s.camera);
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height));
  useEffect(() => {
    const half = THREE.MathUtils.degToRad(FOV / 2);
    const fov =
      aspect >= MIN_ASPECT ? FOV : THREE.MathUtils.radToDeg(2 * Math.atan((Math.tan(half) * MIN_ASPECT) / aspect));
    Object.assign(camera, { fov });
    camera.updateProjectionMatrix();
  }, [camera, aspect]);
  return null;
}

// ── Turns the camera to face a print location ────────────────────────────────
const VIEW_ANGLE = { front: 0, back: Math.PI, left: Math.PI / 2, right: -Math.PI / 2 };

// `distance` (optional) also zooms the camera in or out to it, e.g. close in
// on the left chest when the customer picks that print area.
function ViewFocus({ view, nonce, distance }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls);
  const target = useRef(null);

  useEffect(() => {
    target.current = view ? { theta: VIEW_ANGLE[view], dist: distance ?? null } : null;
  }, [view, nonce, distance]);

  // Let the visitor take over as soon as they start dragging.
  useEffect(() => {
    if (!controls) return;
    const cancel = () => (target.current = null);
    controls.addEventListener("start", cancel);
    return () => controls.removeEventListener("start", cancel);
  }, [controls]);

  useFrame((_, dt) => {
    if (target.current == null || !controls) return;
    const offset = camera.position.clone().sub(controls.target);
    const sph = new THREE.Spherical().setFromVector3(offset);
    const { theta, dist } = target.current;
    const diff = Math.atan2(Math.sin(theta - sph.theta), Math.cos(theta - sph.theta));
    const dd = dist == null ? 0 : dist - sph.radius;
    if (Math.abs(diff) < 0.003 && Math.abs(dd) < 0.005) {
      target.current = null;
      return;
    }
    const k = Math.min(1, dt * 6);
    sph.theta += diff * k;
    sph.radius += dd * k;
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(sph));
    controls.update();
  });

  return null;
}

// Preload so there's no flicker: the tee (the default) right away, then the
// other garments in the background once the browser is idle, so switching
// garment in the studio doesn't wait on a download. useGLTF shares the cache,
// so a model the page asks for first is never fetched twice.
useGLTF.preload(MODELS.tee.url);
if (typeof window !== "undefined") {
  const idle = window.requestIdleCallback ?? ((cb) => setTimeout(cb, 1500));
  idle(() => {
    for (const m of Object.values(MODELS)) if (m.url !== MODELS.tee.url) useGLTF.preload(m.url);
  }, { timeout: 4000 });
}

// ── Loading placeholder ───────────────────────────────────────────────────────
function Loader() {
  return (
    <mesh>
      <torusGeometry args={[0.4, 0.08, 16, 60]} />
      <meshStandardMaterial color="#9ca3af" />
    </mesh>
  );
}

// Calls onReady once, after the first frame with the shirt and all its
// prints on screen. Mounted by TShirtModel only when everything is loaded.
function ReadySignal({ onReady }) {
  const sent = useRef(false);
  useFrame(() => {
    if (sent.current || !onReady) return;
    sent.current = true;
    onReady?.();
  });
  return null;
}

// ── Main exported component ───────────────────────────────────────────────────
// prints: [{ id?, location, src, placement }] — see lib/print-locations
// view:   "front" | "back" | "left" | "right" — turns the camera to face it
//         (bump viewNonce to re-focus the same view after the user dragged)
// viewDistance: camera distance to glide to with it (zooms in on a print area)
// viewAimIn: inches below the shoulder line that close zoom aims at (default: the chest)
export default function TShirtViewer({
  model = "tee",
  studio = false,
  showcase = 0,
  onShowcaseEnd,
  slant = 0,
  restDistance = null,
  spinDistance = null,
  onPrintLoaded,
  color,
  prints = [],
  view = null,
  viewNonce = 0,
  viewDistance = null,
  viewAimIn = null,
  autoRotate = true,
  onReady,
  spin,
  onSpinHalfway,
  onSelectPrint,
  onInteract,
}) {
  // Keep a stable ref to OrbitControls so we can set a fixed target once.
  // This prevents the camera from re-centering when the model or materials
  // are updated (for example, when changing shirt colors).
  const controlsRef = useRef();
  const autoRotateTimerRef = useRef(null);
  const [isAutoRotating, setIsAutoRotating] = useState(autoRotate);

  useEffect(() => {
    if (controlsRef.current) {
      // Tune this target if the shirt sits too high/low in the frame.
      controlsRef.current.target.set(0, TARGET_Y, 0);
      controlsRef.current.update();
    }
  }, []);

  useEffect(() => {
    setIsAutoRotating(autoRotate);
    return () => {
      if (autoRotateTimerRef.current) {
        clearTimeout(autoRotateTimerRef.current);
      }
    };
  }, [autoRotate]);

  const handleControlsStart = () => {
    onInteract?.();
    if (!autoRotate) return;
    setIsAutoRotating(false);
    if (autoRotateTimerRef.current) {
      clearTimeout(autoRotateTimerRef.current);
    }
  };

  const handleControlsEnd = () => {
    if (!autoRotate) return;
    if (autoRotateTimerRef.current) {
      clearTimeout(autoRotateTimerRef.current);
    }
    autoRotateTimerRef.current = setTimeout(() => {
      setIsAutoRotating(true);
    }, 5500);
  };

  return (
    <Canvas
      // three 0.184 dropped soft shadow maps (and warns every frame); this is what it used anyway
      shadows="percentage"
      // Adjusted camera to better frame the shirt by default. If you want
      // a tighter/looser framing, tweak the Z and Y values here.
      camera={{ position: CAMERA_POSITION, fov: FOV }}
      style={{ background: "transparent", width: "100%", height: "100%" }}
      // preserveDrawingBuffer lets the customizer snapshot the canvas
      // (canvas.toDataURL) as an order preview for the admin.
      gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true }}
    >
      {/* Lighting */}
      <ambientLight intensity={0.6} />
      <directionalLight
        position={[5, 8, 5]}
        intensity={1.2}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
      />
      <directionalLight position={[-4, 2, -3]} intensity={0.5} />
      <pointLight position={[0, -4, 4]} intensity={0.3} />
      {studio && (
        <>
          {/* Studio stage: a key spotlight from above-front, and rim lights
              behind that outline the garment against the dark background */}
          <spotLight position={[1.5, 5, 4]} angle={0.5} penumbra={0.9} intensity={35} decay={2} />
          <directionalLight position={[-3.5, 2.5, -4]} intensity={1.6} />
          <directionalLight position={[3.5, 2.5, -4]} intensity={1.6} />
        </>
      )}

      {/* Soft studio lighting, built in the browser. drei's presets download
          an HDR file from GitHub; if that's slow or blocked the whole canvas
          stays hidden, so nothing here is fetched. */}
      <Environment resolution={256} frames={1}>
        <Lightformer intensity={2} position={[0, 4, 3]} scale={[8, 3, 1]} />
        <Lightformer intensity={1.2} position={[-5, 1, 2]} rotation-y={Math.PI / 2} scale={[6, 4, 1]} />
        <Lightformer intensity={1.2} position={[5, 1, 2]} rotation-y={-Math.PI / 2} scale={[6, 4, 1]} />
        <Lightformer intensity={0.8} position={[0, 1, -5]} rotation-y={Math.PI} scale={[8, 4, 1]} />
        <Lightformer intensity={0.4} position={[0, -4, 0]} rotation-x={-Math.PI / 2} scale={[8, 8, 1]} />
      </Environment>

      {/* Contact shadow on the ground */}
      <ContactShadows
        position={[0, -1.4, 0]}
        opacity={0.3}
        scale={5}
        blur={2}
        far={2}
      />

      {/* The shirt */}
      <Suspense fallback={<Loader />}>
        <TShirtModel
          model={model}
          studio={studio}
          showcase={showcase}
          onShowcaseEnd={onShowcaseEnd}
          view={view}
          aimIn={viewAimIn}
          slant={slant}
          restDistance={restDistance}
          spinDistance={spinDistance}
          onPrintLoaded={onPrintLoaded}
          color={color}
          prints={prints}
          autoRotate={isAutoRotating && autoRotate}
          onReady={onReady}
          spin={spin}
          onSpinHalfway={onSpinHalfway}
          onSelectPrint={onSelectPrint}
        />
      </Suspense>

      <ViewFocus view={view} nonce={viewNonce} distance={viewDistance} />
      <FitFov />

      {/* OrbitControls – drag pauses auto-rotation and it resumes after 10 seconds */}
      <OrbitControls
        ref={controlsRef}
        makeDefault
        // Paused while the showcase camera plays
        enabled={showcase === 0}
        enablePan={false}
        enableZoom={true}
        minDistance={studio ? NEAR_CLOSE : NEAR_DEFAULT}
        maxDistance={4.0}
        autoRotate={isAutoRotating && autoRotate}
        onStart={handleControlsStart}
        onEnd={handleControlsEnd}
        enableDamping={true}
        // This locks the vertical rotation angle
        minPolarAngle={Math.PI / 3.5}
        maxPolarAngle={Math.PI / 2}
      />
    </Canvas>
  );
}
