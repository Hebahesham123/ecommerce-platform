"use client";

import { createContext, useContext } from "react";
import type { Role, Section } from "@/lib/permissions";

/**
 * Who is looking at the dashboard, for the parts of it drawn in the browser.
 *
 * The sidebar hides a section this person may not open, and the Users screen
 * only appears for an owner. Neither is a security measure — a hidden menu
 * item is a hidden link, not a closed door, and the server refuses the page
 * and the action regardless. This exists so the dashboard is not full of
 * things that answer "no permission" when clicked.
 *
 * Filled by the dashboard layout from `currentViewer()`, which is the same
 * source the server refuses with, so the menu and the server cannot disagree.
 */
export type ViewerInfo = {
  username: string;
  name: string;
  role: Role;
  /** Already expanded: owner and admin arrive with every section listed. */
  sections: Section[];
  canManageUsers: boolean;
};

const EMPTY: ViewerInfo = {
  username: "",
  name: "",
  role: "limited",
  sections: [],
  canManageUsers: false,
};

const Ctx = createContext<ViewerInfo>(EMPTY);

export function ViewerProvider({ value, children }: { value: ViewerInfo; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useViewer(): ViewerInfo {
  return useContext(Ctx);
}

/** May this person see a menu entry for this section? */
export function useCanSee(section: Section | "home" | null): boolean {
  const viewer = useViewer();
  if (section === "home") return true;
  if (!section) return false;
  return viewer.sections.includes(section);
}
