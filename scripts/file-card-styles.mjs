/**
 * @created 2026-11-27
 * @description 为桌面与扩展构建提取共用的附件组件样式
 * @author yunhungo
 */
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const { createCache, extractStyle, StyleProvider } = require('@ant-design/cssinjs');
const { default: XProvider } = require('@ant-design/x/lib/x-provider');
const { default: FileCard } = require('@ant-design/x/lib/file-card/FileCard');
const styles = createCache();
renderToStaticMarkup(createElement(StyleProvider, { cache: styles },
  createElement(XProvider, { theme: { hashed: false, cssVar: { key: 'dsquick-file' } } },
    createElement(FileCard, { type: 'file', name: 'document.txt' }))));
export const fileCardStyles = `@layer attachment-library { ${extractStyle(styles, { plain: true })} }`;
