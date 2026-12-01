import { afterEach, expect, it, vi } from "vitest";

import { scrollDashboardToView } from "@/client/motion";

afterEach(() => vi.unstubAllGlobals());

it("scrolls to the desktop section or mobile page top with the browser's motion preference", () => {
  const scrollIntoView = vi.fn();
  const scrollTo = vi.fn();
  const matchMedia = vi.fn((query: string) => ({ matches: query === "(width > 1024px)" }));

  vi.stubGlobal("window", { matchMedia, scrollTo });
  vi.stubGlobal("document", {
    querySelector: (selector: string) =>
      selector === "#activity-view" ? { scrollIntoView } : null,
  });

  scrollDashboardToView("activity");
  expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ behavior: "smooth", block: "start" });
  expect(scrollTo).not.toHaveBeenCalled();

  matchMedia.mockImplementation((query) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
  }));
  scrollDashboardToView("activity");
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: "auto" });
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});
