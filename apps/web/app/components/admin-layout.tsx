import { Tabs } from "@base-ui/react/tabs";
import type { Account } from "@impromptu/api/contracts";
import { useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { SiteHeader } from "./site-header";

const sections = [
  { value: "reports", label: "Reports" },
  { value: "accounts", label: "Accounts" },
  { value: "lobbies", label: "Lobbies" },
  { value: "prompts", label: "Prompts" },
] as const;

export function AdminLayout({
  account,
  children,
}: {
  account: Account;
  children: ReactNode | ((section: string) => ReactNode);
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const promptsPage = location.pathname.endsWith("/prompts");
  const initial = new URLSearchParams(location.search).get("tab");
  const [section, setSection] = useState(
    promptsPage
      ? "prompts"
      : initial === "accounts" || initial === "lobbies"
        ? initial
        : "reports",
  );
  const loading = (section === "prompts") !== promptsPage;

  return (
    <div className="min-h-svh bg-muted dark:bg-background">
      <SiteHeader account={account} />
      <main className="mx-auto grid w-full max-w-5xl gap-8 px-4 py-8 sm:gap-10 sm:px-6 sm:py-12">
        <header className="grid gap-2">
          <h1 className="font-editorial text-3xl font-semibold tracking-tight">
            Administration
          </h1>
          <p className="text-sm text-muted-foreground">
            Manage reports, accounts, lobbies, and the prompt library.
          </p>
        </header>
        <Tabs.Root
          value={section}
          onValueChange={(next) => {
            const value = String(next);
            setSection(value);
            if ((value === "prompts") !== promptsPage || loading) {
              void navigate(
                value === "prompts"
                  ? "/admin/prompts"
                  : `/admin/reports?tab=${value}`,
              );
            }
          }}
          className="grid gap-6"
        >
          <Tabs.List
            aria-label="Administration"
            className="flex gap-1 overflow-x-auto border-b border-border"
          >
            {sections.map(({ value, label }) => (
              <Tabs.Tab
                key={value}
                value={value}
                className="min-h-12 shrink-0 cursor-pointer border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:border-primary data-active:text-primary sm:px-5"
              >
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel
            value={section}
            className="grid min-w-0 gap-6 outline-none"
          >
            {loading ? (
              <output className="rounded-xl bg-card p-6 text-muted-foreground">
                Loading {section}…
              </output>
            ) : typeof children === "function" ? (
              children(section)
            ) : (
              children
            )}
          </Tabs.Panel>
        </Tabs.Root>
      </main>
    </div>
  );
}
