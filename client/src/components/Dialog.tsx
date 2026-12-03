import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

const focusable = 'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

export function Dialog({ title, label = title, busy = false, onClose, className = '', children }: {
  title: string; label?: string; busy?: boolean; onClose: () => void; className?: string; children: ReactNode;
}) {
  const modal = useRef<HTMLDivElement>(null);
  const announcedAlert = useRef<HTMLElement | null>(null);
  const options = useRef({ busy, onClose });
  useLayoutEffect(() => { options.current = { busy, onClose }; }, [busy, onClose]);
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const viewport = window.visualViewport;
    const overlay = modal.current?.parentElement;
    const fitViewport = () => {
      if (!viewport || !overlay) return;
      overlay.style.setProperty('--dialog-height', `${viewport.height}px`);
      overlay.style.setProperty('--dialog-top', `${viewport.offsetTop}px`);
    };
    fitViewport();
    viewport?.addEventListener('resize', fitViewport);
    viewport?.addEventListener('scroll', fitViewport);
    const findControls = () => [...(modal.current?.querySelectorAll<HTMLElement>(focusable) ?? [])].filter((control) => control.getClientRects().length > 0);
    const controls = findControls();
    const primary = controls.find((control) => control.matches('input:not([type="radio"]), select, textarea'));
    (primary ?? controls[0] ?? modal.current)?.focus({ preventScroll: true });
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !options.current.busy) {
        event.preventDefault(); event.stopPropagation(); options.current.onClose();
      }
      if (event.key !== 'Tab') return;
      const items = findControls();
      const first = items[0], last = items[items.length - 1];
      if (!first || !last) return;
      if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => {
      viewport?.removeEventListener('resize', fitViewport);
      viewport?.removeEventListener('scroll', fitViewport);
      document.removeEventListener('keydown', handleKey, true);
      document.body.style.overflow = previousOverflow;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const alert = modal.current?.querySelector<HTMLElement>('[role="alert"]') ?? null;
    if (alert && alert !== announcedAlert.current) alert.scrollIntoView({ block: 'nearest' });
    announcedAlert.current = alert;
  }, [children]);
  return createPortal(<div className="overlay" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <div ref={modal} className={`modal ${className}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
      <div className="modal-head"><h2>{title}</h2><button className="btn btn-icon" type="button" aria-label="Cerrar" disabled={busy} onClick={onClose}><Icon name="x" /></button></div>
      {children}
    </div>
  </div>, document.body);
}
