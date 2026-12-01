export type AvatarConfig = { character: string; style?: 'custom' | 'illustrated'; accessories: string[] } & Record<string, unknown>;
export type AvatarPreset = { id: string; name: string; avatar: AvatarConfig };
export function avatarMarkup(value: unknown, options?: { size?: number; label?: string; background?: string }): { toString(): string };
export function avatarAccessoryMarkup(id: string): string;
export function normalizeAvatar(value: unknown): AvatarConfig;
export const AVATAR_OPTIONS: Record<string, Array<[string, string]>>;
export const AVATAR_PRESETS: AvatarPreset[];
