/**
 * @created 2026-11-27
 * @description 按用户选择和协议能力过滤发送给模型的消息
 * @author yunhungo
 */
import type { ModelMessage } from 'ai';
import type { WorkspaceMessage } from './tool-loop-agent';

export const contextError = '这次提问和历史消息超过了模型的上下文上限。';

export function contextMessages(messages: WorkspaceMessage[]) {
  for (let index = messages.length - 1; index > 0; index--) {
    const message = messages[index];
    if (message.role === 'user' && message.metadata?.contextStart) return messages.slice(index);
  }
  return messages;
}

export function lastUserIndex(messages: readonly { role: string }[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === 'user') return index;
  }
  return -1;
}

export function prepareAgentMessages(messages: ModelMessage[], options: {
  keepToolHistory: boolean;
  keepTurnReasoning: boolean;
  keepHostedResults: boolean;
}) {
  const start = lastUserIndex(messages);
  return messages.flatMap((message, index): ModelMessage[] => {
    const currentTurn = start >= 0 && index > start;
    const keepTools = options.keepToolHistory || (currentTurn && options.keepHostedResults);
    if (message.role === 'tool' && !keepTools) return [];
    if (message.role !== 'assistant' || typeof message.content === 'string') return [message];

    // An approval resumes at step zero. Locate the turn by its user message.
    const content = message.content.filter((part) => {
      if (part.type === 'reasoning') return currentTurn && options.keepTurnReasoning;
      return keepTools || part.type === 'text';
    });
    return content.length ? [{ ...message, content }] : [];
  });
}
