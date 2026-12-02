import {expect,test} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {Store} from '../server/store';
import {createApp} from '../server/app';
import {readUsage,trackedRequest} from '../server/providers/usage';
import {formatMessageTokens,formatTokens,localDay} from '../shared/usage';
import {readSSE} from '../shared/sse';
const model={id:'m',name:'测试模型',provider:'openai' as const,model:'test/model',baseUrl:'https://example.com/v1',parameters:[],supportsImages:false};
const setup=()=>{const dir=mkdtempSync(join(tmpdir(),'zhizhi-usage-')),store=new Store(dir);return {store,close:()=>{store.db.close();rmSync(dir,{recursive:true,force:true});}};};

test('usage normalizes three protocols, includes cached input once, rejects invalid counters and never invents tokens',()=>{
 expect(readUsage('chat',{usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120,prompt_tokens_details:{cached_tokens:40}}})).toEqual({input:100,output:20,cachedInput:40});
 expect(readUsage('chat',{usage:{prompt_tokens:100,prompt_cache_hit_tokens:45,prompt_cache_miss_tokens:55}})).toEqual({input:100,output:null,cachedInput:45});
 expect(readUsage('responses',{type:'response.incomplete',response:{usage:{input_tokens:100,input_tokens_details:{cached_tokens:50},output_tokens:30,output_tokens_details:{reasoning_tokens:10}}}})).toEqual({input:100,output:30,cachedInput:50});
 expect(readUsage('messages',{message:{usage:{input_tokens:10,cache_creation_input_tokens:20,cache_read_input_tokens:30,output_tokens:0}}})).toEqual({input:60,output:0,cachedInput:30});
 expect(readUsage('messages',{message:{usage:{input_tokens:10,cache_creation_input_tokens:20,cache_read_input_tokens:0}}})).toEqual({input:30,output:null});
 expect(readUsage('messages',{usage:{output_tokens:50}})).toEqual({input:null,output:50});
 expect(readUsage('chat',{usage:{prompt_tokens:-1,completion_tokens:'20'}})).toBeNull();expect(readUsage('chat',{})).toBeNull();
 expect(formatTokens(0)).toBe('0K');expect(formatTokens(1)).toBe('0.001K');expect(formatTokens(1250)).toBe('1.25K');expect(formatTokens(1200000)).toBe('1.2M');
 expect(formatMessageTokens(236)).toBe('236');expect(formatMessageTokens(1_250)).toBe((1_250).toLocaleString());
 expect(formatMessageTokens(10_000)).toBe((10_000).toLocaleString());expect(formatMessageTokens(12_500)).toBe('12.5K');
});
test('daily aggregates survive restart, retain after model/chat deletion, de-duplicate cumulative reports and reject old callbacks after disable',()=>{
 const env=setup();let store=env.store;
 try{
  expect(store.usage.summary(30).enabled).toBe(true);
  expect(store.usage.start({...model,provider:'fake'})).toBeUndefined();
  const record=store.usage.start(model)!;record({input:100,output:0});record({input:null,output:50});record({input:100,output:50});record({input:5,output:20});
  store.usage.start(model); // one sent request without provider usage
  let summary=store.usage.summary(30);expect(summary.totals).toEqual({requests:2,reportedRequests:1,input:100,output:50,total:150});expect(summary.activeDays).toBe(1);expect(summary.peak?.date).toBe(localDay());
  store.db.close();store=new Store(env.store.dir);expect(store.usage.summary(30).totals.total).toBe(150);
  const inFlight=store.usage.start(model)!;
  store.usage.setEnabled(false);expect(store.usage.summary(30).totals.requests).toBe(0);expect(store.usage.start(model)).toBeUndefined();
  store.usage.setEnabled(true);inFlight({input:1000,output:1000});expect(store.usage.summary(30).totals.requests).toBe(0);
  store.usage.start({...model,name:'改名'})!({input:20,output:10});expect(store.usage.summary(365).models[0].name).toBe('改名');
  store.clearData();expect(store.usage.summary(30).totals.total).toBe(0);expect(store.usage.state().enabled).toBe(true);
 }finally{store.db.close();rmSync(env.store.dir,{recursive:true,force:true});}
});
test('stream observation preserves original chunks and handles fragmented metadata without buffering the answer or adding requests',async()=>{
 const events='data: {"choices":[{"delta":{"content":"中文回答"}}]}\r\n\r\ndata: {"usage":{"prompt_tokens":321,"completion_tokens":15},"choices":[]}\n\ndata: [DONE]\n\n';
 const bytes=new TextEncoder().encode(events),reports:any[]=[];let starts=0;
 const response=await trackedRequest('chat',()=>{starts++;return usage=>reports.push(usage);},async()=>new Response(new ReadableStream({start(controller){for(let i=0;i<bytes.length;i+=3)controller.enqueue(bytes.slice(i,i+3));controller.close();}}),{headers:{'content-type':'text/event-stream'}}));
 expect(await response.text()).toBe(events);expect(starts).toBe(1);expect(reports).toEqual([{input:321,output:15}]);
});
test('message totals survive restart, isolate branches and partial reports, and clear with the statistics epoch',()=>{
 const env=setup();let store=env.store;
 try{
  expect(store.settings().showMessageTokens).toBe(false);
  const session=store.createSession(),task=store.appendQuestion(session.root_stream_id,'问题',randomUUID());
  const first=store.usage.start(model,task.generationId)!,second=store.usage.start(model,task.generationId)!;
  first({input:100,output:0,cachedInput:40});second({input:null,output:20,cachedInput:12});first({input:null,output:10});first({input:100,output:10,cachedInput:40});
  first({input:null,output:null,cachedInput:60});
  store.run("UPDATE generations SET status='streaming' WHERE id=?",task.generationId);store.end(task.generationId,'stopped','STOPPED','已经生成的内容');
  const expected={requests:2,reportedRequests:2,input:100,output:30,total:130,inputReportedRequests:1,outputReportedRequests:2,cachedInput:72};
  expect(store.stream(session.root_stream_id).messages[1].usage).toEqual(expected);
  const node=store.stream(session.root_stream_id).messages[1].slots[0].node;
  const branch=store.createBranch(node.id,0,2,'已经','分支问题',randomUUID());
  store.usage.start(model,branch.generationId)!({input:500,output:50});
  store.run("UPDATE generations SET status='streaming' WHERE id=?",branch.generationId);store.end(branch.generationId,'error','UPSTREAM_ERROR','分支的部分内容');
  expect(store.stream(branch.streamId).messages[1].usage?.total).toBe(550);
  expect(store.stream(session.root_stream_id).messages[1].usage).toEqual(expected);
  store.saveSettings({...store.settings(),showMessageTokens:true});
  store.db.close();store=new Store(env.store.dir);
  expect(store.settings().showMessageTokens).toBe(true);expect(store.stream(session.root_stream_id).messages[1].usage).toEqual(expected);
  const inFlight=store.usage.start(model,task.generationId)!;
  store.usage.setEnabled(false);store.usage.setEnabled(true);inFlight({input:1000,output:1000});
  expect(store.stream(session.root_stream_id).messages[1].usage).toBeNull();expect(store.stream(branch.streamId).messages[1].usage).toBeNull();
  expect(store.usage.summary(30).totals.total).toBe(0);
 }finally{store.db.close();rmSync(env.store.dir,{recursive:true,force:true});}
});
for(const memoryEnabled of [false,true])test(`real generation requests count usage with memory=${memoryEnabled}, checks are excluded and disabling requires confirmation`,async()=>{
 const {store,close}=setup();let calls=0,fail=false;
 store.saveSettings({...store.settings(),memoryEnabled,showMessageTokens:true});
 const server=createServer(createApp(store,{networkRequest:async(_input,init)=>{
  calls++;const body=JSON.parse(String(init?.body));
  if(fail)return new Response('',{status:503});
  const usage=body.stream_options?.include_usage ? 'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":75}}}\n\n' : '';
  return new Response('data: {"choices":[{"delta":{"content":"回答"}}]}\n\n'+usage+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 }}).app);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}/api`;
 const send=async(path:string,method='GET',data?:unknown)=>fetch(base+path,{method,headers:{'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
 try{
  const m=await(await send('/models','POST',{...model,id:undefined,apiKey:'synthetic-key'})).json();
  expect(m.id,JSON.stringify(m)).toBeTruthy();
  const session=await(await send('/sessions','POST',{})).json();
  const run=async()=>{const generation=await(await send(`/streams/${session.root_stream_id}/messages`,'POST',{text:'问题',modelId:m.id,requestId:randomUUID()})).json();expect(generation.generationId,JSON.stringify(generation)).toBeTruthy();const response=await send(`/generations/${generation.generationId}/events`);for await(const _ of readSSE(response.body!)){};return generation;};
  const generation=await run();expect(store.usage.summary(30).totals).toMatchObject({requests:1,input:100,output:20,reportedRequests:1});
  const stream=await(await send(`/streams/${session.root_stream_id}`)).json();
  expect(stream.messages.find((message:any)=>message.id===generation.messageId).usage).toEqual({requests:1,input:100,output:20,total:120,reportedRequests:1,inputReportedRequests:1,outputReportedRequests:1,cachedInput:75});
  const detailsResponse=await send(`/messages/${generation.messageId}/requests`);expect(detailsResponse.headers.get('cache-control')).toBe('no-store');
  const details=await detailsResponse.json();expect(details.requests).toHaveLength(1);
  expect(details.requests[0]).toMatchObject({usage:{input:100,output:20},output:[{id:'answer',items:[{value:{content:'回答'}}]}]});
  expect(JSON.stringify(details.requests[0].input)).toContain('问题');
  expect(details.requests[0]).not.toHaveProperty('raw');
  expect(JSON.stringify(details)).not.toContain('synthetic-key');
  expect((await(await send(`/messages/${generation.messageId}/requests/status`)).json()).requestCount).toBe(1);
  expect(JSON.stringify(store.need('generations',generation.generationId))).not.toContain('raw');
  fail=true;await run();expect(store.usage.summary(30).totals.requests).toBe(2);expect(calls).toBe(2);
  fail=false;expect((await send('/models/check','POST',{baseUrl:model.baseUrl,apiType:'chat',apiKey:'synthetic-key',model:model.model})).status).toBe(200);expect(store.usage.summary(30).totals.requests).toBe(2);
  expect((await(await send(`/messages/${generation.messageId}/requests`)).json()).requests).toHaveLength(1);
  await send('/settings','PUT',{showMessageTokens:false});expect((await(await send(`/messages/${generation.messageId}/requests`)).json()).requests).toHaveLength(0);
  const hidden=await run();expect((await(await send(`/messages/${hidden.messageId}/requests`)).json()).requests).toHaveLength(0);
  await send('/settings','PUT',{showMessageTokens:true});const visible=await run();expect((await(await send(`/messages/${visible.messageId}/requests`)).json()).requests).toHaveLength(1);
  await send('/usage','PUT',{enabled:false,confirmClear:true});expect((await(await send(`/messages/${visible.messageId}/requests`)).json()).requests).toHaveLength(0);await send('/usage','PUT',{enabled:true});
  const latest=await run();expect((await(await send(`/messages/${latest.messageId}/requests`)).json()).requests).toHaveLength(1);
  const restarted=createServer(createApp(store).app);await new Promise<void>(resolve=>restarted.listen(0,'127.0.0.1',resolve));
  try{const response=await fetch(`http://127.0.0.1:${(restarted.address() as {port:number}).port}/api/messages/${latest.messageId}/requests`);expect((await response.json()).requests).toHaveLength(0);}finally{restarted.closeAllConnections();await new Promise<void>(resolve=>restarted.close(()=>resolve()));}
  await send(`/sessions/${session.id}`,'DELETE');await send(`/models/${m.id}`,'DELETE');expect(store.usage.summary(30).totals.total).toBe(120);
  const calendar=await send('/usage?days=365');
  expect(calendar.headers.get('cache-control')).toBe('no-store');
  const recent=await calendar.json();
  expect(recent.years).toEqual([new Date().getFullYear()]);
  expect(recent.daily).toHaveLength(365);
  expect(recent.daily.at(-1)).toMatchObject({ date: localDay(), total: 120 });
  expect((await send('/usage','PUT',{enabled:false})).status).toBe(400);expect(store.usage.state().enabled).toBe(true);
  expect((await send('/usage','PUT',{enabled:false,confirmClear:true})).status).toBe(200);expect(store.usage.summary(365).models).toHaveLength(0);
  expect(await(await send('/usage')).json()).toMatchObject({enabled:false,years:[]});
  expect((await send(`/usage?year=${new Date().getFullYear()+1}`)).status).toBe(400);
  expect((await send('/usage?days=999')).status).toBe(400);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));close();}
});

