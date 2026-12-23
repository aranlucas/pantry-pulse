import { afterEach, expect, it, vi } from "vitest";

import { runAction } from "@/client/run-action";

afterEach(() => vi.unstubAllGlobals());

it("reports only unexpected UI rejections to the browser, once with the original error", async () => {
  const report = vi.fn();
  const error = new Error("Unexpected failure");

  vi.stubGlobal("reportError", report);
  runAction(Promise.resolve());
  runAction(Promise.reject(error));
  await Promise.resolve();

  expect(report).toHaveBeenCalledExactlyOnceWith(error);
});
