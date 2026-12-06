"use client";

import { useEffect } from "react";

/**
 * Warms the 3D viewer in the background: once the page has loaded and the
 * browser is idle, it fetches the viewer's code, which in turn preloads the
 * tee and hoodie models (see TShirtViewer). Opening the studio afterwards
 * shows the garment without waiting on a download. Skipped for visitors on
 * data saver or a very slow connection.
 */
export default function ModelPrefetch() {
  useEffect(() => {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? "")) return;

    let cancelled = false;
    let idleId: number | undefined;
    const warm = () => {
      if (!cancelled) import("@/components/TShirtViewer");
    };
    const schedule = () => {
      idleId = window.requestIdleCallback
        ? window.requestIdleCallback(warm, { timeout: 5000 })
        : window.setTimeout(warm, 2000);
    };

    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });

    return () => {
      cancelled = true;
      window.removeEventListener("load", schedule);
      if (idleId !== undefined) {
        if (window.cancelIdleCallback) window.cancelIdleCallback(idleId);
        else clearTimeout(idleId);
      }
    };
  }, []);

  return null;
}
