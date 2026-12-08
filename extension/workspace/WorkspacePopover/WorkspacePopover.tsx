/**
 * @created 2026-12-08
 * @description 提供由本地 CSS 定位且支持键盘操作的工作台浮层
 * @author yunhungo
 */
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentPropsWithoutRef, KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './WorkspacePopover.scss';

type Props = {
  trigger: Omit<ComponentPropsWithoutRef<'button'>, 'onClick' | 'onKeyDown' | 'style'>;
  className: string;
  label: string;
  children: ReactNode;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'auto';
  menu?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

const menuItems = '[role="menuitemradio"]:not(:disabled)';

export function WorkspacePopover({ trigger, className, label, children, align = 'start', side = 'top',
  menu = false, open, onOpenChange }: Props) {
  const [localOpen, setLocalOpen] = useState(false);
  const [placement, setPlacement] = useState<'top' | 'bottom'>('top');
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const state = open ?? localOpen;
  const id = useId();
  const change = onOpenChange ?? setLocalOpen;
  const search = useRef({ text: '', at: 0 });
  const keyboardStart = useRef<'first' | 'last' | 'checked'>('checked');

  function show(direction: typeof keyboardStart.current = 'checked') {
    setPlacement(side === 'auto' ? ((anchor.current?.getBoundingClientRect().top ?? 0) < window.innerHeight / 2 ? 'bottom' : 'top') : side);
    keyboardStart.current = direction;
    change(true);
  }

  useLayoutEffect(() => {
    const content = panel.current;
    const button = anchor.current;
    if (!state || !content || !button) return;
    content.showPopover?.();
    search.current = { text: '', at: 0 };
    const options = Array.from(content.querySelectorAll<HTMLButtonElement>(menuItems));
    const direction = keyboardStart.current;
    const focused = menu && (direction === 'last' ? options.at(-1) : direction === 'first' ? options[0]
      : options.find((item) => item.getAttribute('aria-checked') === 'true') ?? options[0]);
    (focused || content).focus({ preventScroll: true });
    if (focused) focused.scrollIntoView({ block: 'nearest' });

    function dismiss(event: Event) {
      const target = event.target;
      if (target instanceof Node && !content?.contains(target) && !button?.contains(target)) change(false);
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      change(false);
      button?.focus({ preventScroll: true });
    }
    const owner = content.ownerDocument;
    owner.addEventListener('pointerdown', dismiss);
    owner.addEventListener('focusin', dismiss);
    owner.addEventListener('keydown', escape);
    return () => {
      owner.removeEventListener('pointerdown', dismiss);
      owner.removeEventListener('focusin', dismiss);
      owner.removeEventListener('keydown', escape);
      if (content.isConnected) content.hidePopover?.();
    };
  }, [change, menu, state]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!menu || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (event.key === 'Tab') { change(false); anchor.current?.focus({ preventScroll: true }); return; }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(menuItems));
    const current = items.findIndex((item) => item === event.target);
    let next: HTMLButtonElement | undefined;
    if (event.key === 'Home') next = items[0];
    else if (event.key === 'End') next = items.at(-1);
    else if (event.key === 'ArrowDown') next = items[(current + 1) % items.length];
    else if (event.key === 'ArrowUp') next = items[(current + items.length - 1) % items.length];
    else if (event.key.length === 1 && event.key !== ' ') {
      const now = performance.now();
      const key = event.key.toLocaleLowerCase();
      const previous = now - search.current.at < 500 ? search.current.text : '';
      const text = previous === key ? key : previous + key;
      search.current = { text, at: now };
      const ordered = text.length === 1 ? [...items.slice(current + 1), ...items.slice(0, current + 1)] : items;
      next = ordered.find((item) => item.textContent?.trim().toLocaleLowerCase().startsWith(text));
    }
    if (next) { event.preventDefault(); next.focus(); }
  }

  return <>
    <button {...trigger} ref={anchor} type='button' data-workspace-anchor='' data-state={state ? 'open' : 'closed'}
      aria-haspopup={menu ? 'menu' : 'dialog'} aria-expanded={state} aria-controls={state ? id : undefined}
      onClick={() => { if (state) change(false); else show(); }}
      onKeyDown={(event) => {
        if (!menu || state || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
        event.preventDefault();
        show(event.key === 'ArrowUp' ? 'last' : 'first');
      }} />
    {state && createPortal(<div id={id} ref={panel} className={`workspace-popover ${className}`} popover='manual'
      data-state='open' data-side={placement} data-align={align}
      role={menu ? 'menu' : 'dialog'} aria-label={label} tabIndex={-1} onKeyDown={navigate}
      onClick={(event) => {
        if (menu && event.target instanceof Element && event.target.closest(menuItems)) {
          change(false);
          anchor.current?.focus({ preventScroll: true });
        }
      }}>{children}</div>, document.body)}
  </>;
}
