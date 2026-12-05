import type { Avatar, AvatarColor, AvatarIcon } from "@impromptu/api/contracts";
import {
  BirdIcon,
  CatIcon,
  DogIcon,
  FishIcon,
  FlameIcon,
  LeafIcon,
  type LucideIcon,
  RabbitIcon,
  RocketIcon,
  SquirrelIcon,
  StarIcon,
  TurtleIcon,
  UserRoundIcon,
  ZapIcon,
} from "lucide-react";
import { cn } from "cn";

export const avatarIconComponents: Record<AvatarIcon, LucideIcon> = {
  cat: CatIcon,
  dog: DogIcon,
  bird: BirdIcon,
  fish: FishIcon,
  rabbit: RabbitIcon,
  squirrel: SquirrelIcon,
  turtle: TurtleIcon,
  rocket: RocketIcon,
  star: StarIcon,
  flame: FlameIcon,
  leaf: LeafIcon,
  zap: ZapIcon,
};

export const avatarIconLabels: Record<AvatarIcon, string> = {
  cat: "Cat",
  dog: "Dog",
  bird: "Bird",
  fish: "Fish",
  rabbit: "Rabbit",
  squirrel: "Squirrel",
  turtle: "Turtle",
  rocket: "Rocket",
  star: "Star",
  flame: "Flame",
  leaf: "Leaf",
  zap: "Lightning",
};

export const avatarColorLabels: Record<AvatarColor, string> = {
  navy: "Navy",
  sky: "Sky",
  emerald: "Emerald",
  lime: "Lime",
  amber: "Amber",
  orange: "Orange",
  rose: "Rose",
  violet: "Violet",
};

/** Solid fills whose icon color stays legible in light and dark themes. */
export const avatarColorClasses: Record<AvatarColor, string> = {
  navy: "bg-[#002147] text-white dark:bg-[#1f4f85]",
  sky: "bg-sky-600 text-white",
  emerald: "bg-emerald-600 text-white",
  lime: "bg-lime-400 text-lime-950",
  amber: "bg-amber-400 text-amber-950",
  orange: "bg-orange-600 text-white",
  rose: "bg-rose-600 text-white",
  violet: "bg-violet-600 text-white",
};

const sizes = {
  sm: "size-6 [&_svg]:size-3.5",
  md: "size-8 [&_svg]:size-4.5",
  lg: "size-14 [&_svg]:size-7",
} as const;

/**
 * Shows a participant's chosen avatar, or a neutral default for guests and
 * anyone who has not picked one.
 */
export function UserAvatar({
  avatar,
  className,
  size = "sm",
}: {
  avatar: Avatar | null | undefined;
  className?: string;
  size?: keyof typeof sizes;
}) {
  const Icon = avatar ? avatarIconComponents[avatar.icon] : UserRoundIcon;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full",
        sizes[size],
        avatar
          ? avatarColorClasses[avatar.color]
          : "bg-muted text-muted-foreground ring-1 ring-border",
        className,
      )}
      data-avatar={avatar ? `${avatar.icon}:${avatar.color}` : "default"}
    >
      <Icon />
    </span>
  );
}
