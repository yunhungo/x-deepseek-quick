/**
 * @created 2026-12-07
 * @description 在输入工具栏以纯图标显示会话累计用量与人民币资费详情
 * @author yunhungo
 */
import * as Popover from '@radix-ui/react-popover';
import { Fragment, memo, useState } from 'react';
import { formatAmount } from '@/extension/workspace/pricing';
import type { SessionUsage } from '@/extension/workspace/session-usage';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import './SessionUsagePopover.scss';

const number = new Intl.NumberFormat('zh-CN');
const duration = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

const tokenRows = [
  ['inputTokens', '输入'], ['cacheReadTokens', '缓存命中'], ['cacheMissTokens', '缓存未命中'],
  ['cacheWriteTokens', '缓存写入'], ['outputTokens', '输出'], ['reasoningTokens', '思考'], ['totalTokens', '总计'],
] as const;
const feeRows = [['inputCost', '输入费'], ['cacheCost', '缓存费'], ['outputCost', '输出费']] as const;

type Props = { usage: SessionUsage; onOpenSettings: () => void };

export const SessionUsagePopover = memo(function SessionUsagePopover({ usage, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  const { cost, models, replyCount, trackedCount, missingUsageCount, unpricedCount, totalDurationMs, cacheHitRate } = usage;
  const fullSummary = cost
    ? formatAmount(cost.totalCost)
    : usage.totalTokens !== undefined ? `${number.format(usage.totalTokens)} Token`
    : trackedCount ? tokenRows.flatMap(([field, label]) => {
      const value = usage[field];
      return value === undefined ? [] : [`${label} ${number.format(value)}`];
    }).join(' · ') + ' Token' : '暂无 Token 用量';

  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger className='session-usage-trigger icon-control quiet-control' aria-label={`会话消耗 · ${fullSummary}`}
      title={`会话消耗 · ${fullSummary}`}>
      <WorkspaceIcon name='usage' />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className='message-usage-card session-usage-card' aria-label='会话消耗'
        side='top' align='center' sideOffset={8} collisionPadding={10}>
        <h3>会话消耗</h3>
        <p className='usage-note session-usage-overview'>
          {number.format(replyCount)} 条回复
          {missingUsageCount > 0 && ` · ${number.format(missingUsageCount)} 条缺少用量`}
          {totalDurationMs !== undefined && ` · 累计 ${duration.format(totalDurationMs / 1000)} 秒`}
        </p>
        <h4>累计 Token</h4>
        {trackedCount ? <dl className='usage-rows'>
          {tokenRows.map(([field, label]) => {
            const value = usage[field];
            if (value === undefined) return null;
            const hitRate = field === 'cacheReadTokens' && cacheHitRate !== undefined ? percent.format(cacheHitRate) : undefined;
            return <Fragment key={field}>
              <dt>{label}</dt><dd>{number.format(value)}{hitRate && <span className='usage-note'
                title='按同时返回输入和缓存命中 Token 的回复计算'> · {hitRate}</span>}</dd>
            </Fragment>;
          })}
        </dl> : <p className='usage-note'>本会话未收到 Token 用量</p>}
        <div className='usage-price-heading'>
          <h4>累计资费</h4>
          {cost && <strong className='usage-total'>{formatAmount(cost.totalCost)}</strong>}
        </div>
        {cost ? <div className='session-usage-currency'>
          {(cost.pricedCount < replyCount || cost.partialCount > 0) && <p className='usage-note session-usage-overview'>
            {number.format(cost.pricedCount)} 条计价{cost.partialCount > 0 && ` · ${number.format(cost.partialCount)} 条部分计价`}
          </p>}
          <dl className='usage-unit-rates'>
            {feeRows.map(([field, label]) => {
              const value = cost[field];
              return value === undefined ? null : <div key={field}><dt>{label}</dt><dd>{formatAmount(value)}</dd></div>;
            })}
          </dl>
        </div> : <p className='usage-note'>暂无可计算的费用</p>}
        {models.length > 0 && <>
          <h4>按模型小计</h4>
          <dl className='usage-rows session-usage-models'>
            {models.map(({ model, totalCost }) => <Fragment key={model}>
              <dt>{model}</dt><dd>{formatAmount(totalCost)}</dd>
            </Fragment>)}
          </dl>
        </>}
        {unpricedCount > 0 && <div className='usage-configure session-usage-configure'>
          <p className='usage-note'>{number.format(unpricedCount)} 条回复无可用单价</p>
          <button type='button' className='quiet-control' onClick={() => { setOpen(false); onOpenSettings(); }}>配置价格</button>
        </div>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
});
