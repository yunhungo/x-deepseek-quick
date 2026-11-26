/**
 * @created 2026-11-24
 * @description 以一个文字菜单提供模型及思考级别选择
 * @author yunhungo
 */
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { thinkingLabels } from '../config';
import type { DiscoveredModel } from '../../model-catalog.js';
import type { Connection, ThinkingLevel } from '../config';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import './ModelMenu.scss';

type Props = {
  connection: Connection;
  preferred: Connection;
  catalog: DiscoveredModel[];
  levels: ThinkingLevel[];
  effort: ThinkingLevel;
  disabled: boolean;
  onSettings: () => void;
  onModelChange: (connection: Connection) => void;
  onEffortChange: (effort: ThinkingLevel) => void;
};

export function ModelMenu({ connection, preferred, catalog, levels, effort, disabled, onSettings, onModelChange, onEffortChange }: Props) {
  const models = [...catalog];
  for (const { model } of [preferred, connection]) {
    if (model && !models.some(({ id }) => id === model)) models.push({ id: model, label: model, levels: [] });
  }
  const selectedModel = connection.model;
  const modelLabel = models.find(({ id }) => id === selectedModel)?.label || '选择模型';
  const effortLabel = levels.length > 1 ? thinkingLabels[effort] : '';
  const current = [modelLabel, effortLabel].filter(Boolean).join('，');

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className='model-menu-trigger' disabled={disabled}
        aria-label={`${effortLabel ? '模型和思考级别' : '模型'}，当前 ${current}`} title={current}>
        <span className='model-menu-current'>{modelLabel}</span>
        {effortLabel && <span className='model-menu-effort'>{effortLabel}</span>}
        <WorkspaceIcon name='chevron-down' />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className='model-menu' side='top' align='end' sideOffset={8} collisionPadding={10}>
          {models.length > 0 && <>
            <DropdownMenu.Label className='model-menu-label'>模型</DropdownMenu.Label>
            <DropdownMenu.RadioGroup aria-label='模型' value={selectedModel} onValueChange={(model) =>
              onModelChange({ provider: connection.provider, model })}>
              {models.map(({ id, label }) => (
                <DropdownMenu.RadioItem key={id} value={id} title={id} className='model-menu-item'>
                  <span>{models.some((other) => other.id !== id && other.label === label) ? id : label}</span>
                  <DropdownMenu.ItemIndicator><WorkspaceIcon name='check' /></DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </>}
          {levels.length > 1 && <>
            <DropdownMenu.Separator className='model-menu-separator' />
            <DropdownMenu.Label className='model-menu-label'>思考级别</DropdownMenu.Label>
            <DropdownMenu.RadioGroup aria-label='思考级别' value={effort} onValueChange={(value) => {
              const choice = levels.find((level) => level === value);
              if (choice) onEffortChange(choice);
            }}>
              {levels.map((level) => (
                <DropdownMenu.RadioItem key={level} value={level} className='model-menu-item'>
                  <span>{thinkingLabels[level]}</span>
                  <DropdownMenu.ItemIndicator><WorkspaceIcon name='check' /></DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </>}
          {models.length > 0 && <DropdownMenu.Separator className='model-menu-separator' />}
          <DropdownMenu.Item className='model-menu-item' onSelect={onSettings}>编辑聊天</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
