import { beforeEach, test } from "@e2e-dev/web";
import { expect } from "e2e";
import { pantrySnapshotSchema } from "../src/shared/pantry.ts";

beforeEach(async ({ app, screen, browser }) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(screen.getByRole("button", "Lock pantry dashboard")).toBeVisible();

  const status = await browser.evaluate(async () => {
    const response = await fetch("/api/items/itm-coffee/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ onHand: 1, rfidUid: null }),
    });

    return response.status;
  });

  expect(status).toBe(200);
  await screen.getByRole("button", "Lock pantry dashboard").tap();
  await expect(screen.getByRole("button", "Sign in")).toBeVisible();
});

test("unlock, adjust real stock, persist, and lock", async ({ app, screen, browser }) => {
  await app.open("/");
  await expect(screen.getByRole("heading", "Open your pantry")).toBeVisible();
  await screen.getByRole("button", "Sign in").tap();
  const stock = browser.locator("#item-controls-itm-coffee output");
  await expect(stock).toHaveText("1");
  await screen.getByRole("button", "Add one bag of Coffee beans").tap();
  await expect(stock).toHaveText("2");
  await expect(browser.locator(".notice-success")).toContainText("Coffee beans restocked");
  await expect(browser.locator("#activity-view")).toContainText("Coffee beans");
  await app.open("/");
  await expect(stock).toHaveText("2");
  await screen.getByRole("button", "Remove one bag of Coffee beans").tap();
  await expect(stock).toHaveText("1");
  await expect(browser.locator(".shopping-pane")).toContainText("Coffee beans");
  await screen.getByRole("button", "Lock pantry dashboard").tap();
  await expect(screen.getByRole("heading", "Open your pantry")).toBeVisible();
  await app.open("/");
  await expect(screen.getByRole("button", "Sign in")).toBeVisible();
});

test("committed adjustment survives a failed refresh without a second write", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
  let fail = true;
  await browser.route("**/api/snapshot", async (route) => {
    if (fail) {
      fail = false;
      await route.fulfill({ status: 503, json: { error: { message: "fixture outage" } } });
    } else {
      await route.continue();
    }
  });
  await screen.getByRole("button", "Add one bag of Coffee beans").tap();
  await expect(screen.getByRole("alert")).toContainText("The count was saved");
  await expect(browser.locator(".notice-success")).toContainText("Coffee beans restocked");
  await screen.getByRole("button", "Try again").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("2");
  await screen.getByRole("button", "Remove one bag of Coffee beans").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
});

test("a late unauthorized response cannot lock a new session", async ({ app, screen, browser }) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
  let entered!: () => void;
  let release!: () => void;

  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });

  const resumed = new Promise<void>((resolve) => {
    release = resolve;
  });

  await browser.route("**/api/items/itm-coffee/adjust", async (route) => {
    entered();
    await resumed;
    await route.fulfill({ status: 401, json: { error: { message: "old session expired" } } });
  });
  await screen.getByRole("button", "Add one bag of Coffee beans").tap();
  await ready;
  await screen.getByRole("button", "Lock pantry dashboard").tap();
  await expect(screen.getByRole("button", "Sign in")).toBeVisible();
  const response = browser.waitForResponse("**/api/items/itm-coffee/adjust");
  release();
  await response;
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
  await screen.getByRole("button", "Link a tag").tap();
  await expect(screen.getByRole("dialog")).toBeVisible();
});

test("link a tag and correct stock atomically, retaining success if refresh fails", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await screen.getByRole("button", "Link a tag").tap();
  await screen.getByLabel("Pantry item").selectOption({ value: "itm-coffee" });
  await screen.getByLabel("Tag UID").fill("A1B2C3D4");
  await screen.getByLabel("On hand").fill("4");
  await browser.route("**/api/snapshot", async (route) => {
    await route.fulfill({ status: 503, json: { error: { message: "fixture outage" } } });
  });
  await screen.getByRole("button", "Save item").tap();
  await expect(screen.getByRole("alert")).toContainText("The link was saved");
  await expect(browser.locator(".notice-success")).toContainText("Coffee beans linked");
  await expect(screen.getByRole("dialog")).not.toBeVisible();
  await browser.unroute("**/api/snapshot");
  await screen.getByRole("button", "Try again").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("4");
  await app.open("/");
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("4");
  await expect(browser.locator(".inventory-list")).toContainText("A1B2C3D4");
});

test("a delayed refresh cannot replace newer stock", async ({ app, screen, browser }) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
  let calls = 0;

  let entered!: () => void;
  let release!: () => void;

  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });

  const resumed = new Promise<void>((resolve) => {
    release = resolve;
  });

  await browser.route("**/api/snapshot", async (route) => {
    calls += 1;

    if (calls === 1) {
      await route.fulfill({ status: 503, json: { error: { message: "fixture outage" } } });
    } else if (calls === 2) {
      const previous = await route.fetch();
      const body = await previous.text();
      entered();
      await resumed;
      await route.fulfill({ status: 200, contentType: "application/json", body });
    } else {
      await route.continue();
    }
  });
  await screen.getByRole("button", "Add one bag of Coffee beans").tap();
  await expect(screen.getByRole("alert")).toBeVisible();
  await screen.getByRole("button", "Try again").tap();
  await ready;

  try {
    await screen.getByRole("button", "Add one bag of Coffee beans").tap();
    await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("3");
  } finally {
    release();
  }

  await expect(browser.locator(".dashboard-notices")).not.toContainText("Refreshing pantry");
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("3");
  await screen.getByRole("button", "Link a tag").tap();
  await screen.getByLabel("Pantry item").selectOption({ value: "itm-coffee" });
  await expect(screen.getByLabel("On hand")).toHaveValue("3");
});

