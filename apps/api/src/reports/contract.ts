import { z } from "zod";

import { errorSchema } from "../topics/contract.js";

export const reportSchema = z.strictObject({
  id: z.uuid(),
  targetType: z.enum(["lobby", "user"]),
  targetId: z.string().min(1),
  targetName: z.string().min(1),
  reason: z.string().min(1),
  details: z.string(),
  reporterId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  archivedAt: z.iso.datetime().nullable(),
});

export const submitReportBodySchema = z.strictObject({
  targetType: z.enum(["lobby", "user"]),
  targetId: z.string().trim().min(1).max(200),
  targetName: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(1).max(80),
  details: z.string().trim().max(2000).default(""),
});

export const reportContracts = {
  submitReport: {
    method: "POST",
    path: "/api/reports",
    body: submitReportBodySchema,
    response: reportSchema,
    errors: { 429: errorSchema },
  },
  adminReportEvents: {
    method: "GET",
    path: "/api/admin/reports/events",
  },
  adminReports: {
    method: "GET",
    path: "/api/admin/reports",
    response: z.array(reportSchema),
    errors: { 401: errorSchema, 403: errorSchema },
  },
  archiveReport: {
    method: "POST",
    path: "/api/admin/reports/:reportId/archive",
    params: z.strictObject({ reportId: z.uuid() }),
    response: reportSchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
    },
  },
} as const;

export type Report = z.output<typeof reportSchema>;
export type SubmitReportInput = z.input<typeof submitReportBodySchema>;
