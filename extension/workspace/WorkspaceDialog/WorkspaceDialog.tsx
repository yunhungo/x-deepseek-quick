/**
 * @created 2026-12-08
 * @description 在工作台使用无内联样式的原生模态对话框
 * @author yunhungo
 */
import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './WorkspaceDialog.scss';

type Props = { className: string; label: string; descriptionId?: string; onDismiss: () => void; children: ReactNode };

export function WorkspaceDialog({ className, label, descriptionId, onDismiss, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  return createPortal(<dialog ref={ref} className={`workspace-dialog ${className}`} aria-label={label}
    aria-describedby={descriptionId} onCancel={(event) => { event.preventDefault(); onDismiss(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onDismiss();
    }}>{children}</dialog>, document.body);
}
