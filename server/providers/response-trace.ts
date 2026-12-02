import type { ApiType } from '../../shared/models';
import { addRequestPart, characterCount, type RequestGroup } from '../../shared/request-details';

type OutputKind = 'answer' | 'reasoning' | 'calls';
type OutputPart = { kind: OutputKind; text: string; name?: string; format?: 'summary' };

export class ResponseTrace {
  private parts = new Map<string, OutputPart>();
  reasoningTokens?: number;

  private write(key: string, kind: OutputKind, text: unknown, replace = false, name?: string, format?: 'summary') {
    const prior = this.parts.get(key);
    const next = typeof text === 'string' ? text : '';
    this.parts.set(key, {
      kind, text: replace ? next : (prior?.text ?? '') + next,
      name: name ?? prior?.name, format: format ?? prior?.format,
    });
  }

  observe(api: ApiType, item: any) {
    const reported = api === 'chat' ? item.usage?.completion_tokens_details?.reasoning_tokens : item.response?.usage?.output_tokens_details?.reasoning_tokens;
    if (Number.isSafeInteger(reported) && reported >= 0) this.reasoningTokens = reported;
    if (api === 'chat') {
      for (const choice of item.choices || []) {
        const delta = choice.delta ?? choice.message;
        if (!delta) continue;
        const key = String(choice.index ?? 0);
        const replace = !choice.delta;
        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === 'string') this.write(key + ':reasoning', 'reasoning', reasoning, replace);
        if (typeof delta.content === 'string') this.write(key + ':answer', 'answer', delta.content, replace);
        if (typeof delta.refusal === 'string') this.write(key + ':refusal', 'answer', delta.refusal, replace);
        for (const [index, tool] of (delta.tool_calls || []).entries()) {
          this.write(key + ':call:' + (tool.index ?? index), 'calls', tool.function?.arguments, replace, tool.function?.name);
        }
        if (delta.function_call) this.write(key + ':function', 'calls', delta.function_call.arguments, replace, delta.function_call.name);
      }
      return;
    }

    if (api === 'messages') {
      const key = String(item.index ?? 0);
      const block = item.content_block;
      if (item.type === 'content_block_start' && block) {
        if (block.type === 'text') this.write(key, 'answer', block.text, true);
        if (block.type === 'thinking') this.write(key, 'reasoning', block.thinking, true);
        if (block.type === 'tool_use' || block.type === 'server_tool_use') {
          const input = block.input && Object.keys(block.input).length ? JSON.stringify(block.input) : '';
          this.write(key, 'calls', input, true, block.name);
        }
      } else if (item.type === 'content_block_delta') {
        const delta = item.delta;
        if (delta?.type === 'text_delta') this.write(key, 'answer', delta.text);
        if (delta?.type === 'thinking_delta') this.write(key, 'reasoning', delta.thinking);
        if (delta?.type === 'input_json_delta') this.write(key, 'calls', delta.partial_json);
      }
      return;
    }

    const index = item.output_index ?? 0;
    if (item.type === 'response.output_item.added' || item.type === 'response.output_item.done') {
      this.responseItem(index, item.item);
    } else if (item.type === 'response.completed' || item.type === 'response.incomplete') {
      item.response?.output?.forEach((part: unknown, position: number) => this.responseItem(position, part));
    } else {
      const match = /^response\.(output_text|refusal|function_call_arguments|custom_tool_call_input|reasoning_summary_text|reasoning_text)\.(delta|done)$/.exec(item.type);
      if (!match) return;
      const [, field, event] = match;
      const final = event === 'done';
      const text = final ? item.text ?? item.refusal ?? item.arguments ?? item.input : item.delta;
      const contentIndex = item.content_index ?? 0;
      if (field === 'output_text' || field === 'refusal') this.write(`${index}:text:${contentIndex}`, 'answer', text, final);
      else if (field === 'reasoning_summary_text') this.write(`${index}:summary:${item.summary_index ?? 0}`, 'reasoning', text, final, undefined, 'summary');
      else if (field === 'reasoning_text') this.write(`${index}:reason:${contentIndex}`, 'reasoning', text, final);
      else this.write(`${index}:call`, 'calls', text, final, item.name);
    }
  }

  private responseItem(index: number, item: any) {
    if (item?.type === 'function_call' || item?.type === 'custom_tool_call') {
      this.write(`${index}:call`, 'calls', item.arguments ?? item.input, true, item.name);
    } else if (item?.type === 'message') {
      item.content?.forEach((part: any, position: number) => {
        const text = part.text ?? part.refusal;
        if (typeof text === 'string') this.write(`${index}:text:${position}`, 'answer', text, true);
      });
    } else if (item?.type === 'reasoning') {
      item.content?.forEach((part: any, position: number) => this.write(`${index}:reason:${position}`, 'reasoning', part.text, true));
      item.summary?.forEach((part: any, position: number) => this.write(`${index}:summary:${position}`, 'reasoning', part.text, true, undefined, 'summary'));
    }
  }

  groups() {
    const groups: RequestGroup[] = [];
    const hasReasoning = [...this.parts.values()].some(part => part.kind === 'reasoning' && !part.format && part.text);
    for (const part of this.parts.values()) {
      if (!part.text && !part.name) continue;
      // Summaries can understate hidden reasoning and can duplicate visible reasoning.
      const length = part.format && hasReasoning ? 0 : characterCount(part.text);
      const value = part.kind === 'calls' ? { name: part.name, arguments: part.text } : part.text;
      const label = part.name || (part.format ? '推理摘要' : part.kind === 'reasoning' ? '推理文本' : '模型正文');
      addRequestPart(groups, part.kind, label, value, length + characterCount(part.name ?? ''));
    }
    return groups;
  }

  clear() { this.parts.clear(); }
}
