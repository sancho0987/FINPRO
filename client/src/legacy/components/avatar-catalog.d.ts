import type { AvatarConfig, AvatarPreset } from './avatar.js';
export type AvatarAccessory = { id: string; name: string };
export const AVATAR_PICKER_PRESETS: AvatarPreset[];
export const AVATAR_ACCESSORIES: AvatarAccessory[];
export const AVATAR_ACCESSORY_CATALOG: AvatarAccessory[];
export function accessoryConflicts(id: string, selected: string[]): AvatarAccessory[];
export function canEditAppearance(id: string): boolean;
export function canUseAccessory(accessory: AvatarAccessory, config: AvatarConfig): boolean;
