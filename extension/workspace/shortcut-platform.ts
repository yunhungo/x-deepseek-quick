/**
 * @created 2026-12-08
 * @description 统一工作台快捷键的修饰键判断与提示
 * @author yunhungo
 */
export const isMacShortcutPlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
