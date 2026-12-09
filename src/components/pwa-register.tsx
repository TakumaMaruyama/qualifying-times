"use client";

import { useEffect } from "react";

export function PwaRegister() {
  useEffect(() => {
    if (window.self !== window.top || new URLSearchParams(window.location.search).get("embed") === "mns" || !("serviceWorker" in navigator)) {
      return;
    }

    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((error: unknown) => {
      console.error("Service worker registration failed:", error);
    });
  }, []);

  return null;
}
