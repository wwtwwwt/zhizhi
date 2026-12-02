import { expect, test } from 'vitest';
import { RequestTraceCache } from '../server/request-traces';
import { requestGroups } from '../shared/request-details';

test('request cache preserves exact bodies and drops whole generations at capacity without refilling evicted or cleared traces',()=>{
  const cache=new RequestTraceCache(100,2),a=cache.begin('a');
  const raw='{ "model": "stub", "messages": [] }';a('chat',raw);
  expect(cache.get('a')?.[0]).toMatchObject({sequence:1,api:'chat',raw,bytes:Buffer.byteLength(raw)});
  cache.begin('b')('responses','{}');cache.begin('c')('messages','{}');
  expect(cache.get('a')).toBeUndefined();a('chat','{}');expect(cache.get('a')).toBeUndefined();
  const current=cache.begin('d');current('chat','x'.repeat(101));expect(cache.get('d')).toBeUndefined();current('chat','{}');expect(cache.get('d')).toBeUndefined();
  const old=cache.begin('old');old('chat','{}');cache.clear();old('chat','{}');expect(cache.get('old')).toBeUndefined();
  cache.begin('kept')('chat','{}');cache.begin('deleted')('chat','{}');cache.prune(id=>id==='kept');expect(cache.get('kept')).toHaveLength(1);expect(cache.get('deleted')).toBeUndefined();
});
test('Chat categories retain complete mixed message objects and original positions, including images and tool definitions',()=>{
  const body={model:'stub',messages:[{role:'system',content:'自定义系统提示词'},{role:'user',content:'<memory>常驻记忆</memory>'},{role:'user',content:[{type:'text',text:'问题'},{type:'image_url',image_url:{url:'data:image/png;base64,aGVsbG8='}}]},{role:'assistant',content:'先查资料',tool_calls:[{id:'call',function:{name:'web_search',arguments:'{"query":"资料"}'}}]},{role:'tool',tool_call_id:'call',content:'原始工具结果'}],tools:[{type:'function',function:{name:'web_search'}}],stream:true,temperature:0.2};
  const groups=requestGroups(body),find=(id:string)=>groups.find(group=>group.id===id)!;
  expect(find('system').items[0].value).toBe(body.messages[0]);expect(find('memory').items[0].value).toBe(body.messages[1]);expect(find('conversation').items[0]).toEqual({label:'messages[2] · user',value:body.messages[2]});
  expect(find('calls').items[0].value).toBe(body.messages[3]);expect(find('results').items[0].value).toBe(body.messages[4]);expect(find('tools').items[0].value).toBe(body.tools);
  expect(find('parameters').items.map(item=>item.label)).toEqual(['model','stream','temperature']);
  expect(groups.flatMap(group=>group.items).length).toBe(9);
});
test('Responses and Messages group native system, function and tool result fields without dropping signatures or other fields',()=>{
  const responses={instructions:'系统规则',input:[{role:'user',content:[{type:'input_text',text:'<memory>记忆资料</memory>'}]},{type:'reasoning',encrypted_content:'opaque-signature'},{type:'function_call',name:'memory_read',arguments:'{}',call_id:'call'},{type:'function_call_output',call_id:'call',output:'资料'},{role:'assistant',content:[{type:'output_text',text:'回答'}]}],tools:[],reasoning:{effort:'low'},store:false};
  const groups=requestGroups(responses);expect(groups.find(group=>group.id==='system')?.items[0].label).toBe('instructions');expect(groups.find(group=>group.id==='memory')?.items[0].value).toEqual(responses.input[0]);expect(groups.find(group=>group.id==='reasoning')?.items[0].value).toEqual(responses.input[1]);expect(groups.find(group=>group.id==='calls')?.items[0].value).toEqual(responses.input[2]);expect(groups.find(group=>group.id==='results')?.items[0].value).toEqual(responses.input[3]);
  const messages={system:[{type:'text',text:'系统规则'}],messages:[{role:'assistant',content:[{type:'thinking',thinking:'摘要',signature:'opaque'},{type:'tool_use',id:'call',name:'memory_read',input:{}}]},{role:'user',content:[{type:'tool_result',tool_use_id:'call',content:'资料'},{type:'text',text:'补充'}]}],max_tokens:100};
  expect(requestGroups(messages).find(group=>group.id==='calls')?.items[0].value).toEqual(messages.messages[0]);expect(requestGroups(messages).find(group=>group.id==='results')?.items[0].value).toEqual(messages.messages[1]);
});
