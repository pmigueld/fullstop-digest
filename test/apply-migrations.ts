import { env } from "cloudflare:test";
import m0001 from "../migrations/0001_init.sql";
import m0002 from "../migrations/0002_perf_indexes.sql";
import m0003 from "../migrations/0003_post_state.sql";
import m0004 from "../migrations/0004_prompt.sql";
import m0005 from "../migrations/0005_canonical_id.sql";
import { runSql } from "./sql";

await runSql(env.DB, m0001);

const hasItemCount = await env.DB.prepare(
  "SELECT 1 AS ok FROM pragma_table_info('digests') WHERE name = 'item_count'",
).first();
if (!hasItemCount) {
  await runSql(env.DB, m0002);
}

const hasPostState = await env.DB.prepare(
  "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'post_state'",
).first();
if (!hasPostState) {
  await runSql(env.DB, m0003);
}

await runSql(env.DB, m0004);
if (!await env.DB.prepare("SELECT 1 FROM pragma_table_xinfo('items') WHERE name = 'canonical_id'").first()) {
  await runSql(env.DB, m0005);
}
