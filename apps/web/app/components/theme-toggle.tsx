import { MoonIcon, SunIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";

import { currentTheme, setTheme, type Theme } from "../theme";

export function ThemeToggle({ className }: { className?: string }) {
  const [theme, setThemeState] = useState<Theme>(currentTheme);
  const label =
    theme === "dark" ? "Switch to light mode" : "Switch to dark mode";

  return (
    <Button
      aria-label={label}
      className={className}
      size="icon"
      title={label}
      type="button"
      variant="secondary"
      onClick={() => {
        const next = theme === "dark" ? "light" : "dark";
        setTheme(next);
        setThemeState(next);
      }}
    >
      {theme === "dark" ? <SunIcon /> : <MoonIcon />}
    </Button>
  );
}
