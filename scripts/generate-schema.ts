import { writeFileSync } from "node:fs";
import { z } from "zod";
import { digestSchema } from "../src/schema.ts";

const schema = z.toJSONSchema(digestSchema, { target: "draft-07" });
writeFileSync(new URL("../schema/digest.schema.json", import.meta.url), `${JSON.stringify(schema, null, 2)}\n`);
