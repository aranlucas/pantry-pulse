import type { View } from "./types";

const DESKTOP_LAYOUT_QUERY = "(width > 1024px)";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function scrollDashboardToView(view: View): void {
  const behavior = window.matchMedia(REDUCED_MOTION_QUERY).matches ? "auto" : "smooth";
  const isDesktop = window.matchMedia(DESKTOP_LAYOUT_QUERY).matches;

  if (isDesktop) {
    document.querySelector(`#${view}-view`)?.scrollIntoView({ behavior, block: "start" });

    return;
  }

  window.scrollTo({ top: 0, behavior });
}
