/**
 * @created 2026-12-05
 * @description 为双端构建和 SSR 测试提供共用的源码根别名
 * @author yunhungo
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const sourceAlias = { '@': resolve(fileURLToPath(new URL('..', import.meta.url))) };
