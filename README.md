# Impromptu

Impromptu is a CS 407 software engineering senior project created by:

- Elijah Douglass
- Marko Kovacevic
- Zain Sohail
- Pawani Surthi
- Lizzy Zhou

The application, available at impromptu.social, hosts real-time debates between
two speakers arguing opposing sides of a topic through live video and audio.
Spectators can watch, vote, and participate in chat.

## Features

- Two live debaters per topic
- Public and private lobbies with shareable join codes
- Live video and audio with LiveKit
- Spectator mode with chat
- Real-time voting
- Switching between debating and spectating from the room
- Accounts with registration, login, and persistent sessions

Visit [impromptu.social](https://impromptu.social/) to join a live debate. A
staging environment is available at
[staging.impromptu.social](https://staging.impromptu.social/) for validating
changes from the `staging` branch before they reach production.

## Run locally

Docker Compose is the easiest way to run the project.

```sh
docker compose up --build
```

Compose starts a local PostgreSQL database. In local development, the API resets
that database and applies all versioned migrations on startup, so local lobbies
and accounts are cleared each time. No database credentials are needed in a root
`.env` file.

To preserve local data, set `DEV_DATABASE_RESET=false`. In that mode, apply new
migrations explicitly before using code that depends on the new schema:

```sh
docker compose exec -T -e MIGRATION_DATABASE_URL=postgresql://impromptu:impromptu@postgres:5432/impromptu api node --import tsx apps/api/src/migrate.ts
```

Then open:

http://localhost:5173

To stop the application:

```sh
docker compose down
```

## Development

Run the full project checks with:

```sh
npm run ci
```

Individual checks are also available:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Private lobby codes, creator identities, accounts, and sessions are stored in
PostgreSQL. Connected participant presence and display names come from LiveKit.
Guests can join lobbies; an account does not own a lobby or determine room
roles.

Production deployment requires `DATABASE_URL` for the app and
`MIGRATION_DATABASE_URL` for migrations. Put the pooled and direct PostgreSQL
URLs in the ignored `deploy/.env` file, then run
`sh deploy/scripts/configure-github.sh true` to install both as GitHub
`production` secrets and enable automatic deployment from `main`. Commit each
schema change with a versioned migration in `apps/api/src/migrations/`. Each
deployment runs pending migrations from the new image on the server before
starting the new app container. A migration failure stops the deployment.

To grant administrator access, register an account and add its email address to
the comma-separated `ADMIN_EMAILS` setting in `deploy/.env` (and
`deploy/.env.staging` for staging). Reconfigure and redeploy the relevant
environment to apply the setting. Administrators can manage the shared
pre-written prompt library at `/admin/prompts`, review and archive user
submissions at `/admin/reports`, disable user accounts, and close active
lobbies. Reports, account-disable status, and prompt changes are stored in
PostgreSQL.

## Documentation

More detailed project documentation is available at:

https://kovaceviccz.github.io/impromptu/docs/

## Personal preparation

Open **Preparation** from the header or the debate chat to manage notes and an
evidence library. Signed-in users save to their account in PostgreSQL; the same
account can load the library from another browser or device. Guests save only in
browser local storage. Existing guest entries can be explicitly imported into
the signed-in account; they are never uploaded automatically.

Notes save as you type. Wait for **Saved to your account** before closing the
panel. Concurrent changes from another device produce a conflict message instead
of overwriting saved work. Copy any unsaved changes before choosing **Reload
saved version**. Closing with unsaved changes asks for confirmation.

Account storage requires migration `Migration20261202000000`. The production
server uses the PostgreSQL store and the normal deployment migration workflow.
Test servers built with the default in-memory stores do not retain account
libraries after the process restarts.
