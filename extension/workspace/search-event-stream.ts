/**
 * @created 2026-12-10
 * @description 在 SDK 校验前修正已识别的联网 SSE 兼容格式
 * @author yunhungo
 */
import { InvalidResponseDataError, JSONParseError } from 'ai';
import type { EventSourceMessage } from 'eventsource-parser';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import { z } from 'zod';

export function eventObject(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

const eventStreamType = /^text\/event-stream(?:\s*;|$)/i;

export function adaptSearchFetch(fetch: typeof globalThis.fetch, adapt: (response: Response) => Response): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await fetch(input, init);
    if (!response.ok || !response.body) return response;
    const contentType = response.headers.get('content-type') ?? '';
    if (eventStreamType.test(contentType)) return adapt(response);
    const request = typeof init?.body === 'string' ? eventObject(JSON.parse(init.body)) : undefined;
    if (request?.stream === true) {
      await response.body.cancel();
      throw new InvalidResponseDataError({ data: contentType, message: 'Expected a text/event-stream response.' });
    }
    return response;
  };
}

function replaceEventStream(response: Response, transformer: Transformer<EventSourceMessage, string>) {
  if (!response.body) return response;
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  const body = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
    .pipeThrough(new TransformStream(transformer))
    .pipeThrough(new TransformStream<string, string>({
      transform(data, controller) { controller.enqueue(`data: ${data.replaceAll('\n', '\ndata: ')}\n\n`); },
    }))
    .pipeThrough(new TextEncoderStream());
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

function parseEventData(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch (cause) {
    throw new JSONParseError({ text: data, cause });
  }
}

const keepAlive = new Set(['ping', 'heartbeat', 'keep_alive', 'keep-alive']);
const gatewayError = z.object({ message: z.string(), type: z.string().nullish() });
const iterationTypes = new Set(['compaction', 'message', 'advisor_message', 'fallback_message']);
const searchToolNames = new Set(['web_search', 'web_fetch', 'deepseek_web_search', 'deepseek_read_url']);

function searchResult(value: unknown) {
  const result = eventObject(value);
  if (result?.type !== 'web_search_result' || typeof result.url !== 'string') return value;
  const { title, encrypted_content, page_age } = result;
  return title == null || encrypted_content == null || typeof page_age === 'number'
    ? { ...result, title: title ?? '', encrypted_content: encrypted_content ?? '',
      page_age: typeof page_age === 'number' ? null : page_age }
    : value;
}

function searchBlock(block: Record<string, unknown>) {
  const content = block.content;
  if (block.type === 'web_search_tool_result' && Array.isArray(content)) {
    const error = content.length === 1 && eventObject(content[0]);
    return { ...block, content: error && error.type === 'web_search_tool_result_error' ? error : content.map(searchResult) };
  }
  if (block.type === 'web_fetch_tool_result') {
    const result = eventObject(content);
    const document = eventObject(result?.content);
    if (result?.type === 'web_fetch_result' && document?.type === 'document' &&
        (result.retrieved_at == null || document.title === undefined)) {
      return { ...block, content: { ...result, retrieved_at: result.retrieved_at ?? '',
        content: { ...document, title: document.title ?? null } } };
    }
  }
  if (block.type === 'server_tool_use' && typeof block.name === 'string' && searchToolNames.has(block.name) &&
      typeof block.input === 'string') {
    // Some gateways send a JSON-encoded input instead of an object.
    try {
      const input = eventObject(JSON.parse(block.input));
      if (input) return { ...block, input };
    } catch { /* Keep invalid input for SDK validation. */ }
  }
  return block;
}

function searchCitation(delta: Record<string, unknown>) {
  const citation = eventObject(delta.citation);
  if (delta.type !== 'citations_delta' || citation?.type !== 'web_search_result_location') return delta;
  return { ...delta, citation: { ...citation, title: citation.title ?? '',
    encrypted_index: citation.encrypted_index ?? '', cited_text: citation.cited_text ?? '' } };
}

export function deepSeekMessagesStream(response: Response) {
  let started = false;
  let stopped = false;
  let failed = false;
  let missingInput = false;
  let missingOutput = false;
  let output: number | undefined;
  return replaceEventStream(response, {
    transform({ data, event }, controller) {
      if (!data.trim() && (!event || keepAlive.has(event))) return;
      const payload = data === '[DONE]' ? undefined : parseEventData(data);
      const value = eventObject(payload);
      let chunk = value;
      if (value?.type === undefined && value?.error != null) {
        const error = gatewayError.safeParse(value.error).data;
        if (error) chunk = { ...value, type: 'error', error: { ...error, type: error.type ?? 'api_error' } };
      }
      const type = chunk?.type;
      if (typeof type === 'string' && keepAlive.has(type)) return;
      if (event && keepAlive.has(event) && (payload === null || (value && !Object.keys(value).length))) return;
      if (!chunk || (!started && type !== 'message_start' && type !== 'error')) {
        throw new InvalidResponseDataError({ data, message: 'Expected a Messages stream starting with message_start.' });
      }
      if (type === 'message_start') {
        started = true;
        stopped = false;
        output = undefined;
        missingOutput = false;
        const message = eventObject(chunk.message);
        const usage = eventObject(message?.usage);
        if (message && (usage || message.usage == null)) {
          missingInput = usage?.input_tokens == null;
          if (missingInput) chunk = { ...chunk, message: { ...message, usage: { ...usage,
            input_tokens: 0, dsquick_missing_input_tokens: true } } };
        }
      } else if (type === 'content_block_start') {
        const block = eventObject(chunk.content_block);
        if (block) chunk = { ...chunk, content_block: searchBlock(block) };
      } else if (type === 'content_block_delta') {
        const delta = eventObject(chunk.delta);
        if (delta?.type === 'citations_delta') chunk = { ...chunk, delta: searchCitation(delta) };
      } else if (type === 'message_delta') {
        const delta = eventObject(chunk.delta);
        const details = eventObject(delta?.stop_details);
        if (delta && details && !Object.keys(details).length) chunk = { ...chunk, delta: { ...delta, stop_details: null } };
        const usage = eventObject(chunk.usage);
        if (usage || chunk.usage == null) {
          const previousMissingOutput = missingOutput;
          if (typeof usage?.output_tokens === 'number') output = usage.output_tokens;
          missingOutput = output === undefined && usage?.output_tokens == null;
          const iterations = usage?.iterations;
          // DeepSeek reports cumulative totals. Unrecognized iteration kinds are optional diagnostics.
          const foreignIterations = Array.isArray(iterations) && iterations.length > 0 && iterations.every((item) => {
            const type = eventObject(item)?.type;
            return typeof type === 'string' && !iterationTypes.has(type);
          });
          chunk = { ...chunk, usage: { ...usage,
            output_tokens: usage?.output_tokens ?? output ?? 0,
            ...((missingOutput || previousMissingOutput) && { dsquick_missing_output_tokens: missingOutput }),
            ...(missingInput && typeof usage?.input_tokens === 'number' && { dsquick_missing_input_tokens: false }),
            ...(foreignIterations && { iterations: null }),
          } };
          if (typeof usage?.input_tokens === 'number') missingInput = false;
        }
      } else if (type === 'message_stop') {
        stopped = true;
      } else if (type === 'error') {
        failed = true;
      }
      controller.enqueue(JSON.stringify(chunk));
    },
    flush(controller) {
      if (!stopped && !failed) controller.error(new InvalidResponseDataError({
        data: undefined, message: 'Messages stream ended without message_stop.',
      }));
    },
  });
}

const choiceEvent = z.object({
  type: z.enum(['step_reasoning_done', 'call_started', 'call_completed']),
  step: z.number().int().optional(),
  call: z.object({ type: z.enum(['deepseek_web_search', 'deepseek_read_url']) }).optional(),
}).refine((event) => event.type === 'step_reasoning_done' || event.call !== undefined);

export function deepSeekChatStream(response: Response) {
  let hasText = false;
  let hasTerminalChoice = false;
  let hasToolCall = false;
  let failed = false;
  return replaceEventStream(response, {
    transform({ data, event }, controller) {
      if (!data.trim() && !event) return;
      if (data === '[DONE]') {
        // A gateway may omit the reason. The explicit terminator is required;
        // EOF alone could be a dropped connection, even after text or usage.
        if (hasText && !hasTerminalChoice && !hasToolCall && !failed) {
          controller.enqueue(JSON.stringify({ choices: [{ delta: null, finish_reason: 'unknown' }] }));
          hasTerminalChoice = true;
        }
        controller.enqueue(data);
        return;
      }
      const chunk = eventObject(parseEventData(data));
      if (chunk?.error != null) {
        failed = true;
        // Force the SDK's error branch to validate an error sent with choices: [].
        const { choices: _choices, ...error } = chunk;
        controller.enqueue(JSON.stringify(error));
        return;
      }
      const choices = chunk?.choices;
      const choice = Array.isArray(choices) ? eventObject(choices[0]) : undefined;
      const delta = eventObject(choice?.delta);
      hasText ||= typeof delta?.content === 'string' && Boolean(delta.content.trim());
      hasToolCall ||= Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0;
      hasTerminalChoice ||= typeof choice?.finish_reason === 'string' && Boolean(choice.finish_reason);
      if (chunk && (choices === undefined || (Array.isArray(choices) && choices.length === 0)) &&
          choiceEvent.safeParse(chunk.server_tool_event).success) {
        controller.enqueue(JSON.stringify({ ...chunk, choices: [{ delta: null, server_tool_event: chunk.server_tool_event }] }));
        return;
      }
      controller.enqueue(data);
    },
  });
}
