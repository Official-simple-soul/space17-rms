import { z } from "zod";

const schema = z
  .object({
    number: z.string().nullish(),
    title: z.string(),
    requester: z.string(),
    actor: z.string().nullish(),
    line: z.string().nullish(),
    waiting_for: z.string().nullish(),
    urgent: z.boolean().nullish(),
    urgent_count: z.number().nullish(),
    priority: z.string().nullish(),
  })
  .partial();
export type NotificationPayload = z.infer<typeof schema>;
export const notificationPayload = (value: unknown): NotificationPayload =>
  schema.catch({}).parse(value);
