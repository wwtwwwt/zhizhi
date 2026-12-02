import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatMessageTokens, type MessageUsage } from '../shared/usage';
import { RequestDetails } from './RequestDetails';

export function MessageTokenUsage({ usage, messageId }: { usage?: MessageUsage | null; messageId: string }) {
  const id = useId();
  const [details, setDetails] = useState(false);
  const [cachedRequests, setCachedRequests] = useState(0);
  const probe = useRef<AbortController | null>(null);
  useEffect(() => () => probe.current?.abort(), []);
  const forget = useCallback(() => setCachedRequests(0), []);
  const checkCache = () => {
    probe.current?.abort();
    const controller = new AbortController();
    probe.current = controller;
    setCachedRequests(0);
    void fetch(`/api/messages/${messageId}/requests/status`, { signal: controller.signal, cache: 'no-store' })
      .then(response => response.ok ? response.json() : null)
      .then(result => { if (!controller.signal.aborted) setCachedRequests(result?.requestCount ?? 0); })
      .catch(() => {});
  };
  const reported = !!usage?.reportedRequests;
  const incomplete = !!usage && (usage.inputReportedRequests < usage.requests || usage.outputReportedRequests < usage.requests);
  const label = reported ? `${incomplete ? '已知 ' : ''}${formatMessageTokens(usage.total)} Token` : '— Token';
  const requests = usage?.requests || cachedRequests;
  const cachedInput = usage?.cachedInput ?? 0;
  const cacheRate = usage && cachedInput > 0 && cachedInput <= usage.input && usage.inputReportedRequests === usage.requests
    ? (cachedInput / usage.input).toLocaleString('zh-CN', { style: 'percent' })
    : '';
  const count = (value: number, reports: number) => reports ? `${value.toLocaleString()}${reports < requests ? '（部分）' : ''}` : '未返回';
  return <>
    <div className="message-usage" data-selection-ignore="true">
      <span className={`message-usage-summary ${details ? 'details-open' : ''}`} role="note" tabIndex={0}
        aria-label={`本次用量：${label}`} aria-describedby={id}
        onPointerEnter={checkCache} onFocus={event => {
          if (event.target === event.currentTarget && !event.currentTarget.contains(event.relatedTarget)) checkCache();
        }}>
        {label}
        <span id={id} role="tooltip" className="message-usage-tooltip">
          {usage ? <>
            <span>输入 <strong>{count(usage.input, usage.inputReportedRequests)}</strong></span>
            {cachedInput > 0 && <span className="message-usage-cache">
              缓存命中 <strong>{cachedInput.toLocaleString()}{cacheRate && `（${cacheRate}）`}</strong>
            </span>}
            <span>输出 <strong>{count(usage.output, usage.outputReportedRequests)}</strong></span>
          </> : <small>未记录到用量。仅显示服务商返回的数据，不做估算。</small>}
          {requests > 0 && <span className="message-usage-requests">
            <small>{requests} 次模型请求{requests > 1 ? '，含工具循环' : ''}</small>
            {cachedRequests > 0 && <button type="button" className="message-usage-details" onClick={() => setDetails(true)}>查看详情</button>}
          </span>}
          {incomplete && <small>服务商用量未完整返回，仅合计已收到的部分。</small>}
        </span>
      </span>
    </div>
    {details && createPortal(<RequestDetails messageId={messageId} onClose={() => setDetails(false)} onMissing={forget} />, document.body)}
  </>;
}
