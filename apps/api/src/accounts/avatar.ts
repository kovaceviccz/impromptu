import { z } from "zod";

export const avatarIcons = [
  "cat",
  "dog",
  "bird",
  "fish",
  "rabbit",
  "squirrel",
  "turtle",
  "rocket",
  "star",
  "flame",
  "leaf",
  "zap",
] as const;
export const avatarColors = [
  "navy",
  "sky",
  "emerald",
  "lime",
  "amber",
  "orange",
  "rose",
  "violet",
] as const;

export type AvatarIcon = (typeof avatarIcons)[number];
export type AvatarColor = (typeof avatarColors)[number];

export const avatarSchema = z.strictObject({
  icon: z.enum(avatarIcons, { error: "Choose an avatar icon." }),
  color: z.enum(avatarColors, { error: "Choose an avatar color." }),
});
export type Avatar = z.output<typeof avatarSchema>;

/** LiveKit participant attribute that carries a signed-in user's avatar. */
export const AVATAR_ATTRIBUTE = "profile.avatar";

export function formatAvatar(avatar: Avatar) {
  return `${avatar.icon}:${avatar.color}`;
}

/** Reads an avatar from its attribute form, ignoring anything unrecognized. */
export function parseAvatar(value: string | null | undefined): Avatar | null {
  if (!value) return null;
  const [icon, color] = value.split(":");
  const result = avatarSchema.safeParse({ icon, color });
  return result.success ? result.data : null;
}
