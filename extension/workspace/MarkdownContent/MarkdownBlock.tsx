/**
 * @created 2026-12-07
 * @description 安全渲染并记忆独立的 GFM 消息块
 * @author yunhungo
 */
import { memo, useMemo } from 'react';
import type { Root, RootContent } from 'hast';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MarkdownCode } from './MarkdownCode';
import { markdownCodeContext } from './markdown-code-context';

const components: Components = {
  a: ({ href, children }) => href
    ? <a href={href} target='_blank' rel='noopener noreferrer'>{children}</a>
    : <span>{children}</span>,
  pre: MarkdownCode,
  table: ({ children }) => <div className='markdown-table-wrap' tabIndex={0} role='region' aria-label='表格'><table>{children}</table></div>,
};

function tableAlignmentClasses() {
  function visit(node: Root | RootContent) {
    if (node.type === 'element' && (node.tagName === 'td' || node.tagName === 'th')) {
      const { align } = node.properties;
      if (align === 'left' || align === 'center' || align === 'right') {
        node.properties.className = [`markdown-align-${align}`];
      }
      delete node.properties.align;
    }
    if ('children' in node) node.children.forEach(visit);
  }
  return (tree: Root) => visit(tree);
}

const remarkPlugins = [remarkGfm];
const rehypePlugins = [tableAlignmentClasses];
const disallowedElements = ['img'];
const safeUrl = (url: string) => /^https?:\/\//i.test(url) ? url : undefined;

export const MarkdownBlock = memo(function MarkdownBlock({ source, settled }: { source: string; settled: boolean }) {
  const codeContext = useMemo(() => ({ source, settled }), [source, settled]);
  return <div className='markdown-block' data-settled={settled || undefined}>
    <markdownCodeContext.Provider value={codeContext}>
      <ReactMarkdown skipHtml disallowedElements={disallowedElements} urlTransform={safeUrl}
        remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {source}
      </ReactMarkdown>
    </markdownCodeContext.Provider>
  </div>;
});
