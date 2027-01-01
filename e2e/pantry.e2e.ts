import { beforeEach, test, type Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { pantrySnapshotSchema } from "../src/shared/pantry.ts";

type Post = {
  path: string;
  body: Record<string, string | number | null>;
  token: string | null;
  visible: boolean;
};

type PostOptions = { token?: string | null; visible?: boolean };

/** POST as the signed-in tab would, or as the station with its token. Resolves to the status. */
function post(
  browser: Browser,
  path: string,
  body: Post["body"],
  { token = null, visible = false }: PostOptions = {},
): Promise<number> {
  return browser.evaluate(
    async (request: Post) => {
      const headers = new Headers({ "Content-Type": "application/json" });

      if (request.token) {
        headers.set("Authorization", `Bearer ${request.token}`);
      }

      const response = await fetch(request.path, {
        method: "POST",
        headers,
        body: JSON.stringify(request.body),
      });

      if (request.visible) {
        document.dispatchEvent(new Event("visibilitychange"));
      }

      return response.status;
    },
    { path, body, token, visible },
  );
}

beforeEach(async ({ app, screen, browser }) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(screen.getByRole("button", "Lock pantry dashboard")).toBeVisible();

  expect(await post(browser, "/api/items/itm-coffee/link", { onHand: 1, rfidUid: null })).toBe(200);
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
  const { promise: ready, resolve: entered } = Promise.withResolvers<void>();
  const { promise: resumed, resolve: release } = Promise.withResolvers<void>();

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

test("linking a tag keeps details that were changed elsewhere", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await screen.getByRole("button", "Link a tag").tap();
  await screen.getByLabel("Pantry item").selectOption({ value: "itm-rice" });

  // An assistant links the catalog and raises the target while the form is open.
  const elsewhere = { catalogProvider: "example-grocery", providerItemId: "sku-rice", target: 4 };
  expect(await post(browser, "/api/items/itm-rice/link", elsewhere)).toBe(200);

  await screen.getByLabel("Tag UID").fill("DEADBEEF");
  await screen.getByLabel("Unit").fill("sack");
  await screen.getByRole("button", "Save item").tap();
  await expect(browser.locator(".notice-success")).toContainText("Jasmine rice linked");

  await screen.getByRole("button", "Link a tag").tap();
  await screen.getByLabel("Pantry item").selectOption({ value: "itm-rice" });
  await expect(screen.getByLabel("Tag UID")).toHaveValue("DEADBEEF");
  await expect(screen.getByLabel("Unit")).toHaveValue("sack");
  await expect(screen.getByLabel("Target")).toHaveValue("4");
  await expect(screen.getByLabel("Catalog provider")).toHaveValue("example-grocery");
  await expect(screen.getByLabel("Provider item ID")).toHaveValue("sku-rice");
});

test("a refused stock correction can be made again from the reopened link form", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await screen.getByRole("button", "Link a tag").tap();
  await screen.getByLabel("Pantry item").selectOption({ value: "itm-coffee" });

  const scanned = await post(browser, "/api/items/itm-coffee/adjust", {
    eventId: `web-${crypto.randomUUID()}`,
    delta: 1,
  });

  expect(scanned).toBe(200);
  await screen.getByLabel("Tag UID").fill("A1B2C3D4");
  await screen.getByLabel("On hand").fill("5");
  await screen.getByRole("button", "Save item").tap();
  await expect(screen.getByRole("alert")).toContainText("Inventory changed");
  await screen.getByRole("button", "Cancel").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("2");

  await screen.getByRole("button", "Link a tag").tap();
  await screen.getByLabel("Pantry item").selectOption({ value: "itm-coffee" });
  await screen.getByLabel("Tag UID").fill("A1B2C3D4");
  await screen.getByLabel("On hand").fill("5");
  await screen.getByRole("button", "Save item").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("5");
});

test("Escape cannot hide a form whose save then fails", async ({ app, screen, browser }) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await screen.getByRole("button", "Link a tag").tap();
  await screen.getByLabel("Pantry item").selectOption({ value: "itm-coffee" });
  await screen.getByLabel("Tag UID").fill("A1B2C3D4");
  const { promise: ready, resolve: entered } = Promise.withResolvers<void>();
  const { promise: resumed, resolve: release } = Promise.withResolvers<void>();

  await browser.route("**/api/items/itm-coffee/link", async (route) => {
    entered();
    await resumed;
    await route.fulfill({ status: 409, json: { error: { message: "Tag already linked" } } });
  });
  await screen.getByRole("button", "Save item").tap();
  await ready;

  // Chromium ignores preventDefault on a repeated Escape.
  await browser.keyboard.press("Escape");
  await browser.keyboard.press("Escape");
  await browser.keyboard.press("Escape");

  release();
  await expect(screen.getByRole("dialog")).toBeVisible();
  await expect(screen.getByRole("alert")).toContainText("Tag already linked");
  await screen.getByRole("button", "Cancel").tap();
  await expect(screen.getByRole("dialog")).not.toBeVisible();
});

test("a delayed refresh cannot replace newer stock", async ({ app, screen, browser }) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
  let calls = 0;
  const { promise: ready, resolve: entered } = Promise.withResolvers<void>();
  const { promise: resumed, resolve: release } = Promise.withResolvers<void>();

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

  const status = await post(
    browser,
    "/api/items/itm-coffee/adjust",
    { eventId: `web-${crypto.randomUUID()}`, delta: 2 },
    { visible: true },
  );

  expect(status).toBe(200);
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("3");
});

test("clears an old connection error when the tab refreshes on its own", async ({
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
      await route.fulfill({ status: 503, json: { error: { message: "fixture outage" } } });
    } else {
      await route.continue();
    }
  });
  await screen.getByRole("button", "Add one bag of Coffee beans").tap();
  await expect(screen.getByRole("alert")).toContainText("The count was saved");

  // The outage ends; the tab becomes visible again and refreshes without the retry button.
  fail = false;
  await browser.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));

    return true;
  });
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("2");
  await expect(screen.getByRole("alert")).not.toBeVisible();
});

test("checks counts on the shelf, survives a change in between, and adds what is missing", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Sign in").tap();
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");

  expect(await post(browser, "/api/items/itm-oats/link", { onHand: 2 })).toBe(200);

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

  const scanned = await post(browser, "/api/items/itm-coffee/adjust", {
    eventId: `web-${crypto.randomUUID()}`,
    delta: 1,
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
  const scan = { eventId: "evt-e2e-mistake", tagUid: "A1B2C3D4", mode: "consume" };
  const link = await post(browser, "/api/items/itm-coffee/link", { rfidUid: "A1B2C3D4" });

  const first = await post(browser, "/api/device/scans", scan, {
    token: stationToken,
    visible: true,
  });

  const statuses = [link, first];

  expect(statuses).toEqual([200, 201]);
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("0");

  await screen.getByRole("button", "Undo use of Coffee beans").tap();
  await expect(browser.locator(".notice-success")).toContainText("Coffee beans scan undone");
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
  await expect(screen.getByRole("button", "Undo use of Coffee beans")).not.toBeVisible();

  // The station reconnects and uploads the same scan again.
  const replay = await post(browser, "/api/device/scans", scan, {
    token: stationToken,
    visible: true,
  });

  expect(replay).toBe(200);
  await app.open("/");
  await expect(browser.locator("#item-controls-itm-coffee output")).toHaveText("1");
});
