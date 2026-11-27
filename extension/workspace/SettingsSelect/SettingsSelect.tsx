/**
 * @created 2026-11-26
 * @description 在扩展设置中用 Radix 选择 API 和模型
 * @author yunhungo
 */
import * as Select from '@radix-ui/react-select';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';

type Option = { value: string; label: string };
type Props = {
  id: string;
  placeholder?: string;
  onChange: (value: string) => void;
};

export function mountSettingsSelect(container: HTMLElement, { id, placeholder, onChange }: Props) {
  const root = createRoot(container);
  const dialog = container.closest('dialog');

  return {
    update(value: string, options: Option[]) {
      flushSync(() => root.render(
        <Select.Root value={value} onValueChange={onChange}>
          <Select.Trigger id={id} className='chat-settings-trigger'>
            <Select.Value placeholder={placeholder} />
            <Select.Icon><WorkspaceIcon name='chevron-down' /></Select.Icon>
          </Select.Trigger>
          <Select.Portal container={dialog}>
            <Select.Content position='popper' align='start' sideOffset={5} collisionPadding={10} className='chat-settings-menu'>
              <Select.Viewport>
                {options.map(({ value, label }) => (
                  <Select.Item className='chat-settings-option' key={value} value={value} title={label}>
                    <Select.ItemText>{label}</Select.ItemText>
                    <Select.ItemIndicator><WorkspaceIcon name='check' /></Select.ItemIndicator>
                  </Select.Item>
                ))}
              </Select.Viewport>
            </Select.Content>
          </Select.Portal>
        </Select.Root>,
      ));
    },
    focus() {
      container.querySelector('button')?.focus();
    },
  };
}
