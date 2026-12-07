/**
 * @created 2026-12-07
 * @description 从 Markdown 语法树提取围栏代码和语言标记
 * @author yunhungo
 */
import { useContext } from 'react';
import type { ComponentProps } from 'react';
import type { ExtraProps } from 'react-markdown';
import { CodeBlock } from './CodeBlock';
import { hasClosingFence } from './markdown-blocks';
import { markdownCodeContext } from './markdown-code-context';

export function MarkdownCode({ node }: ComponentProps<'pre'> & ExtraProps) {
  const { source, settled } = useContext(markdownCodeContext);
  const element = node?.children[0];
  if (element?.type !== 'element' || element.tagName !== 'code') return null;
  const code = element.children.flatMap((child) => child.type === 'text' ? [child.value] : []).join('').replace(/\n$/, '');
  const classes = element.properties.className;
  const languageClass = Array.isArray(classes) ? classes.find((name) => typeof name === 'string' && name.startsWith('language-')) : undefined;
  const language = typeof languageClass === 'string' ? languageClass.slice('language-'.length).toLowerCase() : '';
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  const closed = start !== undefined && end !== undefined && hasClosingFence(source.slice(start, end));
  return <CodeBlock code={code} language={language} settled={settled || closed} />;
}
