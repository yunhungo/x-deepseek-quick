/**
 * @created 2026-11-24
 * @description 以一个文字菜单提供模型及思考级别选择
 * @author yunhungo
 */
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { serviceTierLabels, serviceTierSchema, thinkingLabels } from '../config';
import { apiProviders } from '../../api-keys.js';
import type { DiscoveredModel } from '../../model-catalog.js';
import type { Connection, ServiceTier, ThinkingLevel } from '../config';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import './ModelMenu.scss';

type Props = {
  connection: Connection;
  preferred: Connection;
  catalog: DiscoveredModel[];
  levels: ThinkingLevel[];
  effort: ThinkingLevel;
  canAccelerate: boolean;
  serviceTier: ServiceTier;
  disabled: boolean;
  onSettings: () => void;
  onModelChange: (connection: Connection) => void;
  onEffortChange: (effort: ThinkingLevel) => void;
  onServiceTierChange: (tier: ServiceTier) => void;
};

export function ModelMenu({ connection, preferred, catalog, levels, effort, canAccelerate, serviceTier, disabled,
  onSettings, onModelChange, onEffortChange, onServiceTierChange }: Props) {
  const models = [...catalog];
  for (const { model } of [preferred, connection]) {
    if (model && !models.some(({ id }) => id === model)) models.push({ id: model, label: model, levels: [] });
  }
  const selectedModel = connection.model;
  const modelLabel = models.find(({ id }) => id === selectedModel)?.label || '选择模型';
  const labels = apiProviders[connection.provider].preset ? { ...thinkingLabels, off: '快速回答' } : thinkingLabels;
  const effortLabel = effort === 'off' || levels.length < 2 ? '' : `思考 ${labels[effort]}`;
  const current = [modelLabel, effortLabel, serviceTier === 'priority' ? serviceTierLabels[serviceTier] : ''].filter(Boolean).join('，');

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className='model-menu-trigger' disabled={disabled}
        aria-label={`模型选项，当前 ${current}`} title={current}>
        <span className='model-menu-current'>{modelLabel}</span>
        {effortLabel && <span className='model-menu-effort'>{effortLabel}</span>}
        {serviceTier === 'priority' && <span className='model-menu-effort'>加速</span>}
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
                  <span>{labels[level]}</span>
                  <DropdownMenu.ItemIndicator><WorkspaceIcon name='check' /></DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </>}
          {canAccelerate && <>
            <DropdownMenu.Separator className='model-menu-separator' />
            <DropdownMenu.Label className='model-menu-label'>请求速度</DropdownMenu.Label>
            <DropdownMenu.RadioGroup aria-label='请求速度' value={serviceTier} onValueChange={(value) => {
              const selected = serviceTierSchema.safeParse(value);
              if (selected.success) onServiceTierChange(selected.data);
            }}>
              {serviceTierSchema.options.map((tier) => (
                <DropdownMenu.RadioItem key={tier} value={tier} className='model-menu-item'
                  title={tier === 'priority' ? '由服务商提供，可能产生额外费用' : undefined}>
                  <span>{serviceTierLabels[tier]}</span>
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
