/**
 * @created 2026-12-07
 * @description 展示单次回复的模型、Token 用量、耗时和价格明细
 * @author yunhungo
 */
import * as Popover from '@radix-ui/react-popover';
import { memo, useState } from 'react';
import { thinkingLabels, thinkingLabel } from '@/extension/workspace/config';
import type { MessageMetadata } from '@/extension/workspace/conversation-history';
import { calculateUsageCost, formatAmount, resolvePricing } from '@/extension/workspace/pricing';
import type { ModelPricing } from '@/extension/workspace/pricing';
import { usageFields } from '@/extension/workspace/request-usage';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import './MessageUsagePopover.scss';

type Props = {
  info: MessageMetadata;
  pricing: Record<string, ModelPricing>;
  onOpenSettings: () => void;
};
const number = new Intl.NumberFormat('zh-CN');
const seconds = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

export const MessageUsagePopover = memo(function MessageUsagePopover({ info, pricing, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  const { model, provider, effort, durationMs, inputTokens, outputTokens, totalTokens,
    cacheReadTokens, cacheWriteTokens, reasoningTokens } = info;
  const hasUsage = usageFields.some((field) => info[field] !== undefined);
  const resolved = model ? resolvePricing(model, pricing) : undefined;
  const rate = resolved?.pricing;
  const cost = rate && hasUsage ? calculateUsageCost(info, rate) : undefined;
  const money = (amount: number) => rate ? formatAmount(amount) : '';
  const effortLabel = effort && (provider ? thinkingLabel(provider, effort, model) : thinkingLabels[effort]);

  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger className='message-usage-trigger icon-control quiet-control'
      aria-label='查看请求消耗' title='查看请求消耗'>
      <WorkspaceIcon name='usage' />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className='message-usage-card' aria-label='请求消耗'
        side='top' align='start' sideOffset={7} collisionPadding={10}>
        <h3>请求消耗</h3>
        <dl className='usage-rows'>
          <dt>模型</dt><dd>{model ?? '未记录'}</dd>
          {effortLabel && <><dt>思考模式</dt><dd>{effortLabel}</dd></>}
          {durationMs !== undefined && <><dt>耗时</dt><dd>{durationMs < 1_000
            ? `${number.format(durationMs)} 毫秒` : `${seconds.format(durationMs / 1_000)} 秒`}</dd></>}
        </dl>

        <h4>Token 用量</h4>
        {hasUsage ? <dl className='usage-rows'>
          {inputTokens !== undefined && <><dt>输入</dt><dd>{number.format(inputTokens)}</dd></>}
          {cacheReadTokens !== undefined && <>
            <dt className='usage-detail'>缓存命中</dt><dd>{number.format(cacheReadTokens)}</dd>
            {inputTokens !== undefined && cacheReadTokens <= inputTokens && <>
              <dt className='usage-detail'>缓存未命中</dt><dd>{number.format(inputTokens - cacheReadTokens)}</dd>
            </>}
          </>}
          {cacheWriteTokens !== undefined && <><dt className='usage-detail'>缓存写入</dt><dd>{number.format(cacheWriteTokens)}</dd></>}
          {outputTokens !== undefined && <><dt>输出</dt><dd>{number.format(outputTokens)}</dd></>}
          {reasoningTokens !== undefined && <><dt className='usage-detail'>思考 Token</dt><dd>{number.format(reasoningTokens)}</dd></>}
          {totalTokens !== undefined && <><dt>总计</dt><dd>{number.format(totalTokens)}</dd></>}
        </dl> : <p className='usage-note'>本次请求未返回 Token 用量</p>}

        <div className='usage-price-heading'>
          <h4>价格</h4>
          {cost?.totalCost !== undefined && <strong className='usage-total'>{money(cost.totalCost)}</strong>}
        </div>
        {rate && resolved ? <>
          {cost && <dl className='usage-rows'>
            {cost.inputCost !== undefined && <><dt>输入费</dt><dd>{money(cost.inputCost)}</dd></>}
            {cost.cacheCost !== undefined && <><dt>缓存费</dt><dd>{money(cost.cacheCost)}</dd></>}
            {cost.outputCost !== undefined && <><dt>输出费</dt><dd>{money(cost.outputCost)}</dd></>}
          </dl>}
          {hasUsage && cost?.totalCost === undefined && <p className='usage-note'>输入或输出用量缺失，无法计算总费用</p>}
          <p className='usage-rate'>{resolved.source === 'custom' ? '自定义价格' : '预设参考价'} · 每百万 Token</p>
          <dl className='usage-unit-rates'>
            <div><dt>输入</dt><dd>{money(rate.inputPerMillion)}</dd></div>
            <div><dt>输出</dt><dd>{money(rate.outputPerMillion)}</dd></div>
            {rate.cacheReadPerMillion !== undefined && <div><dt>缓存命中</dt><dd>{money(rate.cacheReadPerMillion)}</dd></div>}
          </dl>
        </> : <div className='usage-configure'>
          <p className='usage-note'>未配置此模型价格</p>
          <button type='button' className='quiet-control' onClick={() => { setOpen(false); onOpenSettings(); }}>配置价格</button>
        </div>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
});
