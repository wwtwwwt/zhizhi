import type { ApiType } from '../../shared/models';
import type { RequestObserver } from '../request-traces';
import type { TokenUsage } from '../../shared/usage';
export type UsageStart = () => ((usage:TokenUsage)=>void) | undefined;
const count=(value:unknown):number|null=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;
export function readUsage(api:ApiType,item:any):TokenUsage|null {
  const usage=api==='chat'?item.usage:api==='responses'?item.response?.usage:item.message?.usage || item.usage;
  if(!usage)return null;
  const cachedInput = api === 'messages' ? count(usage.cache_read_input_tokens)
    : api === 'responses' ? count(usage.input_tokens_details?.cached_tokens)
    : count(usage.prompt_tokens_details?.cached_tokens) ?? count(usage.prompt_cache_hit_tokens);
  let input=count(api==='chat'?usage.prompt_tokens:usage.input_tokens);
  if(api==='messages' && input!==null)input+=(count(usage.cache_creation_input_tokens)??0)+(cachedInput??0);
  const output=count(api==='chat'?usage.completion_tokens:usage.output_tokens);
  const hasCachedInput = cachedInput !== null && cachedInput > 0 && (input === null || cachedInput <= input);
  if(input===null && output===null && !hasCachedInput)return null;
  return {input,output,...(hasCachedInput?{cachedInput}:{})};
}
// Observe the existing stream as it is consumed. No tee, background reader,
// second request or copy of the streaming transport is needed.
export async function trackedRequest(api:ApiType,start:UsageStart|undefined,request:()=>Promise<Response>,trace?:{observe:RequestObserver;raw:string}) {
  const record=start?.();
  const observe=trace?.observe(api,trace.raw);
  const response=await request();
  if((!record && !observe) || !response.body || !response.headers.get('content-type')?.includes('text/event-stream'))return response;
  const decoder=new TextDecoder();let buffer='',data:string[]=[];
  const inspect = () => {
    if (!data.length) return;
    const event = data.join('\n');
    data = [];
    if (!observe && !event.includes('"usage"')) return;
    if (event === '[DONE]') return;
    try {
      const item = JSON.parse(event);
      const usage = readUsage(api, item);
      if (usage) record?.(usage);
      observe?.(item, usage);
    } catch { /* Malformed protocol is handled by the model transport. */ }
  };
  const consume=(text:string)=>{
    buffer+=text;let pos:number;
    while((pos=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,pos).replace(/\r$/,'');buffer=buffer.slice(pos+1);if(!line)inspect();else if(line.startsWith('data:'))data.push(line.slice(5).replace(/^ /,''));}
    // Bound observation even for malformed streams. The original bytes remain intact.
    if(buffer.length>2*1024*1024 || data.reduce((n,line)=>n+line.length,0)>2*1024*1024){buffer='';data=[];}
  };
  const body=response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({transform(chunk,controller){consume(decoder.decode(chunk,{stream:true}));controller.enqueue(chunk);},flush(){consume(decoder.decode()+'\n\n');}}));
  return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
}
