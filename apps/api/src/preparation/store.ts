import type { PreparationItems, PreparationKind } from "./contract.js";
export type StoredPreparation = { revision: number; items: PreparationItems };
export interface PreparationStore {
  read(accountId: string, kind: PreparationKind): Promise<StoredPreparation>;
  save(
    accountId: string,
    kind: PreparationKind,
    revision: number,
    items: PreparationItems,
  ): Promise<StoredPreparation | undefined>;
}
export function createMemoryPreparationStore(): PreparationStore {
  const collections = new Map<string, StoredPreparation>();
  return {
    async read(accountId, kind) {
      return structuredClone(
        collections.get(`${accountId}:${kind}`) ?? { revision: 0, items: [] },
      );
    },
    async save(accountId, kind, revision, items) {
      const key = `${accountId}:${kind}`;
      if ((collections.get(key)?.revision ?? 0) !== revision) return undefined;
      const next = { revision: revision + 1, items: structuredClone(items) };
      collections.set(key, next);
      return structuredClone(next);
    },
  };
}
