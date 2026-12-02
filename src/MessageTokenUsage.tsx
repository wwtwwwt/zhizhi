import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatTokens, type MessageUsage } from '../shared/usage';
import { RequestDetails } from './RequestDetails';

export function MessageTokenUsage({usage,messageId}:{usage?:MessageUsage|null;messageId:string}) {
  const id=useId();
  const [details,setDetails]=useState(false);
  const reported=!!usage?.reportedRequests;
  const incomplete=!!usage&&(usage.inputReportedRequests<usage.requests||usage.outputReportedRequests<usage.requests);
  const label=reported?`${incomplete?'已知 ':''}${formatTokens(usage.total)} Token`:'— Token';
  const count=(value:number,reports:number)=>reports?`${value.toLocaleString()}${reports<usage!.requests?'（部分）':''}`:'未返回';
  return <><div className="message-usage" data-selection-ignore="true">
    <span className={`message-usage-summary ${details?'details-open':''}`} role="note" tabIndex={0} aria-label={`本次用量：${label}`} aria-describedby={id}>
      {label}
      <span id={id} role="tooltip" className="message-usage-tooltip">
        {usage?<><span>输入 <strong>{count(usage.input,usage.inputReportedRequests)}</strong></span><span>输出 <strong>{count(usage.output,usage.outputReportedRequests)}</strong></span><small>{usage.requests} 次模型请求{usage.requests>1?'，含工具循环':''}</small>{incomplete&&<small>服务商用量未完整返回，仅合计已收到的部分。</small>}</>:<small>未记录到用量。仅显示服务商返回的数据，不做估算。</small>}
        <button type="button" className="message-usage-details" onClick={()=>setDetails(true)}>查看详情</button>
      </span>
    </span>
  </div>{details&&createPortal(<RequestDetails messageId={messageId} onClose={()=>setDetails(false)}/>,document.body)}</>;
}
