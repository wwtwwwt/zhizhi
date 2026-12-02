import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { percent, tokenBreakdown, tokenTotal, type ModelExchange, type RequestDetails as Details, type RequestGroup } from '../shared/request-details';
import { apiLabels } from '../shared/models';
import { formatMessageTokens } from '../shared/usage';
import { WindowPanel } from './WindowPanel';

function Fold({ label, meta, initial = false, children, className = '' }: {
  label: string; meta?: string; initial?: boolean; children: ReactNode; className?: string;
}) {
  const [open, setOpen] = useState(initial);
  return <details className={`request-fold ${className}`} open={open} onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
  }}>
    <summary><span>{label}</span>{meta && <small>{meta}</small>}</summary>
    {open && children}
  </details>;
}

function UsageBreakdown({ requests }: { requests: ModelExchange[] }) {
  const legend = useId();
  const { segments, total } = useMemo(() => tokenBreakdown(requests), [requests]);
  const hasAttachments = requests.some(request => request.input.some(group => group.id === 'media'));
  return <section className="request-breakdown" aria-label="Token 用量构成">
    <div className="request-token-totals">
      <span>输入 <strong>{tokenTotal(requests, 'input')}</strong></span>
      <span>输出 <strong>{tokenTotal(requests, 'output')}</strong></span>
    </div>
    <div className="request-breakdown-bar" role="img" aria-label="输入与输出 Token 占比" aria-describedby={legend}>
      {segments.map(segment => <span key={segment.id} style={{ flexGrow: segment.weight, backgroundColor: segment.color }}
        title={`${segment.label} ${percent(100 * segment.weight / total)}`} />)}
    </div>
    <ul className="request-breakdown-legend" id={legend}>
      {segments.map(segment => <li key={segment.id}><i style={{ backgroundColor: segment.color }} />{segment.label} <strong>{percent(100 * segment.weight / total)}</strong></li>)}
    </ul>
    {hasAttachments && <p className="request-estimate">此轮包含图片或文件，Token 占比可能不准确。</p>}
  </section>;
}

function RequestContent({ request, direction, empty }: { request: ModelExchange; direction: 'input' | 'output'; empty: string }) {
  const groups = request[direction];
  const { segments } = tokenBreakdown([request]);
  const directionSegments = segments.filter(segment => segment.direction === direction);
  const total = directionSegments.reduce((sum, segment) => sum + segment.weight, 0);
  const share = (id: RequestGroup['id']) => {
    const segment = directionSegments.find(segment => segment.section === id);
    return segment ? percent(100 * segment.weight / total) : undefined;
  };
  if (!groups.length) return <p className="request-empty">{empty}</p>;
  return groups.map(group => <Fold key={group.id} label={group.label} meta={share(group.id)} initial={group.id === 'answer'}>
    {group.id === 'parameters'
      ? <RequestValue value={Object.fromEntries(group.items.map(item => [item.label, item.value]))} />
      : group.items.map((item, index) => <div className="request-item" key={index}>
          {(group.items.length > 1 || group.id === 'calls' || group.id === 'reasoning') && <p>{item.label}</p>}
          <RequestValue value={item.value} />
        </div>)}
  </Fold>);
}

function RequestValue({ value }: { value: unknown }) {
  return <pre>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>;
}

export function RequestDetails({ messageId, onClose, onMissing }: { messageId: string; onClose: () => void; onMissing: () => void }) {
  const [data, setData] = useState<Details | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/messages/${messageId}/requests`, { signal: controller.signal, cache: 'no-store' }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || '无法读取请求详情');
      if (!controller.signal.aborted) {
        setData(result);
        if (!result.requests.length) onMissing();
      }
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [messageId, onMissing]);
  return <WindowPanel title="请求详情" onClose={onClose}>
    <div className="request-details">
      {error ? <p className="config-error" role="alert">{error}</p> : !data ?
        <p className="request-empty" role="status">正在读取…</p> : !data.requests.length ?
        <p className="request-empty">此消息的请求缓存已清除。</p> : <>
          <UsageBreakdown requests={data.requests} />
          {data.requests.map(request => <Fold key={request.sequence} label={`第 ${request.sequence} 次请求`}
            meta={apiLabels[request.api]} initial={request.sequence === 1} className="request-step">
            <div className="request-body">
              <section className="request-direction">
                <h3>发送的请求 <small>{tokenTotal([request], 'input')}</small></h3>
                <RequestContent request={request} direction="input" empty="没有请求内容。" />
              </section>
              <section className="request-direction">
                <h3>模型的返回 <small>{tokenTotal([request], 'output')}</small></h3>
                {!!request.reasoningTokens && <p className="request-estimate">服务商报告推理用量 {formatMessageTokens(request.reasoningTokens)} Token</p>}
                <RequestContent request={request} direction="output" empty="服务商未返回可展示的内容。" />
              </section>
            </div>
          </Fold>)}
        </>}
    </div>
  </WindowPanel>;
}
