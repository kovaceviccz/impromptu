import { z } from "zod";

export const demoResetEventSchema = z.strictObject({
  state: z.enum(["progress", "complete", "error"]),
  message: z.string(),
});
export type DemoResetEvent = z.output<typeof demoResetEventSchema>;
export const demoResetContract = {
  method: "POST",
  path: "/api/demo-reset",
  confirmationHeader: "x-impromptu-reset",
  body: z.strictObject({ confirm: z.literal(true) }),
  event: demoResetEventSchema,
} as const;
