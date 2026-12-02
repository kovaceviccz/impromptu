import { randomUUID } from "node:crypto";

import type { Report, SubmitReportInput } from "./contract.js";

export type NewReport = Omit<SubmitReportInput, "details"> & {
  details: string;
  reporterId: string | null;
};

export interface ReportStore {
  create(input: NewReport): Promise<Report>;
  list(): Promise<Report[]>;
  archive(id: string): Promise<Report | undefined>;
}

export function createMemoryReportStore(): ReportStore {
  const reports = new Map<string, Report>();
  return {
    async create(input) {
      const report: Report = {
        ...input,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        archivedAt: null,
      };
      reports.set(report.id, report);
      return report;
    },
    async list() {
      return [...reports.values()].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      );
    },
    async archive(id) {
      const current = reports.get(id);
      if (!current) return undefined;
      const report = { ...current, archivedAt: new Date().toISOString() };
      reports.set(id, report);
      return report;
    },
  };
}
