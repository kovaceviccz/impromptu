import { UniqueConstraintViolationException } from "@mikro-orm/core";
import type { EntityManager, MikroORM } from "@mikro-orm/postgresql";

import { parseAvatar } from "./avatar.js";
import type { Account } from "./contract.js";
import { AccountEntity, AccountSessionEntity } from "./entity.js";
import {
  type AccountStore,
  type DuplicateField,
  hashSessionToken,
  issueSessionToken,
  newAccount,
} from "./store.js";

function toAccount(entity: AccountEntity): Account {
  return {
    id: entity.id,
    displayName: entity.displayName,
    username: entity.username,
    email: entity.email,
    avatar: parseAvatar(
      entity.avatarIcon && entity.avatarColor
        ? `${entity.avatarIcon}:${entity.avatarColor}`
        : null,
    ),
    createdAt: entity.createdAt.toISOString(),
  };
}

async function duplicateFields(
  em: EntityManager,
  username: string,
  email: string,
  excludedAccountId?: string,
) {
  const usernameKey = username.toLowerCase();
  const existing = await em.find(AccountEntity, {
    $or: [{ usernameKey }, { email }],
  });
  const fields = new Set<DuplicateField>();
  for (const account of existing) {
    if (account.id === excludedAccountId) continue;
    if (account.usernameKey === usernameKey) fields.add("username");
    if (account.email === email) fields.add("email");
  }
  return [...fields];
}

export function createPostgresAccountStore(orm: MikroORM): AccountStore {
  return {
    async create(input) {
      const em = orm.em.fork();
      const duplicates = await duplicateFields(em, input.username, input.email);
      if (duplicates.length > 0) return { duplicates };

      const { account, usernameKey } = newAccount(input);
      em.create(AccountEntity, {
        id: account.id,
        displayName: account.displayName,
        username: account.username,
        usernameKey,
        email: account.email,
        passwordHash: input.passwordHash,
        createdAt: new Date(account.createdAt),
      });
      try {
        await em.flush();
      } catch (error) {
        // Another registration claimed the username or email first.
        if (!(error instanceof UniqueConstraintViolationException)) throw error;
        return {
          duplicates: await duplicateFields(
            orm.em.fork(),
            input.username,
            input.email,
          ),
        };
      }
      return { account };
    },

    async findCredentials(identifier) {
      const key = identifier.toLowerCase();
      const entity = await orm.em.fork().findOne(AccountEntity, {
        $or: [{ usernameKey: key }, { email: key }],
        disabledAt: null,
      });
      return entity
        ? { account: toAccount(entity), passwordHash: entity.passwordHash }
        : undefined;
    },

    async findLoginCredentials(identifier) {
      const key = identifier.toLowerCase();
      const entity = await orm.em.fork().findOne(AccountEntity, {
        $or: [{ usernameKey: key }, { email: key }],
      });
      return entity
        ? {
            account: toAccount(entity),
            passwordHash: entity.passwordHash,
            disabled: entity.disabledAt !== null,
          }
        : undefined;
    },

    async update(accountId, input) {
      const em = orm.em.fork();
      const entity = await em.findOne(AccountEntity, { id: accountId });
      if (!entity) return undefined;

      const duplicates = await duplicateFields(
        em,
        input.username,
        input.email,
        accountId,
      );
      if (duplicates.length > 0) return { duplicates };

      entity.username = input.username;
      entity.displayName = input.displayName;
      entity.usernameKey = input.username.toLowerCase();
      entity.email = input.email;
      try {
        await em.flush();
      } catch (error) {
        if (!(error instanceof UniqueConstraintViolationException)) throw error;
        return {
          duplicates: await duplicateFields(
            orm.em.fork(),
            input.username,
            input.email,
            accountId,
          ),
        };
      }
      return { account: toAccount(entity) };
    },

    async updateAvatar(accountId, avatar) {
      const em = orm.em.fork();
      const entity = await em.findOne(AccountEntity, { id: accountId });
      if (!entity) return undefined;
      entity.avatarIcon = avatar.icon;
      entity.avatarColor = avatar.color;
      await em.flush();
      return { account: toAccount(entity) };
    },

    async saveReset(accountId, resetHash, resetExpiresAt) {
      await orm.em
        .fork()
        .nativeUpdate(
          AccountEntity,
          { id: accountId },
          { resetHash, resetExpiresAt },
        );
    },
    async consumeReset(resetHash, passwordHash) {
      return orm.em.fork().transactional(async (em) => {
        const rows: { id: string }[] = await em
          .getConnection()
          .execute(
            `update account set password_hash = ?, reset_hash = null, reset_expires_at = null where reset_hash = ? and reset_expires_at > clock_timestamp() returning id`,
            [passwordHash, resetHash],
          );
        const row = rows[0];
        if (!row) return false;
        await em.nativeDelete(AccountSessionEntity, { account: row.id });
        return true;
      });
    },
    async delete(accountId) {
      return (
        (await orm.em.fork().nativeDelete(AccountEntity, { id: accountId })) > 0
      );
    },

    async listForAdmin() {
      const entities = await orm.em
        .fork()
        .find(AccountEntity, {}, { orderBy: { createdAt: "DESC" } });
      return entities.map((entity) => ({
        account: toAccount(entity),
        disabled: entity.disabledAt !== null,
      }));
    },
    async disable(accountId) {
      return orm.em.fork().transactional(async (em) => {
        const updated = await em.nativeUpdate(
          AccountEntity,
          { id: accountId, disabledAt: null },
          { disabledAt: new Date() },
        );
        if (updated === 0) {
          return (
            (await em.count(AccountEntity, {
              id: accountId,
              disabledAt: { $ne: null },
            })) > 0
          );
        }
        await em.nativeDelete(AccountSessionEntity, { account: accountId });
        return true;
      });
    },
    async enable(accountId) {
      return orm.em.fork().transactional(async (em) => {
        const updated = await em.nativeUpdate(
          AccountEntity,
          { id: accountId, disabledAt: { $ne: null } },
          { disabledAt: null },
        );
        if (updated === 0) {
          return (await em.count(AccountEntity, { id: accountId })) > 0;
        }
        return true;
      });
    },

    async createSession(accountId) {
      const em = orm.em.fork();
      const { token, tokenHash, expiresAt } = issueSessionToken();
      await em.nativeDelete(AccountSessionEntity, {
        expiresAt: { $lte: new Date() },
      });
      em.create(AccountSessionEntity, {
        tokenHash,
        account: em.getReference(AccountEntity, accountId),
        expiresAt,
      });
      await em.flush();
      return { token, expiresAt };
    },

    async findSessionAccount(token) {
      const session = await orm.em.fork().findOne(
        AccountSessionEntity,
        {
          tokenHash: hashSessionToken(token),
          expiresAt: { $gt: new Date() },
          account: { disabledAt: null },
        },
        { populate: ["account"] },
      );
      return session ? toAccount(session.account) : undefined;
    },

    async deleteSession(token) {
      await orm.em.fork().nativeDelete(AccountSessionEntity, {
        tokenHash: hashSessionToken(token),
      });
    },
  };
}
