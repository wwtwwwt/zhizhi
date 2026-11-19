import { randomUUID } from 'node:crypto';
import { parseDocument } from 'htmlparser2';
import { AppError } from './store';
import { networkFetch } from './network';
import type { DocumentImport } from '../shared/documents';

type Node = ReturnType<typeof parseDocument>['children'][number];
const children = (node: Node): Node[] => 'children' in node ? node.children : [];
const tag = (node: Node) => 'name' in node ? node.name : '';
const attrs = (node: Node): Record<string,string> => 'attribs' in node ? node.attribs : {};
const has = (node: Node, value: string) => (attrs(node).class || '').split(/\s+/).includes(value);
const text = (node: Node): string => node.type === 'text' ? node.data : children(node).map(text).join('');
function find(node: Node, match: (node: Node) => boolean): Node | undefined {
  if (match(node)) return node;
  for (const child of children(node)) { const found = find(child,match); if(found)return found; }
}
const escape = (value: string) => value.replace(/\\/g,'\\\\').replace(/([`*_\[\]<>#$|])/g,'\\$1');
const inline = (value: string) => value.replace(/\s+/g,' ').trim();

export function extractArxiv(html: string, url: string): DocumentImport {
  const dom = parseDocument(html);
  const article = find(dom, node => tag(node) === 'article' && has(node,'ltx_document'));
  if (!article) throw new AppError(502,'NO_HTML','未找到 arXiv HTML 全文，请在设置中切换为 InkToMd 转换，或转换为 Markdown 后导入');
  const titleNode = find(article,node => /^h[1-6]$/.test(tag(node)) && has(node,'ltx_title_document')) || find(article,node=>tag(node)==='h1');
  const title = inline(titleNode ? text(titleNode) : '') || 'arXiv 论文';
  const safeUrl = (value: string, image = false) => {
    try { const result = new URL(value,url); return (['https:','http:'].includes(result.protocol) || !image && result.protocol === 'mailto:') && !result.username && !result.password ? result.href.replace(/[()<>\s]/g,c=>encodeURIComponent(c)) : ''; } catch { return ''; }
  };
  const codeBlocks: string[] = [], codeMarker = `ZHIZHI_CODE_${randomUUID()}_`;
  const render = (node: Node): string => {
    if (node.type === 'text') return escape(node.data.replace(/\s+/g,' '));
    const name = tag(node), a = attrs(node);
    if (!name) return '';
    if (['script','style','nav','footer','iframe','object','embed','svg','annotation','annotation-xml','noscript','form'].includes(name)) return '';
    if (has(node,'ltx_page_footer') || has(node,'ltx_page_header') || has(node,'ltx_role_footnotemark')) return '';
    if (name === 'math') {
      const annotation = find(node,child=>tag(child)==='annotation' && /tex/i.test(attrs(child).encoding || ''));
      const latex = (a.alttext || (annotation ? text(annotation) : '')).trim();
      if (!latex) return escape(inline(text(node)));
      return a.display === 'block' ? `\n\n$$\n${latex}\n$$\n\n` : `$${latex.replace(/\n/g,' ')}$`;
    }
    if (name === 'table' && (has(node,'ltx_equation') || has(node,'ltx_equationgroup'))) {
      const formulas: string[] = [];
      const collect = (parent: Node) => {
        if (tag(parent) === 'math') {
          const annotation=find(parent,child=>tag(child)==='annotation' && /tex/i.test(attrs(child).encoding || ''));
          const latex=(attrs(parent).alttext || (annotation ? text(annotation) : '')).trim();
          if(latex)formulas.push(latex);
          return;
        }
        children(parent).forEach(collect);
      };
      collect(node);
      return formulas.length ? `\n\n$$\n${formulas.join(' ')}\n$$\n\n` : '\n\n'+children(node).map(render).join('').trim()+'\n\n';
    }
    if (name === 'table') {
      const rows: Node[][] = [];
      const collect = (parent: Node) => { for(const child of children(parent)) { if(tag(child)==='tr')rows.push(children(child).filter(cell=>['td','th'].includes(tag(cell)))); else if(tag(child)!=='table')collect(child); } };
      collect(node);
      const grid: string[][] = [];
      const occupied = new Set<string>();
      for(let r=0;r<rows.length;r++) {
        grid[r] ||= []; let col=0;
        for(const cell of rows[r]) {
          while(occupied.has(`${r}:${col}`))col++;
          const colspan = Math.max(1,Math.min(100,Number(attrs(cell).colspan)||1)), rowspan = Math.max(1,Math.min(100,Number(attrs(cell).rowspan)||1));
          grid[r][col] = inline(children(cell).map(render).join('')).replace(/\|/g,'&#124;');
          for(let y=r;y<Math.min(rows.length,r+rowspan);y++)for(let x=col;x<col+colspan;x++){occupied.add(`${y}:${x}`);grid[y] ||= [];grid[y][x] ??= '';}
          col+=colspan;
        }
      }
      const width = Math.max(0,...grid.map(row=>row.length)); if(!width)return '';
      const line = (row:string[]) => '| '+Array.from({length:width},(_,i)=>row[i] || '').join(' | ')+' |';
      const caption = children(node).find(child=>tag(child)==='caption');
      return `\n\n${caption ? inline(children(caption).map(render).join(''))+'\n\n' : ''}${line(grid[0])}\n${line(Array(width).fill('---'))}\n${grid.slice(1).map(line).join('\n')}\n\n`;
    }
    if (name === 'img') { const src=safeUrl(a.src || '',true);return src ? `\n\n![${escape(inline(a.alt || ''))}](<${src}>)\n\n` : ''; }
    if (name === 'pre') {
      const value=text(node).replace(/\n$/,'');const fence='`'.repeat(Math.max(3,...[...value.matchAll(/`+/g)].map(m=>m[0].length+1)));
      const index = codeBlocks.push(`${fence}\n${value}\n${fence}`) - 1;
      return `\n\n${codeMarker}${index}\n\n`;
    }
    const content = children(node).map(render).join('');
    if (/^h[1-6]$/.test(name)) return `\n\n${'#'.repeat(has(node,'ltx_title_abstract') ? 2 : Number(name[1]))} ${inline(content)}\n\n`;
    if (name === 'a') { const href=safeUrl(a.href || '');return href && a.href ? `[${inline(content)}](<${href}>)` : content; }
    if (name === 'br')return '  \n';
    if (name === 'hr')return '\n\n---\n\n';
    if (['strong','b'].includes(name) || has(node,'ltx_font_bold'))return `**${content.trim()}**`;
    if (['em','i'].includes(name) || has(node,'ltx_font_italic'))return `*${content.trim()}*`;
    if (['sup','sub'].includes(name))return `<${name}>${content}</${name}>`;
    if (name === 'code' || has(node,'ltx_font_typewriter')) { const value=text(node);const fence='`'.repeat(Math.max(1,...[...value.matchAll(/`+/g)].map(m=>m[0].length+1)));return `${fence} ${value} ${fence}`; }
    if (name === 'ul' || name === 'ol') {
      let index = Number(a.start) || 1;
      return '\n\n'+children(node).filter(child=>tag(child)==='li').map(child=>{
        const body=children(child).filter(child=>!has(child,'ltx_tag_item')).map(render).join('').trim();
        const marker = name === 'ol' ? `${index++}. ` : '- ';
        return marker+body.replace(/\n/g,'\n'+' '.repeat(marker.length));
      }).join('\n')+'\n\n';
    }
    if (name === 'blockquote')return '\n\n'+content.trim().replace(/^/gm,'> ')+'\n\n';
    if (['p','section','figure','figcaption','div','li'].includes(name) || has(node,'ltx_creator') || has(node,'ltx_contact'))return '\n\n'+content.trim()+'\n\n';
    return content;
  };
  const markdown = render(article).replace(/\n[ \t]+\n/g,'\n\n').replace(/\n{3,}/g,'\n\n').trim().replace(new RegExp(codeMarker+'(\\d+)','g'),(_,index)=>codeBlocks[Number(index)] || '');
  if(!markdown || Buffer.byteLength(markdown)>2*1024*1024)throw new AppError(502,'PAPER_TOO_LARGE','论文正文为空或超过 2 MiB');
  return {name:`${title.slice(0,240)}.md`,markdown,resources:[],baseUrl:url,sourceUrl:url};
}

export async function fetchArxiv(url: string, signal?: AbortSignal, endpoint?: string) {
  const combined = signal ? AbortSignal.any([signal,AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000);
  let response: Response | undefined;
  let target = endpoint || url;
  try {
    for(let redirect = 0; redirect <= 3; redirect++) {
      response = await networkFetch(target,{signal:combined,redirect:'manual',headers:{Accept:'text/html'}});
      if (![301,302,303,307,308].includes(response.status)) break;
      const location=response.headers.get('location');await response.body?.cancel();
      if (!location || redirect === 3) throw new Error('redirect');
      const next = new URL(location,target);
      if (next.protocol !== 'https:' || next.hostname !== 'arxiv.org' || next.port || next.username || next.password || !next.pathname.startsWith('/html/')) throw new Error('redirect');
      target = next.href;
    }
  } catch { throw new AppError(502,'PAPER_FETCH_FAILED',combined.aborted ? '论文获取已取消或超时' : '无法获取 arXiv HTML 全文，请检查网络或代理，或切换导入方式'); }
  if (!response) throw new AppError(502,'NO_HTML','arXiv 没有返回正文');
  if (!response.ok) { await response.body?.cancel();throw new AppError(502,response.status===404 ? 'NO_HTML' : 'PAPER_FETCH_FAILED',response.status===404 ? '此论文没有可用的 arXiv HTML 全文，请在设置中切换为 InkToMd 转换' : `arXiv 返回 ${response.status}，请稍后再试`); }
  if (!response.headers.get('content-type')?.includes('text/html')) { await response.body?.cancel();throw new AppError(502,'NO_HTML','arXiv 未返回 HTML 全文，请在设置中切换为 InkToMd 转换'); }
  const reader=response.body?.getReader();if(!reader)throw new AppError(502,'NO_HTML','arXiv 没有返回正文');
  const chunks:Uint8Array[]=[];let size=0;
  try { while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>12*1024*1024)throw new AppError(502,'PAPER_TOO_LARGE','论文 HTML 超过 12 MiB');chunks.push(value);} }
  finally { await reader.cancel().catch(()=>{}); }
  return extractArxiv(Buffer.concat(chunks).toString('utf8'),endpoint ? url : target);
}
