import { avatarMarkup } from '../legacy/components/avatar.js';

export function Avatar({ value, name, size = 36, color, showDefault = false }: { value?: unknown; name: string; size?: number; color?: string; showDefault?: boolean }) {
  if (showDefault || (value && typeof value === 'object' && Object.keys(value).length)) {
    const markup = String(avatarMarkup(value, { size, label: `Avatar de ${name}`, background: color }));
    return <span className="react-avatar" dangerouslySetInnerHTML={{ __html: markup }} />;
  }
  return <span className="avatar" style={{ width: size, height: size }} aria-hidden="true">{name.trim().slice(0, 1).toUpperCase()}</span>;
}
