import { z } from "zod";

export const topicInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true)
});

export const sourceInputSchema = z
  .object({
    topicId: z.number().int().positive(),
    kind: z.enum(["channel", "search"]),
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean().default(true),
    channelId: z.string().trim().min(1).max(128).optional().nullable(),
    channelUrl: z.string().trim().max(512).optional().nullable(),
    query: z.string().trim().min(1).max(255).optional().nullable(),
    maxItems: z.number().int().positive().max(100).optional().nullable()
  })
  .superRefine((value, ctx) => {
    if (value.kind === "channel" && !value.channelId && !value.channelUrl) {
      ctx.addIssue({
        code: "custom",
        path: ["channelUrl"],
        message: "Channel sources require a channel ID or channel URL."
      });
    }

    if (value.kind === "search" && !value.query) {
      ctx.addIssue({
        code: "custom",
        path: ["query"],
        message: "Search sources require a query."
      });
    }
  });

export const settingsSchema = z.object({
  runTimeHst: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/),
  playlistVisibility: z.enum(["private", "public", "unlisted"]),
  maxItemsPerSource: z.number().int().positive().max(100).optional().nullable()
});
