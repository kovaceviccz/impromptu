import {
  PRODUCT,
  firstFieldErrors,
  topicCategories,
  topicPromptInputSchema,
  type TopicPrompt,
} from "@impromptu/api/contracts";
import { useId, useState } from "react";
import {
  type ClientActionFunctionArgs,
  type ClientLoaderFunctionArgs,
  Form,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";

import { SiteHeader } from "~/components/site-header";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";

import {
  ApiError,
  createPrompt,
  deletePrompt,
  getAccount,
  getPrompts,
  updatePrompt,
} from "../api";

export function meta() {
  return [{ title: `Manage prompts · ${PRODUCT.name}` }];
}

export async function clientLoader({
  request,
}: Pick<ClientLoaderFunctionArgs, "request">) {
  try {
    const [{ account }, prompts] = await Promise.all([
      getAccount(),
      getPrompts(),
    ]);
    if (!account.isAdmin) throw new Response("Forbidden", { status: 403 });
    return { account, prompts };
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
  const intent = values.intent;
  const promptId = typeof values.id === "string" ? values.id : "";

  if (intent === "delete") {
    try {
      await deletePrompt(promptId);
      return { status: "deleted" as const, promptId, message: "" };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { status: "error" as const, promptId, message: error.message };
    }
  }

  const input = {
    title: values.title,
    category: values.category,
    sides: [values.side0, values.side1],
  };
  if (intent === "create") {
    const prompt = topicPromptInputSchema.safeParse(input);
    if (!prompt.success) {
      return {
        status: "invalid-create" as const,
        promptId,
        fieldErrors: firstFieldErrors(prompt.error),
        message: "",
      };
    }
    try {
      await createPrompt(prompt.data);
      return { status: "created" as const, promptId, message: "" };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { status: "error" as const, promptId, message: error.message };
    }
  }

  if (intent === "update") {
    const parsed = topicPromptInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        status: "invalid-update" as const,
        promptId,
        fieldErrors: firstFieldErrors(parsed.error),
        message: "",
      };
    }
    try {
      await updatePrompt(promptId, parsed.data);
      return { status: "updated" as const, promptId, message: "" };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { status: "error" as const, promptId, message: error.message };
    }
  }

  return { status: "error" as const, promptId, message: "Invalid action." };
}

function PromptFields({
  promptId,
  defaults,
  fieldErrors = {},
}: {
  promptId?: string;
  defaults?: {
    title: string;
    category: string;
    sides: [string, string];
  };
  fieldErrors?: Record<string, string>;
}) {
  const inputPrefix = useId();
  return (
    <>
      {promptId !== undefined ? (
        <input name="id" type="hidden" value={promptId} />
      ) : null}
      <label className="grid gap-1.5 text-sm" htmlFor={`${inputPrefix}-title`}>
        Prompt
        <Input
          aria-invalid={Boolean(fieldErrors.title)}
          defaultValue={defaults?.title}
          id={`${inputPrefix}-title`}
          maxLength={80}
          name="title"
          required
        />
        {fieldErrors.title ? (
          <span className="text-destructive">{fieldErrors.title}</span>
        ) : null}
      </label>
      <label
        className="grid gap-1.5 text-sm"
        htmlFor={`${inputPrefix}-category`}
      >
        Category
        <select
          aria-invalid={Boolean(fieldErrors.category)}
          className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          defaultValue={defaults?.category ?? ""}
          id={`${inputPrefix}-category`}
          name="category"
          required
        >
          <option disabled value="">
            Choose a category
          </option>
          {topicCategories.map((category) => (
            <option key={category} value={category}>
              {category}
            </option>
          ))}
        </select>
        {fieldErrors.category ? (
          <span className="text-destructive">{fieldErrors.category}</span>
        ) : null}
      </label>
      <label className="grid gap-1.5 text-sm" htmlFor={`${inputPrefix}-side0`}>
        Affirmative position
        <Input
          aria-invalid={Boolean(fieldErrors.sides)}
          defaultValue={defaults?.sides[0]}
          id={`${inputPrefix}-side0`}
          maxLength={120}
          name="side0"
          required
        />
      </label>
      <label className="grid gap-1.5 text-sm" htmlFor={`${inputPrefix}-side1`}>
        Opposing position
        <Input
          aria-invalid={Boolean(fieldErrors.sides)}
          defaultValue={defaults?.sides[1]}
          id={`${inputPrefix}-side1`}
          maxLength={120}
          name="side1"
          required
        />
        {fieldErrors.sides ? (
          <span className="text-destructive">{fieldErrors.sides}</span>
        ) : null}
      </label>
    </>
  );
}

