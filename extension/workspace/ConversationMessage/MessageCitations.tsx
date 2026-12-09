/**
 * @created 2026-12-08
 * @description 将回答引用整理为可独立订阅的安全来源胶囊
 * @author yunhungo
 */
import { useAuiState } from '@assistant-ui/react';
import type { ThreadMessage } from '@assistant-ui/react';
import { memo, useState } from 'react';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import { searchHostname } from '@/extension/workspace/search-activity';
import type { SearchSource } from '@/extension/workspace/search-activity';

export const MessageCitations = memo(function MessageCitations() {
  const [selectCitations] = useState(() => {
    let previous: SearchSource[] = [];
    return (content: ThreadMessage['content']) => {
      let hasSource = false;
      for (const part of content) {
        if (part.type === 'source' && part.sourceType === 'url' && /^https?:\/\//i.test(part.url)) {
          hasSource = true;
          break;
        }
      }
      if (!hasSource) return previous.length ? (previous = []) : previous;
      const next: SearchSource[] = [];
      for (const part of content) {
        if (part.type === 'source' && part.sourceType === 'url' && /^https?:\/\//i.test(part.url)) {
          next.push({ url: part.url, title: part.title?.trim() });
        }
      }
      if (previous.length !== next.length || next.some((link, i) => link.url !== previous[i]?.url || link.title !== previous[i]?.title))
        previous = next;
      return previous;
    };
  });
  const citations = useAuiState((s) => selectCitations(s.message.content));
  if (!citations.length) return null;
  return <div className='message-citations'>
    <span>引用来源</span>
    <ul aria-label='引用来源'>
      {citations.map(({ url, title }) => <li key={url}>
        <a className='message-citation' href={url} target='_blank' rel='noopener noreferrer' title={title || url}>
          <WorkspaceIcon name='link' />
          <span>{searchHostname(url)}</span>
          {title && <span>{title}</span>}
        </a>
      </li>)}
    </ul>
  </div>;
});
