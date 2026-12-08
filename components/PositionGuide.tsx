"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import {
  GUIDE,
  PANELS,
  constrainToArea,
  fitInside,
  isSmallArea,
  areaNumber,
  getLocation,
  locationsFor,
  overflowsArea,
  type GuideBox,
  type PrintLocation,
} from "@/lib/print-locations";
import { readableOn } from "@/lib/text-art";
import { PanelDrawing, type GarmentShape } from "@/components/GarmentDetails";

/** `area` is the print-area id the design is locked inside (omitted for old orders). */
export type GuideLayer = {
  id: string;
  src: string;
  box: GuideBox;
  aspect: number;
  area?: string;
  /** An image (not text): only one image per print area */
  image?: boolean;
};

type Props = {
  color: string;
  /** Print areas to draw and print on (hidden areas are left out) */
  locations?: PrintLocation[];
  /** Area to highlight (e.g. the selected design's) */
  activeArea?: string | null;
  layers: GuideLayer[];
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  onChange?: (id: string, box: GuideBox) => void;
  onAspect?: (id: string, aspect: number) => void;
  /** Order view: no handles, no dragging */
  readOnly?: boolean;
  /** A design shown but not yet added (e.g. text being typed): not selectable */
  preview?: GuideLayer;
  /** Which garment's outline to draw */
  garment?: GarmentShape;
  /** A design was dragged onto another print area and dropped there */
  onMoveArea?: (id: string, area: string, box: GuideBox) => void;
};

const SNAP = 0.06; // radians — snaps rotation to 0°, 90°, 180°, 270°
const pct = (v: number, total: number) => `${(v / total) * 100}%`;

type Frame = { x: number; y: number; w: number; h: number };

/** Positions a box (guide units) inside a frame that is itself placed on the guide. */
function boxStyle(b: GuideBox, aspect: number, f: Frame): React.CSSProperties {
  return {
    left: pct(b.cx - f.x, f.w),
    top: pct(b.cy - f.y, f.h),
    width: pct(b.w, f.w),
    aspectRatio: String(aspect || 1),
    transform: `translate(-50%, -50%) rotate(${b.rotation}rad)`,
  };
}

type Drag = {
  id: string;
  layer: GuideLayer;
  mode: "move" | "scale" | "rotate";
  px: number;
  py: number;
  start: GuideBox;
  cx: number;
  cy: number;
  dist: number;
  angle: number;
  unit: number; // canvas units per screen pixel
  left: number; // guide's screen position
  top: number;
  /** Waiting to drop into an area that sits inside the current one (e.g. left chest on the full front) */
  dwell: { area: string; timer: ReturnType<typeof setTimeout> } | null;
};

/** Where a dragged design is about to land */
type Drop = { id: string; area: string; box: GuideBox; blocked?: boolean };

const inside = (r: Frame, x: number, y: number) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
const contains = (a: Frame, b: Frame) => b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;
/** Guide units per inch on a print area's garment piece */
const unitsPerInch = (loc: PrintLocation) => {
  const p = PANELS.find((x) => x.id === loc.panel)!;
  return p.rect.w / p.inches.w;
};

/**
 * The box a design gets when dropped on `loc` at (x, y), centred on the drop
 * point and kept inside the area.
 */
function dropBox(layer: GuideLayer, from: PrintLocation | undefined, loc: PrintLocation, x: number, y: number): GuideBox {
  const at = { cx: x, cy: y, rotation: layer.box.rotation };
  const fit = fitInside({ ...at, w: Infinity }, layer.aspect, loc.rect).w;
  // Big → big (front ↔ back) keeps its real size; into a small area it fills
  // the area; out of a small area into a big one it goes back to full size.
  const same = from && !isSmallArea(from) ? (layer.box.w / unitsPerInch(from)) * unitsPerInch(loc) : fit;
  const w = isSmallArea(loc) ? fit : Math.min(same, fit);
  return constrainToArea({ ...at, w }, layer.aspect, loc.rect);
}

/** Wait before dropping into an area nested inside the current one, so repositioning on the front doesn't jump to the chest. */
const NESTED_DWELL = 450;

/**
 * The flat garment pattern (front, back, sleeves) with the print areas drawn
 * as numbered dashed boxes. Each design stays on its area while it is
 * dragged, resized or rotated; scaled past the area, the overflow is cropped
 * off (shown faded while the design is selected). Selected designs get corner handles to
 * resize and a top handle to rotate. Keyboard: arrows nudge (Shift = bigger),
 * +/- resize, [ ] rotate; Delete is handled by the parent.
 */
