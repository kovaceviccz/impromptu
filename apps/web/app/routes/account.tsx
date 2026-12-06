import {
  PRODUCT,
  avatarColors,
  avatarIcons,
  firstFieldErrors,
  updateAccountBodySchema,
  updateAvatarBodySchema,
  type Account,
  type AvatarColor,
  type AvatarIcon,
} from "@impromptu/api/contracts";
import { useState } from "react";
import {
  type ClientActionFunctionArgs,
  type ClientLoaderFunctionArgs,
  Form,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";

import { FormField } from "~/components/form-field";
import { SiteHeader } from "~/components/site-header";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  UserAvatar,
  avatarColorClasses,
  avatarColorLabels,
  avatarIconComponents,
  avatarIconLabels,
} from "~/components/user-avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";

import {
  ApiError,
  deleteAccount,
  getAccount,
  getAccountStatistics,
  logout,
  updateAccount,
  updateAvatar,
} from "../api";

const memberSinceFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "long",
});

export function meta() {
  return [{ title: `Account · ${PRODUCT.name}` }];
}

export async function clientLoader({
  request,
}: Pick<ClientLoaderFunctionArgs, "request">) {
  try {
    const [{ account }, statistics] = await Promise.all([
      getAccount(),
      getAccountStatistics(),
    ]);
    return { account, statistics };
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

export async function clientAction({
  request,
}: Pick<ClientActionFunctionArgs, "request">) {
  const values = Object.fromEntries(await request.formData());

  if (values.intent === "logout") {
    await logout();
    return redirect("/");
  }
  if (values.intent === "delete") {
    await deleteAccount();
    return redirect("/");
  }

  if (values.intent === "avatar") {
    const avatar = updateAvatarBodySchema.safeParse({
      icon: values.icon,
      color: values.color,
    });
    if (!avatar.success) {
      return {
        status: "invalid" as const,
        fieldErrors: firstFieldErrors(avatar.error),
        message: "Choose an icon and a color for your avatar.",
        intent: "avatar" as const,
      };
    }
    try {
      const { account } = await updateAvatar(avatar.data);
      return {
        status: "avatar-updated" as const,
        account,
        fieldErrors: {},
        message: "",
        intent: "avatar" as const,
      };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return {
        status: "invalid" as const,
        fieldErrors: error.fieldErrors,
        message: error.message,
        intent: "avatar" as const,
      };
    }
  }

  const input = updateAccountBodySchema.safeParse({
    displayName: values.displayName,
    username: values.username,
    email: values.email,
  });
  if (!input.success) {
    return {
      status: "invalid" as const,
      fieldErrors: firstFieldErrors(input.error),
      message: "",
    };
  }

  try {
    const { account } = await updateAccount(input.data);
    return {
      status: "updated" as const,
      account,
      fieldErrors: {},
      message: "",
    };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return {
      status: "invalid" as const,
      fieldErrors: error.fieldErrors,
      message: Object.keys(error.fieldErrors).length === 0 ? error.message : "",
    };
  }
}

export default function AccountPage() {
  const { account, statistics } = useLoaderData<typeof clientLoader>();
  const result = useActionData<typeof clientAction>();
  const navigation = useNavigation();
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const submittingIntent = navigation.formData?.get("intent");
  const fieldErrors: Record<string, string> =
    result && !("intent" in result) ? result.fieldErrors : {};
  const profileMessage = result && !("intent" in result) ? result.message : "";

  return (
    <>
      <SiteHeader account={account} />
      <main className="mx-auto grid w-full max-w-md gap-8 px-4 py-10 sm:py-16">
        <header className="grid gap-2">
          <h1 className="font-editorial text-3xl font-semibold tracking-tight">
            Your account
          </h1>
          <p className="text-sm text-muted-foreground">
            Member since{" "}
            <time dateTime={account.createdAt}>
              {memberSinceFormatter.format(new Date(account.createdAt))}
            </time>
          </p>
          <Form method="post">
            <Button
              disabled={navigation.state !== "idle"}
              name="intent"
              type="submit"
              value="logout"
              variant="ghost"
              className="-ml-3 w-fit"
            >
              {submittingIntent === "logout" ? "Logging out…" : "Log out"}
            </Button>
          </Form>
        </header>

        <section className="grid gap-4" aria-labelledby="profile-heading">
          <h2
            className="font-editorial text-xl font-semibold"
            id="profile-heading"
          >
            Profile
          </h2>
          <Form
            className="grid gap-4"
            key={`${account.displayName}:${account.username}:${account.email}`}
            method="post"
            noValidate
          >
            <input name="intent" type="hidden" value="update" />
            {result?.status === "updated" ? (
              <Alert>
                <AlertDescription>Profile updated.</AlertDescription>
              </Alert>
            ) : null}
            {profileMessage ? (
              <Alert variant="destructive">
                <AlertDescription>{profileMessage}</AlertDescription>
              </Alert>
            ) : null}
            <FormField
              autoComplete="name"
              defaultValue={account.displayName}
              error={fieldErrors.displayName}
              hint="The name other participants will see."
              label="Display name"
              maxLength={40}
              name="displayName"
              required
            />
            <FormField
              autoCapitalize="none"
              autoComplete="username"
              defaultValue={account.username}
              error={fieldErrors.username}
              hint="3–30 letters, numbers, or underscores."
              label="Username"
              maxLength={30}
              name="username"
              required
            />
            <FormField
              autoComplete="email"
              defaultValue={account.email}
              error={fieldErrors.email}
              label="Email"
              maxLength={254}
              name="email"
              required
              type="email"
            />
            <Button
              disabled={navigation.state !== "idle"}
              size="lg"
              type="submit"
            >
              {submittingIntent === "update" ? "Saving…" : "Save changes"}
            </Button>
          </Form>
        </section>

        <AvatarPicker
          account={account}
          message={
            result && "intent" in result
              ? result.status === "avatar-updated"
                ? { tone: "success", text: "Avatar saved." }
                : { tone: "error", text: result.message }
              : undefined
          }
          saving={submittingIntent === "avatar"}
          disabled={navigation.state !== "idle"}
        />

        <section className="grid gap-4" aria-labelledby="statistics-heading">
          <div className="grid gap-1">
            <h2
              className="font-editorial text-xl font-semibold"
              id="statistics-heading"
            >
              Debate statistics
            </h2>
            <p className="text-sm text-muted-foreground">
              Results from debates completed while signed in.
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg bg-secondary/50 p-4">
            {[
              ["Total debates", statistics.totalDebates],
              ["Wins", statistics.wins],
              ["Losses", statistics.losses],
              ["Win percentage", `${statistics.winPercentage}%`],
            ].map(([label, value]) => (
              <div className="min-w-0" key={label}>
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="font-editorial mt-1 text-2xl font-semibold">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section
          className="grid gap-3 border-t pt-6"
          aria-labelledby="danger-heading"
        >
          <div className="grid gap-1">
            <h2
              className="font-editorial text-xl font-semibold"
              id="danger-heading"
            >
              Delete account
            </h2>
            <p className="text-sm text-muted-foreground">
              Permanently remove your account and end all of its sessions.
            </p>
          </div>
          <Button
            className="w-fit"
            onClick={() => setDeleteDialogOpen(true)}
            type="button"
            variant="destructive"
          >
            Delete account
          </Button>
        </section>
      </main>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete your account?</DialogTitle>
            <DialogDescription>
              This permanently deletes your account. This action cannot be
              undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="items-center sm:justify-center">
            <Button
              onClick={() => setDeleteDialogOpen(false)}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Form method="post">
              <Button
                disabled={navigation.state !== "idle"}
                name="intent"
                type="submit"
                value="delete"
                variant="destructive"
              >
                {submittingIntent === "delete"
                  ? "Deleting…"
                  : "Permanently delete"}
              </Button>
            </Form>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function AvatarPicker({
  account,
  disabled,
  message,
  saving,
}: {
  account: Account;
  disabled: boolean;
  message?: { tone: "success" | "error"; text: string };
  saving: boolean;
}) {
  const [icon, setIcon] = useState<AvatarIcon | undefined>(
    account.avatar?.icon,
  );
  const [color, setColor] = useState<AvatarColor>(
    account.avatar?.color ?? "navy",
  );
  const preview = icon ? { icon, color } : null;

  return (
    <section className="grid gap-4" aria-labelledby="avatar-heading">
      <div className="flex items-center gap-4">
        <UserAvatar avatar={preview} size="lg" />
        <div className="grid gap-1">
          <h2
            className="font-editorial text-xl font-semibold"
            id="avatar-heading"
          >
            Avatar
          </h2>
          <p className="text-sm text-muted-foreground">
            Shown next to your name in lobbies and chat.
          </p>
        </div>
      </div>
      <Form className="grid gap-4" method="post">
        <input name="intent" type="hidden" value="avatar" />
        {message ? (
          <Alert variant={message.tone === "error" ? "destructive" : "default"}>
            <AlertDescription>{message.text}</AlertDescription>
          </Alert>
        ) : null}
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Icon</legend>
          <div className="grid grid-cols-6 gap-2">
            {avatarIcons.map((option) => {
              const Icon = avatarIconComponents[option];
              return (
                <label className="cursor-pointer" key={option}>
                  <input
                    checked={icon === option}
                    className="peer sr-only"
                    name="icon"
                    type="radio"
                    value={option}
                    onChange={() => setIcon(option)}
                  />
                  <span className="flex aspect-square items-center justify-center rounded-lg bg-secondary/60 text-secondary-foreground ring-offset-2 ring-offset-background transition-colors peer-checked:bg-secondary peer-checked:ring-2 peer-checked:ring-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring hover:bg-secondary">
                    <Icon aria-hidden="true" className="size-5" />
                    <span className="sr-only">{avatarIconLabels[option]}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Color</legend>
          <div className="flex flex-wrap gap-2">
            {avatarColors.map((option) => (
              <label className="cursor-pointer" key={option}>
                <input
                  checked={color === option}
                  className="peer sr-only"
                  name="color"
                  type="radio"
                  value={option}
                  onChange={() => setColor(option)}
                />
                <span
                  aria-hidden="true"
                  className={
                    "block size-8 rounded-full ring-offset-2 ring-offset-background peer-checked:ring-2 peer-checked:ring-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring " +
                    avatarColorClasses[option]
                  }
                  title={avatarColorLabels[option]}
                />
                <span className="sr-only">{avatarColorLabels[option]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <Button
          className="w-fit"
          disabled={disabled || !icon}
          type="submit"
          variant="secondary"
        >
          {saving ? "Saving…" : "Save avatar"}
        </Button>
      </Form>
    </section>
  );
}
