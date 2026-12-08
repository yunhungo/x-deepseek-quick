/**
 * @created 2026-11-27
 * @description 使用本地样式展示附件名称、类型和预览缩略图
 * @author yunhungo
 */
import type { ReactNode } from 'react';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';

type Props = { name: string; description: ReactNode; thumbnail?: string };

export function AttachmentCard({ name, description, thumbnail }: Props) {
  const dot = name.lastIndexOf('.');
  return <div className='attachment-tile'>
    <span className='attachment-icon'>
      {thumbnail ? <img className='file-thumbnail' src={thumbnail} alt='' /> : <WorkspaceIcon name='page' />}
    </span>
    <div className='attachment-content'>
      <p className='attachment-name'><span>{dot > 0 ? name.slice(0, dot) : name}</span>{dot > 0 && name.slice(dot)}</p>
      <p className='attachment-info'>{description}</p>
    </div>
  </div>;
}
