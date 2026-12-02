import {test,expect} from 'vitest';
import {createServer,type ServerResponse,type Server} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {Store} from '../server/store';
import {RequestTraceCache} from '../server/request-traces';
import {streamAgent} from '../server/providers/agent';
import {createApp} from '../server/app';
import {readSSE} from '../shared/sse';
import type {ApiType,ModelConfig} from '../shared/models';
const listen=async(server:Server)=>{await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${(server.address() as any).port}`;};
const close=async(server:Server)=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));};
const emit=(res:ServerResponse,value:unknown)=>res.write(`data: ${JSON.stringify(value)}\n\n`);
function response(res:ServerResponse,api:ApiType,step:number,call?:{name:string;args:unknown}){
 res.writeHead(200,{'Content-Type':'text/event-stream'});
 if(api==='chat'){
  emit(res,{id:'chat',object:'chat.completion.chunk',created:1,model:'stub',choices:[{index:0,delta:call?{role:'assistant',tool_calls:[{index:0,id:`call${step}`,type:'function',function:{name:call.name,arguments:JSON.stringify(call.args)}}]}:{role:'assistant',content:'结合记忆回答'},finish_reason:null}]});
  emit(res,{id:'chat',object:'chat.completion.chunk',created:1,model:'stub',choices:[{index:0,delta:{},finish_reason:call?'tool_calls':'stop'}],usage:{prompt_tokens:10,prompt_tokens_details:{cached_tokens:3},completion_tokens:5,total_tokens:15}});res.end('data: [DONE]\n\n');
 }else if(api==='responses'){
  if(call){const item={type:'function_call',id:`fc${step}`,call_id:`call${step}`,name:call.name,arguments:JSON.stringify(call.args),status:'completed'};emit(res,{type:'response.output_item.added',output_index:0,item:{...item,arguments:''}});emit(res,{type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments});emit(res,{type:'response.output_item.done',output_index:0,item});emit(res,{type:'response.completed',response:{id:`r${step}`,created_at:1,model:'stub',status:'completed',output:[item],usage:{input_tokens:10,input_tokens_details:{cached_tokens:3},output_tokens:5,total_tokens:15}}});}
  else {emit(res,{type:'response.output_item.added',output_index:0,item:{type:'message',id:'msg',role:'assistant',content:[]}});emit(res,{type:'response.output_text.delta',item_id:'msg',output_index:0,content_index:0,delta:'结合记忆回答'});emit(res,{type:'response.output_item.done',output_index:0,item:{type:'message',id:'msg',role:'assistant',content:[{type:'output_text',text:'结合记忆回答',annotations:[]}]}});emit(res,{type:'response.completed',response:{id:`r${step}`,created_at:1,model:'stub',status:'completed',output:[],usage:{input_tokens:10,input_tokens_details:{cached_tokens:3},output_tokens:5,total_tokens:15}}});}res.end();
 }else{
  emit(res,{type:'message_start',message:{id:`m${step}`,type:'message',role:'assistant',model:'stub',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:7,cache_read_input_tokens:3,output_tokens:0}}});
  emit(res,{type:'content_block_start',index:0,content_block:call?{type:'tool_use',id:`call${step}`,name:call.name,input:{}}:{type:'text',text:''}});
  emit(res,{type:'content_block_delta',index:0,delta:call?{type:'input_json_delta',partial_json:JSON.stringify(call.args)}:{type:'text_delta',text:'结合记忆回答'}});
  emit(res,{type:'content_block_stop',index:0});emit(res,{type:'message_delta',delta:{stop_reason:call?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:5}});emit(res,{type:'message_stop'});res.end();
 }
}
for(const api of ['chat','responses','messages'] as ApiType[])for(const webSearch of [false,true])test(`${api} reads and updates memory with webSearch=${webSearch}`,async()=>{
 const dir=mkdtempSync(join(tmpdir(),'zhizhi-memory-agent-')),store=new Store(dir),bodies:any[]=[],progress:any[]=[],wireBodies:string[]=[],captured:{api:ApiType;raw:string}[]=[];
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const main=store.memory.updateMain({expectedRevision:store.memory.readMain().revision,content:'## 表达偏好\n每轮先举例再解释。'});
 const saved=store.memory.update({title:'SCIP 变量状态',category:'运筹优化',keywords:['SCIP'],summary:'学习变量状态与 LP 列的关系',entries:[{section:'研究问题',kind:'observation',text:'正在比较变量状态与 LP 列的关系',evidence:'讨论研究问题',sources:[{excerpt:'变量状态与 LP 列有什么关系？'}]}],removeEntryIds:[]});
 const server=createServer(async(req,res)=>{
  let raw='';for await(const part of req)raw+=part;
  if(req.url==='/tools/search'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({results:[{title:'已核实',url:'https://example.com/fact',summary:'工具资料'}]}));return;}
  wireBodies.push(raw);const body=JSON.parse(raw);bodies.push(body);const step=bodies.length;
  const call=step===1?{name:'memory_search',args:{query:'SCIP',offset:0}}:step===2?{name:'memory_read',args:{topicId:saved.id,offset:0}}:step===3?{name:'memory_update',args:{topicId:saved.id,expectedRevision:saved.revision,category:'求解器原理',summary:'结合 SCIP 代码核对变量状态与 LP 列的关系',entries:[{id:saved.entries[0].id,section:'代码核对',kind:'observation',text:'用 SCIP 代码核对变量状态和 LP 列的关系',evidence:'本轮用户补充',sources:[]}],removeEntryIds:[]}}:step===4?{name:'memory_update',args:{topicId:'main',expectedRevision:main.revision,content:'## 表达偏好\n每轮先举例，再结合代码解释。'}}:step===5&&webSearch?{name:'web_search',args:{query:'资料'}}:undefined;
  response(res,api,step,call);
 });
 const base=await listen(server),model:ModelConfig={id:'memory',provider:'openai',model:'stub',name:'stub',baseUrl:base+'/v1',apiType:api,supportsImages:false,parameters:[{key:'context_length',value:128000,enabled:true},{key:'max_tokens',value:1000,enabled:true}]};
 const configured=store.models.save({...model,id:undefined,apiKey:'synthetic-key'}),session=store.createSession(),generation=store.appendQuestion(session.root_stream_id,'合成问题',randomUUID(),{modelId:configured.id});
 const cache=new RequestTraceCache(), observe=cache.begin(generation.generationId);
 try{
  let answer='';for await(const text of streamAgent({onRequest:(api,raw)=>{captured.push({api,raw});return observe(api,raw);},onUsageStart:()=>store.usage.start(configured,generation.generationId),model:configured,webSearch,apiKey:'synthetic-key',searchKey:'search-key',messages:[{role:'system',content:'自定义系统提示词'},{role:'user',content:'先举例，再结合代码解释 SCIP；查一份资料'}],signal:new AbortController().signal,onReasoning:()=>{},onProgress:()=>{},onMemoryProgress:value=>progress.push(value),memory:{registry:store.memory,epoch:store.memory.epoch(),readonly:false,sources:[{messageId:randomUUID(),excerpt:'再结合代码解释 SCIP'}]},searchEndpoint:base+'/tools'}))answer+=text;
  expect(answer).toContain('结合记忆回答');if(webSearch)expect(answer).toContain('https://example.com/fact');else expect(answer).not.toContain('参考来源');expect(bodies).toHaveLength(webSearch?6:5);
  expect(JSON.stringify(bodies[0])).toContain('自定义系统提示词');expect(JSON.stringify(bodies[0])).toContain('memory_search');expect(JSON.stringify(bodies[0])).toContain(saved.summary);
  for(const body of bodies){expect(JSON.stringify(body)).toContain('每轮先举例再解释。');expect(JSON.stringify(body)).toContain(main.revision);}
  expect(JSON.stringify(bodies[2])).toContain('正在比较变量状态与 LP 列的关系');expect(progress.map(item=>item.action)).toEqual(['read','updated','updated']);
  expect(store.memory.read(saved.id).category).toBe('求解器原理');expect(store.memory.read(saved.id).entries[0].text).toBe('用 SCIP 代码核对变量状态和 LP 列的关系');
  expect(store.memory.readMain().content).toBe('## 表达偏好\n每轮先举例，再结合代码解释。');expect(JSON.stringify(bodies.at(-1))).toContain('每轮先举例，再结合代码解释。');
  expect(store.stream(session.root_stream_id).messages[1].usage).toEqual({requests:bodies.length,reportedRequests:bodies.length,input:10*bodies.length,output:5*bodies.length,total:15*bodies.length,inputReportedRequests:bodies.length,outputReportedRequests:bodies.length,cachedInput:3*bodies.length});
  const details=cache.get(generation.generationId);
  expect(details).toHaveLength(bodies.length);
  expect(details[0].output.find(group=>group.id==='calls')?.items[0].value).toEqual({name:'memory_search',arguments:'{"query":"SCIP","offset":0}'});
  const expectedAnswer = api === 'responses' ? {type:'output_text',text:'结合记忆回答',annotations:[]}
    : api === 'messages' ? {type:'text',text:'结合记忆回答'} : {role:'assistant',content:'结合记忆回答'};
  expect(details.at(-1)?.output.find(group=>group.id==='answer')?.items.map(part=>part.value)).toEqual([expectedAnswer]);
  expect(details.at(-1)?.usage).toEqual({input:10,output:5});
  expect(JSON.stringify(details.at(-1)?.output)).not.toContain('参考来源');
  expect(captured.map(item=>item.raw)).toEqual(wireBodies);expect(captured.every(item=>item.api===api)).toBe(true);expect(JSON.stringify(captured)).not.toContain('synthetic-key');expect(JSON.stringify(captured)).not.toContain('search-key');
 }finally{await close(server);store.db.close();rmSync(dir,{recursive:true,force:true});}
});
test('memory-only app dispatch persists writes before provider failure, no tools in original off path, no historical raw snapshots',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'zhizhi-memory-failure-')),store=new Store(dir),bodies:any[]=[];
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const main=store.memory.readMain();
 const upstream=createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;const body=JSON.parse(raw);bodies.push(body);if(bodies.length===1)response(res,'chat',1,{name:'memory_update',args:{topicId:'main',expectedRevision:main.revision,content:'## 表达偏好\n先例子后原理',entries:[],removeEntryIds:[]}});else if(bodies.length===2){res.writeHead(500);res.end('{}');}else response(res,'chat',3);});
 const base=await listen(upstream),server=createServer(createApp(store).app),url=await listen(server);
 const model=store.models.save({provider:'openai',name:'stub',model:'stub',baseUrl:base+'/v1',supportsImages:false,parameters:[],apiKey:'synthetic-key'}),session=store.createSession();
 try{
  const task=store.appendQuestion(session.root_stream_id,'记住：先例子后原理',randomUUID(),{modelId:model.id});const originalSnapshot=store.need('generations',task.generationId).context_json;const events=[];
  for await(const event of readSSE((await fetch(url+`/api/generations/${task.generationId}/events`)).body!))events.push(event);
  expect(events.some(event=>event.event==='memory-progress')).toBe(true);expect(events.at(-1)?.event).toBe('error');expect(store.memory.readMain().content).toContain('先例子后原理');
  const names=bodies[0].tools.map((tool:any)=>tool.function.name);expect(names).toContain('memory_update');expect(names).not.toContain('web_search');
  expect(originalSnapshot).not.toContain('<memory>');
  store.saveSettings({...store.settings(),memoryEnabled:false});const next=store.appendQuestion(session.root_stream_id,'普通回答',randomUUID(),{modelId:model.id});for await(const _ of readSSE((await fetch(url+`/api/generations/${next.generationId}/events`)).body!)){}
  expect(bodies.at(-1).tools).toBeUndefined();expect(JSON.stringify(bodies.at(-1))).not.toContain('memory_index');expect(store.usage.summary(30).totals.requests).toBe(3);
 }finally{await close(server);await close(upstream);store.db.close();rmSync(dir,{recursive:true,force:true});}
});

for(const api of ['chat','responses','messages'] as ApiType[])test(`${api} memory-enabled model can answer directly without any tool call`,async()=>{
 const dir=mkdtempSync(join(tmpdir(),'zhizhi-memory-direct-')),store=new Store(dir),bodies:any[]=[];
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const server=createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;bodies.push(JSON.parse(raw));response(res,api,1);});const base=await listen(server);
 try{
  const model:ModelConfig={id:'direct',provider:'openai',model:'stub',name:'stub',baseUrl:base+'/v1',apiType:api,supportsImages:false,parameters:[]};let text='';
  for await(const part of streamAgent({model,webSearch:false,apiKey:'synthetic',messages:[{role:'user',content:'你好'}],signal:new AbortController().signal,onReasoning:()=>{},onProgress:()=>{},memory:{registry:store.memory,epoch:store.memory.epoch(),readonly:false,sources:[]}}))text+=part;
  expect(text).toBe('结合记忆回答');expect(bodies).toHaveLength(1);expect(store.memory.list()).toEqual([]);
 }finally{await close(server);store.db.close();rmSync(dir,{recursive:true,force:true});}
});

test('memory and web tools share one execution cap',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'zhizhi-memory-cap-')),store=new Store(dir);let calls=0;
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const server=createServer(async(req,res)=>{
  let raw='';for await(const part of req)raw+=part;
  if(req.url==='/tools/search'){calls++;res.setHeader('Content-Type','application/json');res.end('{"results":[]}');return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  emit(res,{id:'loop',object:'chat.completion.chunk',created:1,model:'stub',choices:[{index:0,delta:{role:'assistant',tool_calls:Array.from({length:4},(_,index)=>({index,id:randomUUID(),type:'function',function:index<2?{name:'memory_search',arguments:'{"query":"q","offset":0}'}:{name:'web_search',arguments:'{"query":"q"}'}}))},finish_reason:null}]});
  emit(res,{id:'loop',object:'chat.completion.chunk',created:1,model:'stub',choices:[{index:0,delta:{},finish_reason:'tool_calls'}]});res.end('data: [DONE]\n\n');
 });const base=await listen(server);
 try{
  const model:ModelConfig={id:'cap',provider:'openai',model:'stub',name:'stub',baseUrl:base+'/v1',apiType:'chat',supportsImages:false,parameters:[]};
  const consume=async()=>{for await(const _ of streamAgent({model,apiKey:'synthetic',searchKey:'synthetic',messages:[{role:'user',content:'q'}],signal:new AbortController().signal,onReasoning:()=>{},onProgress:()=>{},searchEndpoint:base+'/tools',memory:{registry:store.memory,epoch:store.memory.epoch(),readonly:false,sources:[]}})){};};
  await expect(consume()).rejects.toThrow('12次');expect(calls).toBeLessThanOrEqual(6);
 }finally{await close(server);store.db.close();rmSync(dir,{recursive:true,force:true});}
});


test('rewrite uses memory read tools without exposing candidate mutation tools',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'zhizhi-memory-rewrite-')),store=new Store(dir),bodies:any[]=[];
 store.saveSettings({...store.settings(),memoryEnabled:true});
 const upstream=createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;bodies.push(JSON.parse(raw));response(res,'chat',1);});const base=await listen(upstream);
 const server=createServer(createApp(store).app),url=await listen(server);
 try{
  const session=store.createSession(),root=store.appendQuestion(session.root_stream_id,'解释',randomUUID());store.run("UPDATE generations SET status='streaming' WHERE id=?",root.generationId);store.finish(root.generationId,'需要进一步理解的原文');
  const node=store.stream(session.root_stream_id).messages[1].slots[0].node;store.createBranch(node.id,0,2,'需要','这里不理解',randomUUID(),'note');
  const model=store.models.save({provider:'openai',name:'stub',model:'stub',baseUrl:base+'/v1',supportsImages:false,parameters:[],apiKey:'synthetic'});
  const rewrite=store.rewrite(node.id,randomUUID(),model.id);
  for await(const _ of readSSE((await fetch(url+`/api/generations/${rewrite.generationId}/events`)).body!)){}
  expect(bodies).toHaveLength(1);const names=bodies[0].tools.map((tool:any)=>tool.function.name);
  expect(names).toContain('memory_read');expect(names).toContain('memory_search');expect(names).not.toContain('memory_update');expect(names).not.toContain('memory_delete');expect(store.memory.list()).toHaveLength(0);
  expect(store.stream(session.root_stream_id).messages[1].slots[0].proposals).toHaveLength(1);
 }finally{await close(server);await close(upstream);store.db.close();rmSync(dir,{recursive:true,force:true});}
});
