"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Crop as CropIcon, Loader2, Pipette, RotateCcw, Scissors, X } from "lucide-react";
import {
  FULL_CROP,
  colorAt,
  defaultEdit,
  loadImage,
  renderEdit,
  toHex,
  visibleBounds,
  type ArtEdit,
  type BgMode,
  type Crop,
} from "@/lib/artwork-edit";

/** Long side of the print file */
const OUTPUT_MAX = 2048;
/** Long side of the live preview */
const PREVIEW_MAX = 900;
/** Smallest crop, as a fraction of the image */
const MIN_CROP = 0.05;

type Handle = "move" | "nw" | "ne" | "sw" | "se";

/**
 * Crop and background removal for an uploaded image, before it goes on the
 * shirt. What the customer sees here is exactly the PNG that gets printed.
 */
export default function ArtworkEditor({
  src,
  name,
  initial,
  shirtColor,
  onApply,
  onCancel,
}: {
  /** The original upload (edits are always made from it, so they can be undone) */
  src: string;
  name: string;
  /** Settings from an earlier edit of this artwork */
  initial?: ArtEdit;
  shirtColor: string;
  onApply: (out: { src: string; aspect: number; edit: ArtEdit }) => void;
  onCancel: () => void;
}) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [edit, setEdit] = useState<ArtEdit | null>(initial ?? null);
  const [hint, setHint] = useState("");
  const [preview, setPreview] = useState("");
  const [backdrop, setBackdrop] = useState<"check" | "shirt">("shirt");
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let gone = false;
    loadImage(src)
      .then((im) => {
        if (gone) return;
        setImg(im);
        if (!initial) {
          const d = defaultEdit(im);
          setEdit(d);
          setHint(
            d.bg === "keep"
              ? "This image already has a transparent or detailed background. Remove it below if you need to."
              : "We found a solid background and removed it. Check the edges in the preview."
          );
        }
      })
      .catch((e) => setError((e as Error).message));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  // Live preview of the whole image with the background removed (the crop is an overlay)
  const bgKey = edit ? `${edit.bg}|${edit.color.join(",")}|${edit.tolerance}|${edit.soften}` : "";
  useEffect(() => {
    if (!img || !edit) return;
    const t = setTimeout(() => setPreview(renderEdit(img, edit, PREVIEW_MAX, FULL_CROP).toDataURL("image/png")), 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img, bgKey]);

  // Escape closes; the page behind doesn't scroll
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const set = (patch: Partial<ArtEdit>) => setEdit((e) => (e ? { ...e, ...patch } : e));

  // ── Crop box dragging ──────────────────────────────────────────────────
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: Handle; x: number; y: number; crop: Crop } | null>(null);
  // Which part is dragged comes from the element's data-handle
  const startDrag = (e: React.PointerEvent<HTMLElement>) => {
    const handle = e.currentTarget.dataset.handle as Handle | undefined;
    if (!edit || picking || !handle) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { handle, x: e.clientX, y: e.clientY, crop: edit.crop };
  };
  const onDrag = (e: React.PointerEvent) => {
    const d = drag.current;
    const box = frame.current?.getBoundingClientRect();
    if (!d || !box) return;
    const dx = (e.clientX - d.x) / box.width;
    const dy = (e.clientY - d.y) / box.height;
    const c = d.crop;
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    let { x, y, w, h } = c;
    if (d.handle === "move") {
      x = clamp(c.x + dx, 0, 1 - c.w);
      y = clamp(c.y + dy, 0, 1 - c.h);
    } else {
      const right = c.x + c.w;
      const bottom = c.y + c.h;
      if (d.handle.includes("w")) {
        x = clamp(c.x + dx, 0, right - MIN_CROP);
        w = right - x;
      } else w = clamp(c.w + dx, MIN_CROP, 1 - c.x);
      if (d.handle.includes("n")) {
        y = clamp(c.y + dy, 0, bottom - MIN_CROP);
        h = bottom - y;
      } else h = clamp(c.h + dy, MIN_CROP, 1 - c.y);
    }
    set({ crop: { x, y, w, h } });
  };
  const endDrag = () => {
    drag.current = null;
  };

  // Tap the image to pick the background colour
  const pick = (e: React.PointerEvent) => {
    if (!picking || !img) return;
    const box = frame.current!.getBoundingClientRect();
    const color = colorAt(img, (e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
    set({ color, bg: edit?.bg === "keep" ? "edges" : edit?.bg });
    setPicking(false);
  };

  /** Snap the crop to the visible artwork (after background removal) */
  const trim = () => {
    if (!img || !edit) return;
    const b = visibleBounds(renderEdit(img, edit, PREVIEW_MAX, FULL_CROP));
    if (b) set({ crop: b });
  };

  const apply = () => {
    if (!img || !edit) return;
    setBusy(true);
    // Let the spinner paint before the (brief) full-size render
    setTimeout(() => {
      try {
        const out = renderEdit(img, edit, OUTPUT_MAX);
        if (!visibleBounds(out)) {
          setError("Nothing is left to print. Lower the removal strength or pick another colour.");
          setBusy(false);
          return;
        }
        onApply({ src: out.toDataURL("image/png"), aspect: out.width / out.height, edit });
      } catch {
        setError("Something went wrong preparing your artwork. Please try again.");
        setBusy(false);
      }
    }, 30);
  };

  const aspect = img ? img.naturalWidth / img.naturalHeight : 1;
  const cropped = !!edit && (edit.crop.x > 0.001 || edit.crop.y > 0.001 || edit.crop.w < 0.999 || edit.crop.h < 0.999);
  const printIn = useMemo(() => {
    if (!img || !edit) return "";
    const w = Math.round(edit.crop.w * img.naturalWidth);
    const h = Math.round(edit.crop.h * img.naturalHeight);
    return `${w} × ${h} px`;
  }, [img, edit]);
  // At 13″ wide, below ~1000 px the print gets soft
  const lowRes = !!img && !!edit && edit.crop.w * img.naturalWidth < 1000;

  const pct = (v: number) => `${v * 100}%`;
  const backdropStyle =
    backdrop === "shirt"
      ? { backgroundColor: shirtColor }
      : {
          backgroundColor: "#fff",
          backgroundImage:
            "linear-gradient(45deg,#e5e7eb 25%,transparent 25%),linear-gradient(-45deg,#e5e7eb 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e5e7eb 75%),linear-gradient(-45deg,transparent 75%,#e5e7eb 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
        };

  const segBtn = (on: boolean) =>
    `rounded-lg py-2 text-xs font-semibold transition-colors ${on ? "bg-lime text-ink" : "text-white/60 hover:text-white"}`;
  const chip =
    "inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-white/90 hover:border-white/40 disabled:opacity-35 disabled:hover:border-white/15";

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal
      aria-label="Edit artwork"
    >
      <div className="w-full sm:max-w-5xl h-[100dvh] sm:h-auto sm:max-h-[90vh] flex flex-col bg-[#141414] text-paper sm:rounded-3xl overflow-hidden shadow-2xl ring-1 ring-white/10">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-5 h-14 border-b border-white/10">
          <div className="min-w-0 flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-full bg-lime text-ink flex items-center justify-center shrink-0">
              <CropIcon className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <p className="font-semibold leading-tight">Edit artwork</p>
              <p className="text-[11px] text-white/50 truncate">{name}</p>
            </div>
          </div>
          <button onClick={onCancel} className="p-2 rounded-full hover:bg-white/10" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        {!img || !edit ? (
          <div className="py-24 text-center text-sm text-white/60">
            {error || (
              <>
                <Loader2 className="w-5 h-5 animate-spin inline mr-2" /> Loading your image…
              </>
            )}
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col md:flex-row">
            {/* Stage: the image with its crop box */}
            <div className="relative shrink-0 md:flex-1 h-[42dvh] md:h-auto md:min-h-[520px] flex items-center justify-center p-6 md:p-10" style={backdropStyle}>
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 inline-flex rounded-full bg-black/60 backdrop-blur p-0.5 text-[11px] font-semibold ring-1 ring-white/10">
                {(
                  [
                    ["shirt", "On shirt colour"],
                    ["check", "Transparent"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setBackdrop(id)}
                    className={`rounded-full px-3 py-1.5 transition-colors ${backdrop === id ? "bg-white text-ink" : "text-white/70 hover:text-white"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="absolute bottom-3 right-3 z-10 rounded-full bg-black/60 backdrop-blur px-2.5 py-1 text-[11px] font-semibold text-white/80 ring-1 ring-white/10">
                {printIn}
              </span>

              <div
                ref={frame}
                // Fits the stage: limited by its height on phones (34dvh) and desktop (62vh)
                className={`relative select-none touch-none w-[min(100%,calc(var(--a)*34dvh))] md:w-[min(100%,calc(var(--a)*62vh))] ${picking ? "cursor-crosshair" : ""}`}
                style={{ aspectRatio: `${aspect}`, ["--a" as string]: aspect }}
                onPointerDown={pick}
                onPointerMove={onDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                {preview && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={preview} alt="" draggable={false} className="absolute inset-0 w-full h-full" />
                )}
                {/* Shade what's cropped away (clipped to the image) */}
                <div className="absolute inset-0 overflow-hidden pointer-events-none">
                  <div
                    className="absolute"
                    style={{
                      left: pct(edit.crop.x),
                      top: pct(edit.crop.y),
                      width: pct(edit.crop.w),
                      height: pct(edit.crop.h),
                      boxShadow: "0 0 0 9999px rgba(0,0,0,0.55)",
                    }}
                  />
                </div>
                {!picking && (
                  <div
                    className="absolute cursor-move ring-2 ring-lime"
                    style={{ left: pct(edit.crop.x), top: pct(edit.crop.y), width: pct(edit.crop.w), height: pct(edit.crop.h) }}
                    data-handle="move"
                    onPointerDown={startDrag}
                  >
                    {/* Rule-of-thirds guides */}
                    <div className="absolute inset-0 pointer-events-none opacity-40">
                      <div className="absolute left-1/3 inset-y-0 border-l border-white" />
                      <div className="absolute left-2/3 inset-y-0 border-l border-white" />
                      <div className="absolute top-1/3 inset-x-0 border-t border-white" />
                      <div className="absolute top-2/3 inset-x-0 border-t border-white" />
                    </div>
                    {(["nw", "ne", "sw", "se"] as const).map((hd) => (
                      <span
                        key={hd}
                        data-handle={hd}
                        onPointerDown={startDrag}
                        className="absolute w-6 h-6 rounded-full bg-lime border-[3px] border-[#141414] shadow-lg"
                        style={{
                          left: hd.includes("w") ? -12 : undefined,
                          right: hd.includes("e") ? -12 : undefined,
                          top: hd.includes("n") ? -12 : undefined,
                          bottom: hd.includes("s") ? -12 : undefined,
                          cursor: hd === "nw" || hd === "se" ? "nwse-resize" : "nesw-resize",
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
              {picking && (
                <span className="absolute bottom-3 left-3 z-10 rounded-full bg-lime text-ink px-3 py-1 text-[11px] font-bold">
                  Tap the background colour
                </span>
              )}
            </div>

            {/* Controls */}
            <div className="flex-1 md:flex-none md:w-[360px] min-h-0 flex flex-col border-t md:border-t-0 md:border-l border-white/10 bg-[#1a1a1a]">
              <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-6">
                {hint && <p className="text-xs leading-relaxed rounded-xl bg-white/5 ring-1 ring-white/10 p-3 text-white/80">{hint}</p>}

                <section>
                  <StepTitle n={1} title="Background" />
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-white/5 ring-1 ring-white/10 p-1">
                    {(
                      [
                        ["keep", "Keep"],
                        ["edges", "Remove"],
                        ["all", "Remove all"],
                      ] as [BgMode, string][]
                    ).map(([id, label]) => (
                      <button key={id} onClick={() => set({ bg: id })} aria-pressed={edit.bg === id} className={segBtn(edit.bg === id)}>
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-white/50 mt-2 leading-relaxed">
                    {edit.bg === "keep"
                      ? "Prints exactly as uploaded, background included."
                      : edit.bg === "edges"
                        ? "Removes the background around your design. The same colour inside it (eyes, letter holes) stays."
                        : "Removes this colour everywhere, including inside letters and shapes."}
                  </p>

                  {edit.bg !== "keep" && (
                    <div className="mt-4 space-y-4">
                      <div className="flex items-center gap-2.5 rounded-xl bg-white/5 ring-1 ring-white/10 p-2.5">
                        <span className="w-8 h-8 rounded-lg ring-1 ring-white/20 shrink-0" style={{ backgroundColor: toHex(edit.color) }} />
                        <span className="text-xs flex-1 min-w-0">
                          <span className="block font-semibold">Colour to remove</span>
                          <span className="font-mono text-white/50">{toHex(edit.color)}</span>
                        </span>
                        <button
                          onClick={() => setPicking((p) => !p)}
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                            picking ? "bg-lime text-ink" : "bg-white/10 hover:bg-white/20"
                          }`}
                        >
                          <Pipette className="w-3.5 h-3.5" /> {picking ? "Tap image" : "Pick"}
                        </button>
                      </div>
                      <Slider
                        label="Strength"
                        value={edit.tolerance}
                        max={60}
                        onChange={(tolerance) => set({ tolerance })}
                        hint="Raise it if background is left over. Lower it if your design gets cut."
                      />
                      <Slider
                        label="Smooth edges"
                        value={edit.soften}
                        max={40}
                        onChange={(soften) => set({ soften })}
                        hint="Softens the cut-out edge so it isn't jagged."
                      />
                    </div>
                  )}
                </section>

                <section>
                  <StepTitle n={2} title="Crop" />
                  <p className="text-[11px] text-white/50 mb-3">Drag the box or its corners on the image.</p>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={trim} className={chip}>
                      <Scissors className="w-3.5 h-3.5" /> Trim to artwork
                    </button>
                    <button onClick={() => set({ crop: { ...FULL_CROP } })} disabled={!cropped} className={chip}>
                      <RotateCcw className="w-3.5 h-3.5" /> Reset crop
                    </button>
                  </div>
                </section>

                {lowRes && (
                  <p className="text-[11px] leading-relaxed rounded-xl bg-amber-400/10 ring-1 ring-amber-400/30 text-amber-200 p-3">
                    This artwork is quite small ({printIn}). Big prints may look soft. Files at least 2000 px wide print best.
                  </p>
                )}
                {error && <p className="text-xs text-red-400">{error}</p>}
              </div>

              {/* Always-visible actions */}
              <div className="shrink-0 border-t border-white/10 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] flex gap-2">
                <button onClick={onCancel} className="flex-1 rounded-full ring-1 ring-white/20 py-3 text-sm font-semibold hover:bg-white/5">
                  Cancel
                </button>
                <button
                  onClick={apply}
                  disabled={busy}
                  className="flex-[2] inline-flex items-center justify-center gap-2 rounded-full bg-lime text-ink py-3 text-sm font-semibold hover:bg-white transition-colors disabled:opacity-60"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Use this artwork
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function StepTitle({ n, title }: { n: number; title: string }) {
  return (
    <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-white/70 mb-3">
      <span className="w-5 h-5 rounded-full bg-white/10 text-white text-[10px] flex items-center justify-center">{n}</span>
      {title}
    </p>
  );
}

function Slider({ label, value, max, onChange, hint }: { label: string; value: number; max: number; onChange: (v: number) => void; hint: string }) {
  return (
    <label className="block">
      <span className="flex justify-between text-xs font-semibold">
        {label} <span className="text-white/50 font-normal tabular-nums">{value}</span>
      </span>
      <input
        type="range"
        min={0}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full mt-1.5 accent-[#d4ff3a]"
      />
      <span className="block text-[11px] text-white/45 leading-relaxed">{hint}</span>
    </label>
  );
}
