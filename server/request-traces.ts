import type { ApiType } from '../shared/models';
import type { SentRequest } from '../shared/request-details';
export type RequestObserver = (api:ApiType,raw:string)=>void;

// Keep debugging payloads out of the database and normal stream responses.
// Whole generations are evicted together so a surviving trace is never partial.
export class RequestTraceCache {
  private traces=new Map<string,{requests:SentRequest[];bytes:number}>();
  private bytes=0;
  constructor(private maxBytes=64*1024*1024,private maxGenerations=64) {}
  begin(generationId:string):RequestObserver {
    this.remove(generationId);
    const trace={requests:[] as SentRequest[],bytes:0};this.traces.set(generationId,trace);
    while(this.traces.size>this.maxGenerations)this.remove(this.traces.keys().next().value!);
    return (api,raw)=>{
      if(this.traces.get(generationId)!==trace)return;
      const bytes=Buffer.byteLength(raw);
      trace.requests.push({sequence:trace.requests.length+1,api,sentAt:new Date().toISOString(),raw,bytes});trace.bytes+=bytes;this.bytes+=bytes;
      while(this.bytes>this.maxBytes)this.remove(this.traces.keys().next().value!);
    };
  }
  get(generationId:string){return this.traces.get(generationId)?.requests;}
  remove(generationId:string){const trace=this.traces.get(generationId);if(trace){this.bytes-=trace.bytes;trace.requests=[];this.traces.delete(generationId);}}
  prune(exists:(id:string)=>boolean){for(const id of this.traces.keys())if(!exists(id))this.remove(id);}
  clear(){for(const id of this.traces.keys())this.remove(id);}
}
