"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { DRAFT_KEY } from "@/lib/studio-draft";
import { useRouter, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import ArtworkEditor from "@/components/ArtworkEditor";
import type { ArtEdit } from "@/lib/artwork-edit";
import {
  ArrowLeft,
  Images,
  Truck,
  PhoneCall,
  Upload,
  Type,
  Trash2,
  X,
  ShoppingBag,
  Check,
  Loader2,
  Minus,
  Plus,
  Search,
  RotateCw,
  Crosshair,
  Copy,
  Pencil,
  AlertTriangle,
  Layers as LayersIcon,
  Shirt,
  ChevronDown,
  ArrowUpToLine,
  ArrowDownToLine,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Undo2,
  Redo2,
  Box,
  LayoutGrid,
  Clapperboard,
  Square,
  Download,
  Maximize2,
  Minimize2,
  Crop,
} from "lucide-react";
import type { Category, Design, PrintPlacement, PrintSpec } from "@/lib/types";
import {
  SIZES,
  colorFor,
  colorLabel,
  garmentColors,
  formatPrice,
  garmentFor,
  garmentModel,
  visibleGarments,
  visibleLocations,
  FREE_SHIPPING_FROM,
  type Pricing,
} from "@/lib/garments";
import {
  AREA_FOR_VIEW,
  FIXED_PRINT_SPEC,
  PLACEMENT_VERSION,
  areaSize,
  constrainToArea,
  coverWidth,
  fitInside,
  maxZoomWidth,
  overflowsArea,
  fixedPrintFor,
  getLocation,
  areaNumber,
  isSmallArea,
  type GarmentShape,
  newPlacement,
  toGuideBox,
  toPlacement,
  type GuideBox,
  type PrintLocation,
  type PrintView,
} from "@/lib/print-locations";
import { useCart } from "@/lib/cart-context";
import { SizeChartButton } from "@/components/SizeChart";
import PositionGuide from "@/components/PositionGuide";
import {
  DEFAULT_TEXT_STYLE,
  FONT_GROUPS,
  TEXT_COLORS,
  TEXT_FONTS,
  fontById,
  fontPreview,
  lowContrast,
  readableOn,
  renderTextArt,
  textArtKey,
  type TextStyle,
} from "@/lib/text-art";

const PRINT_AREA_NUMBER = areaNumber;

const TShirtViewer = dynamic(() => import("@/components/TShirtViewer"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center text-sm opacity-60">Loading 3D preview…</div>
  ),
});

type Tab = "store" | "upload" | "text";

type Art =
  | { type: "gallery"; designId: string }
  /** src = the edited PNG that prints; original + edit let the customer re-edit it */
  | { type: "upload"; src: string; name: string; original?: string; edit?: ArtEdit }
  | { type: "text"; src: string; text: string; style: TextStyle; rendered: string };

/** A design on the garment: artwork, the print area it's in and its box on the position guide. */
type Layer = Art & { id: string; area: string; box: GuideBox; aspect: number };

/** Keeps a layer on its print area on garment `shape` (after its size, shape or rotation changes). */
function refit<T extends Layer>(l: T, shape: GarmentShape): T {
  const area = getLocation(l.area, shape);
  return area ? { ...l, box: constrainToArea(l.box, l.aspect, area.rect) } : l;
}

/**
 * Re-fits a design when the garment changes (the hoodie's full front is
 * shorter, above the pocket). A design that filled its area (or was scaled
 * past it) fills the new one the same way; a smaller one keeps its size if it
 * fits. Its top edge stays the same distance below the top of the area.
 */
function relayout<T extends Layer>(l: T, from: GarmentShape, to: GarmentShape): T {
  const a = getLocation(l.area, from);
  const b = getLocation(l.area, to);
  if (!a || !b) return l;
  if (a.rect.h === b.rect.h && a.rect.w === b.rect.w && a.rect.y === b.rect.y) return refit(l, to);
  const fitA = fitInside({ ...l.box, w: Infinity }, l.aspect, a.rect).w;
  const fitB = fitInside({ ...l.box, w: Infinity }, l.aspect, b.rect).w;
  const w = l.box.w >= fitA * 0.97 ? l.box.w * (fitB / fitA) : l.box.w;
  const hOld = l.box.w / (l.aspect || 1);
  const hNew = w / (l.aspect || 1);
  const topGap = l.box.cy - hOld / 2 - a.rect.y;
  const box = { ...l.box, w, cy: b.rect.y + Math.max(0, topGap) + hNew / 2 };
  return { ...l, box: constrainToArea(box, l.aspect, b.rect) };
}

const textKey = (a: { text: string; style: TextStyle }) => textArtKey(a.text, a.style);

/**
 * A dashed frame the size of a print area, projected onto the 3D garment so
 * the customer sees exactly where the next design will go.
 */
function drawAreaOutline(inches: { w: number; h: number }, onDark: boolean) {
  const k = 60; // px per inch
  const w = Math.round(inches.w * k);
  const h = Math.round(inches.h * k);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d")!;
  const col = onDark ? "#ffd84a" : "#b88a00";
  x.fillStyle = onDark ? "rgba(255,216,74,0.10)" : "rgba(184,138,0,0.08)";
  x.fillRect(0, 0, w, h);
  const lw = Math.max(5, 0.09 * k);
  x.strokeStyle = col;
  x.lineWidth = lw;
  x.setLineDash([0.45 * k, 0.3 * k]);
  x.strokeRect(lw / 2, lw / 2, w - lw, h - lw);
  // Solid corner brackets
  x.setLineDash([]);
  x.lineWidth = lw * 1.8;
  const L = Math.min(0.9 * k, w / 3, h / 3);
  const o = lw * 0.9;
  for (const [cx, cy, dx, dy] of [
    [o, o, 1, 1],
    [w - o, o, -1, 1],
    [o, h - o, 1, -1],
    [w - o, h - o, -1, -1],
  ]) {
    x.beginPath();
    x.moveTo(cx, cy + dy * L);
    x.lineTo(cx, cy);
    x.lineTo(cx + dx * L, cy);
    x.stroke();
  }
  return c.toDataURL("image/png");
}

/** How close the 3D camera comes when a print area is picked (home is about 3.3) */
const zoomFor = (loc: PrintLocation) =>
  !isSmallArea(loc) ? 2.5 : loc.id === "upper-back" ? 1.6 : loc.view === "front" || loc.view === "back" ? 1.35 : 1.7;
const HOME_ZOOM = 3.3;

/** Length of the 3D showcase loop (SHOWCASE_SECONDS in TShirtViewer) */
const SHOWCASE_SECONDS = 10;

/** Round icon button on the 3D stage */
const stageButton = (dark: boolean, on: boolean) =>
  `w-9 h-9 flex items-center justify-center rounded-full border transition-colors disabled:opacity-60 ${
    on
      ? dark
        ? "bg-paper text-ink border-paper"
        : "bg-ink text-paper border-ink"
      : dark
        ? "bg-white/10 border-white/15 hover:border-white/50"
        : "bg-white/90 border-line hover:border-ink"
  }`;

/** New text starts in a colour that reads well on the shirt. */
const newTextStyle = (shirt: string): TextStyle => ({
  ...DEFAULT_TEXT_STYLE,
  color: readableOn(shirt),
  outlineColor: readableOn(readableOn(shirt)),
});

/** What the customer can see/change about the layers (ignores re-rendered images). */
const stepKey = (ls: Layer[]) =>
  JSON.stringify(
    ls.map((l) => {
      const { src: _src, rendered: _r, aspect: _a, ...rest } = l as Layer & { src?: string; rendered?: string };
      void _src;
      void _r;
      void _a;
      const b = l.box;
      return { ...rest, box: [Math.round(b.cx), Math.round(b.cy), Math.round(b.w), Math.round(b.rotation * 100)] };
    })
  );

type Draft = { garment: string; color: string; size: string; qty: number; layers: Layer[] };

/** Normalises any uploaded image (incl. SVG) to a PNG data URL, max 2048px. */
function fileToPng(file: File): Promise<{ src: string; aspect: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 2048;
      const w = img.naturalWidth || 1024;
      const h = img.naturalHeight || 1024;
      const s = Math.min(1, max / Math.max(w, h));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * s);
      canvas.height = Math.round(h * s);
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve({ src: canvas.toDataURL("image/png"), aspect: canvas.width / canvas.height });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file couldn't be read as an image."));
    };
    img.src = url;
  });
}

async function uploadImage(dataUrl: string, kind: "artwork" | "preview") {
  const res = await fetch("/api/artwork", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dataUrl, kind }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Upload failed");
  return json.url as string;
}

let nextId = 1;
const newId = () => `L${Date.now().toString(36)}${nextId++}`;

