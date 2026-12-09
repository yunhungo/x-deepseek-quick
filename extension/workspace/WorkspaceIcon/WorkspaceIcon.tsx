/**
 * @created 2026-11-24
 * @description 复用扩展图标库绘制工作台的操作图标
 * @author yunhungo
 */
type IconName = 'copy' | 'open' | 'settings' | 'globe' | 'plus' | 'arrow-up' | 'stop' | 'quote' | 'close' | 'chevron-down' | 'check' | 'thinking' | 'usage' | 'page' | 'search' | 'link';

export function WorkspaceIcon({ name }: { name: IconName }) {
  return (
    <svg className='workspace-icon' aria-hidden='true' focusable='false' width='20' height='20'
      viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.65'
      strokeLinecap='round' strokeLinejoin='round'>
      <use href={`./icons.svg#${name}`} />
    </svg>
  );
}
