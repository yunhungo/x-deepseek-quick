/**
 * @created 2026-11-24
 * @description 提供聊天模型和请求速度的切换菜单
 * @author yunhungo
 */
import { memo } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { serviceTierLabels, serviceTierSchema } from '@/extension/workspace/config';
import type { DiscoveredModel } from '@/extension/model-catalog.js';
import type { Connection, ServiceTier } from '@/extension/workspace/config';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import './ModelMenu.scss';

type Props = {
  connection: Connection;
  preferred: Connection;
  catalog: DiscoveredModel[];
  canAccelerate: boolean;
  serviceTier: ServiceTier;
  disabled: boolean;
  onModelChange: (connection: Connection) => void;
  onServiceTierChange: (tier: ServiceTier) => void;
};

export const ModelMenu = memo(function ModelMenu({ connection, preferred, catalog, canAccelerate, serviceTier, disabled,
  onModelChange, onServiceTierChange }: Props) {
  const models = [...catalog];
  for (const { model } of [preferred, connection]) {
    if (model && !models.some(({ id }) => id === model)) models.push({ id: model, label: model, levels: [] });
  }
  const selectedModel = connection.model;
  const modelLabel = models.find(({ id }) => id === selectedModel)?.label || '选择模型';
  const current = [modelLabel, serviceTier === 'priority' ? serviceTierLabels[serviceTier] : ''].filter(Boolean).join('，');

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className='model-menu-trigger' disabled={disabled}
        aria-label={`模型选项，当前 ${current}`} title={current}>
        <span className='model-menu-current'>{modelLabel}</span>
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
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
});
