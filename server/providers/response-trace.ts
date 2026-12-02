import type { ApiType } from '../../shared/models';
import { addRequestPart, characterCount, type RequestGroup } from '../../shared/request-details';

type OutputKind = 'answer' | 'reasoning' | 'calls';
type AnswerField = 'content' | 'text' | 'refusal';
type OutputPart = {
  kind: OutputKind;
  text: string;
  name?: string;
  format?: 'summary';
  answer?: { field: AnswerField; attributes: Record<string, unknown> };
};

export class ResponseTrace {
  private parts = new Map<string, OutputPart>();
  private chatRoles = new Map<string, string>();
  reasoningTokens?: number;

  private write(key: string, kind: OutputKind, text: unknown, replace = false, name?: string, format?: 'summary') {
    const prior = this.parts.get(key);
    const next = typeof text === 'string' ? text : '';
    const part: OutputPart = {
      ...prior,
      kind, text: replace ? next : (prior?.text ?? '') + next,
      name: name ?? prior?.name, format: format ?? prior?.format,
    };
    this.parts.set(key, part);
    return part;
  }

  private writeAnswer(key: string, text: unknown, field: AnswerField, attributes: Record<string, unknown>, replace = false) {
    if (typeof text !== 'string') return;
    const part = this.write(key, 'answer', text, replace);
    part.answer = { field, attributes: { ...part.answer?.attributes, ...attributes } };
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
        if (typeof delta.role === 'string') this.chatRoles.set(key, delta.role);
        const attributes = { role: this.chatRoles.get(key) };
        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === 'string') this.write(key + ':reasoning', 'reasoning', reasoning, replace);
        this.writeAnswer(key + ':answer', delta.content, 'content', attributes, replace);
        this.writeAnswer(key + ':refusal', delta.refusal, 'refusal', attributes, replace);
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
        if (block.type === 'text') this.writeAnswer(key, block.text, 'text', block, true);
        if (block.type === 'thinking') this.write(key, 'reasoning', block.thinking, true);
        if (block.type === 'tool_use' || block.type === 'server_tool_use') {
          const input = block.input && Object.keys(block.input).length ? JSON.stringify(block.input) : '';
          this.write(key, 'calls', input, true, block.name);
        }
      } else if (item.type === 'content_block_delta') {
        const delta = item.delta;
        if (delta?.type === 'text_delta') this.writeAnswer(key, delta.text, 'text', { type: 'text' });
        if (delta?.type === 'citations_delta') {
          const answer = this.parts.get(key)?.answer;
          if (answer) {
            const { citations } = answer.attributes;
            answer.attributes.citations = [...(Array.isArray(citations) ? citations : []), delta.citation];
          }
        }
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
    } else if (item.type === 'response.content_part.added' || item.type === 'response.content_part.done') {
      this.responseAnswer(index, item.content_index ?? 0, item.part);
    } else {
      const match = /^response\.(output_text|refusal|function_call_arguments|custom_tool_call_input|reasoning_summary_text|reasoning_text)\.(delta|done)$/.exec(item.type);
      if (!match) return;
      const [, field, event] = match;
      const final = event === 'done';
      const text = final ? item.text ?? item.refusal ?? item.arguments ?? item.input : item.delta;
      const contentIndex = item.content_index ?? 0;
      if (field === 'output_text' || field === 'refusal') {
        this.writeAnswer(`${index}:text:${contentIndex}`, text, field === 'refusal' ? 'refusal' : 'text', { type: field }, final);
      } else if (field === 'reasoning_summary_text') this.write(`${index}:summary:${item.summary_index ?? 0}`, 'reasoning', text, final, undefined, 'summary');
      else if (field === 'reasoning_text') this.write(`${index}:reason:${contentIndex}`, 'reasoning', text, final);
      else this.write(`${index}:call`, 'calls', text, final, item.name);
    }
  }

  private responseItem(index: number, item: any) {
    if (item?.type === 'function_call' || item?.type === 'custom_tool_call') {
      this.write(`${index}:call`, 'calls', item.arguments ?? item.input, true, item.name);
    } else if (item?.type === 'message') {
      item.content?.forEach((part: unknown, position: number) => this.responseAnswer(index, position, part));
    } else if (item?.type === 'reasoning') {
      item.content?.forEach((part: any, position: number) => this.write(`${index}:reason:${position}`, 'reasoning', part.text, true));
      item.summary?.forEach((part: any, position: number) => this.write(`${index}:summary:${position}`, 'reasoning', part.text, true, undefined, 'summary'));
    }
  }

  private responseAnswer(index: number, position: number, part: any) {
    const key = `${index}:text:${position}`;
    if (part?.type === 'output_text') this.writeAnswer(key, part.text, 'text', part, true);
    if (part?.type === 'refusal') this.writeAnswer(key, part.refusal, 'refusal', part, true);
  }

  groups() {
    const groups: RequestGroup[] = [];
    const hasReasoning = [...this.parts.values()].some(part => part.kind === 'reasoning' && !part.format && part.text);
    for (const part of this.parts.values()) {
      if (!part.text && !part.name) continue;
      // Summaries can understate hidden reasoning and can duplicate visible reasoning.
      const length = part.format && hasReasoning ? 0 : characterCount(part.text);
      let value: unknown = part.text;
      if (part.answer) value = { ...part.answer.attributes, [part.answer.field]: part.text };
      if (part.kind === 'calls') value = { name: part.name, arguments: part.text };
      const label = part.name || (part.format ? '推理摘要' : part.kind === 'reasoning' ? '推理文本' : '模型正文');
      addRequestPart(groups, part.kind, label, value, length + characterCount(part.name ?? ''));
    }
    return groups;
  }

  clear() { this.parts.clear(); this.chatRoles.clear(); }
}
