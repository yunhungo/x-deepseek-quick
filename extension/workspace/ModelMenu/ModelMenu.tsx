/**
 * @created 2026-11-24
 * @description 提供聊天模型和请求速度的切换菜单
 * @author yunhungo
 */
import { memo } from 'react';
import { serviceTierLabels, serviceTierSchema } from '@/extension/workspace/config';
import type { DiscoveredModel } from '@/extension/model-catalog.js';
import type { Connection, ServiceTier } from '@/extension/workspace/config';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import { WorkspacePopover } from '@/extension/workspace/WorkspacePopover/WorkspacePopover';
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

  return <WorkspacePopover menu className='model-menu' label='模型选项' align='end'
    trigger={{ className: 'model-menu-trigger', disabled, 'aria-label': `模型选项，当前 ${current}`, title: current, children: <>
        <span className='model-menu-current'>{modelLabel}</span>
        {serviceTier === 'priority' && <span className='model-menu-effort'>加速</span>}
        <WorkspaceIcon name='chevron-down' />
      </> }}>
    {models.length > 0 && <>
      <div className='model-menu-label' aria-hidden='true'>模型</div>
      <div role='group' aria-label='模型'>
        {models.map(({ id, label }) => <button type='button' key={id} title={id} className='model-menu-item' role='menuitemradio'
          aria-checked={id === selectedModel} tabIndex={-1} onClick={() => onModelChange({ provider: connection.provider, model: id })}>
          <span>{models.some((other) => other.id !== id && other.label === label) ? id : label}</span>
          {id === selectedModel && <WorkspaceIcon name='check' />}
        </button>)}
      </div>
    </>}
    {canAccelerate && <>
      <div className='model-menu-separator' role='separator' />
      <div className='model-menu-label' aria-hidden='true'>请求速度</div>
      <div role='group' aria-label='请求速度'>
        {serviceTierSchema.options.map((tier) => <button type='button' key={tier} className='model-menu-item' role='menuitemradio'
          aria-checked={tier === serviceTier} tabIndex={-1} onClick={() => onServiceTierChange(tier)}
          title={tier === 'priority' ? '由服务商提供，可能产生额外费用' : undefined}>
          <span>{serviceTierLabels[tier]}</span>{tier === serviceTier && <WorkspaceIcon name='check' />}
        </button>)}
      </div>
    </>}
  </WorkspacePopover>;
});
