import {
  apiContract,
  PRODUCT,
  type AdminLobby,
  type Report,
} from "@impromptu/api/contracts";
import { useEffect, useState } from "react";
import {
  type ClientLoaderFunctionArgs,
  redirect,
  useLoaderData,
} from "react-router";

import { AdminLayout } from "~/components/admin-layout";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";

import {
  ApiError,
  archiveReport,
  closeAdminLobby,
  disableAccount,
  enableAccount,
  getAccount,
  getAdminAccounts,
  getAdminLobbies,
  getAdminReports,
} from "../api";

export function meta() {
  return [{ title: `Admin reports · ${PRODUCT.name}` }];
}

export async function clientLoader({
  request,
}: Pick<ClientLoaderFunctionArgs, "request">) {
  try {
    const [{ account }, reports, accounts, lobbies] = await Promise.all([
      getAccount(),
      getAdminReports(),
      getAdminAccounts(),
      getAdminLobbies(),
    ]);
    if (!account.isAdmin) throw new Response("Forbidden", { status: 403 });
    return { account, reports, accounts, lobbies };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      const { pathname, search } = new URL(request.url);
      throw redirect(
        `/login?${new URLSearchParams({ redirectTo: pathname + search })}`,
      );
    }
    throw error;
  }
}

type AdminUser = Awaited<ReturnType<typeof getAdminAccounts>>[number];

