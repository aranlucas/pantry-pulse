import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { restoreSession } from "@/client/session";
import { confirmCount, fetchSnapshot } from "@/client/api";

describe("API error boundary", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [{ error: "station error" }, 400, "station error"],
    [{ error: { message: "nested error" } }, 422, "nested error"],
    [{ message: "top error", error: { message: "nested error" } }, 400, "top error"],
    [{ message: 0, error: { message: "nested error" } }, 400, "Request failed (400)."],
    [null, 401, "That token did not unlock this pantry."],
  ])("retains message precedence and fallbacks for %j", async (body, status, message) => {
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(body), { status })));
    await expect(fetchSnapshot("test-token")).rejects.toThrow(message);
  });
});

type CapturedRequest = { url: string; method: string | undefined; body: unknown };

describe("count confirmation request", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends only a compare-and-set count, never link fields that could clear a tag", async () => {
    const requests: CapturedRequest[] = [];
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      requests.push({
        url,
        method: init?.method,
        body: z.json().parse(JSON.parse(z.string().parse(init?.body))),
      });

      return Promise.resolve(new Response(JSON.stringify({ item: {} }), { status: 200 }));
    });

    await confirmCount("test-token", "itm/milk", 3);

    expect(requests).toEqual([
      {
        url: "/api/items/itm%2Fmilk/link",
        method: "POST",
        body: { onHand: 3, expectedQuantity: 3 },
      },
    ]);
  });
});

describe("dashboard session upgrade", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("exchanges the legacy token once and restores subsequent reloads using the tab identifier", async () => {
    const tabId = crypto.randomUUID();
    const storage = new Map([["pantry-pulse-admin-token", "previous-admin-token"]]);
    vi.stubGlobal("window", {
      setTimeout,
      clearTimeout,
      isSecureContext: true,
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    });
    vi.stubGlobal("navigator", { cookieEnabled: true });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tabId, snapshot: {} }))
      .mockResolvedValueOnce(Response.json({}));

    vi.stubGlobal("fetch", fetchMock);

    expect(await restoreSession()).toMatchObject({ phase: "ready", tabId });
    expect(storage.has("pantry-pulse-admin-token")).toBe(false);
    expect([...storage.values()]).toEqual([tabId]);
    expect(await restoreSession()).toMatchObject({ phase: "ready", tabId });

    const [loginUrl, login] = fetchMock.mock.calls[0] ?? [];
    const [reloadUrl, reload] = fetchMock.mock.calls[1] ?? [];
    expect(loginUrl).toBe("/api/session");
    expect(new Headers(login?.headers).get("Authorization")).toBe("Bearer previous-admin-token");
    expect(reloadUrl).toBe("/api/snapshot");
    const headers = new Headers(reload?.headers);
    expect(headers.get("X-Pantry-Tab")).toBe(tabId);
    expect(headers.has("Authorization")).toBe(false);
  });
});
