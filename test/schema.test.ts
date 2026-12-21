import { expect, it } from "vitest";
import { z } from "zod";
import example from "../examples/digest.example.json";
import committed from "../schema/digest.schema.json";
import { digestSchema } from "../src/schema";

it("keeps schema/digest.schema.json in sync with zod", () => {
  expect(z.toJSONSchema(digestSchema, { target: "draft-07" })).toEqual(committed);
});

it("accepts the committed example", () => {
  const parsed = digestSchema.safeParse(example);
  expect(parsed.success).toBe(true);
});
