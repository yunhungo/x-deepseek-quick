/**
 * @created 2026-12-08
 * @description 在工具栏独立订阅生成速度并按需打开曲线详情
 * @author yunhungo
 */
import * as Popover from '@radix-ui/react-popover';
import { memo, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { StreamSpeed } from '@/extension/workspace/stream-speed';
import { StreamSpeedPanel } from './StreamSpeedPanel';
import './StreamSpeedPopover.scss';

export const StreamSpeedPopover = memo(function StreamSpeedPopover({ speed }: { speed: StreamSpeed }) {
  const label = useSyncExternalStore(speed.subscribeLabel, speed.getLabel);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (!label.visible) return null;
  const rate = label.tps;
  const text = rate === undefined ? '···' : rate >= 1000 ? `${Math.min(99, Math.round(rate / 1000))}k` : String(rate);
  const title = rate === undefined ? '生成速度 · 等待首字' : `生成速度 · ${rate} tps`;
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger ref={trigger} className='stream-speed-trigger quiet-control' data-live={label.live || undefined}
      aria-label={title} aria-controls={open ? id : undefined} title={title}>
      <span className='stream-speed-pulse' aria-hidden='true' /><span>{text}<small>tps</small></span>
    </Popover.Trigger>
    {open && <Popover.Portal><StreamSpeedPanel id={id} speed={speed} trigger={trigger} onOpenChange={setOpen} /></Popover.Portal>}
  </Popover.Root>;
});
