import { gzipSync, gunzipSync } from 'node:zlib';
import type { ApiType } from '../shared/models';
import { requestGroups, type ModelExchange } from '../shared/request-details';
import type { TokenUsage } from '../shared/usage';
import { ResponseTrace } from './providers/response-trace';

export type ResponseObserver = (item: unknown, usage: TokenUsage | null) => void;
export type RequestObserver = (api: ApiType, raw: string) => ResponseObserver | void;
type Exchange = { api: ApiType; request: Buffer; output: ResponseTrace; usage: TokenUsage };

export class RequestTraceCache {
  private traces = new Map<string, Exchange[]>();
  private leases = new WeakSet<Exchange[]>();
  constructor(private maxMessages = 10) {}

  begin(generationId: string): RequestObserver {
    this.remove(generationId);
    const exchanges: Exchange[] = [];
    this.leases.add(exchanges);
    return (api, raw) => {
      if (!this.leases.has(exchanges)) return;
      // Admit a message when it actually sends its first request.
      if (!exchanges.length) {
        this.traces.set(generationId, exchanges);
        while (this.traces.size > this.maxMessages) this.remove(this.traces.keys().next().value!);
      }
      const exchange: Exchange = {
        api, request: gzipSync(raw, { level: 1 }), output: new ResponseTrace(),
        usage: { input: null, output: null },
      };
      exchanges.push(exchange);
      return (item, usage) => {
        if (!this.leases.has(exchanges)) return;
        exchange.output.observe(api, item);
        if (!usage) return;
        for (const direction of ['input', 'output'] as const) {
          const tokens = usage[direction];
          if (tokens !== null) exchange.usage[direction] = Math.max(exchange.usage[direction] ?? 0, tokens);
        }
      };
    };
  }

  count(generationId: string) { return this.traces.get(generationId)?.length ?? 0; }

  get(generationId: string): ModelExchange[] {
    return (this.traces.get(generationId) ?? []).map((exchange, index) => ({
      sequence: index + 1, api: exchange.api, usage: exchange.usage,
      input: requestGroups(JSON.parse(gunzipSync(exchange.request).toString())),
      output: exchange.output.groups(), reasoningTokens: exchange.output.reasoningTokens,
    }));
  }

  remove(generationId: string) {
    const trace = this.traces.get(generationId);
    if (!trace) return;
    this.leases.delete(trace);
    for (const exchange of trace) {
      exchange.request = Buffer.alloc(0);
      exchange.output.clear();
    }
    trace.length = 0;
    this.traces.delete(generationId);
  }

  prune(exists: (id: string) => boolean) {
    for (const id of this.traces.keys()) if (!exists(id)) this.remove(id);
  }

  clear() {
    for (const id of this.traces.keys()) this.remove(id);
    this.leases = new WeakSet();
  }
}
