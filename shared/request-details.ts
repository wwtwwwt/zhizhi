import type { ApiType } from './models';

export type SentRequest = { sequence:number; api:ApiType; sentAt:string; raw:string; bytes:number };
export type RequestDetails = { generationId:string|null; requests:SentRequest[]; reason?:string };
export type RequestPart = { label:string; value:unknown };
export type RequestGroup = { id:string; label:string; items:RequestPart[] };

// Classify protocol fields without changing their content. The unmodified wire
// string remains available separately; original message positions stay visible.
export function requestGroups(body:Record<string,unknown>):RequestGroup[] {
  const groups:RequestGroup[]=[
    {id:'system',label:'系统提示',items:[]},
    {id:'memory',label:'记忆资料',items:[]},
    {id:'conversation',label:'对话内容',items:[]},
    {id:'calls',label:'工具调用',items:[]},
    {id:'results',label:'工具结果',items:[]},
    {id:'reasoning',label:'推理协议',items:[]},
    {id:'tools',label:'工具定义',items:[]},
    {id:'parameters',label:'请求参数',items:[]},
  ];
  const add=(id:string,label:string,value:unknown)=>groups.find(group=>group.id===id)!.items.push({label,value});
  for(const [key,value] of Object.entries(body)) {
    if(key==='system'||key==='instructions'){add('system',key,value);continue;}
    if(key==='tools'){add('tools',key,value);continue;}
    if((key==='messages'||key==='input')&&Array.isArray(value)) {
      value.forEach((item,index)=>{
        const data=item&&typeof item==='object'?item as Record<string,unknown>:{};
        const content=Array.isArray(data.content)?data.content:[];
        const types=content.map(part=>part?.type);
        const text=typeof data.content==='string'?data.content:content.filter(part=>typeof part?.text==='string').map(part=>part.text).join('\n');
        const role=String(data.role||data.type||'内容');
        const id=['system','developer'].includes(role)?'system':role==='user'&&text.includes('<memory>')?'memory':role==='tool'||data.type==='function_call_output'||types.includes('tool_result')?'results':data.type==='function_call'||data.tool_calls||types.includes('tool_use')?'calls':data.type==='reasoning'?'reasoning':'conversation';
        add(id,`${key}[${index}] · ${role}`,item);
      });
      continue;
    }
    if(key==='input'){add('conversation',key,value);continue;}
    add('parameters',key,value);
  }
  return groups.filter(group=>group.items.length);
}
