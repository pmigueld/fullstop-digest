import { z } from "zod";
import { CAVEATS } from "./constants.ts";
import { DATE_RE, HANDLE_RE, HTTPS_RE, LIMITS, SINGLE_LINE_RE, TOPIC_RE } from "./contract.ts";
import { canonicalKey, isXPostUrl, linkHandleOf, publicUrl } from "./post.ts";
import { cleanText } from "./text.ts";

const link = z.string().max(LIMITS.url).regex(HTTPS_RE).refine(value => !!publicUrl(value), "Expected public HTTPS URL");
export const topicSchema = z.string().max(LIMITS.topic).regex(TOPIC_RE);
export const caveatSchema = z.enum(CAVEATS);

// Hidden characters are cleaned before trimming, so they cannot hide an empty string or pad a length.
const freeText = (max: number) =>
  z.string().overwrite(cleanText).trim().min(1).max(max);

function isRealDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const engagementSchema = z
  .strictObject({
    likes: z.number().int().nonnegative().optional(),
    reposts: z.number().int().nonnegative().optional(),
    replies: z.number().int().nonnegative().optional(),
    views: z.number().int().nonnegative().optional(),
  })
  .meta({ description: "Public counts from the post. All counts are optional." });

export const itemSchema = z
  .strictObject({
    title: freeText(LIMITS.title).meta({ description: "Short title for the post." }),
    url: link.meta({description: "Public HTTPS permalink without credentials."}),
    author: freeText(LIMITS.author).regex(SINGLE_LINE_RE).meta({
      description: "Author or publisher. For X posts use the matching handle without @.",
    }),
    summary: freeText(LIMITS.summary).meta({ description: "Aim for one to three sentences." }),
    why_it_matters: freeText(LIMITS.why)
      .regex(SINGLE_LINE_RE)
      .meta({ description: "One line on why this post is in the digest." }),
    topic: topicSchema.meta({ description: "One topic tag." }),
    caveats: z
      .array(caveatSchema)
      .min(1)
      .max(LIMITS.caveats)
      .optional()
      .meta({ description: "Structured caveats. Omit when there are none." }),
    caveat_note: freeText(LIMITS.caveatNote)
      .optional()
      .meta({ description: "Free-text caveat, shown next to the badges." }),
    engagement: engagementSchema.optional(),
    media_thumbnail_url: link.optional().meta({ description: "Public HTTPS thumbnail on an enabled image host." }),
  })
  .superRefine((item, ctx) => {
    if (isXPostUrl(item.url) && !HANDLE_RE.test(item.author)) {
      ctx.addIssue({ code: "custom", message: "Invalid author handle", path: ["author"] });
    }
    const handle = linkHandleOf(item.url);
    if (handle !== null && handle.toLowerCase() !== item.author.toLowerCase()) {
      ctx.addIssue({
        code: "custom",
        message: "author must match the account in url",
        path: ["author"],
      });
    }
  })
  .meta({ description: "One curated item." });

const notable = freeText(LIMITS.mention);

export const digestSchema = z
  .strictObject({
    date: z
      .string()
      .regex(DATE_RE)
      .refine(isRealDate, "date must be a real calendar day")
      .meta({ description: "Local calendar day, YYYY-MM-DD." }),
    generated_at: z.iso
      .datetime({ offset: true })
      .optional()
      .meta({ description: "When the digest was assembled, ISO 8601." }),
    items: z.array(itemSchema).min(1).max(LIMITS.items),
    also_notable: z
      .union([notable, z.array(notable).min(1).max(LIMITS.mentions)])
      .optional()
      .meta({ description: "Extra mentions that are not full items. A string or a list." }),
    short_day: z
      .boolean()
      .optional()
      .meta({ description: "True when the curator intentionally kept the day short." }),
    note: freeText(LIMITS.note).optional().meta({ description: "Note for the whole day." }),
  })
  .superRefine((digest, ctx) => {
    const ids = digest.items.map((item) => canonicalKey(item.url));
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: "custom",
        message: "each post can appear only once in the digest",
        path: ["items"],
      });
    }
  })
  .meta({
    title: "Digest",
    description: "One curated digest per local calendar day.",
  });

export type DigestInput = z.infer<typeof digestSchema>;
export type ItemInput = z.infer<typeof itemSchema>;
export type Topic = z.infer<typeof topicSchema>;
export type Caveat = z.infer<typeof caveatSchema>;
