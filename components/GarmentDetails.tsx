// Garment-specific details drawn over the shared flat pattern (PANELS in
// lib/print-locations.ts), so the position guide, the homepage price builder,
// the order view and admin all show which garment it is. The print areas are
// the same on every garment; only the drawing changes.

import type { GarmentPanel, GarmentShape } from "@/lib/print-locations";

export type { GarmentShape };

/**
 * Hoodie details drawn over the shared garment pieces: the hood and
 * drawstrings on the front, the hood lying on the back, the kangaroo pocket,
 * and ribbed cuffs and waistband.
 */
export function HoodieDetails({ panel, line, shade }: { panel: string; line: string; shade: string }) {
  const common = { fill: "none", stroke: line, strokeWidth: 4, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (panel === "front") {
    return (
      <g>
        {/* Hood opening crossing at the neck */}
        <path d="M160,42 Q178,118 250,132 Q322,118 340,42 Q250,22 160,42 Z" fill={shade} stroke={line} strokeWidth="4" />
        <path d="M200,46 Q214,100 250,108 Q286,100 300,46" {...common} />
        {/* Drawstrings */}
        <path d="M232,120 L228,218" {...common} />
        <path d="M268,120 L272,218" {...common} />
        <circle cx="228" cy="224" r="6" fill={line} />
        <circle cx="272" cy="224" r="6" fill={line} />
        {/* Kangaroo pocket */}
        <path d="M128,556 L128,446 Q132,398 180,388 L320,388 Q368,398 372,446 L372,556" {...common} strokeDasharray="2 9" />
        {/* Ribbed waistband */}
        <path d="M43,556 L457,556" {...common} />
      </g>
    );
  }
  if (panel === "back") {
    return (
      <g>
        {/* Hood lying on the back */}
        <path d="M660,42 Q750,22 840,42 Q850,138 800,178 Q750,204 700,178 Q650,138 660,42 Z" fill={shade} stroke={line} strokeWidth="4" />
        <path d="M750,36 L750,196" {...common} strokeDasharray="2 9" />
        <path d="M543,556 L957,556" {...common} />
      </g>
    );
  }
  // Sleeves: ribbed cuff
  const left = panel === "left-sleeve";
  return <path d={left ? "M84,930 L416,930" : "M584,930 L916,930"} {...common} />;
}

/** One flat garment piece: its outline plus the tee's neckline or the hoodie's details. */
export function PanelDrawing({
  panel,
  garment,
  fill,
  line,
  shade,
  strokeWidth = 4,
}: {
  panel: GarmentPanel;
  garment: GarmentShape;
  fill: string;
  line: string;
  shade: string;
  strokeWidth?: number;
}) {
  return (
    <>
      <path d={panel.outline} fill={fill} stroke={line} strokeWidth={strokeWidth} strokeLinejoin="round" />
      {garment === "hoodie" ? (
        <HoodieDetails panel={panel.id} line={line} shade={shade} />
      ) : (
        panel.neck && <path d={panel.neck} fill="none" stroke={line} strokeWidth={strokeWidth + 1} />
      )}
    </>
  );
}
