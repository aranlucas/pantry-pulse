import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { defineService } from "e2e";
import cloudflare from "../cloudflare.config.ts";
import { e2ePersistPath } from "./state.ts";

const run = promisify(execFile);
const database = cloudflare.worker.env.DB.id;

if (database === undefined) {
  throw new Error("cloudflare.config.ts must declare the D1 database id");
}

// Starts before the app: wipes this directory, applies migrations, loads the sample pantry.
export const pantryDb = defineService({
  async *start({ signal }) {
    const local = ["--local", "--persist-to", e2ePersistPath];
    await rm(e2ePersistPath, { recursive: true, force: true });
    await run("pnpm", ["exec", "cf", "d1", "migrations", "apply", database, ...local], { signal });

    const sql = await readFile("scripts/seed.sql", "utf8");
    await run("pnpm", ["exec", "cf", "d1", "raw", database, ...local, "--sql", sql], { signal });

    yield {};
  },
});
