/**
 * @created 2026-12-08
 * @description 在扩展工作台禁用 Zod 的运行时代码编译和 CSP 探测
 * @author yunhungo
 */
import { config } from 'zod/v4/core';

config({ jitless: true });
