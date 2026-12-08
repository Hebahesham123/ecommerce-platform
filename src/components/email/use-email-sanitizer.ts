"use client";

import { useEffect, useState } from "react";
import { emailSanitizerReady } from "@/lib/email";

/**
 * Loads lib/email-sanitize (sanitize-html, ~65 kB gzipped) only when a shown
 * template has a Custom Liquid section. Returns a number that changes once it
 * has loaded: put it in the dependencies of anything that renders email HTML.
 */
export function useEmailSanitizer(needed: boolean): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!needed || emailSanitizerReady()) return;
    let live = true;
    void import("@/lib/email-sanitize").then(() => {
      if (live) setVersion((v) => v + 1);
    });
    return () => {
      live = false;
    };
  }, [needed]);
  return version;
}
