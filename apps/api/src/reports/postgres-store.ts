import { randomUUID } from "node:crypto";
import type { MikroORM } from "@mikro-orm/postgresql";

import { AccountEntity } from "../accounts/entity.js";
import { ReportEntity } from "./entity.js";
import type { Report } from "./contract.js";
import type { NewReport, ReportStore } from "./store.js";

function toReport(entity: ReportEntity): Report {
  return {
    id: entity.id,
    targetType: entity.targetType,
    targetId: entity.targetId,
    targetName: entity.targetName,
    reason: entity.reason,
    details: entity.details,
    reporterId: entity.reporter?.id ?? null,
    createdAt: entity.createdAt.toISOString(),
    archivedAt: entity.archivedAt?.toISOString() ?? null,
  };
}

export function createPostgresReportStore(orm: MikroORM): ReportStore {
  return {
    async create(input: NewReport) {
      const em = orm.em.fork();
      const { reporterId, ...reportFields } = input;
      const entity = em.create(ReportEntity, {
        ...reportFields,
        reporter: reporterId
          ? em.getReference(AccountEntity, reporterId)
          : null,
        id: randomUUID(),
        createdAt: new Date(),
        archivedAt: null,
      });
      await em.flush();
      return toReport(entity);
    },
    async list() {
      const entities = await orm.em
        .fork()
        .find(ReportEntity, {}, { orderBy: { createdAt: "DESC" } });
      return entities.map(toReport);
    },
    async archive(id) {
      const em = orm.em.fork();
      const entity = await em.findOne(ReportEntity, { id });
      if (!entity) return undefined;
      entity.archivedAt ??= new Date();
      await em.flush();
      return toReport(entity);
    },
  };
}
