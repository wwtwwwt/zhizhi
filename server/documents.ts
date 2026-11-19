import { fetchArxiv } from './arxiv';
import { randomUUID } from 'node:crypto';
import { AppError, type Store } from './store';
import { nodeTree, parseTree, printTree, splitMarkdown } from '../shared/markdown';
import { imageNodes, resourcePath, safeImageUrl, visitAst, type DocumentImport } from '../shared/documents';

const maxMarkdown = 2 * 1024 * 1024, maxImages = 12 * 1024 * 1024;
function imageMime(data: Buffer) {
  if (data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a/.test(data.subarray(0,6).toString())) return 'image/gif';
  if (data.subarray(0,4).toString() === 'RIFF' && data.subarray(8,12).toString() === 'WEBP') return 'image/webp';
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(data.toString('utf8'))) return 'image/svg+xml';
  throw new AppError(400, 'INVALID_RESOURCE', '图片资源需要为 PNG、JPG、GIF、WebP 或 SVG');
}
export function importDocument(store: Store, input: DocumentImport) {
  const name = input.name.trim();
  if (!name || name.length > 250 || !input.markdown.trim() || Buffer.byteLength(input.markdown) > maxMarkdown) throw new AppError(400, 'INVALID_DOCUMENT', '文档名称无效、内容为空或超过 2 MiB');
  const files = new Map<string, { id: string; path: string; mime: string; data: Buffer }>(); let total = 0;
  for (const f of input.resources) {
    const path = resourcePath(f.path); if (!path || files.has(path) || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.data)) throw new AppError(400, 'INVALID_RESOURCE', '图片资源路径重复或编码无效');
    const data = Buffer.from(f.data,'base64'); total += data.length;
    if (data.length > 5 * 1024 * 1024 || total > maxImages) throw new AppError(400, 'RESOURCE_LIMIT', '单张图片最多 5 MiB，总计最多 12 MiB');
    files.set(path, { id: randomUUID(), path, mime: imageMime(data), data });
  }
  const used = new Set<string>(), missing = new Set<string>();
  const tree = parseTree(input.markdown);
  visitAst(tree, n => {
    if (n.type === 'imageReference') throw new AppError(400,'MISSING_RESOURCES',`图片引用缺少定义：${n.identifier}`);
    if (n.type === 'image') {
      const url = n.url || '';
      if (/^data:/i.test(url)) {
        const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(url);
        if (!match) throw new AppError(400, 'INVALID_RESOURCE', '不支持此内嵌图片格式');
        const data = Buffer.from(match[2], 'base64'); total += data.length;
        if (data.length > 5 * 1024 * 1024 || total > maxImages) throw new AppError(400, 'RESOURCE_LIMIT', '图片资源过大');
        const path = `embedded-${files.size}`, file = { id: randomUUID(), path, mime: imageMime(data), data };
        files.set(path,file); used.add(path); n.url = `/api/document-resources/${file.id}`;
      } else if (/^https?:\/\//i.test(url)) { /* Keep externally hosted image references. */ }
      else if (/^[a-z][a-z\d+.-]*:/i.test(url)) throw new AppError(400, 'INVALID_RESOURCE', '图片引用协议不受支持');
      else if (input.baseUrl) {
        n.url = new URL(url, input.baseUrl).href;
        if (!safeImageUrl(n.url)) throw new AppError(400,'INVALID_RESOURCE','图片地址无效');
      } else {
        const parent = input.documentPath?.includes('/') ? input.documentPath.slice(0,input.documentPath.lastIndexOf('/')+1) : '';
        const path = resourcePath(parent+url), file = files.get(path);
        if (!file) missing.add(url); else { used.add(path); n.url = `/api/document-resources/${file.id}`; }
      }
    } else if (n.type === 'link' && n.url && input.baseUrl) {
      try { n.url = new URL(n.url,input.baseUrl).href; } catch { /* Invalid links remain non-clickable. */ }
    }
  });
  if (missing.size) throw new AppError(400, 'MISSING_RESOURCES', `缺少图片资源：${[...missing].slice(0,8).join('、')}。请补选图片或包含它们的文件夹。`);
  tree.children = tree.children?.filter(n => n.type !== 'definition');
  const markdown = printTree(tree);
  if (!splitMarkdown(markdown).length) throw new AppError(400,'INVALID_DOCUMENT','文档没有可显示的内容');
  return store.tx(() => {
    const sid = randomUUID(), root = randomUUID(), mid = randomUUID(), time = new Date().toISOString();
    store.run('INSERT INTO sessions VALUES(?,?,?,?)',sid,name.slice(0,120),time,time);
    store.run("INSERT INTO streams VALUES(?,?,'root','[]')",root,sid);
    store.run("INSERT INTO messages(id,stream_id,ordinal,role,status,document_name,document_source) VALUES(?,?,0,'user','complete',?,?)",mid,root,name,input.sourceUrl || null);
    store.finalizeMessage(mid,markdown);
    for (const path of used) { const f = files.get(path)!; store.run('INSERT INTO document_resources VALUES(?,?,?,?,?)', f.id,mid,path,f.mime,f.data); }
    return { id: sid, title: name.slice(0,120), root_stream_id: root, updated_at: time };
  });
}

// Resolve supported identifiers locally; never follow arbitrary DOI or article URLs.
export function paperUrl(value: string) {
  const invalid = () => new AppError(400,'INVALID_URL','请输入有效的 arXiv ID、arXiv DOI 或官方论文链接（仅支持 arXiv）');
  let input = value.trim();
  if (!input || input.length > 2048) throw invalid();
  input = input.replace(/^doi:\s*/i,'');
  if (/^(?:(?:www|export)\.)?arxiv\.org\//i.test(input) || /^(?:dx\.)?doi\.org\//i.test(input)) input = 'https://' + input;
  if (/^https?:\/\//i.test(input)) {
    let url: URL; try { url = new URL(input); } catch { throw invalid(); }
    if (url.username || url.password || url.port) throw invalid();
    try {
      if (['doi.org','dx.doi.org'].includes(url.hostname.toLowerCase())) input = decodeURIComponent(url.pathname.slice(1));
      else if (/^(?:(?:www|export)\.)?arxiv\.org$/i.test(url.hostname)) {
        const path = decodeURIComponent(url.pathname);
        const match = /^\/(?:abs|pdf|html|format|e-print)\/(.+?)\/?$/i.exec(path);
        if (!match) throw invalid(); input = match[1].replace(/\.pdf$/i,'');
      } else throw invalid();
    } catch { throw invalid(); }
  }
  input = input.replace(/^10\.48550\/arxiv\./i,'').replace(/^arxiv:\s*/i,'');
  if (!/^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v[1-9]\d*)?$/i.test(input)) throw invalid();
  return `https://arxiv.org/html/${input.replace(/V(?=\d+$)/,'v')}`;
}
export async function convertPaper(value: string, endpoint?: string, signal?: AbortSignal) {
  const url = paperUrl(value);
  return { ...await fetchArxiv(url,signal,endpoint), sourceUrl: value };
}
