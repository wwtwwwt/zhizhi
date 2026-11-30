import { tool } from 'ai';
import { z } from 'zod';
import { memoryUpdateSchema } from './memory-schema';
import { type MemoryProgress, type MemorySource, type MemoryUpdate } from '../shared/memory';
import type { MemoryRegistry } from './memory';
import { renderPrompt } from './prompts';
import { AppError } from './store';
export function createMemoryTools(options:{registry:MemoryRegistry;epoch:string;signal:AbortSignal;readonly?:boolean;sources:MemorySource[];urls:()=>string[];onProgress?:(value:MemoryProgress)=>void;beforeTool:()=>void}) {
  const check=()=>{options.signal.throwIfAborted();options.registry.assertLease(options.epoch);};
  const execute=async(fn:()=>unknown)=>{options.beforeTool();check();try{return fn();}catch(error){if(error instanceof AppError)return {error:error.message,code:error.code};throw error;}};
  const readSources:MemorySource[]=[];
  return {
    memory_search:tool({description:renderPrompt('memorySearchTool'),inputSchema:z.object({query:z.string().trim().min(1).max(200),offset:z.number().int().nonnegative().default(0)}),execute:async({query,offset})=>execute(()=>options.registry.search(query,offset))}),
    memory_read:tool({description:renderPrompt('memoryReadTool'),inputSchema:z.object({topicId:z.string().uuid(),entryId:z.string().uuid().optional(),offset:z.number().int().nonnegative().default(0)}),execute:async({topicId,entryId,offset})=>execute(()=>{
      const topic=options.registry.sourceAvailability(options.registry.read(topicId));
      const entries=entryId?topic.entries.filter(entry=>entry.id===entryId):topic.entries;
      readSources.push(...entries.flatMap(entry=>entry.sources));
      if(entryId&&!entries.length)throw new AppError(404,'MEMORY_ENTRY','记忆条目不存在');
      const {entries:_,...meta}=topic,content=JSON.stringify(entries,null,2);options.onProgress?.({action:'read',title:topic.title});
      return {...meta,content:content.slice(offset,offset+10000),nextOffset:offset+10000<content.length?offset+10000:null,totalCharacters:content.length};
    })}),
    ...(!options.readonly?{
      memory_update:tool({description:renderPrompt('memoryUpdateTool'),inputSchema:memoryUpdateSchema,execute:async(data)=>execute(()=>{
        const inherited=[...readSources,...(data.topicId?options.registry.read(data.topicId).entries.flatMap(entry=>entry.sources):[])];
        const allowedNodes=new Set([...options.sources,...inherited].map(source=>source.nodeId).filter(Boolean));
        const allowedMessages=new Set([...options.sources,...inherited].map(source=>source.messageId).filter(Boolean));
        const allowedUrls=new Set([...options.urls(),...options.sources.map(source=>source.url).filter(Boolean),...inherited.map(source=>source.url).filter(Boolean)]);
        const entries=data.entries.map(entry=>{
          for(const source of entry.sources){if(source.nodeId&&!allowedNodes.has(source.nodeId))throw new AppError(400,'MEMORY_SOURCE','节点不在本轮可见范围内');if(source.messageId&&!allowedMessages.has(source.messageId))throw new AppError(400,'MEMORY_SOURCE','来源不在本轮可见范围内');if(source.url&&!allowedUrls.has(source.url))throw new AppError(400,'MEMORY_SOURCE','网址必须来自本轮资料或已有记忆');}
          const referenced=entry.sources.filter(source=>source.messageId||source.nodeId||source.url);
          const sources=referenced.length?referenced:options.sources.slice(-1);
          if(!sources.length)throw new AppError(400,'MEMORY_SOURCE','记忆需要来源依据');
          return {...entry,sources};
        });
        const topic=options.registry.update({...data,entries} as MemoryUpdate);options.onProgress?.({action:'updated',title:topic.title});return {topicId:topic.id,revision:topic.revision,title:topic.title,entries:topic.entries.map(entry=>({id:entry.id,section:entry.section}))};
      })}),
      memory_delete:tool({description:renderPrompt('memoryDeleteTool'),inputSchema:z.object({topicId:z.string().uuid(),expectedRevision:z.string().uuid(),entryIds:z.array(z.string().uuid()).optional()}),execute:async({topicId,expectedRevision,entryIds})=>execute(()=>{const result=options.registry.delete(topicId,expectedRevision,entryIds);options.onProgress?.({action:'deleted',title:'已删除记忆'});return result;})}),
    }:{})
  };
}