export default function AdminPrompts() {
  const { account, prompts } = useLoaderData<typeof clientLoader>();
  const result = useActionData<typeof clientAction>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const [promptToRemove, setPromptToRemove] = useState<TopicPrompt | null>(
    null,
  );

  return (
    <>
      <SiteHeader account={account} />
      <main className="mx-auto grid w-full max-w-4xl gap-8 px-4 py-10 sm:px-6 sm:py-14">
        <header className="grid gap-2">
          <h1 className="font-editorial text-3xl font-semibold tracking-tight">
            Pre-written prompts
          </h1>
          <p className="text-sm text-muted-foreground">
            Add, edit, or remove prompts available to everyone.
          </p>
        </header>

        {result?.message ? (
          <Alert variant="destructive">
            <AlertDescription>{result.message}</AlertDescription>
          </Alert>
        ) : null}
        {result?.status === "created" ? (
          <Alert>
            <AlertDescription>Prompt added.</AlertDescription>
          </Alert>
        ) : null}
        {result?.status === "updated" ? (
          <Alert>
            <AlertDescription>Prompt updated.</AlertDescription>
          </Alert>
        ) : null}
        {result?.status === "deleted" ? (
          <Alert>
            <AlertDescription>Prompt removed.</AlertDescription>
          </Alert>
        ) : null}

        <section className="grid gap-4" aria-labelledby="add-prompt-heading">
          <h2
            className="font-editorial text-xl font-semibold"
            id="add-prompt-heading"
          >
            Add a prompt
          </h2>
          <Form
            className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2"
            method="post"
          >
            <input name="intent" type="hidden" value="create" />
            <PromptFields
              fieldErrors={
                result?.status === "invalid-create" ? result.fieldErrors : {}
              }
            />
            <Button className="sm:col-span-2" disabled={busy} type="submit">
              Add prompt
            </Button>
          </Form>
        </section>

        <section className="grid gap-4" aria-labelledby="prompt-list-heading">
          <h2
            className="font-editorial text-xl font-semibold"
            id="prompt-list-heading"
          >
            Prompt library ({prompts.length})
          </h2>
          {prompts.map((prompt) => (
            <article
              className="grid gap-3 rounded-lg border p-4"
              key={prompt.id}
            >
              <Form className="grid gap-4 sm:grid-cols-2" method="post">
                <input name="intent" type="hidden" value="update" />
                <PromptFields
                  defaults={prompt}
                  fieldErrors={
                    result?.status === "invalid-update" &&
                    result.promptId === prompt.id
                      ? result.fieldErrors
                      : {}
                  }
                  promptId={prompt.id}
                />
                <Button disabled={busy} type="submit">
                  Save changes
                </Button>
              </Form>
              <Button
                disabled={busy}
                onClick={() => setPromptToRemove(prompt)}
                type="button"
                variant="destructive"
              >
                Remove prompt
              </Button>
            </article>
          ))}
        </section>
      </main>
      <Dialog
        open={promptToRemove !== null}
        onOpenChange={(open) => {
          if (!open) setPromptToRemove(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Are you sure you want to delete this prompt?
            </DialogTitle>
            <DialogDescription>
              {promptToRemove
                ? `"${promptToRemove.title}" will be removed from the prompt library. This action cannot be undone.`
                : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => setPromptToRemove(null)}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            {promptToRemove ? (
              <Form method="post" onSubmit={() => setPromptToRemove(null)}>
                <input name="intent" type="hidden" value="delete" />
                <input name="id" type="hidden" value={promptToRemove.id} />
                <Button disabled={busy} type="submit" variant="destructive">
                  Yes, delete prompt
                </Button>
              </Form>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
