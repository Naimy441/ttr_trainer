"use client";

import { useSyncExternalStore } from "react";

// Phone / small-tablet touch layout. Add ?mobile=1 (or 0) to the URL to force it either way.
function compute(): boolean {
  const force = new URLSearchParams(window.location.search).get("mobile");
  if (force === "1") return true;
  if (force === "0") return false;
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  return coarse && Math.min(window.innerWidth, window.innerHeight) < 820;
}

function subscribe(cb: () => void) {
  const q = window.matchMedia("(pointer: coarse)");
  q.addEventListener("change", cb);
  window.addEventListener("resize", cb);
  return () => {
    q.removeEventListener("change", cb);
    window.removeEventListener("resize", cb);
  };
}

export function useMobile(): boolean {
  return useSyncExternalStore(subscribe, compute, () => false);
}
