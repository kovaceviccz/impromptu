import type { Account } from "@impromptu/api/contracts";
import type { ReactNode } from "react";
import { NavLink } from "react-router";

import { SiteHeader } from "./site-header";
import { buttonVariants } from "./ui/button";

const adminLinks = [
  { to: "/admin/reports", label: "Reports" },
  { to: "/admin/prompts", label: "Prompts" },
];

export function AdminLayout({
  account,
  title,
  description,
  children,
}: {
  account: Account;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="min-h-svh bg-muted/30">
      <SiteHeader account={account} />
      <main className="mx-auto grid w-full max-w-5xl gap-8 px-4 py-8 sm:gap-10 sm:px-6 sm:py-12">
        <header className="grid gap-5">
          <div className="grid gap-2">
            <p className="text-sm font-medium text-muted-foreground">
              Administration
            </p>
            <h1 className="font-editorial text-3xl font-semibold tracking-tight">
              {title}
            </h1>
            <p className="text-sm text-muted-foreground">{description}</p>
          </div>
          <nav aria-label="Administration" className="flex flex-wrap gap-2">
            {adminLinks.map(({ to, label }) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  buttonVariants({
                    variant: isActive ? "default" : "secondary",
                  })
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>
        </header>
        {children}
      </main>
    </div>
  );
}
