import { z } from "zod";

export const preparationNoteSchema = z.strictObject({
  id: z.string().uuid(),
  title: z.string().max(120),
  body: z.string().max(100_000),
});
export const preparationEvidenceSchema = z.strictObject({
  id: z.string().uuid(),
  title: z.string().trim().min(1).max(160),
  url: z.url({ protocol: /^https?$/ }).max(4000),
  description: z.string().trim().min(1).max(100_000),
  category: z.string().max(100),
});
export const preparationKindSchema = z.enum(["notes", "evidence"]);
export const preparationItemsSchema = z
  .array(z.union([preparationNoteSchema, preparationEvidenceSchema]))
  .max(200)
  .refine(
    (items) => new Set(items.map((item) => item.id)).size === items.length,
    "Item IDs must be unique",
  );
export const preparationCollectionSchema = z.strictObject({
  accountId: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  items: preparationItemsSchema,
});
const errorSchema = z.strictObject({ message: z.string() });
const params = z.strictObject({ kind: preparationKindSchema });
export const preparationContracts = {
  preparation: {
    method: "GET",
    path: "/api/preparation/:kind",
    params,
    response: preparationCollectionSchema,
    errors: { 401: errorSchema },
  },
  savePreparation: {
    method: "POST",
    path: "/api/preparation/:kind",
    params,
    body: preparationCollectionSchema,
    response: preparationCollectionSchema,
    errors: {
      400: errorSchema,
      401: errorSchema,
      403: errorSchema,
      409: errorSchema,
    },
  },
} as const;
export type PreparationKind = z.infer<typeof preparationKindSchema>;
export type PreparationItems = z.infer<typeof preparationItemsSchema>;
export type PreparationCollection = z.infer<typeof preparationCollectionSchema>;
