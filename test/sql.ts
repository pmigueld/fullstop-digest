// Migrations are split on semicolons, so a migration must not put one inside a comment or string.
export function splitSql(sql: string): string[] {
  return sql
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

export async function runSql(db: D1Database, sql: string): Promise<void> {
  for (const statement of splitSql(sql)) {
    await db.prepare(statement).run();
  }
}
