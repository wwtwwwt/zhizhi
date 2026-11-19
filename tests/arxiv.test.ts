import {expect,test} from 'vitest';
import {extractArxiv,fetchArxiv} from '../server/arxiv';
import {convertPaper,importDocument,paperUrl} from '../server/documents';
import {withNetwork} from '../server/network';
import {nodeTree,splitMarkdown} from '../shared/markdown';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../server/store';
import {createApp} from '../server/app';
import {createServer} from 'node:http';
const url='https://arxiv.org/html/2509.16865v1';
const html=`<html><head><title>page</title></head><body><nav>Outside</nav><article class="ltx_document">
<h1 class="ltx_title_document">论文 &amp; Test</h1><div class="ltx_authors">Author<sup>*</sup></div>
<div class="ltx_abstract"><h6 class="ltx_title_abstract">Abstract</h6><p>Abstract body</p></div>
<section><h2>1 Introduction</h2><p>Read <a href="#S2">section</a>, <strong>bold</strong> and <em>italic</em>.
<math alttext="x_i &lt; y" display="inline"><mi>duplicate</mi></math>.</p>
<table class="ltx_equation"><tr><td><math display="block"><semantics><mi>x</mi><annotation encoding="application/x-tex">x^2+1</annotation></semantics></math></td><td>(1)</td></tr></table>
<figure><img src="2509.16865v1/figure/chart.png" alt="Chart"><figcaption>Figure 1: Caption</figcaption></figure>
<h3>Details</h3><ol start="2"><li><span class="ltx_tag_item">2.</span>First<ul><li>Nested</li></ul></li><li>Next</li></ol>
<table><caption>Table 1</caption><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td rowspan="2">Value</td><td><math alttext="a+b"><mi>duplicate</mi></math></td></tr><tr><td>Other</td></tr></tbody></table>
<pre>print(1)\n&#96;code&#96;</pre><p>Raw *asterisks* $20 &lt;script&gt;safe&lt;/script&gt;</p>
<a href="javascript:alert(1)" onclick="bad()">unsafe link</a><img src="javascript:bad()"><script>badscript()</script><iframe>badframe</iframe>
</section><section><h2>References</h2><ul><li><a href="https://example.com/paper">Reference</a></li></ul></section></article><footer>Footer</footer></body></html>`;
test('arxiv extraction preserves document structure, formulas, images, tables and references without page chrome or executable markup',()=>{
 const doc=extractArxiv(html,url),md=doc.markdown;
 expect(doc.name).toBe('论文 & Test.md');expect(md).toContain('## Abstract');expect(md).toContain('## 1 Introduction');expect(md).toContain('### Details');
 expect(md).toContain('$x_i < y$');expect(md).toContain('$$\nx^2+1\n$$');expect(md).not.toContain('duplicate');
 expect(md).toContain('https://arxiv.org/html/2509.16865v1/figure/chart.png');expect(md).toContain('Figure 1: Caption');expect(md).toContain('Table 1');expect(md).toContain('$a+b$');
 expect(md).toContain('https://arxiv.org/html/2509.16865v1#S2');expect(md).toContain('## References');
 for(const unwanted of ['Outside','Footer','badscript','badframe','javascript:','onclick='])expect(md).not.toContain(unwanted);
 const blocks=splitMarkdown(md);expect(blocks.some(b=>b.type==='table')).toBe(true);expect(blocks.some(b=>b.type==='image')).toBe(true);expect(blocks.some(b=>b.type==='math')).toBe(true);
 expect(nodeTree(md).text).toContain('Raw *asterisks* $20');
 const dir=mkdtempSync(join(tmpdir(),'zhizhi-arxiv-')),store=new Store(dir);
 try{const imported=importDocument(store,doc),message=store.stream(imported.root_stream_id).messages[0];expect(message.document_name).toBe(doc.name);expect(JSON.stringify(store.context(imported.root_stream_id))).not.toContain('chart.png');}finally{store.db.close();rmSync(dir,{recursive:true,force:true});}
});
test('direct mode requests only official HTML and never calls a converter or PDF fallback',async()=>{
 const calls:string[]=[];const request:typeof fetch=async(input,init)=>{calls.push(String(input));expect(init?.method).toBeUndefined();return new Response(html,{headers:{'content-type':'text/html'}});};
 const doc=await withNetwork(request,()=>convertPaper('http://arxiv.org/pdf/2509.16865v1'));expect(calls).toEqual([url]);expect(doc.sourceUrl).toBe('http://arxiv.org/pdf/2509.16865v1');
 await expect(convertPaper('https://example.com/paper')).rejects.toThrow('仅支持 arXiv');
 await expect(withNetwork(async()=>new Response('',{status:404}),()=>fetchArxiv(url))).rejects.toThrow('Markdown');
 await expect(withNetwork(async()=>new Response('PDF',{headers:{'content-type':'application/pdf'}}),()=>fetchArxiv(url))).rejects.toThrow('HTML');
 expect(()=>extractArxiv('<body>abstract only</body>',url)).toThrow('未找到');
});
test('paper endpoint imports arxiv DOI via official HTML and fails without creating empty sessions',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'zhizhi-paper-')),store=new Store(dir),calls:string[]=[];
 const server=createServer(createApp(store,{networkRequest:async input=>{calls.push(String(input));return String(input).endsWith('2608.23354')?new Response('',{status:404}):new Response(html,{headers:{'content-type':'text/html'}});}}).app);
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}/api`;
 const send=(value:string)=>fetch(base+'/documents/paper',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:value})});
 try{
  expect((await send('10.48550/arXiv.2608.23353')).status).toBe(200);expect(calls).toEqual(['https://arxiv.org/html/2608.23353']);
  expect((await send('arXiv:2608.23354')).status).toBe(502);expect(store.sessions()).toHaveLength(1);expect(calls).toHaveLength(2);
  expect((await send('https://example.com/paper')).status).toBe(400);expect(calls).toHaveLength(2);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));store.db.close();rmSync(dir,{recursive:true,force:true});}
});

test('arxiv IDs, DOI and official URL variants normalize locally while invalid or foreign inputs are rejected',()=>{
 const inputs=['2608.23353',' arXiv:2608.23353 ','arxiv: 2608.23353','10.48550/arXiv.2608.23353','doi:10.48550/arXiv.2608.23353','https://doi.org/10.48550/arXiv.2608.23353','http://dx.doi.org/10.48550/arXiv.2608.23353','doi.org/10.48550/arXiv.2608.23353','arxiv.org/abs/2608.23353','https://export.arxiv.org/pdf/2608.23353.pdf?download=1','https://www.arxiv.org/html/2608.23353#S2','https://arxiv.org/format/2608.23353','https://arxiv.org/e-print/2608.23353'];
 for(const input of inputs)expect(paperUrl(input)).toBe('https://arxiv.org/html/2608.23353');
 expect(paperUrl('arXiv:2608.23353v2')).toBe('https://arxiv.org/html/2608.23353v2');
 expect(paperUrl('https://doi.org/10.48550/arXiv.hep-th%2F9901001')).toBe('https://arxiv.org/html/hep-th/9901001');
 expect(paperUrl('https://arxiv.org/pdf/math.AG/0309136v1.pdf')).toBe('https://arxiv.org/html/math.AG/0309136v1');
 for(const input of ['', 'random title','2608.23353v0','10.1234/example','https://example.com/2608.23353','https://arxiv.org.evil.com/abs/2608.23353','https://user:secret@arxiv.org/abs/2608.23353','https://arxiv.org:9999/abs/2608.23353','https://arxiv.org/abs/%ZZ','https://doi.org/10.48550/arXiv.2608.23353/extra'])expect(()=>paperUrl(input)).toThrow('有效');
});

test('official HTML redirects stay on arxiv HTML; foreign redirects and oversized results are rejected',async()=>{
 const calls:string[]=[];
 const doc=await withNetwork(async(input)=>{calls.push(String(input));return calls.length===1?new Response('',{status:302,headers:{location:'/html/2509.16865v2'}}):new Response(html,{headers:{'content-type':'text/html'}});},()=>fetchArxiv(url));
 expect(calls).toHaveLength(2);expect(doc.baseUrl).toBe('https://arxiv.org/html/2509.16865v2');
 await expect(withNetwork(async()=>new Response('',{status:302,headers:{location:'https://example.com/page'}}),()=>fetchArxiv(url))).rejects.toThrow('无法获取');
 await expect(withNetwork(async()=>new Response('x'.repeat(12*1024*1024+1),{headers:{'content-type':'text/html'}}),()=>fetchArxiv(url))).rejects.toThrow('12 MiB');
});


test('multi-cell equation tables become a display formula rather than indented code',()=>{
 const doc=extractArxiv('<article class="ltx_document"><h1>Paper</h1><table class="ltx_equation"><tbody><tr> <td><math alttext="a=" display="inline"></math></td> <td><math alttext="b+c" display="inline"></math></td></tr></tbody></table></article>',url);
 expect(splitMarkdown(doc.markdown).some(block=>block.type==='math' && block.markdown.includes('a= b+c'))).toBe(true);
 expect(splitMarkdown(doc.markdown).some(block=>block.type==='code')).toBe(false);
});
