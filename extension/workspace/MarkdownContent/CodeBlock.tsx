/**
 * @created 2026-12-07
 * @description 提供代码语言、高亮、横向滚动和一键复制
 * @author yunhungo
 */
import { memo, useEffect, useRef, useState } from 'react';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import { codeLanguage, highlightCode, isCodeGrammarReady, loadCodeGrammar, maxHighlightedLength } from './highlight';
import './CodeBlock.scss';

export const CodeBlock = memo(function CodeBlock({ code, language, settled }: { code: string; language: string; settled: boolean }) {
  const [copyState, setCopyState] = useState<'ready' | 'copied' | 'failed'>('ready');
  const [, setLoadedGrammar] = useState('');
  const grammar = code.length <= maxHighlightedLength ? codeLanguage(language) : '';
  const copyLabel = copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制代码';
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copyVersion = useRef(0);
  useEffect(() => () => {
    ++copyVersion.current;
    clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    if (!settled || !grammar || isCodeGrammarReady(grammar)) return;
    let active = true;
    void loadCodeGrammar(grammar).then((ready) => {
      if (active && ready) setLoadedGrammar(grammar);
    });
    return () => { active = false; };
  }, [grammar, settled]);

  async function copy() {
    const version = ++copyVersion.current;
    clearTimeout(timer.current);
    let result: 'copied' | 'failed';
    try {
      await navigator.clipboard.writeText(code);
      result = 'copied';
    } catch {
      result = 'failed';
    }
    if (version !== copyVersion.current) return;
    setCopyState(result);
    timer.current = setTimeout(() => setCopyState('ready'), 2_000);
  }

  return <div className='markdown-code'>
    <div className='markdown-code-header'>
      <span>{language || '文本'}</span>
      <button type='button' className='markdown-code-copy quiet-control' aria-label={copyLabel} onClick={() => void copy()}>
        <WorkspaceIcon name={copyState === 'copied' ? 'check' : 'copy'} />
        <span role='status'>{copyLabel}</span>
      </button>
    </div>
    <pre tabIndex={0} aria-label={language ? `${language} 代码` : '代码'}><code className='hljs'>
      {settled ? highlightCode(code, grammar) : code}
    </code></pre>
  </div>;
});