test('usage calendars retain historical years, leap days and per-day totals across models', () => {
  const { store, close } = setup();
  try {
    store.run("INSERT INTO usage_daily VALUES('2024-02-29','m','测试模型','test',2,1,100,20)");
    store.run("INSERT INTO usage_daily VALUES('2024-02-29','other','另一模型','test',1,1,40,10)");
    store.run("INSERT INTO usage_daily VALUES('2026-01-03','m','测试模型','test',1,0,0,0)");
    const today = new Date(2026, 0, 3, 12);
    const recent = store.usage.summary(365, today);
    expect(recent.years).toEqual([2026, 2024]);
    expect(recent.daily).toHaveLength(365);
    expect(recent.daily[0].date).toBe('2025-01-04');
    expect(recent.daily.at(-1)).toMatchObject({ date: '2026-01-03', requests: 1, reportedRequests: 0 });
    const historical = store.usage.summary({ year: 2024 }, today);
    expect(historical.daily).toHaveLength(366);
    expect(historical.daily.find(day => day.date === '2024-02-29')).toEqual({ date: '2024-02-29', requests: 3, reportedRequests: 2, input: 140, output: 30, total: 170 });
    expect(historical.daily.at(-1)).toMatchObject({ date: '2024-12-31', total: 0 });
    expect(historical.totals.total).toBe(170);
    expect(historical.models).toHaveLength(2);
    expect(store.usage.summary({ year: 2026 }, today).daily).toHaveLength(3);
  } finally { close(); }
});

test('date windows zero-fill days, exclude older data and aggregate model snapshots independently',()=>{
 const {store,close}=setup();
 try{
  store.run("INSERT INTO usage_daily VALUES('2026-11-19','m','新名称','test',2,2,1000,200)");
  store.run("INSERT INTO usage_daily VALUES('2026-11-18','m','旧名称','test',1,1,500,100)");
  store.run("INSERT INTO usage_daily VALUES('2026-09-01','older','早期模型','old',1,1,10000,0)");
  const today=new Date(2026,10,19,12),monthly=store.usage.summary(30,today);
  expect(monthly.daily).toHaveLength(30);expect(monthly.activeDays).toBe(2);expect(monthly.totals.total).toBe(1800);expect(monthly.models[0].name).toBe('新名称');expect(monthly.models[0].requests).toBe(3);expect(monthly.peak?.date).toBe('2026-11-19');
  expect(store.usage.summary(90,today).totals.total).toBe(11800);
 }finally{close();}
});