export default function CustomizeStudio({
  categories,
  designs,
  pricing,
  productSlug,
}: {
  categories: Category[];
  designs: Design[];
  pricing: Pricing;
  /** Product page for a store design (/design/<slug>): view and buy it; Customize opens the studio */
  productSlug?: string;
}) {
  const params = useSearchParams();
  const router = useRouter();
  const { addItem, removeItem } = useCart();
  /** Editing an item from the cart (/customize?edit=<id>): Add to cart replaces it */
  const editing = useRef(params.get("edit"));
  const productPage = !!productSlug;

  const wanted = productSlug ?? params.get("design");
  const initialDesign = designs.find((d) => d.slug === wanted || d.id === wanted);
  const mode = params.get("mode");

  // Only garments and print areas the admin has enabled.
  const garments = visibleGarments(pricing);
  const [garment, setGarment] = useState(garmentFor(pricing, params.get("garment")).slug);
  // Print areas as they are on this garment (the hoodie's full front stops above the pocket)
  const shape = garmentModel(garment);
  const locations = visibleLocations(pricing, shape);
  const fixedPrint = fixedPrintFor(locations.map((l) => l.id), 1, shape);
  const [color, setColor] = useState(() => colorFor(pricing, garment, params.get("color")));
  // Colours this garment comes in; switching garment keeps the colour if it can.
  const colors = garmentColors(pricing, garment);
  const pickGarment = (slug: string) => {
    const from = garmentModel(garment);
    const to = garmentModel(slug);
    setGarment(slug);
    setColor((c) => colorFor(pricing, slug, c));
    // Designs re-fit the new garment's print areas
    if (from !== to) setLayersSilently((prev) => prev.map((l) => relayout(l, from, to)));
  };
  const [size, setSize] = useState(SIZES.includes(params.get("size") || "") ? params.get("size")! : "M");
  const [qty, setQty] = useState(1);

  // Store designs start at the fixed print spot; the editor is optional.
  const [layers, setLayers] = useState<Layer[]>(() =>
    initialDesign
      ? [
          {
            id: newId(),
            type: "gallery",
            designId: initialDesign.id,
            area: fixedPrint.location,
            aspect: 1,
            box: toGuideBox(getLocation(fixedPrint.location, shape)!, fixedPrint.placement),
          },
        ]
      : []
  );
  // The studio (/customize) always opens ready to edit; the product page shows the design to buy
  const [editorOpen, setEditorOpen] = useState(!productPage);

  // ── Undo / redo ──────────────────────────────────────────────────────────
  // A burst of changes (one drag, typing a word) becomes one undo step.
  // Automatic updates (image shapes, re-rendered text) never add a step and
  // never cancel the customer's pending one.
  const hist = useRef({
    past: [] as Layer[][],
    future: [] as Layer[][],
    last: layers, // state after the latest committed step
    base: null as Layer[] | null, // state before the pending burst
    latest: layers,
    // States produced by automatic updates (exact objects, so batching can't mix them up)
    auto: new WeakSet<Layer[]>(),
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  });
  const [histFlags, setHistFlags] = useState({ undo: false, redo: false });
  const syncHistory = () =>
    setHistFlags({ undo: hist.current.past.length > 0 || hist.current.base !== null, redo: hist.current.future.length > 0 });
  const commitPending = () => {
    const h = hist.current;
    clearTimeout(h.timer);
    if (h.base === null) return;
    // Nothing the customer can see changed (e.g. only a re-rendered image): no step.
    if (stepKey(h.base) === stepKey(h.latest)) {
      h.base = null;
      h.last = h.latest;
      syncHistory();
      return;
    }
    h.past.push(h.base);
    if (h.past.length > 60) h.past.shift();
    h.future = [];
    h.base = null;
    h.last = h.latest;
    syncHistory();
  };
  const setLayersSilently = (fn: (prev: Layer[]) => Layer[]) =>
    setLayers((prev) => {
      const next = fn(prev);
      hist.current.auto.add(next);
      return next;
    });
  useEffect(() => {
    const h = hist.current;
    h.latest = layers;
    if (h.auto.has(layers)) {
      if (h.base === null) h.last = layers;
      return;
    }
    if (layers === h.last) return;
    if (h.base === null) {
      h.base = h.last;
      syncHistory();
    }
    clearTimeout(h.timer);
    h.timer = setTimeout(commitPending, 350);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers]);
  useEffect(() => () => clearTimeout(hist.current.timer), []);
  const jumpTo = (state: Layer[]) => {
    const h = hist.current;
    h.last = state;
    h.latest = state;
    setLayers(state);
    syncHistory();
  };
  const undo = () => {
    commitPending();
    const h = hist.current;
    const prev = h.past.pop();
    if (!prev) return;
    h.future.push(h.last);
    jumpTo(prev);
  };
  const redo = () => {
    commitPending();
    const h = hist.current;
    const next = h.future.pop();
    if (!next) return;
    h.past.push(h.last);
    jumpTo(next);
  };
  const canUndo = histFlags.undo;
  const canRedo = histFlags.redo;

  // The store design's real shape isn't known until its image loads. Once it
  // does, re-place it so its top edge sits exactly at the fixed spot — unless
  // the customer has already moved it.
  const initialBox = useRef(layers[0]?.box);
  // The 3D preview holds the store design back until its real shape is
  // known, so it's drawn once at its final size instead of jumping.
  const [shapeKnown, setShapeKnown] = useState(!initialDesign);
  useEffect(() => {
    if (!initialDesign) return;
    const img = new Image();
    img.onerror = () => setShapeKnown(true);
    img.onload = () => {
      setShapeKnown(true);
      if (!img.naturalWidth || !img.naturalHeight) return;
      const aspect = img.naturalWidth / img.naturalHeight;
      setLayersSilently((prev) =>
        prev.map((l) => {
          if (l.type !== "gallery" || l.designId !== initialDesign.id) return l;
          if (l.box !== initialBox.current) return refit({ ...l, aspect }, shape);
          const spot = fixedPrintFor(locations.map((x) => x.id), aspect, shape);
          const box = toGuideBox(getLocation(spot.location, shape)!, spot.placement);
          initialBox.current = box;
          return { ...l, aspect, area: spot.location, box };
        })
      );
    };
    img.src = initialDesign.image;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [selected, setSelected] = useState<string | null>(layers[0]?.id ?? null);
  const [tab, setTab] = useState<Tab>(mode === "upload" ? "upload" : mode === "text" ? "text" : "store");
  // Editor side panel: add artwork, manage what's on the shirt, or pick the shirt itself.
  const [panel, setPanel] = useState<"add" | "designs" | "shirt">("add");
  // Print area new designs go to (null = the main area of the side being viewed).
  const [addTo, setAddTo] = useState<string | null>(null);
  /** Cinematic camera loop round the garment: 0 = off, a new number restarts it */
  const [showcase, setShowcase] = useState(0);
  /** The floating guide in full-screen 3D (desktop) */
  const [fullGuide, setFullGuide] = useState<"large" | "small" | "hidden">("large");
  const [recording, setRecording] = useState(false);

  /** Records one showcase loop from the 3D canvas and downloads it. */
  const saveShowcase = () => {
    const canvas = viewerRef.current?.querySelector("canvas");
    if (!canvas || typeof MediaRecorder === "undefined") return;
    const type = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((t) =>
      MediaRecorder.isTypeSupported(t)
    );
    if (!type) return;
    setShowcase((n) => n + 1); // from the start of the loop
    setRecording(true);
    const stream = canvas.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const url = URL.createObjectURL(new Blob(chunks, { type }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `radclo-${g.slug}.${type.startsWith("video/mp4") ? "mp4" : "webm"}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setRecording(false);
    };
    rec.start();
    setTimeout(() => rec.stop(), SHOWCASE_SECONDS * 1000);
  };
  // Phones show either the 3D shirt or the flat position guide above the tools.
  const [stage, setStage] = useState<"3d" | "guide">("3d");
  /** The 3D view (or, on phones, the guide) fills the whole screen */
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);
  const [newText, setNewText] = useState("YOUR TEXT");
  const [view, setView] = useState<{ name: PrintView; n: number; dist?: number; aim?: number }>({ name: "front", n: 0 });
  /** Outline the picked print area on the 3D garment, until the visitor rotates or zooms it */
  const [hint, setHint] = useState(false);

  const [storeCat, setStoreCat] = useState(initialDesign?.category ?? "all");
  const [storeQuery, setStoreQuery] = useState("");
  const [uploadError, setUploadError] = useState("");
  /** Crop / background editor: a new upload, or an existing upload layer being re-edited */
  const [artEditor, setArtEditor] = useState<{ src: string; name: string; layerId?: string; initial?: ArtEdit } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [status, setStatus] = useState<"idle" | "adding" | "added" | "error">("idle");
  const [error, setError] = useState("");
  const viewerRef = useRef<HTMLDivElement>(null);
  const uploadedUrls = useRef(new Map<string, string>()); // data URL → stored file URL

  const g = garmentFor(pricing, garment);
  const designById = (id: string) => designs.find((d) => d.id === id);
  const srcOf = (l: Art) => (l.type === "gallery" ? designById(l.designId)?.image ?? "" : l.src);
  const nameOf = (l: Art) =>
    l.type === "gallery"
      ? designById(l.designId)?.name ?? "Design"
      : l.type === "upload"
        ? `Your upload (${l.name})`
        : `Text: “${l.text.trim().replace(/\n/g, " / ")}”`;
  const designPriceOf = (l: Art) => (l.type === "gallery" ? designById(l.designId)?.price ?? 0 : 0);

  // Which piece each design is on, and its placement relative to that piece.
  const placed = useMemo(
    () =>
      layers.map((layer) => {
        // Only areas the admin still offers print.
        const loc = locations.find((l) => l.id === layer.area);
        return { layer, loc, placement: loc ? toPlacement(loc, layer.box) : null };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layers, pricing, shape]
  );
  const printed = placed.filter((p): p is { layer: Layer; loc: PrintLocation; placement: PrintPlacement } => !!p.loc);
  const offGarment = placed.length - printed.length;

  const areasUsed = locations.filter((l) => printed.some((p) => p.loc.id === l.id));
  const designFees = printed.reduce((s, p) => s + designPriceOf(p.layer), 0);
  const unitPrice =
    pricing.garment[g.slug] + areasUsed.reduce((s, l) => s + pricing.location[l.id], 0) + designFees;

  // Re-projecting decals onto the 3D model is heavy, so while the customer
  // drags on the guide the 3D preview catches up a few times a second.
  const throttled = useThrottled(printed, 120);
  const viewerPrints = useMemo(
    () =>
      throttled
        .map((p) => ({
          id: p.layer.id,
          location: p.loc.id,
          src: srcOf(p.layer),
          placement: p.placement,
          aspect: p.layer.aspect,
          // Uploads print exactly as edited, so the preview mustn't hide their background
          knockout: p.layer.type !== "upload",
        }))
        .filter((p) => p.src && shapeKnown),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [throttled, shapeKnown]
  );

  // Cover the 3D view until the shirt and the design are fully loaded, so
  // half-loaded states never show. Gives up after 12s so it can't get stuck.
  const [previewReady, setPreviewReady] = useState(false);
  const markPreviewReady = useCallback(() => setPreviewReady(true), []);
  useEffect(() => {
    const t = setTimeout(() => setPreviewReady(true), 12000);
    return () => clearTimeout(t);
  }, []);
  const waitingForPrint = !shapeKnown || (!!initialDesign && layers.length > 0 && viewerPrints.length === 0);
  const guideLayers = layers.map((l) => ({ id: l.id, src: srcOf(l), box: l.box, aspect: l.aspect, area: l.area, image: l.type !== "text" }));

  const sel = layers.find((l) => l.id === selected) ?? null;
  const selPiece = sel ? locations.find((l) => l.id === sel.area) : undefined;

  const focus = (v: PrintView, dist?: number, aim?: number) => setView((cur) => ({ name: v, n: cur.n + 1, dist, aim }));
  /** Turns the 3D garment to a print area and zooms in on it (and briefly outlines it if it's empty) */
  const focusArea = (loc: PrintLocation) => {
    // Aim at the area's centre, so small areas high up (upper back) aren't cut off
    focus(loc.view, zoomFor(loc), loc.top + loc.inches.h / 2);
    setHint(true);
  };

  // Every change keeps the design inside its print area.
  const updateLayer = (id: string, patch: Partial<Layer>) =>
    setLayers((prev) => prev.map((l) => (l.id === id ? refit({ ...l, ...patch } as Layer, shape) : l)));

  // One image per print area (text can go anywhere, also over an image).
  const isImage = (l: Art) => l.type !== "text";
  const imageIn = (areaId: string, except?: string) => layers.find((l) => isImage(l) && l.area === areaId && l.id !== except);

  /** Moves a design to another print area, sized to fit it. */
  const moveToArea = (l: Layer, loc: PrintLocation) => {
    if (l.area === loc.id) return;
    if (isImage(l) && imageIn(loc.id, l.id)) return;
    updateLayer(l.id, { area: loc.id, box: toGuideBox(loc, newPlacement(loc, l.aspect)) });
    if (loc.view !== view.name) focus(loc.view);
  };

  /** Adds a design to the chosen print area (by default the main area of the side being viewed). */
  // With no area picked, the next design goes on the main area of the side
  // being viewed if it's free, otherwise the first free area.
  const viewArea = locations.find((l) => l.id === AREA_FOR_VIEW[view.name]) ?? locations[0];
  const addTarget =
    locations.find((l) => l.id === addTo) ??
    (!imageIn(viewArea.id) ? viewArea : locations.find((l) => !imageIn(l.id)) ?? viewArea);
  const addLayer = (art: Art, aspect = 1) => {
    const loc = addTarget;
    if (loc.view !== view.name) focus(loc.view);
    const layer = { ...art, id: newId(), area: loc.id, aspect, box: toGuideBox(loc, newPlacement(loc, aspect)) } as Layer;
    if (!isImage(art)) {
      setLayers((prev) => [...prev, layer]);
      setSelected(layer.id);
      return;
    }
    // An image replaces the one already on this area…
    const old = imageIn(loc.id);
    setLayers((prev) => [...prev.filter((l) => l.id !== old?.id), layer]);
    setSelected(layer.id);
    // …and the picker moves on to the next free area for the next image.
    const i = locations.findIndex((l) => l.id === loc.id);
    const order = [...locations.slice(i + 1), ...locations.slice(0, i)];
    const next = order.find((l) => !layers.some((x) => x.id !== old?.id && isImage(x) && x.area === l.id));
    if (next) setAddTo(next.id);
  };

  // Add → Text: show the text being typed on the shirt before it's added.
  const typing = panel === "add" && tab === "text" ? newText.trim() : "";
  const [typed, setTyped] = useState<{ src: string; aspect: number } | null>(null);
  useEffect(() => {
    if (!typing) return;
    let gone = false;
    const t = setTimeout(async () => {
      const out = await renderTextArt(typing, newTextStyle(color));
      if (!gone) setTyped(out);
    }, 150);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [typing, color]);
  const basePrints = useMemo(
    () =>
      typing && typed
        ? [
            ...viewerPrints,
            {
              id: "typing-preview",
              location: addTarget.id,
              src: typed.src,
              placement: newPlacement(addTarget, typed.aspect),
              aspect: typed.aspect,
            },
          ]
        : viewerPrints,
    [viewerPrints, typing, typed, addTarget]
  );
  // Where the next design goes, outlined on the 3D garment — only while that
  // area is still empty (a design already there shows the spot itself).
  // Shown after the visitor picks the area, gone once they rotate or zoom the
  // garment. Hidden in the order preview snapshot, the showcase and its video.
  const outlineArea =
    // Studio only: the product page just zooms to the designs that are there
    !editorOpen || !hint || !addTo || status === "adding" || showcase || recording || panel !== "add" || layers.some((l) => l.area === addTarget.id)
      ? null
      : addTarget;
  const outlineOnDark = readableOn(color) === "#ffffff";
  const outlineKey = outlineArea ? `${outlineArea.inches.w}x${outlineArea.inches.h}` : "";
  const outlineSrc = useMemo(
    () => (outlineKey && typeof document !== "undefined" ? drawAreaOutline(outlineArea!.inches, outlineOnDark) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [outlineKey, outlineOnDark]
  );
  const shirtPrints = useMemo(
    () =>
      outlineArea && outlineSrc
        ? [
            {
              id: "area-outline",
              location: outlineArea.id,
              src: outlineSrc,
              placement: { x: 0.5, y: 0.5, w: 1, rotation: 0 },
              aspect: outlineArea.inches.w / outlineArea.inches.h,
              knockout: false,
            },
            ...basePrints,
          ]
        : basePrints,
    [basePrints, outlineArea, outlineSrc]
  );
  const guidePreview = useMemo(
    () =>
      typing && typed
        ? {
            id: "typing-preview",
            src: typed.src,
            aspect: typed.aspect,
            area: addTarget.id,
            box: toGuideBox(addTarget, newPlacement(addTarget, typed.aspect)),
          }
        : undefined,
    [typing, typed, addTarget]
  );

  const removeLayer = (id: string) => {
    setLayers((prev) => prev.filter((l) => l.id !== id));
    if (selected === id) setSelected(null);
  };

  const duplicateLayer = (l: Layer) => {
    const nudge = (getLocation(l.area, shape)?.rect.w ?? 200) * 0.08;
    const copy = refit({ ...l, id: newId(), box: { ...l.box, cx: l.box.cx + nudge, cy: l.box.cy + nudge } } as Layer, shape);
    setLayers((prev) => [...prev, copy]);
    setSelected(copy.id);
  };

  /** Moves a design one step up (in front) or down (behind) in the stack. */
  const reorderLayer = (id: string, dir: 1 | -1) =>
    setLayers((prev) => {
      const i = prev.findIndex((l) => l.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const selectLayer = (id: string | null) => {
    setSelected(id);
    const l = layers.find((x) => x.id === id);
    const loc = l && getLocation(l.area, shape);
    // Turn and zoom the 3D garment to the design, aiming at where it sits
    if (l && loc) focus(loc.view, zoomFor(loc), loc.top + toPlacement(loc, l.box).y * loc.inches.h);
    // The left panel stays where it is (usually "Add design", so adding the
    // next design is one tap away); the selection bar under the guide opens Edit.
  };

  /** Clicking away from the design (colour, size, summary…) lets go of it and goes back to adding. */
  const releaseSelection = () => {
    setAddTo(null);
    setHint(false);
    if (!selected) return;
    setSelected(null);
    if (panel === "designs") setPanel("add");
  };

  // Re-render text designs shortly after their text, font or colour changes.
  const textSig = layers.map((l) => (l.type === "text" ? `${l.id}:${textKey(l)}` : "")).join(",");
  useEffect(() => {
    const stale = layers.filter(
      (l): l is Extract<Layer, { type: "text" }> => l.type === "text" && l.rendered !== textKey(l)
    );
    if (!stale.length) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      const done = await Promise.all(
        stale.map(async (l) => [l.id, { key: textKey(l), out: await renderTextArt(l.text, l.style) }] as const)
      );
      if (cancelled) return;
      const results = new Map(done);
      setLayersSilently((prev) =>
        prev.map((l) => {
          const r = results.get(l.id);
          if (!r || l.type !== "text" || textKey(l) !== r.key) return l;
          return r.out ? refit({ ...l, src: r.out.src, aspect: r.out.aspect, rendered: r.key }, shape) : { ...l, rendered: r.key };
        })
      );
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textSig]);

  const addText = async (initial = "YOUR TEXT") => {
    const style = newTextStyle(color);
    const out = await renderTextArt(initial, style);
    if (!out) return;
    addLayer({ type: "text", src: out.src, text: initial, style, rendered: textArtKey(initial, style) }, out.aspect);
  };

  // ?mode=text&text=… (from the homepage playground) starts with that text on the front.
  const startText = useRef(mode === "text" ? params.get("text")?.slice(0, 80) : null);
  useEffect(() => {
    if (!startText.current) return;
    const t = startText.current;
    startText.current = null;
    addText(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFile = async (file?: File) => {
    if (!file) return;
    setUploadError("");
    if (file.size > 15 * 1024 * 1024) return setUploadError("Please choose an image under 15 MB.");
    try {
      const { src } = await fileToPng(file);
      // Crop and remove the background before it goes on the shirt
      setArtEditor({ src, name: file.name });
    } catch (e) {
      setUploadError((e as Error).message);
    }
  };

  // Full-page editor: lock page scroll; Delete removes the selected design.
  useEffect(() => {
    if (!editorOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [editorOpen]);

  useEffect(() => {
    if (!editorOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }
      if (!selected) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removeLayer(selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorOpen, selected, layers]);

  // ── Draft: designs started from a blank shirt survive a refresh ──────────
  // (Store-design links always open that design instead.)
  const draftable = !productPage && !initialDesign && !params.get("text");
  const [restored, setRestored] = useState(false);
  const draftLoaded = useRef(false);
  const restoreDraft = () => {
    let d: Draft | null = null;
    try {
      d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    } catch {
      d = null;
    }
    if (!d?.layers?.length) return;
    const ok = d.layers.filter((l) => getLocation(l.area) && (l.type !== "gallery" || designById(l.designId)));
    if (!ok.length) return;
    // Text is re-rendered from its settings (images aren't saved for text).
    const layersBack = ok.map((l) => (l.type === "text" ? { ...l, rendered: "" } : l));
    hist.current.auto.add(layersBack);
    setLayers(layersBack);
    const draftGarment = garments.some((x) => x.slug === d!.garment) ? d.garment : garment;
    setGarment(draftGarment);
    setColor(colorFor(pricing, draftGarment, d.color));
    if (SIZES.includes(d.size)) setSize(d.size);
    if (d.qty > 0) setQty(Math.min(500, d.qty));
    setPanel("add");
    setRestored(true);
  };
  useEffect(() => {
    if (!draftable || draftLoaded.current) return;
    draftLoaded.current = true;
    // Saved drafts only exist in the browser, so they're read after mount.
    const t = setTimeout(() => restoreDraft(), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!draftable || !draftLoaded.current) return;
    const t = setTimeout(() => {
      try {
        if (!layers.length) return localStorage.removeItem(DRAFT_KEY);
        // Text is re-rendered on restore; an upload keeps only its edited image
        const slim = layers.map((l) =>
          l.type === "text" ? { ...l, src: "" } : l.type === "upload" ? { ...l, original: undefined, edit: undefined } : l
        );
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ garment, color, size, qty, layers: slim } satisfies Draft));
      } catch {
        // storage full (big uploads) or blocked — the draft is a convenience
      }
    }, 800);
    return () => clearTimeout(t);
  }, [draftable, layers, garment, color, size, qty]);
  const startOver = () => {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {}
    setLayers([]);
    setSelected(null);
    setRestored(false);
    setPanel("add");
  };

  const handleAdd = async () => {
    setStatus("adding");
    setError("");
    try {
      const charged = new Set<string>();
      const specs: PrintSpec[] = [];
      for (const { layer, loc, placement } of printed) {
        let artworkUrl: string;
        if (layer.type === "gallery") {
          artworkUrl = designById(layer.designId)!.image;
        } else {
          // Artwork that's already uploaded (e.g. a cart item being edited) is reused as is
          artworkUrl = !layer.src.startsWith("data:")
            ? layer.src
            : uploadedUrls.current.get(layer.src) ?? (await uploadImage(layer.src, "artwork"));
          uploadedUrls.current.set(layer.src, artworkUrl);
        }
        const areaFee = charged.has(loc.id) ? 0 : pricing.location[loc.id];
        charged.add(loc.id);
        specs.push({
          location: loc.id,
          placement,
          aspect: layer.aspect,
          designType: layer.type,
          designId: layer.type === "gallery" ? layer.designId : undefined,
          designName: nameOf(layer),
          artworkUrl,
          price: areaFee + designPriceOf(layer),
          v: PLACEMENT_VERSION,
        });
      }
      let previewUrl: string | undefined;
      // Let the 3D view redraw without the print-area outline first
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const canvas = viewerRef.current?.querySelector("canvas");
      if (canvas) {
        try {
          previewUrl = await uploadImage(canvas.toDataURL("image/webp", 0.85), "preview");
        } catch {
          // the preview is a nice-to-have
        }
      }
      // Editing a cart item: this replaces it (removed first, so it isn't merged into itself)
      if (editing.current) {
        removeItem(editing.current);
        editing.current = null;
      }
      addItem({
        garment: g.slug,
        garmentLabel: g.label,
        color,
        colorLabel: colorLabel(color, colors),
        size,
        qty,
        unitPrice,
        prints: specs,
        previewUrl,
      });
      setStatus("added");
      setTimeout(() => setStatus("idle"), 2000);
      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch {}
    } catch (e) {
      setError((e as Error).message || "Something went wrong — please try again.");
      setStatus("error");
    }
  };

  const fixed = printed.length === 1 && layers.length === 1 ? printed[0] : null;
  const fixedSpot = fixed ? fixedPrintFor(locations.map((l) => l.id), fixed.layer.aspect, shape) : fixedPrint;
  const isFixedStorePrint =
    !!fixed &&
    fixed.layer.type === "gallery" &&
    fixed.loc.id === fixedSpot.location &&
    Math.abs(fixed.placement.x - fixedSpot.placement.x) < 1e-6 &&
    Math.abs(fixed.placement.y - fixedSpot.placement.y) < 1e-6 &&
    Math.abs(fixed.placement.w - fixedSpot.placement.w) < 1e-6 &&
    fixed.placement.rotation === 0;

  const artEditorEl =
    artEditor &&
    createPortal(
      <ArtworkEditor
        key={`${artEditor.layerId ?? "new"}:${artEditor.src.length}`}
        src={artEditor.src}
        name={artEditor.name}
        initial={artEditor.initial}
        shirtColor={color}
        onCancel={() => setArtEditor(null)}
        onApply={({ src, aspect, edit }) => {
          const { layerId, src: original, name } = artEditor;
          if (layerId) updateLayer(layerId, { src, aspect, original, edit } as Partial<Layer>);
          else addLayer({ type: "upload", src, name, original, edit }, aspect);
          setArtEditor(null);
          // A new upload keeps the "Add design" panel open for the next one;
          // the selection bar under the guide opens its size controls.
        }}
      />,
      document.body
    );

  /** `onLight`: on a white panel, so hover goes dark instead of white */
  const addButtonFor = (onLight = false) => (
    <button
      onClick={handleAdd}
      disabled={status === "adding"}
      className={`flex items-center justify-center gap-2 bg-lime text-ink font-semibold px-6 py-3.5 rounded-full transition-colors disabled:opacity-60 ${
        onLight ? "w-full hover:bg-ink hover:text-lime" : "hover:bg-white"
      }`}
    >
      {status === "adding" ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin" /> Adding…
        </>
      ) : status === "added" ? (
        <>
          <Check className="w-4 h-4" /> Added to cart
        </>
      ) : (
        <>
          <ShoppingBag className="w-4 h-4" /> Add to cart · {formatPrice(unitPrice * qty)}
        </>
      )}
    </button>
  );
  const addButton = addButtonFor();

  // Phones (and full screen on any device): pill to switch between 3D and the flat guide.
  const stageSwitch = (
    <div
      className={`${full ? "" : "lg:hidden"} absolute left-3 bottom-3 lg:left-4 lg:bottom-4 z-20 flex rounded-full bg-black/55 backdrop-blur p-1 text-[11px] font-semibold`}
    >
      {(
        [
          ["3d", "3D", Box],
          ["guide", "Guide", LayoutGrid],
        ] as const
      ).map(([id, label, Icon]) => (
        <button
          key={id}
          onClick={() => setStage(id)}
          aria-pressed={stage === id}
          className={`flex items-center gap-1 rounded-full px-3 py-1.5 ${stage === id ? "bg-paper text-ink" : "text-paper/80"}`}
        >
          <Icon className="w-3.5 h-3.5" /> {label}
        </button>
      ))}
    </div>
  );

  // The interactive position guide (the guide panel, and the mini one in full-screen 3D)
  const positionGuide = (
    <PositionGuide
      locations={locations}
      color={color}
      layers={guideLayers}
      preview={guidePreview}
      activeArea={selPiece?.id}
      selected={selected}
      onSelect={selectLayer}
      garment={garmentModel(g.slug)}
      onChange={(id, box) => updateLayer(id, { box })}
      onMoveArea={(id, area, box) => {
        const loc = getLocation(area, shape);
        if (!loc) return;
        const moved = layers.find((l) => l.id === id);
        updateLayer(id, { area, box });
        setSelected(id);
        focus(loc.view, zoomFor(loc), loc.top + toPlacement(loc, box).y * loc.inches.h);
        // The area it left is free again: point "Adding here" at it
        if (moved && isImage(moved) && !imageIn(moved.area, id)) setAddTo(moved.area);
      }}
      onAspect={(id, aspect) =>
        setLayersSilently((prev) =>
          prev.map((l) => (l.id === id && Math.abs(l.aspect - aspect) > 0.001 ? refit({ ...l, aspect } as Layer, shape) : l))
        )
      }
    />
  );

  // The selected design, under the guide: edit it or remove it without leaving "Add design"
  const selectionBar = (cls: string) =>
    sel && (
      <div className={`items-center gap-2 rounded-2xl bg-ink text-paper pl-3 pr-1.5 py-1.5 ${cls}`}>
        <span className="min-w-0 flex-1 text-xs leading-tight">
          <span className="block font-semibold truncate">{nameOf(sel)}</span>
          <span className="block text-paper/60">{selPiece?.label ?? "Not printed"} · selected</span>
        </span>
        <button
          onClick={() => {
            // The edit tools are in the side panel, so leave full screen first
            setFull(false);
            setEditorOpen(true);
            setPanel("designs");
          }}
          className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-lime text-ink text-xs font-semibold px-3 py-2 hover:bg-white transition-colors"
        >
          <Pencil className="w-3.5 h-3.5" /> Edit size & style
        </button>
        <button onClick={() => removeLayer(sel.id)} aria-label="Remove design" title="Remove" className="shrink-0 p-2 rounded-full hover:bg-white/10">
          <Trash2 className="w-4 h-4" />
        </button>
        <button onClick={releaseSelection} aria-label="Done with this design" title="Done" className="shrink-0 p-2 rounded-full hover:bg-white/10">
          <X className="w-4 h-4" />
        </button>
      </div>
    );

  // Full screen on/off — top-right of the 3D view, and of the guide on phones
  const fullButton = (dark: boolean) => (
    <button
      onClick={() => setFull((f) => !f)}
      aria-pressed={full}
      aria-label={full ? "Exit full screen" : "Full screen"}
      title={full ? "Exit full screen (Esc)" : "Full screen"}
      className={`absolute right-3 top-3 z-20 lg:right-4 lg:top-4 ${stageButton(dark, false)}`}
    >
      {full ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
    </button>
  );

  // Full-screen 3D on desktop: a floating guide to move designs while watching the shirt —
  // large by default, can be made compact or tucked away
  const floatingGuide =
    full &&
    (fullGuide === "hidden" ? (
              <button
                onClick={() => setFullGuide("large")}
                className="hidden lg:inline-flex absolute left-4 top-4 z-20 items-center gap-2 rounded-full bg-white text-ink pl-3 pr-4 py-2 text-xs font-semibold shadow-2xl hover:bg-lime transition-colors"
              >
                <LayoutGrid className="w-4 h-4" /> Show position guide
              </button>
            ) : (
              <div
                className={`hidden lg:flex flex-col absolute left-4 top-4 z-20 max-h-[calc(100%-6rem)] rounded-3xl bg-white/95 backdrop-blur text-ink shadow-2xl ${
                  fullGuide === "large" ? "w-[min(40vw,600px)]" : "w-80"
                }`}
              >
                <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
                  <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-muted">Position guide · {g.label}</p>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setFullGuide(fullGuide === "large" ? "small" : "large")}
                      title={fullGuide === "large" ? "Make it smaller" : "Make it bigger"}
                      aria-label={fullGuide === "large" ? "Make the guide smaller" : "Make the guide bigger"}
                      className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-paper"
                    >
                      {fullGuide === "large" ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                    </button>
                    <button
                      onClick={() => setFullGuide("hidden")}
                      title="Hide the guide"
                      aria-label="Hide the guide"
                      className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-paper"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <div className="min-h-0 overflow-y-auto px-4 pb-4">
                  {positionGuide}
                  <p className="text-[11px] text-muted text-center mt-2">
                    {sel ? "Drag to move · drag onto another area to move it · corners resize" : "Drag a design to move it · drop it on another area"}
                  </p>
                  {selectionBar("flex mt-3")}
                </div>
              </div>
            ));

  const viewer = (dark: boolean) => {
    const pillAreas = editorOpen ? locations : locations.filter((l) => layers.some((x) => x.area === l.id));
    return (
    <div ref={viewerRef} className="absolute inset-0">
      {/* Dark stage: a soft pool of light behind the garment and a glow on the
          floor under it, so even a black tee stands out */}
      {dark && (
        <div
          aria-hidden
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              "radial-gradient(ellipse 48% 42% at 50% 46%, rgba(255,255,255,0.16), rgba(255,255,255,0.05) 55%, transparent 75%), radial-gradient(ellipse 30% 6% at 50% 82%, rgba(255,255,255,0.10), transparent 100%)",
          }}
        />
      )}
      <TShirtViewer
        model={garmentModel(g.slug)}
        studio
        showcase={showcase}
        onShowcaseEnd={() => setShowcase(0)}
        color={color}
        prints={shirtPrints}
        view={view.name}
        viewNonce={view.n}
        viewDistance={view.dist ?? null}
        viewAimIn={view.aim ?? null}
        onInteract={() => {
          // Rotating or zooming lets go of the picked print area
          setHint(false);
          setAddTo(null);
        }}
        autoRotate={false}
        onReady={waitingForPrint ? undefined : markPreviewReady}
      />
      <PreviewCover dark={dark} hidden={previewReady} />
      {/* Phones spin the shirt by dragging (and it turns to the chosen print area), so these are desktop-only */}
      {/* Print areas: pick one to zoom the 3D garment to it (and add the next design there).
          The product page only offers areas that have a design. */}
      {(dark || pillAreas.length > 0) && (
      <div className="hidden lg:flex absolute top-4 left-1/2 -translate-x-1/2 z-10 gap-1.5 flex-wrap justify-center max-w-[calc(100%-7rem)]">
        <button
          onClick={() => {
            focus("front", HOME_ZOOM);
            setAddTo(null);
            setHint(false);
            setSelected(null);
          }}
          title="Show the whole garment"
          className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition-colors ${
            dark ? "bg-white/5 border-white/15 hover:border-white/50" : "bg-white/90 border-line hover:border-ink"
          }`}
        >
          Whole
        </button>
        {pillAreas.map((l) => {
          const on = (sel ? sel.area : addTo) === l.id;
          const filled = layers.some((x) => x.area === l.id);
          return (
            <button
              key={l.id}
              onClick={() => {
                setSelected(null);
                setAddTo(l.id);
                setPanel("add");
                focusArea(l);
              }}
              title={`Zoom to the ${l.label.toLowerCase()} (${areaSize(l)})`}
              className={`inline-flex items-center gap-1.5 text-xs font-semibold pl-1.5 pr-3 py-1 rounded-full border transition-colors ${
                on
                  ? dark
                    ? "bg-paper text-ink border-paper"
                    : "bg-ink text-paper border-ink"
                  : dark
                    ? "bg-white/5 border-white/15 hover:border-white/50"
                    : "bg-white/90 border-line hover:border-ink"
              }`}
            >
              <span
                className={`w-4.5 h-4.5 rounded-full text-[10px] font-black flex items-center justify-center ${
                  filled ? "bg-lime text-ink" : "bg-[#c99700] text-white"
                }`}
              >
                {filled ? <Check className="w-2.5 h-2.5" strokeWidth={4} /> : PRINT_AREA_NUMBER(l)}
              </span>
              {l.label}
            </button>
          );
        })}
      </div>
      )}
      {/* Showcase: one cinematic camera move round the garment, and a clip of it to save */}
      <div className="absolute right-3 bottom-3 lg:right-4 lg:bottom-4 flex gap-1.5">
        <button
          onClick={() => setShowcase((n) => (n ? 0 : 1))}
          disabled={recording}
          aria-pressed={showcase > 0}
          aria-label={showcase ? "Stop showcase" : "Showcase"}
          title={showcase ? "Stop" : `Showcase — a ${SHOWCASE_SECONDS}-second cinematic look round the garment`}
          className={stageButton(dark, showcase > 0)}
        >
          {showcase ? <Square className="w-3.5 h-3.5" /> : <Clapperboard className="w-4 h-4" />}
        </button>
        <button
          onClick={saveShowcase}
          disabled={recording}
          aria-label={recording ? "Recording video" : "Save video"}
          title={recording ? "Recording…" : `Save the ${SHOWCASE_SECONDS}-second showcase as a video`}
          className={stageButton(dark, false)}
        >
          {recording ? <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" /> : <Download className="w-4 h-4" />}
        </button>
      </div>
      {/* Garment switcher: top on phones (the 3D/Guide toggle sits bottom-left), bottom on desktop */}
      {garments.length > 1 && editorOpen && (
        <div className="absolute inset-x-14 top-3 lg:inset-x-3 lg:top-auto lg:bottom-4 flex justify-center pointer-events-none">
          <div
            role="radiogroup"
            aria-label="Garment"
            className={`pointer-events-auto flex gap-1 max-w-full overflow-x-auto rounded-full p-1 backdrop-blur scrollbar-none ${
              dark ? "bg-white/10" : "bg-white/80 ring-1 ring-line"
            }`}
          >
            {garments.map((x) => {
              const on = garment === x.slug;
              return (
                <button
                  key={x.slug}
                  role="radio"
                  aria-checked={on}
                  onClick={() => pickGarment(x.slug)}
                  className={`shrink-0 whitespace-nowrap text-xs font-semibold px-3 py-1.5 rounded-full transition-colors ${
                    on
                      ? dark
                        ? "bg-paper text-ink"
                        : "bg-ink text-paper"
                      : dark
                        ? "text-paper/80 hover:bg-white/10"
                        : "text-ink/80 hover:bg-black/5"
                  }`}
                >
                  {x.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
  };

  const options = (
    <>
      <Section title="Garment">
        <div className="grid grid-cols-2 gap-2">
          {garments.map((x) => (
            <button
              key={x.slug}
              onClick={() => pickGarment(x.slug)}
              className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${
                garment === x.slug ? "border-ink bg-ink text-paper" : "border-line bg-white hover:border-ink/40"
              }`}
            >
              <p className="text-sm font-semibold">{x.label}</p>
              <p className={`text-xs ${garment === x.slug ? "text-paper/60" : "text-muted"}`}>
                {formatPrice(pricing.garment[x.slug])}
              </p>
            </button>
          ))}
        </div>
      </Section>
      <Section title={`Colour · ${colorLabel(color, colors)}`}>
        <div className="flex flex-wrap gap-2">
          {colors.map((c) => (
            <button
              key={c.hex}
              onClick={() => setColor(c.hex)}
              title={c.label}
              aria-label={c.label}
              className={`w-8 h-8 rounded-full border transition-transform ${
                color === c.hex ? "ring-2 ring-ink ring-offset-2 scale-105" : "border-black/15 hover:scale-105"
              }`}
              style={{ backgroundColor: c.hex }}
            />
          ))}
        </div>
      </Section>
      <Section title={`Size · ${size}${qty > 1 ? ` · ${qty} pcs` : ""}`} aside={<SizeChartButton garments={garments} garment={garment} />}>
        {/* Sizes and quantity on one row */}
        <div className="flex items-center gap-2">
          <div className="grid grid-cols-5 gap-1.5 flex-1 min-w-0">
            {SIZES.map((s) => (
              <button
                key={s}
                onClick={() => setSize(s)}
                aria-pressed={size === s}
                className={`h-10 rounded-xl text-sm font-semibold border transition-colors ${
                  size === s ? "bg-ink text-paper border-ink" : "bg-white border-line hover:border-ink/40"
                }`}
              >
                {s}
              </button>
            ))}
          </div>
          <span className="shrink-0 inline-flex items-center h-10 rounded-xl border border-line bg-white" title="Quantity">
            <button
              onClick={() => setQty((q) => Math.max(1, q - 1))}
              disabled={qty <= 1}
              className="w-8 h-full flex items-center justify-center rounded-l-xl hover:bg-paper disabled:opacity-30"
              aria-label="Decrease quantity"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="w-7 text-center font-semibold text-sm tabular-nums" aria-label={`Quantity ${qty}`}>
              {qty}
            </span>
            <button
              onClick={() => setQty((q) => Math.min(500, q + 1))}
              className="w-8 h-full flex items-center justify-center rounded-r-xl hover:bg-paper"
              aria-label="Increase quantity"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </span>
        </div>
      </Section>
    </>
  );

  const priceLines = (
    <div className="space-y-1.5 text-sm">
      <Row label={g.label} value={formatPrice(pricing.garment[g.slug])} />
      {areasUsed.map((l) => (
        <Row key={l.id} label={`${l.label} print`} value={`+${formatPrice(pricing.location[l.id])}`} />
      ))}
      {printed
        .filter((p) => designPriceOf(p.layer) > 0)
        .map((p) => (
          <Row key={p.layer.id} label={`Design: ${nameOf(p.layer)}`} value={`+${formatPrice(designPriceOf(p.layer))}`} />
        ))}
    </div>
  );

  // ── Product view: store design at its fixed spot (or a summary) ─────────
  /** Product page → the 3D studio with this design, garment, colour and size */
  const openStudio = (slug?: string) => {
    if (!productPage) return setEditorOpen(true);
    const q = new URLSearchParams({ garment, color, size });
    if (slug) q.set("design", slug);
    router.push(`/customize?${q}`);
  };

  /** Product page: puts another store design on the garment, in place */
  const swapDesign = (d: Design) => {
    const img = new Image();
    const apply = (aspect: number) => {
      const spot = fixedPrintFor(locations.map((l) => l.id), aspect, shape);
      const loc = getLocation(spot.location, shape)!;
      setLayersSilently(() => [
        { id: newId(), type: "gallery", designId: d.id, area: spot.location, aspect, box: toGuideBox(loc, spot.placement) } as Layer,
      ]);
      setSelected(null);
      const q = new URLSearchParams({ garment, color });
      window.history.replaceState(null, "", `/design/${d.slug}?${q}`);
    };
    img.onload = () => apply(img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1);
    img.onerror = () => apply(1);
    img.src = d.image;
  };

  /** Blank garment: the three ways to make it, each opening the studio there. `bar` = slim row under the 3D */
  const startCard = (bar: boolean) => (
    <div className={`relative overflow-hidden rounded-3xl bg-ink text-paper ${bar ? "p-3 pl-5 flex items-center gap-4 shadow-xl" : "p-5 sm:p-6"}`}>
      <div className="absolute -right-16 -top-20 w-60 h-60 rounded-full bg-lime/25 blur-3xl pointer-events-none" />
      <div className="relative shrink-0">
        <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-paper/50">Start here</p>
        <p className={`font-display font-bold ${bar ? "text-lg leading-tight" : "text-xl sm:text-2xl mt-1"}`}>How do you want to make it?</p>
      </div>
      <div className={`relative grid grid-cols-3 gap-2 ${bar ? "flex-1" : "mt-4"}`}>
        {(
          [
            ["store", "Pick a design", "From our drops", Images],
            ["upload", "Upload art", "Logo, drawing, photo", Upload],
            ["text", "Write text", "English or नेपाली", Type],
          ] as const
        ).map(([m, label, sub, Icon]) => (
          <button
            key={m}
            onClick={() => {
              setTab(m);
              setPanel("add");
              setEditorOpen(true);
            }}
            className={`group flex rounded-2xl border border-white/10 bg-white/5 text-left transition-colors hover:bg-lime hover:text-ink hover:border-lime ${
              bar ? "items-center gap-2.5 p-2" : "flex-col items-start gap-2 p-3"
            }`}
          >
            <span className="w-9 h-9 shrink-0 rounded-xl bg-lime text-ink flex items-center justify-center group-hover:bg-ink group-hover:text-lime transition-colors">
              <Icon className="w-4.5 h-4.5" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold leading-tight">{label}</span>
              <span className="block text-[11px] text-paper/50 group-hover:text-ink/60 mt-0.5 truncate">{sub}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );

  if (!editorOpen) {
    const single = isFixedStorePrint && fixed!.layer.type === "gallery" ? designById(fixed!.layer.designId) : null;
    const singleCategory = single ? categories.find((c) => c.slug === single.category)?.name ?? "Designs" : "";
    // Product page: the other prints in this design's category, to try on the same garment
    const related = productPage && single ? designs.filter((d) => d.category === single.category) : [];
    const printFee = pricing.location[fixedSpot.location] ?? 0;
    const printWhere = getLocation(fixedSpot.location, shape);
    const printWidth = (fixedSpot.placement.w * (printWhere?.inches.w ?? 13)).toFixed(0);
    return (
      <div>
        {/* Full-width hero on a soft gradient: the 3D garment, with everything to buy it in a floating card */}
        <section className="relative bg-linear-to-br from-white via-[#f3f6fa] to-[#d9e2ee]">
          <div className="absolute inset-0 grain opacity-50 pointer-events-none" />
          <div className="relative max-w-7xl mx-auto px-4 sm:px-6 py-4 lg:py-4 lg:flex lg:items-start lg:gap-8">
          {/* The 3D stage. "Full screen" here opens it as a large try-on window over the page,
              with the colour, size and the other prints to switch between. The wrappers stay in
              place in both modes (display: contents when closed) so the 3D view isn't rebuilt. */}
          <div
            className={
              full
                ? "fixed inset-0 z-[70] bg-ink/60 backdrop-blur-sm flex items-center justify-center p-2 sm:p-6 animate-in fade-in duration-200"
                : "relative h-[56vh] min-h-80 max-h-[520px] sm:h-[600px] sm:max-h-none lg:flex-1 lg:min-w-0 lg:sticky lg:top-20 lg:h-[calc(100vh-7rem)] lg:max-h-[860px] lg:min-h-[600px]"
            }
            onClick={full ? (e) => e.target === e.currentTarget && setFull(false) : undefined}
          >
            <div
              className={
                full
                  ? "relative w-full max-w-[1400px] h-[calc(100dvh-1rem)] sm:h-[calc(100dvh-3rem)] max-h-[920px] rounded-[2rem] bg-paper shadow-2xl overflow-hidden flex flex-col lg:flex-row animate-in zoom-in-95 duration-200"
                  : "contents"
              }
              role={full ? "dialog" : undefined}
              aria-modal={full || undefined}
              aria-label={full ? "Try on designs" : undefined}
            >
              <div className={full ? "relative flex-1 min-h-[45%] bg-white" : "absolute inset-0"}>
                {full && <div className="absolute inset-0 grain opacity-60 pointer-events-none" />}
                {viewer(false)}
                {fullButton(false)}
                {!full && !printed.length && (
                  <div className="hidden lg:block absolute z-10 bottom-4 left-1/2 -translate-x-1/2 w-[min(720px,calc(100%-6rem))]">
                    {startCard(true)}
                  </div>
                )}
              </div>
              {full && (
                <aside className="lg:w-[420px] shrink-0 max-h-[55%] lg:max-h-none flex flex-col bg-white border-t lg:border-t-0 lg:border-l border-line">
                  <div className="flex items-start justify-between gap-3 px-5 pt-5">
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-muted">{singleCategory || "Your design"} · {g.label}</p>
                      <h2 className="font-display text-2xl font-bold tracking-tight truncate mt-0.5">
                        {single ? single.name : `Your ${g.label.toLowerCase()}`}
                      </h2>
                      <p className="font-display text-xl font-bold mt-1">{formatPrice(unitPrice * qty)}</p>
                    </div>
                    <button
                      onClick={() => setFull(false)}
                      aria-label="Close"
                      className="shrink-0 w-10 h-10 rounded-full bg-paper flex items-center justify-center hover:bg-line"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
                    {/* The artwork itself, big, next to how it looks on the garment */}
                    {single ? (
                      <div>
                        <p className="text-[11px] font-bold uppercase tracking-widest text-muted mb-2">The print</p>
                        <div className="rounded-2xl bg-paper p-4">
                          {/* eslint-disable-next-line @next/next/no-img-element -- admin-uploaded images */}
                          <img src={single.image} alt={single.name} className="w-full max-h-72 object-contain mx-auto" />
                        </div>
                        <p className="text-xs text-muted mt-2">
                          {printWhere?.label} · {printWidth}″ wide · {g.fabric}
                        </p>
                      </div>
                    ) : (
                      printed.length > 0 && (
                        <ul className="space-y-1 text-sm">
                          {printed.map((p) => (
                            <li key={p.layer.id} className="truncate">
                              <span className="font-semibold">{p.loc.label}:</span> {nameOf(p.layer)}
                            </li>
                          ))}
                        </ul>
                      )
                    )}
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-widest text-muted mb-2">Colour · {colorLabel(color, colors)}</p>
                      <div className="flex flex-wrap gap-2">
                        {colors.map((c) => (
                          <button
                            key={c.hex}
                            onClick={() => setColor(c.hex)}
                            title={c.label}
                            aria-label={c.label}
                            className={`w-8 h-8 rounded-full border transition-transform ${
                              color === c.hex ? "ring-2 ring-ink ring-offset-2 scale-105" : "border-black/15 hover:scale-105"
                            }`}
                            style={{ backgroundColor: c.hex }}
                          />
                        ))}
                      </div>
                    </div>
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-widest text-muted mb-2">Size</p>
                      <div className="flex items-center gap-1.5">
                        {SIZES.map((sz) => (
                          <button
                            key={sz}
                            onClick={() => setSize(sz)}
                            className={`flex-1 h-9 rounded-xl text-xs font-semibold border transition-colors ${
                              size === sz ? "bg-ink text-paper border-ink" : "bg-white border-line hover:border-ink/40"
                            }`}
                          >
                            {sz}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="px-5 pb-5 pt-3 border-t border-line flex items-center gap-2">
                    <button
                      onClick={handleAdd}
                      disabled={status === "adding"}
                      className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-lime text-ink font-semibold text-sm py-3.5 hover:bg-ink hover:text-lime transition-colors disabled:opacity-60"
                    >
                      {status === "adding" ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : status === "added" ? (
                        <Check className="w-4 h-4" />
                      ) : (
                        <ShoppingBag className="w-4 h-4" />
                      )}
                      {status === "added" ? "Added to cart" : `Add to cart · ${formatPrice(unitPrice * qty)}`}
                    </button>
                    <button
                      onClick={() => {
                        setFull(false);
                        openStudio(single?.slug);
                      }}
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-ink/20 px-4 py-3.5 text-sm font-semibold hover:border-ink"
                    >
                      <Pencil className="w-4 h-4" /> Customize
                    </button>
                  </div>
                </aside>
              )}
            </div>
          </div>

          {/* The floating card: grows with its content (the page scrolls, the garment stays in view) */}
          <div className="relative mt-4 lg:mt-0 lg:w-[420px] lg:shrink-0 space-y-5 lg:space-y-4 p-5 sm:p-6 rounded-3xl border border-white bg-white/85 backdrop-blur-xl shadow-[0_24px_60px_-24px_rgba(15,23,42,0.35)]">
            <div>
              {single ? (
                <nav aria-label="Breadcrumb" className="text-xs font-semibold uppercase tracking-widest text-muted">
                  <Link href="/shop" className="hover:text-ink">
                    Shop
                  </Link>
                  <span className="mx-1.5">/</span>
                  <Link href={`/shop?category=${single.category}`} className="hover:text-ink">
                    {singleCategory}
                  </Link>
                </nav>
              ) : (
                <p className="text-xs font-semibold uppercase tracking-widest text-muted">Your design</p>
              )}
              <div className="flex items-baseline justify-between gap-3 mt-1">
                <h1 className="font-display text-3xl font-bold tracking-tight min-w-0">
                  {single ? single.name : `${layers.length ? "Your custom" : "Design your own"} ${g.label.toLowerCase()}`}
                </h1>
                {(productPage || printed.length > 0) && (
                  <span className="font-display text-2xl font-bold shrink-0">{formatPrice(unitPrice)}</span>
                )}
              </div>
              {single?.description ? (
                <p className={`text-muted mt-2 text-sm ${productPage ? "line-clamp-2" : ""}`}>{single.description}</p>
              ) : (
                !single &&
                !printed.length && (
                  <p className="text-sm text-muted mt-1.5">{g.fabric} · no minimum order</p>
                )
              )}
              <p className={`mt-4 flex items-baseline gap-2 ${productPage || printed.length ? "hidden" : ""}`}>
                <span className="font-display text-3xl font-bold">{formatPrice(unitPrice)}</span>
                {!single && !printed.length && (
                  <span className="text-sm text-muted">
                    blank · prints from {formatPrice(Math.min(...locations.map((l) => pricing.location[l.id] ?? 0)))} per area
                  </span>
                )}
              </p>
            </div>

            {!single && !printed.length ? (
              <div className="lg:hidden">{startCard(false)}</div>
            ) : (
            <div className="rounded-2xl bg-paper p-2.5 text-sm">
              {single && productPage ? (
                <div className="flex items-center gap-3">
                  <span className="w-12 h-12 shrink-0 rounded-xl bg-white border border-line overflow-hidden">
                    {/* eslint-disable-next-line @next/next/no-img-element -- admin-uploaded images */}
                    <img src={single.image} alt={single.name} className="w-full h-full object-contain p-1.5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[11px] font-bold uppercase tracking-widest text-muted">The print</span>
                    <span className="block font-semibold">
                      {printWhere?.label} · {printWidth}″ wide
                    </span>
                    <span className="block text-xs text-muted">Elsewhere, bigger or with your name? Customize it.</span>
                  </span>
                </div>
              ) : single ? (
                <p>
                  <span className="font-semibold">Print:</span>{" "}
                  {fixedSpot.location === "front" || fixedSpot.location === "back"
                    ? `${getLocation(fixedSpot.location, shape)?.label.toLowerCase()} (${areaSize(getLocation(fixedSpot.location, shape)!)} area), ${(fixedSpot.placement.w * (getLocation(fixedSpot.location, shape)?.inches.w ?? 13)).toFixed(1)}″ wide, centred, top edge ${FIXED_PRINT_SPEC.topIn}″ below the shoulder line.`
                    : `${getLocation(fixedSpot.location, shape)?.label.toLowerCase()}, centred.`}
                </p>
              ) : printed.length ? (
                <ul className="space-y-1">
                  {printed.map((p) => (
                    <li key={p.layer.id} className="truncate">
                      <span className="font-semibold">{p.loc.label}:</span> {nameOf(p.layer)}
                    </li>
                  ))}
                </ul>
              ) : null}
              {!productPage && (
                <button
                  onClick={() => openStudio(single?.slug)}
                  className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold border-b-2 border-ink pb-0.5 hover:text-flame hover:border-flame"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  {single ? "Customize — move it, resize it, add text or more prints" : "Edit in the studio"}
                </button>
              )}
            </div>
            )}


            <div className="space-y-5">{options}</div>

            <div className="rounded-2xl bg-ink text-paper p-5 lg:p-4">

              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">
                    Total{qty > 1 && <span className="text-paper/50 font-normal"> · {formatPrice(unitPrice)} × {qty}</span>}
                  </span>
                  {(
                    <span className="block text-[11px] text-paper/50 truncate">
                      {g.label} {formatPrice(pricing.garment[g.slug])}
                      {areasUsed.map((l) => ` + ${l.label.toLowerCase()} print ${formatPrice(pricing.location[l.id])}`).join("")}
                      {designFees > 0 && ` + design ${formatPrice(designFees)}`}
                    </span>
                  )}
                </span>
                <span className="font-display text-2xl font-bold shrink-0">{formatPrice(unitPrice * qty)}</span>
              </div>
              <div className="hidden lg:flex flex-col gap-2 mt-3">
                {addButton}
                <button
                  onClick={() => openStudio(single?.slug)}
                  className="inline-flex items-center justify-center gap-2 rounded-full border border-paper/25 py-3 text-sm font-semibold hover:bg-paper hover:text-ink transition-colors"
                >
                  <Pencil className="w-4 h-4" /> {productPage ? "Customize in 3D studio" : "Back to the studio"}
                </button>
              </div>
              {error && <p className="text-xs text-red-300 mt-3 text-center">{error}</p>}
              <p className="mt-3 flex items-center justify-center gap-x-3 gap-y-1 flex-wrap text-[11px] text-paper/60">
                <span className="inline-flex items-center gap-1.5">
                  <PhoneCall className="w-3.5 h-3.5 text-lime" /> We confirm by phone first
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Truck className="w-3.5 h-3.5 text-lime" /> Free delivery over {formatPrice(FREE_SHIPPING_FROM)}
                </span>
              </p>
            </div>
          </div>
          </div>
        </section>

        {related.length > 1 && (
          <section className="max-w-7xl mx-auto px-4 sm:px-6 mt-12 mb-6">
            <div className="flex items-end justify-between gap-4 mb-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-muted">Try another</p>
                <h2 className="font-display text-2xl md:text-3xl font-bold tracking-tight mt-1">More from {singleCategory}</h2>
              </div>
              <Link href={`/shop?category=${single!.category}`} className="text-sm font-semibold border-b-2 border-ink pb-0.5 hover:text-flame hover:border-flame shrink-0">
                See all
              </Link>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {related.map((d) => {
                const on = d.id === single!.id;
                return (
                  <button
                    key={d.id}
                    onClick={() => {
                      if (on) return;
                      swapDesign(d);
                      if (window.innerWidth < 1024) window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                    aria-pressed={on}
                    className={`group text-left rounded-2xl bg-white border p-2 transition-all ${
                      on ? "border-ink ring-2 ring-ink" : "border-line hover:border-ink/40 hover:-translate-y-0.5"
                    }`}
                  >
                    <span className="block aspect-square rounded-xl bg-paper overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element -- admin-uploaded images */}
                      <img src={d.image} alt={d.name} loading="lazy" className="w-full h-full object-contain p-3 transition-transform duration-500 group-hover:scale-105" />
                    </span>
                    <span className="flex items-baseline justify-between gap-2 px-1 pt-2 pb-0.5">
                      <span className="text-sm font-semibold truncate">{d.name}</span>
                      {on && <span className="text-[10px] font-bold uppercase tracking-wider text-muted shrink-0">On shirt</span>}
                    </span>
                    <span className="block px-1 text-xs text-muted">{formatPrice(pricing.garment[g.slug] + printFee + d.price)}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Phones: price, Customize and Add to cart stay in reach, above the tab bar */}
        <div className="lg:hidden fixed inset-x-3 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] z-30 rounded-2xl border border-line bg-paper/95 backdrop-blur-xl shadow-lg px-3 py-2 flex items-center gap-2">
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] text-muted truncate">
              {g.label} · {colorLabel(color, colors)} · {size}
            </span>
            <span className="block font-display font-bold leading-tight">{formatPrice(unitPrice * qty)}</span>
          </span>
          <button
            onClick={() => openStudio(single?.slug)}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-ink/20 px-4 py-3 text-sm font-semibold"
          >
            <Pencil className="w-4 h-4" /> Customize
          </button>
          <button
            onClick={handleAdd}
            disabled={status === "adding"}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-ink text-lime px-4 py-3 text-sm font-semibold disabled:opacity-60"
          >
            {status === "adding" ? <Loader2 className="w-4 h-4 animate-spin" /> : status === "added" ? <Check className="w-4 h-4" /> : <ShoppingBag className="w-4 h-4" />}
            {status === "added" ? "Added" : "Add"}
          </button>
        </div>
        {/* Room for the buy bar */}
        <div className="lg:hidden h-24" aria-hidden />
      </div>
    );
  }

  // ── Full-page editor ────────────────────────────────────────────────────
  const selDesignPrice = sel ? designPriceOf(sel) : 0;
  const storeList = designs.filter(
    (d) =>
      (storeCat === "all" || d.category === storeCat) &&
      (!storeQuery || d.name.toLowerCase().includes(storeQuery.toLowerCase()))
  );

  return (
    <div className="fixed inset-0 z-45 bg-[#141414] text-paper flex flex-col">
      {artEditorEl}
      {/* Top bar */}
      <header className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-6 h-16 border-b border-white/10">
        <button
          onClick={() => {
            setFull(false);
            // Just a store design, unchanged: back to its product page (with more prints to try)
            const store = isFixedStorePrint && fixed!.layer.type === "gallery" ? designById(fixed!.layer.designId) : null;
            if (!productPage && store) {
              router.push(`/design/${store.slug}?${new URLSearchParams({ garment, color })}`);
              return;
            }
            setEditorOpen(false);
          }}
          className="inline-flex items-center gap-2 text-sm font-semibold px-3 py-2 rounded-full hover:bg-white/10"
        >
          <ArrowLeft className="w-4 h-4" /> Done
        </button>
        <p className="hidden md:block font-display text-lg font-bold">
          Rad<span className="text-flame">.</span>Clo Studio
        </p>
        <div className="flex items-center gap-2 sm:gap-3">
          {offGarment > 0 && (
            <span className="hidden xl:inline-flex items-center gap-1 text-xs text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5" /> {offGarment} in an area we no longer print
            </span>
          )}
          <div className="flex items-center gap-1">
            <button
              onClick={undo}
              disabled={!canUndo}
              title="Undo (Ctrl/⌘ Z)"
              aria-label="Undo"
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-white/10 disabled:opacity-30"
            >
              <Undo2 className="w-5 h-5" />
            </button>
            <button
              onClick={redo}
              disabled={!canRedo}
              title="Redo (Ctrl/⌘ Shift Z)"
              aria-label="Redo"
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-white/10 disabled:opacity-30"
            >
              <Redo2 className="w-5 h-5" />
            </button>
          </div>
          <div className="hidden lg:block">{addButton}</div>
        </div>
      </header>
      {error && <p className="text-xs text-red-300 text-center py-1">{error}</p>}

      <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid content-start lg:content-stretch grid-cols-[minmax(0,1fr)] lg:grid-cols-[320px_minmax(0,1fr)_minmax(380px,460px)]">
        {/* Tools */}
        <aside className="order-2 lg:order-1 min-w-0 bg-paper text-ink flex flex-col lg:min-h-0">
          {/* Three clear steps */}
          <nav
            className="sticky top-[max(38vh,16rem)] lg:static z-10 shrink-0 grid grid-cols-3 lg:grid-cols-2 gap-1 p-2 border-b border-line bg-white"
            aria-label="Editor panels"
          >
            {(
              [
                ["add", "Add design", Plus, "Art or text"],
                ["designs", "Edit", LayersIcon, layers.length ? `${layers.length} design${layers.length === 1 ? "" : "s"}` : "Nothing yet"],
                ["shirt", "Shirt & size", Shirt, `${size} · ${colorLabel(color, colors)}`],
              ] as const
            ).map(([id, label, Icon, sub]) => (
              <button
                key={id}
                onClick={() => setPanel(id)}
                aria-current={panel === id}
                className={`relative flex flex-col items-center gap-0.5 rounded-xl px-1 py-2.5 transition-colors ${
                  panel === id ? "bg-ink text-paper" : "hover:bg-paper text-ink"
                } ${id === "shirt" ? "lg:hidden" : ""}`}
              >
                <Icon className="w-4 h-4" />
                <span className="text-xs font-semibold">{label}</span>
                <span className={`text-[10px] truncate max-w-full ${panel === id ? "text-paper/60" : "text-muted"}`}>{sub}</span>
                {id === "designs" && layers.length > 0 && (
                  <span className="absolute top-1.5 right-2 min-w-4 h-4 px-1 rounded-full bg-lime text-ink text-[10px] font-black flex items-center justify-center">
                    {layers.length}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="flex-1 lg:min-h-0 lg:overflow-y-auto p-5 space-y-5">
            {panel !== "designs" && selectionBar("flex lg:hidden")}
            {restored && (
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-lime px-4 py-2.5 text-xs">
                <span className="font-semibold">
                  {params.get("edit") ? "Editing your cart item — Add to cart saves the changes." : "Welcome back — we kept your design."}
                </span>
                <span className="flex gap-3 shrink-0">
                  <button onClick={() => setRestored(false)} className="font-semibold underline">
                    OK
                  </button>
                  <button onClick={startOver} className="underline opacity-70">
                    Start over
                  </button>
                </span>
              </div>
            )}
            {panel === "add" && (
              <>
                {/* 1 · Where to print: the print areas, numbered like the guide */}
                <div>
                  <p className="text-xs font-bold uppercase tracking-widest text-muted mb-2">1 · Where to print</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {locations.map((l) => {
                      const on = addTo === l.id;
                      const img = layers.some((x) => isImage(x) && x.area === l.id);
                      const texts = layers.filter((x) => !isImage(x) && x.area === l.id).length;
                      const filled = img || texts > 0;
                      return (
                        <button
                          key={l.id}
                          type="button"
                          onClick={() => {
                            setAddTo(l.id);
                            focusArea(l);
                          }}
                          aria-pressed={on}
                          className={`relative flex gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                            filled ? "bg-lime border-lime" : "bg-white border-line hover:border-ink/40"
                          } ${on ? "ring-2 ring-ink border-ink!" : ""}`}
                        >
                          {/* Green = has a design; dark outline = where the next design goes */}
                          <span
                            className={`w-5 h-5 shrink-0 rounded-full text-[11px] font-black flex items-center justify-center ${
                              filled ? "bg-ink text-lime" : "bg-[#c99700] text-white"
                            }`}
                          >
                            {filled ? <Check className="w-3 h-3" strokeWidth={3.5} /> : PRINT_AREA_NUMBER(l)}
                          </span>
                          <span className="min-w-0 flex-1 leading-tight">
                            <span className="block text-xs font-semibold truncate">{l.label}</span>
                            <span className={`block text-[11px] mt-0.5 whitespace-nowrap ${filled ? "text-ink/70" : "text-muted"}`}>
                              {areaSize(l)}
                            </span>
                            <span className="mt-1 flex items-center justify-between gap-1">
                              <span className={`text-[10px] font-semibold truncate ${filled ? "text-ink" : on ? "text-ink" : "text-muted/70"}`}>
                                {img ? "Has a design" : texts > 0 ? `${texts} text` : on ? "Adding here" : "Free"}
                                {img && texts > 0 && ` + ${texts} text`}
                              </span>
                              <span className="text-[10px] font-bold whitespace-nowrap">+{formatPrice(pricing.location[l.id] ?? 0)}</span>
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-2 flex items-center gap-3 text-[10px] text-muted">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-sm bg-lime" /> Has a design
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-sm ring-2 ring-ink" /> Next design goes here
                    </span>
                  </p>
                  {!addTo && (
                    <p className="mt-2 text-[11px] text-muted">
                      Tap an area to choose — otherwise your next design goes on the <b className="text-ink">{addTarget.label.toLowerCase()}</b>.
                    </p>
                  )}
                  {addTo && tab !== "text" && imageIn(addTarget.id) && (
                    <p className="mt-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] leading-snug text-amber-900">
                      <b>{addTarget.label}</b> has a design — a new image here replaces it. Pick a free area, or add text.
                    </p>
                  )}
                </div>

                <div>
                <p className="text-xs font-bold uppercase tracking-widest text-muted mb-2">2 · What to add</p>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ["store", "Our designs", Images],
                      ["upload", "Upload", Upload],
                      ["text", "Text", Type],
                    ] as const
                  ).map(([m, label, Icon]) => (
                    <button
                      key={m}
                      onClick={() => setTab(m)}
                      className={`flex flex-col items-center gap-1.5 rounded-2xl border py-3 text-xs font-semibold transition-colors ${
                        tab === m ? "border-ink bg-white ring-1 ring-ink" : "border-line bg-white/60 hover:border-ink/40"
                      }`}
                    >
                      <Icon className="w-5 h-5" /> {label}
                    </button>
                  ))}
                </div>
                </div>

                {tab === "store" && (
                  <div className="space-y-2.5">
                    <div className="relative">
                      <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
                      <input
                        value={storeQuery}
                        onChange={(e) => setStoreQuery(e.target.value)}
                        placeholder="Search designs"
                        className="w-full rounded-full border border-line bg-white pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-ink"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {[{ slug: "all", name: "All" }, ...categories.filter((c) => designs.some((d) => d.category === c.slug))].map((c) => (
                        <button
                          key={c.slug}
                          onClick={() => setStoreCat(c.slug)}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-medium ${
                            storeCat === c.slug ? "bg-ink text-paper" : "bg-white border border-line"
                          }`}
                        >
                          {c.name}
                        </button>
                      ))}
                    </div>
                    {storeList.length ? (
                      <div className="grid grid-cols-3 gap-1.5">
                        {storeList.map((d) => (
                          <button
                            key={d.id}
                            onClick={() => addLayer({ type: "gallery", designId: d.id })}
                            title={`Add ${d.name} to the ${addTarget.label.toLowerCase()}`}
                            className="group relative aspect-square rounded-xl border border-line bg-white p-1.5 hover:border-ink"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={d.image} alt={d.name} className="w-full h-full object-contain" loading="lazy" />
                            <span className="absolute inset-0 rounded-xl bg-ink/60 text-paper text-[11px] font-semibold flex items-center justify-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                              <Plus className="w-3.5 h-3.5" /> Add
                            </span>
                            {d.price > 0 && (
                              <span className="absolute bottom-1 right-1 text-[9px] font-semibold bg-ink text-paper rounded-full px-1.5 py-px">
                                +{formatPrice(d.price)}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-muted text-center py-6">No designs match.</p>
                    )}
                  </div>
                )}

                {tab === "upload" && (
                  <div>
                    <button
                      onClick={() => fileRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        handleFile(e.dataTransfer.files[0]);
                      }}
                      className="w-full border-2 border-dashed border-line rounded-2xl px-5 py-8 text-center hover:border-ink bg-white"
                    >
                      <Upload className="w-6 h-6 mx-auto text-muted mb-2" />
                      <p className="text-sm font-semibold">Drop your artwork or tap to upload</p>
                      <p className="text-xs text-muted mt-1">PNG, JPG, WEBP or SVG · transparent PNG works best</p>
                    </button>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      className="hidden"
                      onChange={(e) => {
                        handleFile(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                    {uploadError && <p className="text-xs text-red-600 mt-2">{uploadError}</p>}
                    <p className="text-[11px] text-muted mt-2">After uploading you can crop it and remove the background.</p>
                  </div>
                )}

                {tab === "text" && (
                  <div className="space-y-2.5">
                    <textarea
                      value={newText}
                      onChange={(e) => setNewText(e.target.value.slice(0, 80))}
                      rows={2}
                      placeholder="Type your text"
                      className="w-full rounded-xl border border-line bg-white px-3 py-2 font-semibold focus:outline-none focus:border-ink resize-none"
                    />
                    <button
                      onClick={() => newText.trim() && addText(newText)}
                      disabled={!newText.trim()}
                      className="w-full flex items-center justify-center gap-1.5 bg-ink text-paper text-sm font-semibold py-2.5 rounded-full hover:bg-flame disabled:opacity-50"
                    >
                      <Plus className="w-4 h-4" /> Add text
                    </button>
                    <p className="text-[11px] text-muted">
                      Previewing on the {addTarget.label.toLowerCase()}. Change the font and colour after adding, in My designs.
                    </p>
                  </div>
                )}
              </>
            )}

            {panel === "designs" &&
              (layers.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-line bg-white py-12 px-6 text-center">
                  <LayersIcon className="w-6 h-6 mx-auto text-muted" />
                  <p className="font-semibold mt-3">Nothing on your shirt yet</p>
                  <p className="text-xs text-muted mt-1">Add one of our designs, your own artwork or text.</p>
                  <button
                    onClick={() => setPanel("add")}
                    className="mt-5 inline-flex items-center gap-1.5 bg-ink text-paper text-sm font-semibold px-5 py-2.5 rounded-full hover:bg-flame"
                  >
                    <Plus className="w-4 h-4" /> Add a design
                  </button>
                </div>
              ) : (
                <>
                  <ul className="space-y-2">
                    {placed.map(({ layer, loc }) => {
                      const on = selected === layer.id;
                      return (
                        <li key={layer.id} className={`rounded-2xl border bg-white ${on ? "border-ink ring-1 ring-ink" : "border-line"}`}>
                          <div className="flex items-center gap-3 p-2 pr-2.5">
                            {/* Tap to open this design's controls; tap again to close */}
                            <button
                              onClick={() => (on ? setSelected(null) : selectLayer(layer.id))}
                              aria-expanded={on}
                              className="flex items-center gap-3 flex-1 min-w-0 text-left"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={srcOf(layer)} alt="" className="w-12 h-12 rounded-xl object-contain bg-paper p-1 shrink-0" />
                              <span className="min-w-0">
                                <span className="block text-sm font-semibold truncate">{nameOf(layer)}</span>
                                <span
                                  className={`inline-block mt-1 text-[11px] font-semibold rounded-full px-2 py-0.5 ${
                                    loc ? "bg-paper text-ink" : "bg-red-50 text-red-600"
                                  }`}
                                >
                                  {loc ? `${loc.label} · ${areaSize(loc)}` : "Area not offered — move it"}
                                </span>
                              </span>
                              <ChevronDown className={`w-4 h-4 ml-auto shrink-0 text-muted transition-transform ${on ? "rotate-180" : ""}`} />
                            </button>
                            <button onClick={() => removeLayer(layer.id)} className="p-2 rounded-full text-muted hover:text-red-600 hover:bg-red-50" aria-label="Remove design">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                          {on && sel && (
                            <div className="border-t border-line p-4">
                              <SelectedDesign
                              embedded
                      key={sel.id}
                      name={nameOf(sel)}
                      src={srcOf(sel)}
                      layer={sel}
                      area={selPiece}
                      locations={locations}
                      areaPrices={pricing.location}
                      designPrice={selDesignPrice}
                      shirtColor={color}
                      canForward={layers.indexOf(sel) < layers.length - 1}
                      canBack={layers.indexOf(sel) > 0}
                      onArea={(l) => moveToArea(sel, l)}
                      taken={isImage(sel) ? locations.filter((l) => imageIn(l.id, sel.id)).map((l) => l.id) : []}
                      onBox={(box) => updateLayer(sel.id, { box })}
                      onText={(text) => updateLayer(sel.id, { text } as Partial<Layer>)}
                      onStyle={(patch) =>
                        sel.type === "text" && updateLayer(sel.id, { style: { ...sel.style, ...patch } } as Partial<Layer>)
                      }
                      onForward={() => reorderLayer(sel.id, 1)}
                      onBack={() => reorderLayer(sel.id, -1)}
                      onDuplicate={() => duplicateLayer(sel)}
                      onEditArt={
                        sel.type === "upload"
                          ? () => setArtEditor({ src: sel.original ?? sel.src, name: sel.name, layerId: sel.id, initial: sel.original ? sel.edit : undefined })
                          : undefined
                      }
                      onRemove={() => removeLayer(sel.id)}
                    />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {!sel && <p className="text-xs text-muted text-center">Tap a design to edit it.</p>}
                  <button
                    onClick={() => setPanel("add")}
                    className="w-full flex items-center justify-center gap-1.5 border border-dashed border-ink/30 text-sm font-semibold py-2.5 rounded-2xl hover:border-ink"
                  >
                    <Plus className="w-4 h-4" /> Add another design
                  </button>

                </>
              ))}

            {panel === "shirt" && (
              <>
                <div className="lg:hidden space-y-5" onPointerDown={releaseSelection}>{options}</div>
                <p className="hidden lg:block text-sm text-muted">Garment, colour and size are in the panel on the right.</p>
              </>
            )}
          </div>

        </aside>

        {/* 3D */}
        {/* Phones: the stage stays pinned at the top while the tools scroll */}
        <section
          className={`order-1 lg:order-2 bg-[#141414] ${
            full
              ? "fixed inset-0 z-50 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
              : "sticky top-0 z-20 lg:relative lg:z-auto h-[38vh] min-h-64 lg:h-auto lg:min-h-0"
          } ${stage === "3d" ? "" : full ? "hidden" : "hidden lg:block"}`}
        >
          {viewer(true)}
          {/* Full-screen 3D on desktop: a floating guide to move designs while watching the shirt —
              large by default, can be made compact or tucked away */}
          {floatingGuide}
          {stageSwitch}
          {fullButton(true)}
        </section>

        {/* Position guide */}
        <aside
          className={`order-1 lg:order-3 sticky top-0 z-20 lg:static h-[38vh] min-h-64 lg:h-auto lg:min-h-0 bg-white text-ink overflow-hidden lg:overflow-y-auto p-3 lg:p-5 ${
            full
              ? stage === "guide"
                ? "fixed! inset-0 z-50! h-auto! flex items-center justify-center"
                : "hidden!"
              : stage === "guide"
                ? ""
                : "hidden lg:block"
          }`}
        >
          {!full && (
            <div className="hidden lg:flex items-center justify-center gap-2 mb-4">
              <p className="text-xs font-bold uppercase tracking-[0.25em] text-muted">Position guide</p>
              {/* Which garment the guide shows; re-keyed so it pops when the garment changes */}
              <span
                key={g.slug}
                className="inline-flex items-center gap-1.5 rounded-full bg-ink text-paper px-2.5 py-1 text-[11px] font-semibold animate-in fade-in zoom-in-90 duration-300"
              >
                <span className="w-2.5 h-2.5 rounded-full border border-white/40" style={{ backgroundColor: color }} />
                {g.label}
              </span>
            </div>
          )}
          {/* On phones the guide shrinks to fit the pinned stage */}
          <div
            className={`mx-auto ${
              full ? "w-full max-w-[calc((100dvh-1.5rem)*0.99)]" : "max-w-[calc((38vh-1.5rem)*0.99)] lg:max-w-none lg:max-h-none"
            }`}
          >
          {positionGuide}
          </div>
          <div className={full ? "" : "lg:hidden"}>
            {stageSwitch}
            {fullButton(false)}
          </div>
          {!full && (
            <>
              {selectionBar("hidden lg:flex mt-3")}
              <p className="hidden lg:block text-[11px] text-muted text-center mt-3">
                {sel
                  ? "Drag to move · drag onto another area to move it there · corners resize · click anywhere else when done"
                  : layers.length
                    ? "Tap a design to edit it · drag it onto another area to move it"
                    : "Add a design on the left, then drag it where you want it"}
              </p>

              {/* Garment, colour, size and the order: visible next to the design, not behind a tab.
                  Clicking here lets go of the selected design. */}
              <div onPointerDown={releaseSelection}>
              <div className="hidden lg:block mt-5 pt-5 border-t border-line space-y-5">{options}</div>

              <div className="hidden lg:block mt-6 rounded-2xl bg-paper p-4">
                <div className="flex items-center gap-3">
                  <span className="w-9 h-9 rounded-full border border-black/15 shrink-0" style={{ backgroundColor: color }} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold truncate">
                      {g.label} · {colorLabel(color, colors)} · {size}
                    </span>
                    <span className="block text-xs text-muted truncate">
                      {areasUsed.length
                        ? `${printed.length} design${printed.length === 1 ? "" : "s"} · ${areasUsed.map((l) => l.label).join(", ")}`
                        : "No prints yet"}
                    </span>
                  </span>
                </div>
                <div className="mt-3 pt-3 border-t border-line text-muted">{priceLines}</div>
                <div className="mt-3 pt-3 border-t border-line flex items-baseline justify-between">
                  <span className="text-sm font-semibold">
                    Total{qty > 1 && <span className="text-muted font-normal"> · {formatPrice(unitPrice)} × {qty}</span>}
                  </span>
                  <span className="font-display text-xl font-bold">{formatPrice(unitPrice * qty)}</span>
                </div>
                <div className="mt-4">{addButtonFor(true)}</div>
                <p className="mt-2 text-center text-[11px] text-muted">We confirm your design and payment by phone before printing.</p>
              </div>
              </div>


            </>
          )}
        </aside>
      </div>
      {/* Phones: price and Add to cart always in reach */}
      <div className="lg:hidden shrink-0 flex items-center gap-3 border-t border-white/10 bg-[#141414] px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-paper/60 truncate">
            {g.label} · {colorLabel(color, colors)} · {size}
            {qty > 1 && ` × ${qty}`}
          </span>
          <span className="block font-display font-bold">{formatPrice(unitPrice * qty)}</span>
        </span>
        {addButton}
      </div>
    </div>
  );
}

/** Everything for the selected design: text & style (for text), print area, size, rotation and order. */
function SelectedDesign({
  embedded,
  name,
  src,
  layer,
  area,
  locations,
  areaPrices,
  designPrice,
  shirtColor,
  canForward,
  canBack,
  onArea,
  taken,
  onBox,
  onText,
  onStyle,
  onForward,
  onBack,
  onDuplicate,
  onEditArt,
  onRemove,
}: {
  /** Shown inside its list card: no own header or frame */
  embedded?: boolean;
  name: string;
  src: string;
  layer: Layer;
  area?: PrintLocation;
  locations: PrintLocation[];
  areaPrices: Record<string, number>;
  designPrice: number;
  shirtColor: string;
  canForward: boolean;
  canBack: boolean;
  onArea: (l: PrintLocation) => void;
  /** Areas that already have another image (one image per area) */
  taken: string[];
  onBox: (b: GuideBox) => void;
  onText: (t: string) => void;
  onStyle: (patch: Partial<TextStyle>) => void;
  onForward: () => void;
  onBack: () => void;
  onDuplicate: () => void;
  /** Uploads: reopen the crop / background editor */
  onEditArt?: () => void;
  onRemove: () => void;
}) {
  const b = layer.box;
  // "Fit" shows the whole design; past that it's scaled up and cropped to the area.
  const fitW = area ? fitInside({ ...b, w: Infinity }, layer.aspect, area.rect).w : b.w;
  const maxW = area ? maxZoomWidth(layer.aspect, area.rect) : b.w;
  const minW = area ? Math.min(fitW, area.rect.w / 6) : b.w;
  const cropped = !!area && overflowsArea(b, layer.aspect, area.rect);
  const perInch = area ? area.rect.w / area.inches.w : 1;
  const wIn = b.w / perInch;
  const hIn = wIn / (layer.aspect || 1);
  const offIn = area ? (b.cx - (area.rect.x + area.rect.w / 2)) / perInch : 0;
  const where = Math.abs(offIn) < 0.15 ? "centred" : `${Math.abs(offIn).toFixed(1)}″ ${offIn > 0 ? "right" : "left"} of centre`;
  const deg = Math.round((b.rotation * 180) / Math.PI);
  const rotate = (d: number) => {
    const r = b.rotation + (d * Math.PI) / 180;
    onBox({ ...b, rotation: Math.abs(r) < 1e-6 ? 0 : Math.atan2(Math.sin(r), Math.cos(r)) });
  };
  const sizes: [string, number, boolean][] = [
    ["Small", fitW * 0.5, false],
    ["Medium", fitW * 0.75, false],
    ["Fit", fitW, false],
    // Covers the whole area, centred — edges cropped
    ...(area && coverWidth(layer.aspect, area.rect) - fitW > 1
      ? [["Fill", Math.min(maxW, coverWidth(layer.aspect, area.rect)), true] as [string, number, boolean]]
      : []),
  ];
  const actions = [
    ["Centre", Crosshair, () => area && onBox({ ...b, cx: area.rect.x + area.rect.w / 2 }), false, false],
    ["Forward", ArrowUpToLine, onForward, false, !canForward],
    ["Back", ArrowDownToLine, onBack, false, !canBack],
    ["Copy", Copy, onDuplicate, false, false],
    ...(onEditArt ? ([["Artwork", Crop, onEditArt, false, false]] as const) : []),
    ...(embedded ? [] : ([["Delete", Trash2, onRemove, true, false]] as const)),
  ] as const;

  return (
    <div className={embedded ? "space-y-5" : "rounded-2xl bg-white border border-line p-4 space-y-5"}>
      {embedded ? (
        <p className="text-xs text-muted">
          {area ? `${wIn.toFixed(1)}″ × ${hIn.toFixed(1)}″ · ${where}` : "Pick a print area below"}
        </p>
      ) : (
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt="" className="w-12 h-12 rounded-xl object-contain bg-paper p-1 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold truncate">{name}</p>
            <p className="text-xs text-muted">
              {area ? `${area.label} · ${wIn.toFixed(1)}″ × ${hIn.toFixed(1)}″ · ${where}` : "Pick a print area below"}
            </p>
          </div>
        </div>
      )}
      <div className={`grid gap-1.5 ${actions.length === 6 ? "grid-cols-3" : actions.length === 5 ? "grid-cols-5" : "grid-cols-4"}`}>
        {actions.map(([label, Icon, run, danger, disabled]) => (
          <button
            key={label}
            onClick={run}
            disabled={disabled}
            className={`flex flex-col items-center gap-1 rounded-xl border border-line py-2 text-[11px] font-semibold transition-colors disabled:opacity-35 ${
              danger ? "text-red-600 hover:bg-red-50 hover:border-red-200" : "hover:border-ink"
            }`}
          >
            <Icon className="w-4 h-4" /> {label}
          </button>
        ))}
      </div>

      {layer.type === "text" && (
        <TextControls text={layer.text} style={layer.style} shirtColor={shirtColor} onText={onText} onStyle={onStyle} />
      )}

      {/* Print area — numbers match the badges on the guide */}
      <div>
        <p className="text-xs font-bold uppercase tracking-widest text-muted mb-2">Print area</p>
        <div className="grid grid-cols-2 gap-1.5">
          {locations.map((l) => {
            const on = layer.area === l.id;
            const full = taken.includes(l.id);
            return (
              <button
                key={l.id}
                onClick={() => onArea(l)}
                disabled={full}
                title={full ? `${l.label} already has a design` : undefined}
                aria-pressed={on}
                className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                  on ? "bg-ink text-paper border-ink" : "border-line hover:border-ink/40"
                }`}
              >
                <span
                  className={`w-5 h-5 shrink-0 rounded-full text-[11px] font-black flex items-center justify-center ${
                    on ? "bg-lime text-ink" : "bg-[#c99700] text-white"
                  }`}
                >
                  {PRINT_AREA_NUMBER(l)}
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold leading-tight">{l.label}</span>
                  <span className={`block text-[11px] ${on ? "text-paper/60" : "text-muted"}`}>
                    {areaSize(l)} · +{formatPrice(areaPrices[l.id] ?? 0)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {area && (
        <div>
          <div className="flex items-baseline justify-between mb-2">
            <p className="text-xs font-bold uppercase tracking-widest text-muted">Size</p>
            <p className="text-xs text-muted">
              {wIn.toFixed(1)}″ wide{cropped ? " · edges cropped" : ` · fits up to ${(fitW / perInch).toFixed(1)}″`}
            </p>
          </div>
          <div className={`grid gap-1.5 mb-3 ${sizes.length === 4 ? "grid-cols-4" : "grid-cols-3"}`}>
            {sizes.map(([label, w, centre]) => {
              const on = Math.abs(b.w - w) < 1;
              return (
                <button
                  key={label}
                  onClick={() =>
                    onBox({
                      ...b,
                      w: Math.max(minW, w),
                      ...(centre && area && { cx: area.rect.x + area.rect.w / 2, cy: area.rect.y + area.rect.h / 2, rotation: 0 }),
                    })
                  }
                  className={`rounded-xl border py-2 text-xs font-semibold transition-colors ${
                    on ? "bg-ink text-paper border-ink" : "border-line hover:border-ink/40"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <input
            type="range"
            min={minW}
            max={maxW}
            step={0.5}
            value={Math.min(b.w, maxW)}
            onChange={(e) => onBox({ ...b, w: parseFloat(e.target.value) })}
            aria-label="Design width"
            className="w-full accent-ink"
          />
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-bold uppercase tracking-widest text-muted">Rotate</p>
        <div className="flex items-center gap-1.5">
          <button onClick={() => rotate(-15)} aria-label="Rotate left 15°" className="w-9 h-9 rounded-xl border border-line hover:border-ink flex items-center justify-center">
            <RotateCw className="w-4 h-4 -scale-x-100" />
          </button>
          <button
            onClick={() => rotate(-deg)}
            className={`min-w-14 h-9 px-2 rounded-xl border text-xs font-semibold ${deg ? "border-line hover:border-ink" : "border-transparent text-muted"}`}
            title="Reset rotation"
          >
            {deg}°
          </button>
          <button onClick={() => rotate(15)} aria-label="Rotate right 15°" className="w-9 h-9 rounded-xl border border-line hover:border-ink flex items-center justify-center">
            <RotateCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {(designPrice > 0 || area) && (
        <p className="text-xs text-muted rounded-xl bg-paper px-3 py-2.5">
          {area && <>{area.label} print +{formatPrice(areaPrices[area.id] ?? 0)} (once per shirt)</>}
          {designPrice > 0 && <> · design +{formatPrice(designPrice)}</>}
        </p>
      )}
    </div>
  );
}

/** Text, font, colour, outline, curve, spacing, alignment and shadow for a text design. */
function TextControls({
  text,
  style,
  shirtColor,
  onText,
  onStyle,
}: {
  text: string;
  style: TextStyle;
  shirtColor: string;
  onText: (t: string) => void;
  onStyle: (patch: Partial<TextStyle>) => void;
}) {
  // The group being browsed; otherwise the current font's group (so undo shows the right one).
  const [browsing, setGroup] = useState<(typeof FONT_GROUPS)[number] | null>(null);
  const group = browsing ?? fontById(style.fontId).group;
  const multiLine = text.split("\n").filter((l) => l.trim()).length > 1;
  const hard = lowContrast(style, shirtColor);
  const better = readableOn(shirtColor);

  return (
    <div className="space-y-4 border-t border-line pt-4">
      <textarea
        value={text}
        onChange={(e) => onText(e.target.value.slice(0, 80))}
        rows={2}
        placeholder="Your text (Enter for a new line)"
        className="w-full rounded-xl border border-line bg-white px-3 py-2 text-lg leading-snug focus:outline-none focus:border-ink resize-none"
        style={{ fontFamily: fontPreview(fontById(style.fontId)) }}
      />

      {hard && (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
          <span>Hard to read on this shirt colour.</span>
          <button onClick={() => onStyle({ color: better })} className="shrink-0 font-semibold underline">
            Use {better === "#ffffff" ? "white" : "black"}
          </button>
        </div>
      )}

      <div>
        <p className="text-xs font-bold uppercase tracking-widest text-muted mb-2">Font</p>
        <div className="flex flex-wrap gap-1 mb-2">
          {FONT_GROUPS.map((gName) => (
            <button
              key={gName}
              onClick={() => setGroup(gName)}
              className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                group === gName ? "bg-ink text-paper" : "bg-paper hover:bg-line"
              }`}
            >
              {gName}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {TEXT_FONTS.filter((f) => f.group === group).map((f) => (
            <button
              key={f.id}
              onClick={() => {
                onStyle({ fontId: f.id });
                setGroup(null);
              }}
              className={`rounded-xl border px-2 py-2.5 text-[15px] leading-none truncate ${
                style.fontId === f.id ? "bg-ink text-paper border-ink" : "bg-white border-line hover:border-ink/40"
              }`}
              style={{ fontFamily: fontPreview(f), fontWeight: f.weight }}
              title={f.label}
            >
              {group === "Nepali" ? f.label.split(" ")[0] : f.label}
            </button>
          ))}
        </div>
      </div>

      <ColorRow label="Colour" value={style.color} onChange={(color) => onStyle({ color })} />

      <div>
        <p className="text-xs font-bold uppercase tracking-widest text-muted mb-2">Outline</p>
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              [0, "None"],
              [1, "Thin"],
              [2, "Thick"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              onClick={() => onStyle({ outline: v })}
              className={`rounded-xl border py-2 text-xs font-semibold ${
                style.outline === v ? "bg-ink text-paper border-ink" : "border-line hover:border-ink/40"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {style.outline > 0 && (
          <div className="mt-2.5">
            <ColorRow label="Outline colour" value={style.outlineColor} onChange={(outlineColor) => onStyle({ outlineColor })} small />
          </div>
        )}
      </div>

      <div>
        <div className="flex items-baseline justify-between mb-1.5">
          <p className="text-xs font-bold uppercase tracking-widest text-muted">Curve</p>
          <button onClick={() => onStyle({ curve: 0 })} className="text-[11px] text-muted hover:text-ink">
            {style.curve === 0 ? "Straight" : `${style.curve > 0 ? "Arch up" : "Arch down"} · reset`}
          </button>
        </div>
        <div className="flex items-center gap-2">
          <CurveIcon dir={-1} />
          <input
            type="range"
            min={-100}
            max={100}
            step={5}
            value={style.curve}
            onChange={(e) => onStyle({ curve: Number(e.target.value) })}
            aria-label="Curve"
            className="flex-1 accent-ink"
          />
          <CurveIcon dir={1} />
        </div>
      </div>

      <details className="group">
        <summary className="flex items-center justify-between cursor-pointer list-none text-xs font-bold uppercase tracking-widest text-muted [&::-webkit-details-marker]:hidden">
          More text options
          <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-4 pt-3">
          <label className="block">
            <span className="flex justify-between text-xs text-muted mb-1">
              <span>Letter spacing</span>
              <span>{style.spacing}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={60}
              step={2}
              value={style.spacing}
              onChange={(e) => onStyle({ spacing: Number(e.target.value) })}
              className="w-full accent-ink"
            />
          </label>
          {multiLine && (
            <>
              <label className="block">
                <span className="flex justify-between text-xs text-muted mb-1">
                  <span>Line spacing</span>
                  <span>{style.lineHeight.toFixed(2)}</span>
                </span>
                <input
                  type="range"
                  min={0.8}
                  max={1.8}
                  step={0.05}
                  value={style.lineHeight}
                  onChange={(e) => onStyle({ lineHeight: Number(e.target.value) })}
                  className="w-full accent-ink"
                />
              </label>
              {style.curve === 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted">Align</span>
                  <div className="flex gap-1">
                    {(
                      [
                        ["left", AlignLeft],
                        ["center", AlignCenter],
                        ["right", AlignRight],
                      ] as const
                    ).map(([v, Icon]) => (
                      <button
                        key={v}
                        onClick={() => onStyle({ align: v })}
                        aria-label={`Align ${v}`}
                        className={`w-9 h-9 rounded-xl border flex items-center justify-center ${
                          style.align === v ? "bg-ink text-paper border-ink" : "border-line hover:border-ink/40"
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          <label className="flex items-center justify-between cursor-pointer">
            <span className="text-xs text-muted">Drop shadow</span>
            <input type="checkbox" checked={style.shadow} onChange={(e) => onStyle({ shadow: e.target.checked })} className="w-4 h-4 accent-ink" />
          </label>
        </div>
      </details>
    </div>
  );
}

function ColorRow({ label, value, onChange, small }: { label: string; value: string; onChange: (c: string) => void; small?: boolean }) {
  const custom = !TEXT_COLORS.includes(value);
  return (
    <div>
      <p className={`text-xs ${small ? "text-muted" : "font-bold uppercase tracking-widest text-muted"} mb-2`}>{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {TEXT_COLORS.map((c) => (
          <button
            key={c}
            onClick={() => onChange(c)}
            aria-label={`${label} ${c}`}
            className={`w-7 h-7 rounded-full border border-black/15 ${value === c ? "ring-2 ring-ink ring-offset-2" : ""}`}
            style={{ backgroundColor: c }}
          />
        ))}
        {/* Any colour */}
        <label
          className={`relative w-7 h-7 rounded-full border border-black/15 cursor-pointer overflow-hidden ${custom ? "ring-2 ring-ink ring-offset-2" : ""}`}
          style={{ background: custom ? value : "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }}
          title="Pick any colour"
        >
          <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 opacity-0 cursor-pointer" aria-label={`${label}: any colour`} />
        </label>
      </div>
    </div>
  );
}

function CurveIcon({ dir }: { dir: 1 | -1 }) {
  return (
    <svg viewBox="0 0 24 24" className="w-5 h-5 text-muted" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d={dir > 0 ? "M3 16 Q12 4 21 16" : "M3 8 Q12 20 21 8"} />
    </svg>
  );
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="flex items-center justify-between gap-3 mb-2.5">
        <h2 className="text-xs font-bold uppercase tracking-widest text-muted">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="truncate">{label}</span>
      <span className="shrink-0 font-medium">{value}</span>
    </div>
  );
}

/** Returns `value`, updated at most once every `ms` (and always with the latest value). */
// Shown over the 3D view while the shirt and design load
function PreviewCover({ dark, hidden }: { dark: boolean; hidden: boolean }) {
  return (
    <div
      aria-hidden={hidden}
      className={`absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 transition-opacity duration-500 ${
        dark ? "bg-ink text-paper" : "bg-white text-ink"
      } ${hidden ? "opacity-0 pointer-events-none" : "opacity-100"}`}
    >
      <svg viewBox="0 0 200 200" className="w-24 h-24 animate-pulse" aria-hidden>
        <path
          d="M72 22 L40 32 L8 62 L30 90 L50 76 L50 180 L150 180 L150 76 L170 90 L192 62 L160 32 L128 22 Q118 42 100 42 Q82 42 72 22 Z"
          className={dark ? "fill-paper/10 stroke-paper/60" : "fill-ink/5 stroke-ink/40"}
          strokeWidth="3"
          strokeLinejoin="round"
        />
      </svg>
      <p className="text-sm font-medium opacity-70" role="status">
        Preparing your 3D preview…
      </p>
    </div>
  );
}

function useThrottled<T>(value: T, ms: number) {
  const [out, setOut] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, last.current + ms - Date.now());
    const t = setTimeout(() => {
      last.current = Date.now();
      setOut(value);
    }, wait);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}
