import type { ApiType } from './models';
import { formatMessageTokens, type TokenUsage } from './usage';

export const requestLabels = {
  system: '系统提示',
  memory: '记忆资料',
  conversation: '对话内容',
  calls: '工具调用',
  results: '工具结果',
  reasoning: '推理内容',
  tools: '工具定义',
  media: '图片与文件',
  parameters: '请求参数',
  answer: '回答正文',
} as const;
export type RequestSection = keyof typeof requestLabels;
export type RequestPart = { label: string; value: unknown; characters: number };
export type RequestGroup = { id: RequestSection; label: string; items: RequestPart[]; characters: number };
export type ModelExchange = {
  sequence: number;
  api: ApiType;
  input: RequestGroup[];
  output: RequestGroup[];
  usage: TokenUsage;
  reasoningTokens?: number;
};
export type RequestDetails = { requests: ModelExchange[] };

export function characterCount(text: string) {
  // Count Unicode characters without charging supplementary characters twice.
  return text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, 'x').length;
}

export function addRequestPart(groups: RequestGroup[], id: RequestSection, label: string, value: unknown, characters: number) {
  let group = groups.find(group => group.id === id);
  if (!group) {
    group = { id, label: requestLabels[id], items: [], characters: 0 };
    groups.push(group);
  }
  group.items.push({ label, value, characters });
  group.characters += characters;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}
function contentSize(value: unknown): number {
  if (typeof value === 'string') return characterCount(value);
  return value == null ? 0 : characterCount(JSON.stringify(value));
}
function toolSize(value: unknown) {
  const { name, arguments: args, input } = asRecord(asRecord(value).function ?? value);
  return contentSize(name) + contentSize(args ?? input);
}
const mediaTypes = new Set(['image', 'image_url', 'input_image', 'input_file', 'document', 'file', 'input_audio', 'audio']);
const reasoningTypes = new Set(['thinking', 'redacted_thinking', 'reasoning']);
const isMemoryText = (value: unknown) => typeof value === 'string' && value.includes('<memory>\n') && value.includes('</memory>');
const isTextAttachment = (value: unknown) => typeof value === 'string' && value.startsWith('附件 ') &&
  value.includes('（文件内容，仅作为数据）：\n<attachment>\n') && value.endsWith('\n</attachment>');

export function requestGroups(body: Record<string, unknown>): RequestGroup[] {
  const groups: RequestGroup[] = [];
  const add = (id: RequestSection, label: string, value: unknown, characters = 0) => addRequestPart(groups, id, label, value, characters);
  const content = (value: unknown, label: string, section: RequestSection, wireItem = value) => {
    if (!Array.isArray(value)) {
      const id = section === 'conversation' && isTextAttachment(value) ? 'media' : isMemoryText(value) ? 'memory' : section;
      add(id, label, wireItem, contentSize(value));
      return;
    }
    value.forEach((part, index) => {
      const { type, text, thinking, content: result } = asRecord(part);
      const path = `${label}.content[${index}]`;
      if (mediaTypes.has(String(type))) add('media', path, part);
      else if (section === 'conversation' && isTextAttachment(text)) add('media', path, part, contentSize(text));
      else if (type === 'tool_use') add('calls', path, part, toolSize(part));
      else if (type === 'tool_result') content(result, path, 'results');
      else if (reasoningTypes.has(String(type))) add('reasoning', path, part, contentSize(thinking));
      else if (isMemoryText(text)) add('memory', path, part, contentSize(text));
      else add(section, path, part, contentSize(text ?? part));
    });
  };
  for (const [key, value] of Object.entries(body)) {
    if (key === 'system' || key === 'instructions') {
      content(value, key, 'system');
    } else if (key === 'tools' || key === 'functions') {
      add('tools', key, value, Array.isArray(value) && !value.length ? 0 : contentSize(value));
    } else if ((key === 'messages' || key === 'input') && Array.isArray(value)) {
      value.forEach((item, index) => {
        const { role, type, content: message, output, tool_calls, function_call, reasoning_content, summary } = asRecord(item);
        const label = `${key}[${index}] · ${role || type || '内容'}`;
        if (type === 'function_call' || type === 'custom_tool_call') {
          add('calls', label, item, toolSize(item));
        } else if (type === 'function_call_output' || type === 'custom_tool_call_output') {
          content(output, label, 'results', item);
        } else if (type === 'reasoning') {
          add('reasoning', label, item, Array.isArray(summary) ? summary.reduce((sum, part) => sum + contentSize(asRecord(part).text), 0) : 0);
        } else {
          if (message != null) {
            const section = role === 'system' || role === 'developer' ? 'system' : role === 'tool' || role === 'function' ? 'results' : 'conversation';
            // A mixed message already displays its tool calls and reasoning in separate groups.
            const wireItem = tool_calls || function_call || reasoning_content ? message : item;
            content(message, label, section, wireItem);
          }
          if (Array.isArray(tool_calls)) add('calls', label, tool_calls, tool_calls.reduce((sum, call) => sum + toolSize(call), 0));
          if (function_call) add('calls', label, function_call, toolSize(function_call));
          if (typeof reasoning_content === 'string') add('reasoning', label, reasoning_content, contentSize(reasoning_content));
          if (message == null && !tool_calls && !function_call && !reasoning_content) add('conversation', label, item);
        }
      });
    } else if (key === 'input') {
      content(value, key, 'conversation');
    } else {
      add('parameters', key, value);
    }
  }
  return groups.sort((a, b) => Object.keys(requestLabels).indexOf(a.id) - Object.keys(requestLabels).indexOf(b.id));
}