export default function AdminReports() {
  const initial = useLoaderData<typeof clientLoader>();
  const [reports, setReports] = useState(initial.reports);
  const [accounts, setAccounts] = useState(initial.accounts);
  const [lobbies, setLobbies] = useState(initial.lobbies);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    let active = true;
    let refreshing = false;
    let refreshQueued = false;
    const events = new EventSource(apiContract.adminReportEvents.path);
    const refresh = () => {
      if (!active) return;
      refreshQueued = true;
      if (refreshing) return;
      refreshing = true;
      void (async () => {
        do {
          refreshQueued = false;
          try {
            const latestReports = await getAdminReports();
            if (active) setReports(latestReports);
          } catch {
            if (active) setError("Reports could not be refreshed.");
          }
          if (!active) break;
        } while (refreshQueued);
        refreshing = false;
      })();
    };
    events.addEventListener("changed", refresh);
    events.onopen = refresh;
    window.addEventListener("online", refresh);
    return () => {
      active = false;
      events.close();
      window.removeEventListener("online", refresh);
    };
  }, []);

  async function runAction(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The action could not be completed. Try again.",
      );
    } finally {
      setBusy(undefined);
    }
  }

  function archive(report: Report) {
    void runAction(`report:${report.id}`, async () => {
      const updated = await archiveReport(report.id);
      setReports((current) =>
        current.map((item) => (item.id === report.id ? updated : item)),
      );
    });
  }

  function disable(user: AdminUser) {
    void runAction(`account:${user.account.id}`, async () => {
      await disableAccount(user.account.id);
      setAccounts((current) =>
        current.map((item) =>
          item.account.id === user.account.id
            ? { ...item, disabled: true }
            : item,
        ),
      );
    });
  }

  function enable(user: AdminUser) {
    void runAction(`account:${user.account.id}`, async () => {
      await enableAccount(user.account.id);
      setAccounts((current) =>
        current.map((item) =>
          item.account.id === user.account.id
            ? { ...item, disabled: false }
            : item,
        ),
      );
    });
  }

  function closeLobby(lobby: AdminLobby) {
    void runAction(`lobby:${lobby.id}`, async () => {
      await closeAdminLobby(lobby.id);
      setLobbies((current) => current.filter((item) => item.id !== lobby.id));
    });
  }

  const openReports = reports.filter((report) => !report.archivedAt);
  const archivedReports = reports.filter((report) => report.archivedAt);

  return (
    <AdminLayout account={initial.account}>
      {(section) => (
        <>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <section
            aria-labelledby="open-reports-heading"
            className={
              section === "reports"
                ? "grid gap-4 rounded-xl bg-background p-4 sm:p-6"
                : "hidden"
            }
          >
            <h2
              className="font-editorial text-2xl font-semibold"
              id="open-reports-heading"
            >
              Open reports ({openReports.length})
            </h2>
            {openReports.length ? (
              <ul className="grid gap-3">
                {openReports.map((report) => (
                  <li
                    className="grid gap-3 rounded-lg bg-muted/40 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start"
                    key={report.id}
                  >
                    <div className="grid min-w-0 gap-1">
                      <h3 className="font-medium">
                        {report.targetType === "lobby" ? "Lobby" : "User"}:{" "}
                        {report.targetName}
                      </h3>
                      <p className="text-sm">
                        Reason: <strong>{report.reason}</strong>
                      </p>
                      {report.details ? (
                        <p className="text-sm text-muted-foreground">
                          {report.details}
                        </p>
                      ) : null}
                      <p className="text-xs text-muted-foreground">
                        Submitted {new Date(report.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <Button
                      disabled={busy !== undefined}
                      onClick={() => archive(report)}
                      type="button"
                      variant="secondary"
                    >
                      {busy === `report:${report.id}`
                        ? "Archiving..."
                        : "Archive report"}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No open reports.</p>
            )}
          </section>

          <section
            aria-labelledby="active-lobbies-heading"
            className={
              section === "lobbies"
                ? "grid gap-4 rounded-xl bg-background p-4 sm:p-6"
                : "hidden"
            }
          >
            <h2
              className="font-editorial text-2xl font-semibold"
              id="active-lobbies-heading"
            >
              Active lobbies ({lobbies.length})
            </h2>
            {lobbies.length ? (
              <ul className="grid gap-3">
                {lobbies.map((lobby) => (
                  <li
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/40 p-4"
                    key={lobby.id}
                  >
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <h3 className="font-medium">{lobby.title}</h3>
                      <p className="text-sm text-muted-foreground">
                        {lobby.visibility === "private" ? "Private" : "Public"}{" "}
                        ·{" "}
                        {
                          {
                            EMPTY: "Empty",
                            WAITING: "Waiting",
                            DEBATE_IN_PROGRESS: "Debating",
                            VOTING: "Voting",
                            ENDED: "Finished",
                          }[lobby.state]
                        }{" "}
                        · {lobby.participantCount} participant
                        {lobby.participantCount === 1 ? "" : "s"}
                      </p>
                    </div>
                    <Button
                      disabled={busy !== undefined}
                      onClick={() => closeLobby(lobby)}
                      type="button"
                      variant="destructive"
                    >
                      {busy === `lobby:${lobby.id}`
                        ? "Closing..."
                        : "Close lobby"}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No active lobbies.
              </p>
            )}
          </section>

          <section
            aria-labelledby="accounts-heading"
            className={
              section === "accounts"
                ? "grid gap-4 rounded-xl bg-background p-4 sm:p-6"
                : "hidden"
            }
          >
            <h2
              className="font-editorial text-2xl font-semibold"
              id="accounts-heading"
            >
              User accounts ({accounts.length})
            </h2>
            {accounts.length ? (
              <ul className="grid gap-3">
                {accounts.map((user) => (
                  <li
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/40 p-4"
                    key={user.account.id}
                  >
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <h3 className="font-medium">
                        {user.account.displayName}
                      </h3>
                      <p className="text-sm text-muted-foreground">
                        @{user.account.username} · {user.account.email}
                      </p>
                    </div>
                    {user.disabled ? (
                      <div className="flex items-center gap-3">
                        <span className="text-sm text-muted-foreground">
                          Account disabled
                        </span>
                        <Button
                          disabled={busy !== undefined}
                          onClick={() => enable(user)}
                          type="button"
                        >
                          {busy === `account:${user.account.id}`
                            ? "Enabling..."
                            : "Enable account"}
                        </Button>
                      </div>
                    ) : user.account.id === initial.account.id ? (
                      <span className="text-sm text-muted-foreground">
                        Signed-in account
                      </span>
                    ) : (
                      <Button
                        disabled={busy !== undefined}
                        onClick={() => disable(user)}
                        type="button"
                        variant="destructive"
                      >
                        {busy === `account:${user.account.id}`
                          ? "Disabling..."
                          : "Disable account"}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No registered accounts.
              </p>
            )}
          </section>

          <section
            aria-labelledby="archived-reports-heading"
            className={
              section === "reports"
                ? "grid gap-4 rounded-xl bg-background p-4 sm:p-6"
                : "hidden"
            }
          >
            <h2
              className="font-editorial text-2xl font-semibold"
              id="archived-reports-heading"
            >
              Archived reports ({archivedReports.length})
            </h2>
            {archivedReports.length ? (
              <ul className="grid gap-2">
                {archivedReports.map((report) => (
                  <li className="rounded-lg bg-muted/40 p-4" key={report.id}>
                    <span className="font-medium">{report.targetName}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {report.reason}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No archived reports.
              </p>
            )}
          </section>
        </>
      )}
    </AdminLayout>
  );
}
