/**
 * @created 2026-11-27
 * @description 在用户选择重新开始上下文后仅向模型传递对应轮次
 * @author yunhungo
 */
import type { WorkspaceMessage } from './agent';

export const contextError = '这次提问和历史消息超过了模型的上下文上限。';

export function contextMessages(messages: WorkspaceMessage[]) {
  for (let index = messages.length - 1; index > 0; index--) {
    const message = messages[index];
    if (message.role === 'user' && message.metadata?.contextStart) return messages.slice(index);
  }
  return messages;
}
