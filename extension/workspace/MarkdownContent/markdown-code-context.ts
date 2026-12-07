/**
 * @created 2026-12-07
 * @description 向 Markdown 代码映射传递当前块原文及稳定状态
 * @author yunhungo
 */
import { createContext } from 'react';

export const markdownCodeContext = createContext({ source: '', settled: true });