test("shows stock changed elsewhere when the tab becomes visible again", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");

  const status = await browser.evaluate(async () => {
    const response = await fetch("/api/items/itm-coffee/adjust", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventId: `web-${crypto.randomUUID()}`, delta: 2 }),
    });

    document.dispatchEvent(new Event("visibilitychange"));

    return response.status;
  });

  expect(status).toBe(200);
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("3");
});

test("checks counts on the shelf, survives a change in between, and adds what is missing", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");

  const status = await browser.evaluate(async () => {
    const response = await fetch("/api/items/itm-oats/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ onHand: 2 }),
    });

    return response.status;
  });

  expect(status).toBe(200);

  // Age exactly two counts for this visit; every later snapshot is the real one.
  let aged = false;
  await browser.route("**/api/snapshot", async (route) => {
    if (aged) {
      await route.continue();

      return;
    }

    aged = true;
    const response = await route.fetch();
    const snapshot = pantrySnapshotSchema.parse(await response.json());
    await route.fulfill({
      status: 200,
      json: {
        ...snapshot,
        items: snapshot.items.map((item) => ({
          ...item,
          countedAt: ["itm-coffee", "itm-oats"].includes(item.id) ? null : snapshot.generatedAt,
        })),
      },
    });
  });
  await app.open("/");
  await screen.getByRole("button", "Check 2 counts").tap();

  // Stock changes after the coffee card appeared, as a station scan would change it.
  await expect(screen.getByRole("heading", "Coffee beans")).toBeVisible();
  await expect(browser.locator(".check-confirm")).toBeFocused();

  const scanned = await browser.evaluate(async () => {
    const response = await fetch("/api/items/itm-coffee/adjust", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventId: `web-${crypto.randomUUID()}`, delta: 1 }),
    });

    return response.status;
  });

  expect(scanned).toBe(200);
  await screen.getByRole("button", "Count is right 1 bag").tap();

  await expect(screen.getByRole("heading", "Rolled oats")).toBeVisible();
  await screen.getByRole("button", "One fewer canister").tap();
  await screen.getByRole("button", "Save 1 canister").tap();

  await expect(screen.getByRole("heading", "Coffee beans")).toBeVisible();
  await expect(browser.locator(".check-context")).toHaveText("Changed while you were counting");
  await expect(screen.getByLabel("Coffee beans on hand")).toHaveValue("2");
  await screen.getByRole("button", "Count is right 2 bag").tap();

  await expect(screen.getByRole("heading", "2 items checked")).toBeVisible();
  await expect(browser.locator(".check-done h2")).toBeFocused();
  await expect(browser.locator(".check-context")).toContainText("1 count corrected.");
  await screen.getByRole("button", "Found something that isn't listed? Add it").tap();

  // The Worker adds the item, but its response never arrives.
  await browser.route("**/api/items", async (route) => {
    await route.fetch();
    await route.abort();
  });

  const name = `Flour ${Date.now()}`;
  await screen.getByLabel("Item name").fill(name);
  await screen.getByLabel("Target").fill("2");
  await screen.getByRole("button", "Add item").last().tap();
  await expect(browser.locator(".inventory-list")).toContainText(name);
  await expect(browser.locator("#item-controls-itm-oats output")).toHaveText("1");
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("2");
  await expect(browser.locator(".shopping-pane")).toContainText("Rolled oats");
});

// The dummy DEVICE_TOKEN in e2e/.dev.vars.e2e.
const stationToken = "replace-with-a-different-long-random-device-token";

test("undo a mistaken station scan once, and a replayed scan does not subtract again", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");

  // Station traffic: link the tag, then consume one bag.
  const statuses = await browser.evaluate(async (token) => {
    const link = await fetch("/api/items/itm-coffee/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rfidUid: "A1B2C3D4" }),
    });

    const scan = await fetch("/api/device/scans", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ eventId: "evt-e2e-mistake", tagUid: "A1B2C3D4", mode: "consume" }),
    });

    document.dispatchEvent(new Event("visibilitychange"));

    return [link.status, scan.status];
  }, stationToken);

  expect(statuses).toEqual([200, 201]);
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("0");

  await screen.getByRole("button", "Undo use of Coffee beans").tap();
  await expect(browser.locator(".notice-success")).toContainText("Coffee beans scan undone");
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
  await expect(screen.getByRole("button", "Undo use of Coffee beans")).not.toBeVisible();

  // The station reconnects and uploads the same scan again.
  const replay = await browser.evaluate(async (token) => {
    const response = await fetch("/api/device/scans", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ eventId: "evt-e2e-mistake", tagUid: "A1B2C3D4", mode: "consume" }),
    });

    document.dispatchEvent(new Event("visibilitychange"));

    return response.status;
  }, stationToken);

  expect(replay).toBe(200);
  await app.open("/");
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
});
