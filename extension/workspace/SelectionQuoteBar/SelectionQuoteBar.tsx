/**
 * @created 2026-12-10
 * @description 在会话选区旁提供引用回复操作
 * @author yunhungo
 */
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import type { MessageQuote } from '@/extension/workspace/conversation-history';
import { excludedSelection, quoteBarPosition, selectedQuote } from './quote-selection';
import './SelectionQuoteBar.scss';

type Props = {
  transcriptRef: RefObject<HTMLDivElement | null>;
  onQuote: (quote: MessageQuote) => void;
};

type Action = { quote: MessageQuote; left: number; top: number };

export function SelectionQuoteBar({ transcriptRef, onQuote }: Props) {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [action, setAction] = useState<Action | null>(null);

  useEffect(() => {
    const transcript = transcriptRef.current;
    const toolbar = toolbarRef.current;
    const feed = transcript?.closest<HTMLElement>('.conversation-feed');
    if (!transcript || !toolbar || !feed) return;
    const footer = feed.querySelector('.composer-shell');
    const viewport = window.visualViewport;
    let pointer: number | undefined;
    let frame = 0;

    function hide() {
      cancelAnimationFrame(frame);
      frame = 0;
      setAction(null);
    }

    const schedule = (keepFocused = false) => {
      if (pointer !== undefined || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const focused = document.activeElement;
        const toolbarFocused = toolbar.contains(focused);
        if (!toolbarFocused && focused?.closest(excludedSelection)) {
          setAction(null);
          return;
        }
        const selected = selectedQuote(window.getSelection(), transcript);
        if (!selected) {
          if (!keepFocused || !toolbarFocused) setAction(null);
          return;
        }
        const feedRect = feed.getBoundingClientRect();
        const offsetTop = viewport?.offsetTop ?? 0;
        const offsetLeft = viewport?.offsetLeft ?? 0;
        const position = quoteBarPosition(selected.range, {
          top: Math.max(feedRect.top, offsetTop),
          bottom: Math.min(feedRect.bottom, footer?.getBoundingClientRect().top ?? Infinity,
            offsetTop + (viewport?.height ?? window.innerHeight)),
          left: Math.max(feedRect.left, offsetLeft),
          right: Math.min(feedRect.left + feed.clientWidth, offsetLeft + (viewport?.width ?? window.innerWidth)),
        }, toolbar.offsetWidth, toolbar.offsetHeight);
        setAction(position ? { quote: selected.quote, ...position } : null);
      });
    };

    const selectionChanged = () => schedule(true);
    const geometryChanged = () => { if (!toolbar.inert) schedule(); };

    const pointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && toolbar.contains(event.target)) return;
      if (event.isPrimary) pointer = event.pointerId;
      hide();
    };

    function pointerUp(event: PointerEvent) {
      if (pointer !== event.pointerId) return;
      pointer = undefined;
      if (event.button === 0) schedule();
    }

    function pointerCancel(event: PointerEvent) {
      if (pointer !== event.pointerId) return;
      pointer = undefined;
      hide();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (toolbar.inert) return;
      if (event.key === 'Escape') {
        if (toolbar.contains(document.activeElement)) transcript.focus({ preventScroll: true });
        hide();
      } else if (event.key === 'Tab' && !event.shiftKey &&
        (document.activeElement === document.body || document.activeElement === transcript)) {
        event.preventDefault();
        toolbar.querySelector('button')?.focus({ preventScroll: true });
      }
    };

    function onKeyUp(event: KeyboardEvent) {
      if (event.key === 'Shift' || (event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key))) schedule(true);
    }

    const focusChanged = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest(excludedSelection) && !toolbar.contains(event.target)) hide();
    };

    function onBlur() {
      pointer = undefined;
      hide();
    }

    document.addEventListener('pointerdown', pointerDown, true);
    window.addEventListener('pointerup', pointerUp, true);
    window.addEventListener('pointercancel', pointerCancel, true);
    document.addEventListener('selectionchange', selectionChanged);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('focusin', focusChanged);
    window.addEventListener('scroll', geometryChanged, { capture: true, passive: true });
    window.addEventListener('resize', geometryChanged);
    window.addEventListener('blur', onBlur);
    viewport?.addEventListener('resize', geometryChanged);
    viewport?.addEventListener('scroll', geometryChanged);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', pointerDown, true);
      window.removeEventListener('pointerup', pointerUp, true);
      window.removeEventListener('pointercancel', pointerCancel, true);
      document.removeEventListener('selectionchange', selectionChanged);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('focusin', focusChanged);
      window.removeEventListener('scroll', geometryChanged, true);
      window.removeEventListener('resize', geometryChanged);
      window.removeEventListener('blur', onBlur);
      viewport?.removeEventListener('resize', geometryChanged);
      viewport?.removeEventListener('scroll', geometryChanged);
    };
  }, [transcriptRef]);

  return <div ref={toolbarRef} className='selection-quote-bar' role='toolbar' aria-label='选中内容操作'
    inert={!action} style={action ? { left: action.left, top: action.top } : undefined}>
    <button type='button' className='selection-quote-button'
      onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (!action) return;
        window.getSelection()?.removeAllRanges();
        setAction(null);
        onQuote(action.quote);
      }}>
      <WorkspaceIcon name='quote' />引用回复
    </button>
  </div>;
}
