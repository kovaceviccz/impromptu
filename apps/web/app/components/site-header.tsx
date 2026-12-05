import { PreparationTools } from "./preparation-tools";
import { PRODUCT, type Account } from "@impromptu/api/contracts";
import { Link } from "react-router";

import { ThemeToggle } from "~/components/theme-toggle";
import { buttonVariants } from "~/components/ui/button";
import { UserAvatar } from "~/components/user-avatar";

export function SiteHeader({ account }: { account: Account | null }) {
  return (
    <header className="min-w-0 bg-header">
      <div className="mx-auto flex min-h-14 w-full min-w-0 max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2 sm:flex-nowrap sm:gap-3 sm:px-6">
        <Link
          className="shrink-0 font-editorial text-xl font-semibold tracking-tight text-primary"
          to="/"
        >
          {PRODUCT.name}
        </Link>
        <nav
          aria-label="Account"
          className="flex w-full min-w-0 items-center justify-end gap-1 sm:w-auto sm:gap-2"
        >
          <PreparationTools />
          <ThemeToggle />
          {account ? (
            <Link
              className={buttonVariants({
                variant: "ghost",
                className: "min-w-0 shrink",
              })}
              to="/account"
            >
              <UserAvatar avatar={account.avatar} />
              <span className="truncate">{account.displayName}</span>
            </Link>
          ) : (
            <Link
              className="inline-flex min-h-10 items-center rounded-sm px-2 text-sm text-muted-foreground underline-offset-4 hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              to="/login"
            >
              Log in
            </Link>
          )}
        </nav>
      </div>
    </header>
  );
}
