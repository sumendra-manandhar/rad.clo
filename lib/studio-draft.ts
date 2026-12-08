// The 3D studio keeps the design being worked on in the browser (a "draft"),
// so it survives a reload. A cart item can be turned back into a draft to
// edit it in the studio (/customize?edit=<cart item id>).

import type { CartItem } from "@/lib/types";
import { garmentModel } from "@/lib/garments";
import { currentPlacement, getLocation, toGuideBox, type GuideBox } from "@/lib/print-locations";

type DraftLayer = { id: string; area: string; aspect: number; box: GuideBox } & (
  | { type: "gallery"; designId: string }
  | { type: "upload"; src: string; name: string }
);

export const DRAFT_KEY = "radclo:studio-draft";

/**
 * A cart item as a studio draft. Store designs come back as store designs;
 * uploads and text come back as images (text is printed from its rendered
 * image, so it can be moved and resized but not retyped).
 */
export function draftFromCartItem(item: CartItem) {
  const shape = garmentModel(item.garment);
  const stamp = Date.now().toString(36);
  const layers = item.prints.flatMap((p, i): DraftLayer[] => {
    const loc = getLocation(p.location, shape);
    if (!loc || !p.placement) return [];
    const base = {
      id: `C${stamp}${i}`,
      area: p.location,
      aspect: p.aspect || 1,
      box: toGuideBox(loc, currentPlacement(p, shape)),
    };
    return p.designType === "gallery" && p.designId
      ? [{ ...base, type: "gallery" as const, designId: p.designId }]
      : [{ ...base, type: "upload" as const, src: p.artworkUrl, name: p.designName }];
  });
  return { garment: item.garment, color: item.color, size: item.size, qty: item.qty, layers };
}
