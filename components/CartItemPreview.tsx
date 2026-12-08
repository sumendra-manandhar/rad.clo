"use client";

// A cart item opened from the checkout: the garment in 3D with its prints,
// everything about the order line, and a way back into the 3D studio to edit it.

import { useEffect } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Loader2, Pencil, X } from "lucide-react";
import type { CartItem } from "@/lib/types";
import { formatPrice, garmentModel } from "@/lib/garments";
import { areaNumber, currentPlacement, getLocation } from "@/lib/print-locations";
import { DRAFT_KEY, draftFromCartItem } from "@/lib/studio-draft";

const TShirtViewer = dynamic(() => import("@/components/TShirtViewer"), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 flex items-center justify-center text-muted">
      <Loader2 className="w-6 h-6 animate-spin" />
    </div>
  ),
});

export default function CartItemPreview({ item, onClose }: { item: CartItem; onClose: () => void }) {
  const router = useRouter();
  const shape = garmentModel(item.garment);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    // Keep the page behind still while the window is open
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  const prints = item.prints.map((p, i) => ({
    id: String(i),
    location: p.location,
    src: p.artworkUrl,
    placement: currentPlacement(p, shape),
    aspect: p.aspect || 1,
    // Uploads print exactly as edited, so their background mustn't be hidden
    knockout: p.designType !== "upload",
  }));

  const edit = () => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draftFromCartItem(item)));
    } catch {
      // storage full / private mode: the studio opens empty
    }
    router.push(`/customize?edit=${encodeURIComponent(item.id)}`);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[80] bg-ink/60 backdrop-blur-sm flex items-center justify-center p-2 sm:p-6 animate-in fade-in duration-200"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal
        aria-label="Your order item"
        className="relative w-full max-w-6xl h-[calc(100dvh-1rem)] sm:h-[calc(100dvh-3rem)] max-h-[820px] rounded-[2rem] bg-paper shadow-2xl overflow-hidden flex flex-col lg:flex-row animate-in zoom-in-95 duration-200"
      >
        <div className="relative flex-1 min-h-[45%] bg-linear-to-br from-white via-[#f3f6fa] to-[#d9e2ee]">
          <div className="absolute inset-0 grain opacity-50 pointer-events-none" />
          <TShirtViewer model={shape} studio color={item.color} prints={prints} autoRotate={false} />
          <p className="absolute bottom-3 left-1/2 -translate-x-1/2 text-[11px] text-muted bg-white/80 backdrop-blur rounded-full px-3 py-1 pointer-events-none">
            Drag to turn · scroll to zoom
          </p>
        </div>

        <aside className="lg:w-[400px] shrink-0 max-h-[55%] lg:max-h-none flex flex-col bg-white border-t lg:border-t-0 lg:border-l border-line">
          <div className="flex items-start justify-between gap-3 px-5 pt-5">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-muted">In your cart</p>
              <h2 className="font-display text-2xl font-bold tracking-tight truncate mt-0.5">{item.garmentLabel}</h2>
              <p className="text-sm text-muted">
                {item.colorLabel} · Size {item.size} · {item.qty} {item.qty === 1 ? "piece" : "pieces"}
              </p>
            </div>
            <button
              onClick={onClose}
              aria-label="Close"
              className="shrink-0 w-10 h-10 rounded-full bg-paper flex items-center justify-center hover:bg-line"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
            <p className="text-[11px] font-bold uppercase tracking-widest text-muted mb-2">
              {item.prints.length ? `Prints · ${item.prints.length}` : "No prints"}
            </p>
            <ul className="space-y-2">
              {item.prints.map((p, i) => {
                const loc = getLocation(p.location, shape);
                const wIn = loc ? currentPlacement(p, shape).w * loc.inches.w : 0;
                return (
                  <li key={i} className="flex items-center gap-3 rounded-2xl bg-paper p-2.5">
                    <span className="w-14 h-14 shrink-0 rounded-xl bg-white border border-line overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element -- customer and store artwork */}
                      <img src={p.artworkUrl} alt="" className="w-full h-full object-contain p-1" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <span className="w-4 h-4 rounded-full bg-[#c99700] text-white text-[9px] font-black flex items-center justify-center">
                          {loc ? areaNumber(loc) : "?"}
                        </span>
                        {loc?.label ?? p.location}
                      </span>
                      <span className="block text-sm font-semibold truncate mt-0.5">{p.designName}</span>
                      {wIn > 0 && <span className="block text-[11px] text-muted">{wIn.toFixed(1)}″ wide</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="px-5 pb-5 pt-3 border-t border-line">
            <div className="flex items-baseline justify-between mb-3">
              <span className="text-sm font-semibold">
                Total{item.qty > 1 && <span className="text-muted font-normal"> · {formatPrice(item.unitPrice)} × {item.qty}</span>}
              </span>
              <span className="font-display text-2xl font-bold">{formatPrice(item.unitPrice * item.qty)}</span>
            </div>
            <button
              onClick={edit}
              className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-lime text-ink font-semibold text-sm py-3.5 hover:bg-ink hover:text-lime transition-colors"
            >
              <Pencil className="w-4 h-4" /> Edit in 3D studio
            </button>
            <p className="text-[11px] text-muted text-center mt-2">
              Your changes replace this item when you add it to the cart again.
            </p>
          </div>
        </aside>
      </div>
    </div>,
    document.body
  );
}
