/**
 * @created 2026-12-07
 * @description 验证流式 Markdown 分块、GFM 渲染安全和代码高亮缓存
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { unified } from 'unified';
import { createServer } from 'vite';
import { sourceAlias } from '../source-alias.mjs';

const server = await createServer({
  configFile: false, resolve: { alias: sourceAlias },
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());
const base = '/extension/workspace/MarkdownContent/';
const { advanceMarkdownBlocks, createIncrementalMarkdownSplitter, splitMarkdownBlocks, hasClosingFence } =
  await server.ssrLoadModule(base + 'markdown-blocks.ts');
const { codeLanguage, hastToReact, highlightCode, isCodeGrammarReady, loadCodeGrammar } =
  await server.ssrLoadModule(base + 'highlight.ts');
const { MarkdownContent } = await server.ssrLoadModule(base + 'MarkdownContent.tsx');

test('settled Markdown has stable boundaries across every streamed character', () => {
  const blocks = [
    '# 标题\n\n',
    '段落\n继续段落\n\n',
    '| 左 | 右 |\n| --- | ---: |\n| 字符 | 数字 |\n\n',
    '> 引用\n延续\n> 仍在引用\n\n',
    '- [x] 已完成\n  - 嵌套\n\n- 下一项\n\n',
    '---\n\n',
    '~~~ts\nconst ticks = `\x60\x60\x60`;\n~~~\n\n',
    '````js\n```\ncode\n````\n\n',
    '结尾\n',
  ];
  const source = blocks.join('');
  let state = createIncrementalMarkdownSplitter();
  for (let length = 0; length <= source.length; length++) {
    const prefix = source.slice(0, length);
    const previous = state.settled;
    state = advanceMarkdownBlocks(state, prefix, true);
    assert.deepEqual(state.settled.slice(0, previous.length), previous, prefix);
    assert.equal(state.settled.join('') + state.active, prefix);
  }
  assert.deepEqual(splitMarkdownBlocks(source, false), { settled: blocks, active: '' });
});

test('setext headings, CRLF and unfinished fences preserve structure and whitespace', () => {
  const heading = '标题\r\n======\r\n\r\n';
  const active = '   ```ts\r\n   let end = 1;\r\n';
  assert.deepEqual(splitMarkdownBlocks(heading + active, true), { settled: [heading], active });
  assert.deepEqual(splitMarkdownBlocks(heading + active, false), { settled: [heading, active], active: '' });
  assert.deepEqual(splitMarkdownBlocks('', true), { settled: [], active: '' });
  assert.equal(hasClosingFence('````js\n```'), false);
  assert.equal(hasClosingFence('~~~ts\n> const a = 1;\n> ~~~~'), true);
  assert.equal(hasClosingFence('```js\n```extra'), false);
});

test('forward references and shared footnotes stay together when rendered', () => {
  const source = '前文 [来源]。\n\n第二段[^a]。\n\n[来源]: https://example.org\n[^a]: 注释';
  assert.deepEqual(splitMarkdownBlocks(source, false), { settled: [source], active: '' });
  assert.match(renderToStaticMarkup(createElement(MarkdownContent, { text: source, streaming: false })),
    /<a href="https:\/\/example.org" target="_blank" rel="noopener noreferrer">来源<\/a>/);
});

function observeParser(t) {
  const processor = Object.getPrototypeOf(unified());
  const original = processor.parse;
  const inputs = [];
  t.mock.method(processor, 'parse', function (source) {
    inputs.push(String(source));
    return original.call(this, source);
  });
  return inputs;
}

test('append-only bracket-heavy streams parse only the tail and skip frames without complete newlines', (t) => {
  const inputs = observeParser(t);
  const blocks = Array.from({ length: 400 }, (_, i) => `第 ${i} 段包含 arr[0]、[1] 和 [NOTE]。\n\n`);
  let text = '';
  let state = createIncrementalMarkdownSplitter();
  for (const block of blocks) {
    const previous = state.settled;
    const calls = inputs.length;
    text += block.slice(0, -2);
    state = advanceMarkdownBlocks(state, text, true);
    assert.strictEqual(state.settled, previous);
    assert.equal(inputs.length, calls);
    text += '\n\n';
    state = advanceMarkdownBlocks(state, text, true);
  }
  assert.equal(inputs.length, blocks.length);
  assert.ok(inputs.every((source) => source.length <= 2 * blocks.at(-1).length));
  assert.equal(state.settled.length, blocks.length - 1);
  state = advanceMarkdownBlocks(state, text, false);
  assert.deepEqual(state.settled, splitMarkdownBlocks(text, false).settled);
});

test('an open top-level fence scans new lines without parsing its growing body', (t) => {
  const inputs = observeParser(t);
  let text = '# 代码\r\n\r\n~~~ts\r';
  let state = advanceMarkdownBlocks(createIncrementalMarkdownSplitter(), text, true);
  state = advanceMarkdownBlocks(state, text += '\n', true);
  const calls = inputs.length;
  for (const line of ['const a = 1;', '[literal]: https://example.org', '    ~~~', 'const b = 2;']) {
    state = advanceMarkdownBlocks(state, text += line + '\r', true);
    state = advanceMarkdownBlocks(state, text += '\n', true);
    assert.equal(inputs.length, calls);
  }
  assert.equal(state.hasRefDef, false);
  state = advanceMarkdownBlocks(state, text += '~~~\r\n\r\n结束。\r\n', true);
  assert.equal(state.settled.length, 2);
  assert.equal(state.active, '结束。\r\n');
  assert.equal(inputs.length, calls + 1);
});

test('a large unfinished list does not resubmit the full container on each streamed line', (t) => {
  const inputs = observeParser(t);
  let source = '- 首项\n';
  let state = createIncrementalMarkdownSplitter();
  for (let index = 0; index < 100; index++) {
    source += `- ${index} ${'正文'.repeat(2050)}\n`;
    state = advanceMarkdownBlocks(state, source, true);
  }
  assert.ok(inputs.length < 20);
  assert.ok(inputs.reduce((size, input) => size + input.length, 0) < 4 * source.length);
  assert.equal(state.active, source);
  source += '\n## 结束\n';
  state = advanceMarkdownBlocks(state, source, false);
  assert.deepEqual(state.settled, splitMarkdownBlocks(source, false).settled);
});

test('a real definition reopens earlier references once and resets cleanly on replacement', (t) => {
  const inputs = observeParser(t);
  const text = '# 固定\n\n早先的 [引用]。\n\n下一段。\n\n';
  let state = advanceMarkdownBlocks(createIncrementalMarkdownSplitter(), text, true);
  assert.equal(state.settled.length, 2);
  const full = text + '> [引用]: https://example.org\n\n';
  state = advanceMarkdownBlocks(state, full, true);
  assert.deepEqual(state.settled, ['# 固定\n\n']);
  assert.equal(state.hasRefDef, true);
  assert.equal(inputs.filter((source) => source === full).length, 1);
  const calls = inputs.length;
  const final = full + '尾部[^foot]。\n\n[^foot]: 内容\n';
  state = advanceMarkdownBlocks(state, final, true);
  state = advanceMarkdownBlocks(state, final, false);
  assert.equal(inputs.length, calls);
  assert.equal(state.settled.join(''), final);
  state = advanceMarkdownBlocks(state, '新的正文。', true);
  assert.equal(state.hasRefDef, false);
  assert.deepEqual(state.settled, []);
  assert.equal(state.active, '新的正文。');
});

test('a late definition preserves the preceding settled blocks', () => {
  const prefix = '# 已完成\n\n正文。\n\n';
  const active = '还有一段。\n\n[引用]: https://example.org\n\n[引用]';
  assert.deepEqual(splitMarkdownBlocks(prefix + active, true), {
    settled: ['# 已完成\n\n', '正文。\n\n', '还有一段。\n\n'], active: '[引用]: https://example.org\n\n[引用]',
  });
});

test('GFM alignment and highlighting render classes with no inline styles or unsafe HTML', async () => {
  assert.equal(await loadCodeGrammar('tsx'), true);
  const source = ['# 标题', '', '| a | b |', '| :-: | -: |', '| 甲 | 乙 |', '',
    '- [x] 完成', '', '[坏链接](javascript:alert%281%29) ![图片](https://example.org/img.png)',
    '', '<script>window.bad = true</script>', '', '```tsx', 'const x = "<b>markup</b>";', '```'].join('\n');
  const html = renderToStaticMarkup(createElement(MarkdownContent, { text: source, streaming: false }));
  assert.match(html, /class="markdown-align-center"/);
  assert.match(html, /class="markdown-align-right"/);
  assert.match(html, /type="checkbox"[^>]*checked/);
  assert.match(html, /class="hljs-keyword"/);
  assert.match(html, /&lt;b&gt;markup&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<style| style=|<script|window\.bad|javascript:|<img/);
});

test('an open fence renders plain text and switches to highlights as soon as it closes', async () => {
  assert.equal(await loadCodeGrammar('python'), true);
  const source = '~~~python\nprint("hello")\n';
  const render = (text) => renderToStaticMarkup(createElement(MarkdownContent, { text, streaming: true }));
  assert.doesNotMatch(render(source), /hljs-built_in/);
  assert.match(render(source + '~~~'), /hljs-built_in/);
});

test('aliases, unregistered languages, sanitized HAST and cache capacity', () => {
  assert.equal(codeLanguage(' TSX '), 'typescript');
  assert.equal(codeLanguage('zsh'), 'bash');
  const code = 'const value = 42;';
  const first = highlightCode(code, 'ts');
  assert.strictEqual(first, highlightCode(code, 'typescript'));
  assert.equal(highlightCode('<em>literal</em>', 'constructor'), '<em>literal</em>');
  const malicious = { type: 'element', tagName: 'script', properties: { style: 'color:red', className: ['hljs-test'] },
    children: [{ type: 'text', value: '<b>x</b>' }] };
  assert.equal(renderToStaticMarkup(hastToReact(malicious)), '<span class="hljs-test">&lt;b&gt;x&lt;/b&gt;</span>');
  for (let index = 0; index < 200; index++) highlightCode(`const cached${index} = 1;`, 'ts');
  assert.notStrictEqual(highlightCode(code, 'ts'), first);
});

test('language modules load only on demand and concurrent aliases share their import', async () => {
  const code = 'let value = 1';
  assert.equal(isCodeGrammarReady('swift'), false);
  assert.equal(highlightCode(code, 'swift'), code);
  assert.equal(isCodeGrammarReady('shell'), false);
  const bash = loadCodeGrammar('bash');
  assert.strictEqual(loadCodeGrammar('shell'), bash);
  assert.equal(await bash, true);
  assert.equal(isCodeGrammarReady('zsh'), true);
  assert.equal(isCodeGrammarReady('swift'), false);
  assert.equal(await loadCodeGrammar('swift'), true);
  assert.notEqual(highlightCode(code, 'swift'), code);
  assert.equal(codeLanguage('toml'), 'ini');
  assert.equal(await loadCodeGrammar('constructor'), false);
});
