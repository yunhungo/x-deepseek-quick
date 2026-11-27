/**
 * @created 2026-11-27
 * @description 使用本地时区显示消息或会话的实际时间
 * @author yunhungo
 */
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const full = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });

export function ChatTime({ value, compact }: { value: number; compact?: boolean }) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const now = new Date();
  const label = day.format(date);
  const dateLabel = date.getFullYear() === now.getFullYear() ? label : `${date.getFullYear()}年${label}`;
  const today = date.toDateString() === now.toDateString();
  return <time dateTime={date.toISOString()} title={full.format(date)}>
    {today ? clock.format(date) : compact ? dateLabel : `${dateLabel} ${clock.format(date)}`}
  </time>;
}
