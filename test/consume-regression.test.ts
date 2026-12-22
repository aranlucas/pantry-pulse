import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { applyAdjustment, getItem } from "@/server/repository";

it("replays a concurrent consume that commits after the duplicate reads stock", async () => {
  await env.DB.prepare(
    "INSERT INTO items (id, name, quantity) VALUES ('itm-last', 'Last bag', 1)",
  ).run();

  const input = {
    eventId: "evt-last-bag",
    itemId: "itm-last",
    delta: -1,
    source: "admin" as const,
    reason: "consume last bag",
  };

  let reads = 0;
  let original: Awaited<ReturnType<typeof applyAdjustment>> | undefined;

  // Real D1 for every query. The duplicate reads one bag and no event; the original
  // then takes that bag before the duplicate continues to its write.
  // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment
  const overtaken: D1Database = {
    prepare: env.DB.prepare.bind(env.DB),
    async batch<T>(statements: D1PreparedStatement[]) {
      const results = await env.DB.batch<T>(statements);
      reads += 1;

      if (reads === 1) {
        original = await applyAdjustment(env.DB, input);
      }

      return results;
    },
    exec: env.DB.exec.bind(env.DB),
    withSession: env.DB.withSession.bind(env.DB),
    dump: env.DB.dump.bind(env.DB),
  };

  expect(await applyAdjustment(overtaken, input)).toMatchObject({
    idempotentReplay: true,
    item: { quantity: 0 },
  });
  expect(original).toMatchObject({ idempotentReplay: false, item: { quantity: 0 } });
  expect(await getItem(env.DB, "itm-last")).toMatchObject({ quantity: 0 });
  expect(
    await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM inventory_events WHERE id = 'evt-last-bag'",
    ).first(),
  ).toEqual({ count: 1 });
});
