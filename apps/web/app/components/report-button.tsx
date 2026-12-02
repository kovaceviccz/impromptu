import { FlagIcon } from "lucide-react";

import { Button } from "~/components/ui/button";

function ReportButton({
  label,
  className,
  onClick,
  size = "icon-xs",
  variant = "ghost",
  iconClassName,
}: {
  label: string;
  className?: string;
  onClick?: () => void;
  size?: "icon-xs" | "icon-lg";
  variant?: "ghost" | "secondary";
  iconClassName?: string;
}) {
  return (
    <Button
      aria-label={label}
      className={className}
      size={size}
      title={label}
      type="button"
      variant={variant}
      onClick={onClick}
    >
      <FlagIcon aria-hidden="true" className={iconClassName} />
    </Button>
  );
}

export { ReportButton };
