import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { requestGroups, type RequestDetails as Details, type SentRequest } from '../shared/request-details';
import { apiLabels } from '../shared/models';
import { notify } from './client';
import { WindowPanel } from './WindowPanel';

function Fold({label,meta,initial=false,children,className=''}:{label:string;meta?:string;initial?:boolean;children:ReactNode;className?:string}) {
  const [open,setOpen]=useState(initial);
  return <details className={`request-fold ${className}`} open={open} onToggle={event=>{if(event.target===event.currentTarget)setOpen(event.currentTarget.open);}}><summary><span>{label}</span>{meta&&<small>{meta}</small>}</summary>{open&&children}</details>;
}
function JsonValue({value}:{value:unknown}){return <pre>{JSON.stringify(value,null,2)}</pre>;}
function RequestBody({request}:{request:SentRequest}) {
  const groups=useMemo(()=>requestGroups(JSON.parse(request.raw)),[request.raw]);
  return <div className="request-body"><div className="request-body-heading"><time>{new Date(request.sentAt).toLocaleString()}</time><button className="request-copy" onClick={()=>void navigator.clipboard.writeText(request.raw).then(()=>notify('已复制原始请求 JSON')).catch(()=>notify('复制失败'))}><Copy size={12}/>复制原始 JSON</button></div>
    {groups.map(group=><Fold key={group.id} label={group.label} meta={`${group.items.length} 项`}>
      <div className="request-items">{group.items.map((item,index)=><Fold key={index} label={item.label}><JsonValue value={item.value}/></Fold>)}</div>
    </Fold>)}
    <Fold label="完整原始 JSON" className="request-raw"><pre>{request.raw}</pre></Fold>
  </div>;
}
export function RequestDetails({messageId,onClose}:{messageId:string;onClose:()=>void}) {
  const [data,setData]=useState<Details|null>(null),[error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    void fetch(`/api/messages/${messageId}/requests`,{signal:controller.signal,cache:'no-store'}).then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error?.message||'无法读取请求详情');if(!controller.signal.aborted)setData(body);}).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
    return()=>controller.abort();
  },[messageId]);
  return <WindowPanel title="请求详情" onClose={onClose}><div className="request-details">
    <p className="request-details-note">实际发送的请求体，按内容分类。消息下标保留原顺序；鉴权请求头不展示。原始数据仅在本次软件运行期间缓存。</p>
    {error?<p className="config-error" role="alert">{error}</p>:!data?<p className="request-empty" role="status">正在读取…</p>:!data.requests.length?<p className="request-empty">{data.reason||'此消息没有可用的原始请求。'}</p>:<>
      <p className="request-details-count">共 {data.requests.length} 次模型请求{data.requests.length>1?'，包含工具循环':''}</p>
      {data.requests.map(request=><Fold key={request.sequence} label={`第 ${request.sequence} 次请求`} meta={`${apiLabels[request.api]} · ${(request.bytes/1024).toFixed(1)} KiB`} initial={request.sequence===1} className="request-step"><RequestBody request={request}/></Fold>)}
    </>}
  </div></WindowPanel>;
}
