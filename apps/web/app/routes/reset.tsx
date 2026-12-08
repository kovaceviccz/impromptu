import {
  apiContract,
  demoResetEventSchema,
  type DemoResetEvent,
} from "@impromptu/api/contracts";
import { useState } from "react";

export function meta() {
  return [
    { title: "Demo reset" },
    { name: "robots", content: "noindex, nofollow, noarchive" },
  ];
}

export default function Reset() {
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<DemoResetEvent[]>([]);
  async function reset() {
    if (running) return;
    setRunning(true);
    setLines([]);
    try {
      const response = await fetch(apiContract.demoReset.path, {
        method: apiContract.demoReset.method,
        headers: {
          "content-type": "application/json",
          [apiContract.demoReset.confirmationHeader]: "confirm",
        },
        body: JSON.stringify({ confirm: true }),
      });
      if (!response.ok || !response.body)
        throw new Error("Reset could not start. Try again.");
      let completed = false;
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let pending = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += value;
        let newline;
        while ((newline = pending.indexOf("\n")) !== -1) {
          const raw = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          if (!raw.trim()) continue;
          const event = demoResetEventSchema.parse(JSON.parse(raw));
          setLines((current) => [...current, event]);
          if (event.state === "complete") completed = true;
          if (event.state === "error") throw new Error(event.message);
        }
      }
      if (!completed)
        throw new Error(
          "Connection lost before reset finished. Try again to complete the reset.",
        );
      for (const storage of [localStorage, sessionStorage]) {
        for (const key of Object.keys(storage))
          if (key.startsWith("impromptu.")) storage.removeItem(key);
      }
    } catch (error) {
      setLines((current) =>
        current.at(-1)?.state === "error"
          ? current
          : [
              ...current,
              {
                state: "error",
                message:
                  error instanceof Error ? error.message : "Reset failed.",
              },
            ],
      );
    } finally {
      setRunning(false);
    }
  }
  return (
    <main className="min-h-svh bg-white p-4 text-neutral-900">
      <button
        type="button"
        className="min-h-10 rounded-md bg-neutral-200 px-4 text-sm font-medium disabled:opacity-60"
        disabled={running}
        onClick={() => void reset()}
      >
        {running ? "Resetting…" : "Reset"}
      </button>
      <div
        role="log"
        aria-label="Reset progress"
        className="mt-5 grid gap-2 font-mono text-xs leading-relaxed sm:text-sm"
      >
        {lines.map((line, index) => (
          <p
            key={index}
            className={line.state === "error" ? "text-red-700" : undefined}
          >
            <span aria-hidden="true">
              [
              {line.state === "complete"
                ? " OK "
                : line.state === "error"
                  ? "FAIL"
                  : " .. "}
              ]{" "}
            </span>
            {line.message}
          </p>
        ))}
        {running ? <p className="motion-safe:animate-pulse">Working…</p> : null}
      </div>
    </main>
  );
}
