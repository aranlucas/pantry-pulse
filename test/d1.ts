/** The real database with only `batch` replaced, so a test can act around one D1 transaction. */
export function withBatch(db: D1Database, batch: D1Database["batch"]): D1Database {
  // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment
  return {
    prepare: db.prepare.bind(db),
    batch,
    exec: db.exec.bind(db),
    withSession: db.withSession.bind(db),
    dump: db.dump.bind(db),
  };
}
