import { useId, useState } from 'react';
import { avatarAccessoryMarkup, AVATAR_OPTIONS, AVATAR_PRESETS, normalizeAvatar, type AvatarConfig } from '../legacy/components/avatar.js';
import { accessoryConflicts, AVATAR_ACCESSORIES, AVATAR_ACCESSORY_CATALOG, AVATAR_PICKER_PRESETS, canEditAppearance, canUseAccessory, type AvatarAccessory } from '../legacy/components/avatar-catalog.js';
import { Avatar } from './Avatar';
import { Dialog } from './Dialog';

const appearanceFields = {
  appearance: 'Apariencia', faceShape: 'Forma del rostro', skin: 'Tono de piel', hairStyle: 'Peinado', hairColor: 'Color de cabello',
  eyes: 'Ojos', eyeColor: 'Color de ojos', brows: 'Cejas', mouth: 'Expresión', clothing: 'Ropa', clothingColor: 'Color de ropa',
};
const tabs = [
  ['characters', 'Personaje', 'Elige tu personaje'], ['appearance', 'Apariencia', 'Edita tu apariencia'], ['accessories', 'Accesorios', 'Añade accesorios'],
] as const;

export function AvatarEditor({ avatar, name, color, onClose, save }: {
  avatar?: unknown; name: string; color?: string; onClose: () => void; save: (avatar: AvatarConfig) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => normalizeAvatar(avatar));
  const [mode, setMode] = useState<typeof tabs[number][0]>('characters');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const current = AVATAR_PRESETS.find(({ id }) => id === draft.character);
  const presets = current && !AVATAR_PICKER_PRESETS.some(({ id }) => id === current.id) ? [...AVATAR_PICKER_PRESETS, current] : AVATAR_PICKER_PRESETS;
  const editable = canEditAppearance(draft.character);
  const available = AVATAR_ACCESSORY_CATALOG.filter((item) => canUseAccessory(item, draft) || draft.accessories.includes(item.id));
  const remove = (id: string) => setDraft((value) => normalizeAvatar({ ...value, accessories: value.accessories.filter((accessory) => accessory !== id) }));
  const keepCompatible = (next: AvatarConfig) => normalizeAvatar({ ...next, accessories: AVATAR_ACCESSORIES
    .filter((item) => draft.accessories.includes(item.id) && canUseAccessory(item, next)).map((item) => item.id) });
  const toggle = (item: AvatarAccessory) => {
    if (draft.accessories.includes(item.id)) return remove(item.id);
    if (!canUseAccessory(item, draft)) return;
    const conflicts = new Set(accessoryConflicts(item.id, draft.accessories).map(({ id }) => id));
    setDraft(normalizeAvatar({ ...draft, accessories: [...draft.accessories.filter((id) => !conflicts.has(id)), item.id] }));
  };
  const finish = async (value: AvatarConfig) => {
    setBusy(true); setError('');
    try { await save(value); onClose(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo guardar el avatar.'); setBusy(false); }
  };
  return <Dialog title="Personaliza tu avatar" label="Personalizar avatar" className="avatar-modal" busy={busy} onClose={onClose}>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="avatar-studio">
      <section className="avatar-studio-stage" aria-label="Vista previa del avatar">
        <div className="avatar-stage-orbit" aria-hidden="true" /><div id="avatar-preview"><Avatar value={draft} name={name} color={color} size={264} /></div>
        <div className="avatar-stage-caption"><span className="avatar-stage-eyebrow">TU PERSONAJE</span><strong>{current?.name}</strong><span className="avatar-for">Para {name}</span></div>
        <div className="avatar-selected-accessories" aria-label="Accesorios seleccionados">{draft.accessories.map((id) => {
          const item = AVATAR_ACCESSORIES.find((entry) => entry.id === id);
          return item && <button key={id} type="button" className="avatar-piece-chip" aria-label={`Quitar ${item.name}`} onClick={() => remove(id)}>{item.name}<span aria-hidden="true">×</span></button>;
        })}</div>
      </section>
      <section className="avatar-studio-workspace" aria-label="Opciones de personalización">
        <header className="avatar-studio-heading"><h2 id={id}>{tabs.find(([tab]) => tab === mode)?.[2]}</h2></header>
        <div className="avatar-studio-tabs" role="group" aria-label="Opciones de personalización">{tabs.filter(([tab]) => editable || tab !== 'appearance').map(([tab, label]) => <button key={tab} type="button" className={`avatar-studio-tab ${mode === tab ? 'is-active' : ''}`} aria-pressed={mode === tab} onClick={() => setMode(tab)}><span>{label}</span>{tab === 'accessories' && <small>{draft.accessories.length}</small>}</button>)}</div>
        <div className="avatar-studio-catalog" data-mode={mode} role="region" aria-labelledby={id}>
          {mode === 'characters' && presets.map((preset) => <button key={preset.id} type="button" className={`avatar-person-card ${preset.id === draft.character ? 'is-selected' : ''}`} aria-pressed={preset.id === draft.character} aria-label={`Elegir a ${preset.name}`} onClick={() => setDraft(keepCompatible(normalizeAvatar(preset.avatar)))}>
            <span className="avatar-person-art"><Avatar value={preset.avatar} name={preset.name} size={86} /></span><span className="avatar-person-name">{preset.name}</span>{preset.id === draft.character && <span className="avatar-person-check" aria-hidden="true">✓</span>}
          </button>)}
          {mode === 'appearance' && <div className="avatar-appearance">
            <label className="field">Estilo del retrato<select className="input" value={draft.style ?? 'illustrated'} onChange={(event) => setDraft(keepCompatible(normalizeAvatar({ ...draft, style: event.target.value })))}><option value="illustrated">Ilustración original</option><option value="custom">Ilustración editable</option></select></label>
            {draft.style === 'custom' ? Object.entries(appearanceFields).map(([key, label]) => <label className="field" key={key}>{label}<select className="input" value={String(draft[key])} onChange={(event) => setDraft(normalizeAvatar({ ...draft, [key]: event.target.value }))}>{AVATAR_OPTIONS[key].map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>) : <p>Elige la ilustración editable para cambiar el rostro, el cabello y la ropa.</p>}
          </div>}
          {mode === 'accessories' && (available.length ? available.map((item) => {
            const selected = draft.accessories.includes(item.id);
            return <button key={item.id} type="button" className={`avatar-piece-card ${selected ? 'is-selected' : ''}`} aria-label={item.name} aria-pressed={selected} onClick={() => toggle(item)}>
              <span className="avatar-piece-art" aria-hidden="true" dangerouslySetInnerHTML={{ __html: avatarAccessoryMarkup(item.id) }} /><span className="avatar-piece-name">{item.name}</span><span className="avatar-piece-state">{selected ? 'Quitar' : accessoryConflicts(item.id, draft.accessories).length ? 'Sustituir' : 'Añadir'}</span>
            </button>;
          }) : <p className="avatar-catalog-empty">Este retrato no tiene accesorios adicionales.</p>)}
        </div>
      </section>
    </div>
    <div className="avatar-editor-footer"><button className="avatar-reset-link" type="button" disabled={busy} onClick={() => { setDraft(normalizeAvatar({})); setMode('characters'); }}>Restablecer avatar</button>
      <div className="modal-actions"><button type="button" disabled={busy} className="btn btn-ghost" onClick={onClose}>Cancelar</button><button type="button" disabled={busy} className="btn btn-primary" onClick={() => void finish(draft)}>Guardar avatar</button></div></div>
  </Dialog>;
}
