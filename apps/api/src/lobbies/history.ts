import { z } from "zod";

const completedDebaterSchema = z.strictObject({
  identity: z.string().nullable(),
  name: z.string(),
  votes: z.number().int().nonnegative(),
});

export const completedRoundSchema = z.strictObject({
  lobbyId: z.string().min(1),
  roundId: z.string().min(1),
  prompt: z.string().min(1),
  sides: z.tuple([z.string(), z.string()]),
  debaters: z.tuple([completedDebaterSchema, completedDebaterSchema]),
  winningSide: z.union([z.literal(0), z.literal(1)]).nullable(),
  completedAt: z.iso.datetime(),
});

export type CompletedRound = z.output<typeof completedRoundSchema>;
