import type { MikroORM, EntityManager } from "@mikro-orm/postgresql";
import { hashPassword } from "./passwords.js";

export const DEMO_HOST_ID = "d3000000-0000-4000-8000-000000000001";
export const DEMO_ADMIN_ID = "d3000000-0000-4000-8000-000000000003";
export const DEMO_PASSWORD = "demo1234";
export async function seedDemoAccounts(
  orm: MikroORM | EntityManager,
  includeAdmin = false,
) {
  const em = "em" in orm ? orm.em.fork() : orm;
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const accounts = [
    [DEMO_HOST_ID, "host"],
    ["d3000000-0000-4000-8000-000000000002", "guest"],
    ...(includeAdmin ? [[DEMO_ADMIN_ID, "admin"]] : []),
  ];
  for (const [id, username] of accounts) {
    await em.execute(
      `insert into account (id, display_name, username, username_key, email, password_hash, created_at) values (?, ?, ?, ?, ?, ?, now()) on conflict (id) do update set
         username = excluded.username,
         username_key = excluded.username_key,
         password_hash = excluded.password_hash,
         display_name = case when account.display_name in ('demo_host', 'demo_guest') then excluded.display_name else account.display_name end`,
      [
        id,
        username,
        username,
        username,
        `${username}@example.test`,
        passwordHash,
      ],
    );
  }
}
