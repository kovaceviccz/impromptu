import { PreparationTools } from "./preparation-tools";
import { PRODUCT, type Account } from "@impromptu/api/contracts";
import { Menu } from "@base-ui/react/menu";
import { Form, Link } from "react-router";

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
            <>
              {account.isAdmin ? (
                <div className="hidden lg:contents">
                  <Link
                    className={buttonVariants({
                      variant: "ghost",
                      className: "min-w-0 shrink",
                    })}
                    to="/admin/reports"
                  >
                    Reports
                  </Link>
                  <Link
                    className={buttonVariants({
                      variant: "ghost",
                      className: "min-w-0 shrink",
                    })}
                    to="/admin/prompts"
                  >
                    Prompts
                  </Link>
                </div>
              ) : null}
              <Menu.Root>
                <Menu.Trigger
                  aria-label={account.displayName}
                  className={buttonVariants({
                    variant: "ghost",
                    className:
                      "min-w-0 flex-1 sm:max-w-64 sm:flex-none lg:max-w-72",
                  })}
                >
                  <UserAvatar avatar={account.avatar} />
                  <span className="truncate">{account.displayName}</span>
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner align="end" sideOffset={4} className="z-50">
                    <Menu.Popup className="min-w-36 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">
                      {account.isAdmin ? (
                        <>
                          <Menu.Item
                            className="flex min-h-9 items-center rounded-md px-3 text-sm outline-none hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent lg:hidden"
                            render={<Link to="/admin/reports" />}
                          >
                            Reports
                          </Menu.Item>
                          <Menu.Item
                            className="flex min-h-9 items-center rounded-md px-3 text-sm outline-none hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent lg:hidden"
                            render={<Link to="/admin/prompts" />}
                          >
                            Prompts
                          </Menu.Item>
                        </>
                      ) : null}
                      <Menu.Item
                        className="flex min-h-9 items-center rounded-md px-3 text-sm outline-none hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                        render={<Link to="/account" />}
                      >
                        Settings
                      </Menu.Item>
                      <Form action="/account" method="post">
                        <Menu.Item
                          className="flex min-h-9 w-full items-center rounded-md px-3 text-left text-sm outline-none hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                          nativeButton
                          render={
                            <button
                              aria-label="Log Out"
                              name="intent"
                              type="submit"
                              value="logout"
                            />
                          }
                        >
                          Log Out
                        </Menu.Item>
                      </Form>
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            </>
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
