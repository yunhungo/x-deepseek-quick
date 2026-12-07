/**
 * @created 2026-12-07
 * @description 将语法高亮转换为安全 React 节点并缓存已完成代码块
 * @author yunhungo
 */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import type { LanguageFn } from 'highlight.js';
import { createLowlight } from 'lowlight';

const lowlight = createLowlight();
const grammarLoaders = new Map<string, () => Promise<{ default: LanguageFn }>>([
  ['typescript', () => import('highlight.js/lib/languages/typescript')],
  ['javascript', () => import('highlight.js/lib/languages/javascript')],
  ['python', () => import('highlight.js/lib/languages/python')],
  ['bash', () => import('highlight.js/lib/languages/bash')],
  ['json', () => import('highlight.js/lib/languages/json')],
  ['yaml', () => import('highlight.js/lib/languages/yaml')],
  ['xml', () => import('highlight.js/lib/languages/xml')],
  ['css', () => import('highlight.js/lib/languages/css')],
  ['scss', () => import('highlight.js/lib/languages/scss')],
  ['sql', () => import('highlight.js/lib/languages/sql')],
  ['rust', () => import('highlight.js/lib/languages/rust')],
  ['go', () => import('highlight.js/lib/languages/go')],
  ['java', () => import('highlight.js/lib/languages/java')],
  ['c', () => import('highlight.js/lib/languages/c')],
  ['cpp', () => import('highlight.js/lib/languages/cpp')],
  ['csharp', () => import('highlight.js/lib/languages/csharp')],
  ['markdown', () => import('highlight.js/lib/languages/markdown')],
  ['diff', () => import('highlight.js/lib/languages/diff')],
  ['dockerfile', () => import('highlight.js/lib/languages/dockerfile')],
  ['php', () => import('highlight.js/lib/languages/php')],
  ['ruby', () => import('highlight.js/lib/languages/ruby')],
  ['swift', () => import('highlight.js/lib/languages/swift')],
  ['kotlin', () => import('highlight.js/lib/languages/kotlin')],
  ['ini', () => import('highlight.js/lib/languages/ini')],
  ['lua', () => import('highlight.js/lib/languages/lua')],
  ['makefile', () => import('highlight.js/lib/languages/makefile')],
  ['arduino', () => import('highlight.js/lib/languages/arduino')],
  ['graphql', () => import('highlight.js/lib/languages/graphql')],
  ['less', () => import('highlight.js/lib/languages/less')],
  ['objectivec', () => import('highlight.js/lib/languages/objectivec')],
  ['perl', () => import('highlight.js/lib/languages/perl')],
  ['php-template', () => import('highlight.js/lib/languages/php-template')],
  ['python-repl', () => import('highlight.js/lib/languages/python-repl')],
  ['r', () => import('highlight.js/lib/languages/r')],
  ['vbnet', () => import('highlight.js/lib/languages/vbnet')],
  ['wasm', () => import('highlight.js/lib/languages/wasm')],
]);
const aliases = new Map([
  ['ts', 'typescript'], ['tsx', 'typescript'], ['js', 'javascript'], ['jsx', 'javascript'],
  ['py', 'python'], ['sh', 'bash'], ['zsh', 'bash'], ['shell', 'bash'], ['yml', 'yaml'], ['rs', 'rust'],
  ['cs', 'csharp'], ['html', 'xml'], ['md', 'markdown'], ['docker', 'dockerfile'], ['toml', 'ini'],
  ['c++', 'cpp'], ['c#', 'csharp'], ['gql', 'graphql'], ['objc', 'objectivec'], ['pycon', 'python-repl'],
]);
const dependencies = new Map([
  ['dockerfile', ['bash']], ['php-template', ['php', 'xml']], ['python-repl', ['python']],
]);
type HighlightTree = ReturnType<typeof lowlight.highlight>;
type HighlightChild = HighlightTree['children'][number];

export function codeLanguage(info: string) {
  const label = info.trim().toLowerCase();
  return aliases.get(label) ?? label;
}

export const maxHighlightedLength = 60_000;
const pendingGrammars = new Map<string, Promise<boolean>>();

export function isCodeGrammarReady(language: string) {
  return lowlight.registered(codeLanguage(language));
}

export function loadCodeGrammar(language: string): Promise<boolean> {
  const grammar = codeLanguage(language);
  if (lowlight.registered(grammar)) return Promise.resolve(true);
  const pending = pendingGrammars.get(grammar);
  if (pending) return pending;
  const load = grammarLoaders.get(grammar);
  if (!load) return Promise.resolve(false);
  const imports = dependencies.get(grammar)?.map(loadCodeGrammar) ?? [];
  const request = Promise.all([load(), ...imports]).then(([{ default: syntax }]) => {
    lowlight.register(grammar, syntax);
    return true;
  }).catch(() => false).finally(() => { pendingGrammars.delete(grammar); });
  pendingGrammars.set(grammar, request);
  return request;
}

export function hastToReact(node: HighlightTree | HighlightChild, key = 0): ReactNode {
  if (node.type === 'text') return node.value;
  if (node.type === 'root') return node.children.map(hastToReact);
  if (node.type !== 'element') return null;
  const classes = node.properties.className;
  const className = Array.isArray(classes) ? classes.filter((value) => typeof value === 'string' &&
    /^[\w-]+$/.test(value)).join(' ') : undefined;
  return createElement('span', { key, className }, node.children.map(hastToReact));
}

const cacheLimit = 200;
const cache = new Map<string, ReactNode>();

export function highlightCode(code: string, language: string): ReactNode {
  const grammar = codeLanguage(language);
  // Avoid expensive auto-detection and keep exceptionally large blocks selectable.
  if (!grammar || !lowlight.registered(grammar) || code.length > maxHighlightedLength) return code;
  const key = `${grammar}\0${code}`;
  const previous = cache.get(key);
  if (previous !== undefined) {
    cache.delete(key);
    cache.set(key, previous);
    return previous;
  }
  const result = hastToReact(lowlight.highlight(grammar, code));
  cache.set(key, result);
  if (cache.size > cacheLimit) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  return result;
}
