/**
 * @created 2026-11-24
 * @description 在对话中显示网页选区读取的审批及结果
 * @author yunhungo
 */
import type { WorkspaceMessage } from '../agent';
import type { PageSource } from '../page-source';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import './ToolActivity.scss';

type Part = Extract<WorkspaceMessage['parts'][number], { type: 'tool-readPage' }>;
type Props = { part: Part; source: PageSource | null; canRespond: boolean; onApproval: (id: string, approved: boolean) => void };

export function ToolActivity({ part, source, canRespond, onApproval }: Props) {
  if (part.state === 'input-streaming' || part.state === 'input-available') return null;
  if (part.state === 'approval-requested') return (
    <div className='tool-activity'>
      <span><WorkspaceIcon name='target' />允许读取 {source?.host ?? '来源网页'} 中选中的文字？</span>
      <div className='tool-actions'>
        <button type='button' className='quiet-control' disabled={!canRespond} onClick={() => onApproval(part.approval.id, false)}>拒绝</button>
        <button type='button' className='primary' disabled={!canRespond} onClick={() => onApproval(part.approval.id, true)}>允许读取</button>
      </div>
    </div>
  );
  const status = part.state === 'output-available' ? part.output.error || '已读取网页选区'
    : part.state === 'output-error' ? '未能读取网页选区'
    : part.state === 'output-denied' || part.approval?.approved === false ? '已拒绝读取' : '正在读取网页选区';
  return <p className='tool-receipt muted'><WorkspaceIcon name='target' />{status}</p>;
}