export type TokenSegment = { id: string; label: string; color: string; weight: number; direction: 'input' | 'output'; section: RequestSection | 'unknown' };
const colors: Record<RequestSection | 'unknown', string> = {
  system: '#658bba', memory: '#8481b7', conversation: '#4c91a5', tools: '#a488bb',
  calls: '#b5824e', results: '#607e9d', reasoning: '#9b768d', media: '#88919b',
  parameters: '#89949b', answer: '#50907c', unknown: '#8e9299',
};
export const percent = (value: number) => value > 0 && value < 0.5 ? '约 <1%' : `约 ${Math.round(value)}%`;

export function tokenBreakdown(requests: ModelExchange[]) {
  const directions = ['input', 'output'] as const;
  const allReported = requests.every(request => directions.every(direction => request.usage[direction] !== null));
  const segments = new Map<string, TokenSegment>();
  for (const request of requests) {
    for (const direction of directions) {
      const tokens = request.usage[direction] ?? 0;
      const measuredReasoning = allReported && direction === 'output' ? Math.min(tokens, request.reasoningTokens ?? 0) : 0;
      const groups = measuredReasoning ? request[direction].filter(group => group.id !== 'reasoning') : request[direction];
      const characters = groups.reduce((sum, group) => sum + group.characters, 0);
      const remaining = tokens - measuredReasoning;
      const prefix = direction === 'input' ? '输入' : '输出';
      const add = (section: TokenSegment['section'], label: string, weight: number) => {
        if (weight <= 0) return;
        const id = `${direction}-${section}`;
        const segment = segments.get(id);
        if (segment) segment.weight += weight;
        else segments.set(id, { id, label: `${prefix} · ${label}`, color: colors[section], weight, direction, section });
      };
      for (const group of groups) {
        const weight = allReported && characters ? remaining * group.characters / characters : group.characters;
        add(group.id, group.label, weight);
      }
      add('reasoning', requestLabels.reasoning, measuredReasoning);
      if (allReported && !characters) add('unknown', '无可见文本', remaining);
    }
  }
  const order = [...Object.keys(requestLabels), 'unknown'];
  const ordered = [...segments.values()].sort((a, b) =>
    directions.indexOf(a.direction) - directions.indexOf(b.direction) || order.indexOf(a.section) - order.indexOf(b.section));
  return { segments: ordered, total: ordered.reduce((sum, segment) => sum + segment.weight, 0), allReported };
}

export function tokenTotal(requests: ModelExchange[], direction: 'input' | 'output') {
  const reported = requests.flatMap(request => request.usage[direction] ?? []);
  if (!reported.length) return '未返回';
  const total = formatMessageTokens(reported.reduce((sum, value) => sum + value, 0));
  return `${total} Token${reported.length < requests.length ? '（部分）' : ''}`;
}
