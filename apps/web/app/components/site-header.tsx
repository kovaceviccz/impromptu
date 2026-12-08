import { ChevronDownIcon } from "lucide-react";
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
      <div className="mx-auto flex min-h-14 w-full min-w-0 max-w-6xl items-center justify-between gap-2 px-4 py-2 sm:flex-nowrap sm:gap-3 sm:px-6">
        <Link
          className="shrink-0 font-editorial text-xl font-semibold tracking-tight text-primary"
          to="/"
        >
          {PRODUCT.name}
        </Link>
        <nav
          aria-label="Account"
          className="flex min-w-0 items-center justify-end gap-2"
        >
          <PreparationTools iconOnly />
          <ThemeToggle />
          {account ? (
            <>
              <Menu.Root>
                <Menu.Trigger
                  aria-label={account.displayName}
                  title={account.displayName}
                  className={buttonVariants({
                    variant: "secondary",
                    className: "w-28 min-w-0 sm:w-40",
                  })}
                >
                  <UserAvatar avatar={account.avatar} />
                  <span className="hidden truncate sm:inline">
                    {account.displayName}
                  </span>
                  <ChevronDownIcon aria-hidden="true" />
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner align="end" sideOffset={4} className="z-50">
                    <Menu.Popup className="min-w-36 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">
                      {account.isAdmin ? (
                        <Menu.Item
                          className="flex cursor-pointer min-h-10 items-center rounded-md px-3 text-sm outline-none hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                          render={<Link to="/admin/reports" />}
                        >
                          Administration
                        </Menu.Item>
                      ) : null}
                      <Menu.Item
                        className="flex cursor-pointer min-h-10 items-center rounded-md px-3 text-sm outline-none hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                        render={<Link to="/account" />}
                      >
                        Settings
                      </Menu.Item>
                      <Form action="/account" method="post">
                        <Menu.Item
                          className="flex cursor-pointer min-h-10 w-full items-center rounded-md px-3 text-left text-sm outline-none hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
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
              className={buttonVariants({
                variant: "secondary",
                className: "w-28 sm:w-40",
              })}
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