export default function PositionGuide({
  color,
  locations: given,
  layers,
  selected,
  onSelect,
  onChange,
  onAspect,
  readOnly,
  activeArea,
  preview,
  garment = "tee",
  onMoveArea,
}: Props) {
  const locations = given ?? locationsFor(garment);
  const rootRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [drop, setDropState] = useState<Drop | null>(null);
  const dropRef = useRef<Drop | null>(null);
  const setDrop = (d: Drop | null) => {
    dropRef.current = d;
    setDropState(d);
  };
  const dark = readableOn(color) === "#ffffff"; // any colour, including admin-added ones
  const zone = dark ? "#ffd84a" : "#c99700";
  const panels = PANELS.filter((p) => locations.some((l) => l.panel === p.id));
  // Crop off the sleeve row when no sleeve areas are offered.
  const H = panels.some((p) => p.view === "left" || p.view === "right") ? GUIDE.h : 626;
  const used = new Set(layers.map((l) => l.area));

  const areaOf = (layer: GuideLayer) =>
    layer.area ? locations.find((l) => l.id === layer.area) ?? getLocation(layer.area, garment) : undefined;
  const whole: Frame = { x: 0, y: 0, w: GUIDE.w, h: H };

  // Keeps a design on its print area (or on the canvas for old orders).
  const constrain = (layer: GuideLayer, b: GuideBox) => {
    const area = areaOf(layer);
    return area ? constrainToArea(b, layer.aspect, area.rect) : clampBox(b);
  };

  const begin = (layer: GuideLayer, mode: Drag["mode"]) => (e: React.PointerEvent) => {
    if (readOnly || !rootRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    onSelect?.(layer.id);
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const rect = rootRef.current.getBoundingClientRect();
    const unit = GUIDE.w / rect.width;
    const cx = rect.left + layer.box.cx / unit;
    const cy = rect.top + layer.box.cy / unit;
    drag.current = {
      id: layer.id,
      layer,
      mode,
      px: e.clientX,
      py: e.clientY,
      start: layer.box,
      cx,
      cy,
      dist: Math.hypot(e.clientX - cx, e.clientY - cy) || 1,
      angle: Math.atan2(e.clientY - cy, e.clientX - cx),
      unit,
      left: rect.left,
      top: rect.top,
      dwell: null,
    };
  };

  /** The print area under the pointer that the design would move to, if any. */
  const dropTarget = (d: Drag, x: number, y: number, retry: () => void): PrintLocation | null => {
    const cur = areaOf(d.layer);
    const hit = locations
      .filter((l) => inside(l.rect, x, y))
      .sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h)[0];
    if (!onMoveArea || !cur || !hit || hit.id === cur.id) {
      if (d.dwell) clearTimeout(d.dwell.timer);
      d.dwell = null;
      // Over its own area (or a gap): the design just moves
      return null;
    }
    if (!contains(cur.rect, hit.rect)) return hit;
    // Nested area: only after the pointer rests there a moment
    if (d.dwell?.area === hit.id) return d.dwell.timer ? null : hit;
    if (d.dwell) clearTimeout(d.dwell.timer);
    const dwell: Drag["dwell"] = {
      area: hit.id,
      timer: setTimeout(() => {
        dwell!.timer = 0 as unknown as ReturnType<typeof setTimeout>;
        retry();
      }, NESTED_DWELL),
    };
    d.dwell = dwell;
    return null;
  };

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !onChange) return;
    // Button already released (the pointer-up went elsewhere): stop dragging.
    if (e.pointerType === "mouse" && e.buttons === 0) return end();
    const s = d.start;
    if (d.mode === "move") {
      const x = (e.clientX - d.left) * d.unit;
      const y = (e.clientY - d.top) * d.unit;
      const { clientX, clientY, pointerType, buttons } = e;
      const target = dropTarget(d, x, y, () => {
        if (drag.current === d) move({ clientX, clientY, pointerType, buttons } as React.PointerEvent);
      });
      if (target) {
        // One image per area: an image can't be dropped where another one is
        const blocked = !!d.layer.image && layers.some((l) => l.id !== d.id && l.image && l.area === target.id);
        setDrop({ id: d.id, area: target.id, box: dropBox(d.layer, areaOf(d.layer), target, x, y), blocked });
        return;
      }
      if (dropRef.current) setDrop(null);
      onChange(d.id, constrain(d.layer, { ...s, cx: s.cx + (e.clientX - d.px) * d.unit, cy: s.cy + (e.clientY - d.py) * d.unit }));
    } else if (d.mode === "scale") {
      onChange(d.id, constrain(d.layer, { ...s, w: (s.w * Math.hypot(e.clientX - d.cx, e.clientY - d.cy)) / d.dist }));
    } else {
      let r = s.rotation + Math.atan2(e.clientY - d.cy, e.clientX - d.cx) - d.angle;
      const quarter = Math.round(r / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(r - quarter) < SNAP) r = quarter;
      onChange(d.id, constrain(d.layer, { ...s, rotation: Math.atan2(Math.sin(r), Math.cos(r)) }));
    }
  };

  const end = () => {
    const d = drag.current;
    if (d?.dwell) clearTimeout(d.dwell.timer);
    drag.current = null;
    const dr = dropRef.current;
    if (dr) {
      setDrop(null);
      if (!dr.blocked) onMoveArea?.(dr.id, dr.area, dr.box);
    }
  };

  // Safety net: any release anywhere ends a drag.
  useEffect(() => {
    const stop = () => {
      if (drag.current?.dwell) clearTimeout(drag.current.dwell.timer);
      drag.current = null;
    };
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, []);

  const onKey = (layer: GuideLayer) => (e: React.KeyboardEvent) => {
    if (readOnly || !onChange) return;
    const b = layer.box;
    const step = e.shiftKey ? 25 : 5;
    const map: Record<string, Partial<GuideBox>> = {
      ArrowLeft: { cx: b.cx - step },
      ArrowRight: { cx: b.cx + step },
      ArrowUp: { cy: b.cy - step },
      ArrowDown: { cy: b.cy + step },
      "+": { w: b.w * 1.05 },
      "=": { w: b.w * 1.05 },
      "-": { w: b.w / 1.05 },
      "[": { rotation: b.rotation - Math.PI / 36 },
      "]": { rotation: b.rotation + Math.PI / 36 },
    };
    if (map[e.key]) {
      e.preventDefault();
      onChange(layer.id, constrain(layer, { ...b, ...map[e.key] }));
    }
  };

  return (
    <div
      ref={rootRef}
      className={`relative w-full select-none ${readOnly ? "" : "touch-none"}`}
      style={{ aspectRatio: `${GUIDE.w} / ${H}` }}
      onPointerDown={() => !readOnly && onSelect?.(null)}
    >
      <svg
        key={garment}
        viewBox={`0 0 ${GUIDE.w} ${H}`}
        className="absolute inset-0 w-full h-full animate-in fade-in zoom-in-95 duration-300"
        aria-hidden
      >
        {panels.map((p) => (
          <g key={p.id}>
            <PanelDrawing
              panel={p}
              garment={garment}
              fill={color}
              line={dark ? "#ffffff38" : "#0000002e"}
              shade={dark ? "#ffffff10" : "#0000000d"}
            />
            <text
              x={p.rect.x + p.rect.w / 2}
              y={p.view === "front" || p.view === "back" ? p.rect.y + p.rect.h - 22 : p.rect.y + p.rect.h - 18}
              textAnchor="middle"
              fontSize="26"
              fontWeight="800"
              letterSpacing="3"
              fill={dark ? "#ffffff30" : "#00000024"}
            >
              {p.label.toUpperCase()}
            </text>
          </g>
        ))}

        {/* Print areas: numbered dashed boxes, matching PrintAreasLegend */}
        {locations.map((loc) => {
          const n = areaNumber(loc);
          const target = drop?.area === loc.id;
          const no = target && drop?.blocked;
          const on = activeArea === loc.id || target;
          const { x, y, w, h } = loc.rect;
          return (
            <g key={loc.id}>
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                fill={no ? "#ef444433" : target ? "#0ea5e933" : on ? `${zone}26` : used.has(loc.id) ? `${zone}12` : "none"}
                stroke={no ? "#ef4444" : target ? "#0ea5e9" : zone}
                strokeWidth={target ? 6 : on ? 4 : 3}
                strokeDasharray={target ? undefined : "10 7"}
                opacity={on || used.has(loc.id) ? 1 : 0.8}
              />
              {/* Number badge, matching the legend */}
              <circle cx={x} cy={y} r="19" fill={zone} />
              <text x={x} y={y + 1} textAnchor="middle" dominantBaseline="middle" fontSize="24" fontWeight="800" fill={dark ? "#111" : "#fff"}>
                {n}
              </text>
              {/* Name and size along the bottom, where designs rarely cover it */}
              {!isSmallArea(loc) && (
                <text x={x + w / 2} y={y + h - 44} textAnchor="middle" fontSize="28" fontWeight="800" fill={zone}>
                  {loc.label.toUpperCase()}
                  <tspan x={x + w / 2} dy="30" fontSize="25" fontWeight="600">
                    {loc.inches.w}″ × {loc.inches.h}″
                  </tspan>
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {layers.map((layer) => {
        const isSel = !readOnly && selected === layer.id;
        // A design whose area the admin has since hidden won't print.
        const onGarment = !layer.area || locations.some((l) => l.id === layer.area);
        const area = areaOf(layer);
        const crop = area && overflowsArea(layer.box, layer.aspect, area.rect) ? area.rect : null;
        const art = (faded?: boolean) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={layer.src}
            alt=""
            draggable={false}
            className={`w-full h-full object-contain pointer-events-none ${faded ? "opacity-30" : ""}`}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth && img.naturalHeight) onAspect?.(layer.id, img.naturalWidth / img.naturalHeight);
            }}
          />
        );
        const corners = isSel && (
          <>
            <span className="absolute inset-0 border-2 border-sky-500 pointer-events-none" />
            {["-left-1.5 -top-1.5", "-right-1.5 -top-1.5", "-left-1.5 -bottom-1.5", "-right-1.5 -bottom-1.5"].map((pos) => (
              <span
                key={pos}
                onPointerDown={begin(layer, "scale")}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={end}
                className={`absolute ${pos} w-3 h-3 bg-white border-2 border-sky-500 cursor-nwse-resize`}
              />
            ))}
            <span className="absolute left-1/2 -top-7 h-7 w-0.5 -translate-x-1/2 bg-sky-500 pointer-events-none" />
            <span
              onPointerDown={begin(layer, "rotate")}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
              title="Drag to rotate"
              className="absolute left-1/2 -top-9 w-4 h-4 -translate-x-1/2 bg-white border-2 border-sky-500 cursor-grab"
            />
          </>
        );
        // The same elements are kept whether or not the design is cropped or
        // selected: swapping them mid-drag would drop the pointer capture and
        // leave the drag stuck. The design is drawn inside a frame — its print
        // area when it's cropped — so only the part that prints shows. When
        // selected, an unclipped box on top shows the cropped-off part faded
        // and holds the resize/rotate handles.
        return (
          <Fragment key={layer.id}>
            <div
              className={`absolute overflow-hidden pointer-events-none ${isSel ? "z-10" : ""}`}
              style={frameStyle(crop ?? whole, H)}
            >
              <div
                role={readOnly ? undefined : "button"}
                tabIndex={readOnly ? undefined : 0}
                aria-label={readOnly ? undefined : "Design — drag to move"}
                onKeyDown={onKey(layer)}
                onPointerDown={begin(layer, "move")}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={end}
                className={`absolute pointer-events-auto outline-none ${readOnly ? "" : "cursor-move"}`}
                style={{
                  ...boxStyle(layer.box, layer.aspect, crop ?? whole),
                  opacity: drop?.id === layer.id && !drop.blocked ? 0.2 : onGarment ? 1 : 0.45,
                }}
              >
                {art()}
                {!onGarment && <span className="absolute inset-0 border-2 border-dashed border-red-500 pointer-events-none" />}
              </div>
            </div>
            {isSel && (
              <div
                onPointerDown={begin(layer, "move")}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={end}
                className="absolute z-10 cursor-move"
                style={{ ...boxStyle(layer.box, layer.aspect, whole), opacity: drop?.id === layer.id && !drop.blocked ? 0.2 : 1 }}
              >
                {crop && art(true)}
                {corners}
              </div>
            )}
          </Fragment>
        );
      })}

      {/* Design being dragged to another print area: shown where it will land */}
      {drop &&
        (() => {
          const layer = layers.find((l) => l.id === drop.id);
          const loc = locations.find((l) => l.id === drop.area);
          if (!layer || !loc) return null;
          return (
            <>
              {!drop.blocked && (
                <div className="absolute z-20 pointer-events-none" style={boxStyle(drop.box, layer.aspect, whole)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={layer.src} alt="" className="w-full h-full object-contain drop-shadow-lg" />
                  <span className="absolute inset-0 border-2 border-sky-500" />
                </div>
              )}
              <div
                className={`absolute z-30 pointer-events-none -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold text-white shadow-lg ${
                  drop.blocked ? "bg-red-500" : "bg-sky-500"
                }`}
                style={{ left: pct(loc.rect.x + loc.rect.w / 2, GUIDE.w), top: `calc(${pct(loc.rect.y, H)} - 4px)` }}
              >
                {drop.blocked ? `${loc.label} already has a design` : `Move to ${loc.label}`}
              </div>
            </>
          );
        })()}

      {preview &&
        (() => {
          const f = areaOf(preview)?.rect ?? whole;
          return (
            <div className="absolute overflow-hidden pointer-events-none" style={frameStyle(f, H)}>
              <div className="absolute" style={boxStyle(preview.box, preview.aspect, f)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={preview.src} alt="" className="w-full h-full object-contain" />
              </div>
            </div>
          );
        })()}
    </div>
  );
}

function frameStyle(f: Frame, H: number): React.CSSProperties {
  return { left: pct(f.x, GUIDE.w), top: pct(f.y, H), width: pct(f.w, GUIDE.w), height: pct(f.h, H) };
}

function clampBox(b: GuideBox): GuideBox {
  return {
    ...b,
    cx: Math.min(GUIDE.w, Math.max(0, b.cx)),
    cy: Math.min(GUIDE.h, Math.max(0, b.cy)),
    w: Math.min(700, Math.max(18, b.w)),
  };
}

