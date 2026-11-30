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
    memory_read:tool({description:renderPrompt('memoryReadTool'),inputSchema:z.object({topicId:z.union([z.literal('main'),z.string().uuid()]),entryId:z.string().uuid().optional(),offset:z.number().int().nonnegative().default(0)}),execute:async({topicId,entryId,offset})=>execute(()=>{
      if(topicId==='main'){
        const main=options.registry.readMain();readSources.push(...main.sources);options.onProgress?.({action:'read',title:'常驻记忆'});
        return {...main,content:main.content.slice(offset,offset+10000),nextOffset:offset+10000<main.content.length?offset+10000:null,totalCharacters:main.content.length};
      }
      const topic=options.registry.sourceAvailability(options.registry.read(topicId));
      const entries=entryId?topic.entries.filter(entry=>entry.id===entryId):topic.entries;
      readSources.push(...entries.flatMap(entry=>entry.sources));
      if(entryId&&!entries.length)throw new AppError(404,'MEMORY_ENTRY','记忆条目不存在');
      const {entries:_,...meta}=topic,content=JSON.stringify(entries,null,2);options.onProgress?.({action:'read',title:topic.title});
      return {...meta,content:content.slice(offset,offset+10000),nextOffset:offset+10000<content.length?offset+10000:null,totalCharacters:content.length};
    })}),
    ...(!options.readonly?{
      memory_update:tool({description:renderPrompt('memoryUpdateTool'),inputSchema:memoryUpdateSchema,execute:async(data)=>execute(()=>{
        const inherited=[...options.registry.readMain().sources,...readSources,...(data.topicId&&data.topicId!=='main'?options.registry.read(data.topicId).entries.flatMap(entry=>entry.sources):[])];
        const allowedNodes=new Set([...options.sources,...inherited].map(source=>source.nodeId).filter(Boolean));
        const allowedMessages=new Set([...options.sources,...inherited].map(source=>source.messageId).filter(Boolean));
        const allowedUrls=new Set([...options.urls(),...options.sources.map(source=>source.url).filter(Boolean),...inherited.map(source=>source.url).filter(Boolean)]);
        const validateSources=(sources:MemorySource[])=>{for(const source of sources){if(source.nodeId&&!allowedNodes.has(source.nodeId))throw new AppError(400,'MEMORY_SOURCE','节点不在本轮可见范围内');if(source.messageId&&!allowedMessages.has(source.messageId))throw new AppError(400,'MEMORY_SOURCE','来源不在本轮可见范围内');if(source.url&&!allowedUrls.has(source.url))throw new AppError(400,'MEMORY_SOURCE','网址必须来自本轮资料或已有记忆');}};
        if(data.topicId==='main'){
          if(data.content===undefined||!data.expectedRevision)throw new AppError(400,'MEMORY_REQUIRED','更新主记忆需要content与expectedRevision');
          if(data.sources)validateSources(data.sources);
          const main=options.registry.updateMain({expectedRevision:data.expectedRevision,content:data.content,sources:data.sources||[...options.registry.readMain().sources,...options.sources.slice(-1)].slice(-12)});
          options.onProgress?.({action:'updated',title:'常驻记忆'});return {topicId:'main',revision:main.revision,content:main.content};
        }
        const entries=data.entries.map(entry=>{
          validateSources(entry.sources);
          const referenced=entry.sources.filter(source=>source.messageId||source.nodeId||source.url);
          const sources=referenced.length?referenced:options.sources.slice(-1);
          if(!sources.length)throw new AppError(400,'MEMORY_SOURCE','记忆需要来源依据');
          return {...entry,sources};
        });
        const topic=options.registry.update({...data,entries} as MemoryUpdate);options.onProgress?.({action:'updated',title:topic.title});return {topicId:topic.id,revision:topic.revision,title:topic.title,entries:topic.entries.map(entry=>({id:entry.id,section:entry.section}))};
      })}),
      memory_delete:tool({description:renderPrompt('memoryDeleteTool'),inputSchema:z.object({topicId:z.union([z.literal('main'),z.string().uuid()]),expectedRevision:z.string().uuid(),entryIds:z.array(z.string().uuid()).optional()}),execute:async({topicId,expectedRevision,entryIds})=>execute(()=>{if(topicId==='main'){if(entryIds?.length)throw new AppError(400,'MEMORY_TARGET','主记忆用content编辑段落，不使用条目ID');const result=options.registry.updateMain({expectedRevision,content:'',sources:[]});options.onProgress?.({action:'deleted',title:'常驻记忆'});return result;}const result=options.registry.delete(topicId,expectedRevision,entryIds);options.onProgress?.({action:'deleted',title:'已删除记忆'});return result;})}),
    }:{})
  };
}
