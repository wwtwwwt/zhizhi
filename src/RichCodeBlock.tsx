import { useEffect, useLayoutEffect, useId, useState, useRef, useCallback } from 'react';
import { Eye, EyeOff, Copy, Minus, Plus, RotateCcw, Maximize2 } from 'lucide-react';
import DOMPurify from 'dompurify';
import { useAppState, notify } from './client';
import { ImageViewer } from './ImageViewer';

export function RichCodeBlock({language, value, children, streaming}: {language?: string | null; value: string; children: React.ReactNode; streaming: boolean}) {
  const {settings} = useAppState();
  const lang = (language || 'text').split(/\s/)[0].toLowerCase();
  const supported = ['mermaid','svg','html'].includes(lang);
  const allowed = supported && (lang !== 'html' || settings?.htmlPreview !== false);
  const [source, setSource] = useState(false);
  const tools=useRef<HTMLDivElement>(null), block=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const element=tools.current;if(!element)return;
    const update=()=>block.current?.style.setProperty('--code-tools-width',`${Math.ceil(element.getBoundingClientRect().width)+22}px`);
    const observer=new ResizeObserver(update);observer.observe(element);update();return()=>observer.disconnect();
  },[]);
  return <div className="rich-code-block" ref={block}>
    <div className="code-block-tools" ref={tools} data-selection-ignore="" contentEditable={false} onMouseDown={e=>e.stopPropagation()} onMouseUp={e=>e.stopPropagation()}><span>{lang}</span><button type="button" aria-label="复制全部代码" title="复制全部代码" onClick={event=>{event.stopPropagation();void navigator.clipboard.writeText(value).then(()=>notify('代码已复制')).catch(()=>notify('复制失败'));}}><Copy size={14}/></button>{supported && <button type="button" disabled={!allowed} aria-label={source ? '预览代码块' : '查看代码块源码'} title={!allowed ? 'HTML 预览已在安全性设置中关闭' : source ? '预览' : '源码'} aria-pressed={!source && allowed} onClick={e=>{e.stopPropagation();setSource(!source);}}>{source ? <Eye size={14}/> : <EyeOff size={14}/>}</button>}</div>
    {allowed && !source ? <CodePreview language={lang} value={value} streaming={streaming} fallback={<pre><code>{children}</code></pre>}/> : <pre><code>{children}</code></pre>}
  </div>;
}

function useDark() {
  const [dark,setDark] = useState(typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark');
  useEffect(()=>{const observer=new MutationObserver(()=>setDark(document.documentElement.dataset.theme === 'dark'));observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});return ()=>observer.disconnect();},[]);
  return dark;
}
function CodePreview({language,value,streaming,fallback}: {language:string;value:string;streaming:boolean;fallback:React.ReactNode}) {
  const dark=useDark(), id=useId().replace(/:/g,'');
  const [result,setResult]=useState<{key:string;url?:string;width?:number;height?:number;html?:string;error?:boolean}>();
  const key=`${language}:${dark}:${value}`;
  useEffect(()=>{
    let active=true;
    const timer=setTimeout(()=>void (async()=>{
      try {
        if(language==='html') {
          const html=DOMPurify.sanitize(value,{WHOLE_DOCUMENT:true,FORBID_TAGS:['script','iframe','object','embed','form','base','meta','link'],FORBID_ATTR:['autofocus','srcset','href','action','formaction']});
          if(active)setResult({key,html});return;
        }
        let svg=value;
        if(language==='mermaid') {
          const {default:mermaid}=await import('mermaid');
          mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'base',suppressErrorRendering:true,htmlLabels:false,flowchart:{htmlLabels:false},themeVariables:{darkMode:dark,fontFamily:'-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',fontSize:'15px',background:dark?'#202020':'#fcfcfc',primaryColor:dark?'#303030':'#f3f3f3',primaryTextColor:dark?'#dedede':'#303030',primaryBorderColor:dark?'#777777':'#aaaaaa',lineColor:dark?'#999999':'#777777',secondaryColor:dark?'#383838':'#e9e9e9',tertiaryColor:dark?'#272727':'#fafafa'}});
          // Keep the app's theme and strict mode instead of accepting per-diagram config.
          const diagram=value.replace(/^---\s*\n[\s\S]*?\n---\s*\n/, '').replace(/%%\{[\s\S]*?\}%%/g,'');
          svg=(await mermaid.render(`diagram-${id}-${crypto.randomUUID()}`,diagram)).svg;
        }
        const clean=DOMPurify.sanitize(svg,{USE_PROFILES:{svg:true,svgFilters:true},FORBID_TAGS:['foreignObject'],FORBID_ATTR:['href','xlink:href']});
        const doc=new DOMParser().parseFromString(clean,'image/svg+xml');
        if(doc.documentElement.localName!=='svg'||doc.querySelector('parsererror'))throw new Error('invalid SVG');
        const root=doc.documentElement as unknown as SVGSVGElement;
        const box=root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
        const width=box?.length===4 && box[2]>0?box[2]:parseFloat(root.getAttribute('width') || '') || 300;
        const height=box?.length===4 && box[3]>0?box[3]:parseFloat(root.getAttribute('height') || '') || 150;
        // Percentage dimensions otherwise give SVG images a browser-dependent
        // intrinsic size, which can magnify tall Mermaid diagrams dramatically.
        root.setAttribute('width',String(width));root.setAttribute('height',String(height));
        root.style.removeProperty('width');root.style.removeProperty('height');root.style.removeProperty('max-width');
        if(language==='mermaid')root.style.backgroundColor=dark?'#202020':'#fcfcfc';
        const normalized=new XMLSerializer().serializeToString(root);
        if(active)setResult({key,width,height,url:`data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`});
      }catch{if(active)setResult({key,error:true});}
    })(),streaming?450:0);
    return ()=>{active=false;clearTimeout(timer);};
  },[key,language,value,dark,id,streaming]);
  if(result?.key!==key || result.error) return <>{result?.key===key && !streaming && <span className="code-preview-note" data-selection-ignore="">暂时无法预览，请检查源码。</span>}{fallback}</>;
  if(result.url)return <DiagramPreview key={key} url={result.url} width={result.width!} height={result.height!} alt={language==='mermaid'?'Mermaid 图表':'SVG 图形'}/>;
  const csp="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'";
  const html=`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"><style>:root{color-scheme:${dark?'dark':'light'}}body{margin:16px;background:${dark?'#202020':'#fcfcfc'};color:${dark?'#dedede':'#303030'};font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}img,svg{max-width:100%}</style></head><body>${result.html || ''}</body></html>`;
  return <iframe className="html-code-preview" title="HTML 预览" sandbox="" referrerPolicy="no-referrer" srcDoc={html}/>;
}


function DiagramPreview({url,width,height,alt}:{url:string;width:number;height:number;alt:string}) {
  const area=useRef<HTMLDivElement>(null);
  const [fit,setFit]=useState(1),[zoom,setZoom]=useState(1),[viewing,setViewing]=useState(false);
  const close=useCallback(()=>setViewing(false),[]);
  useLayoutEffect(()=>{
    const element=area.current;if(!element)return;
    const update=()=>setFit(Math.min(1,Math.max(1,element.clientWidth-32)/width,Math.max(160,Math.min(420,innerHeight*.55))/height));
    const observer=new ResizeObserver(update);observer.observe(element);window.addEventListener('resize',update);update();
    return()=>{observer.disconnect();window.removeEventListener('resize',update);};
  },[width,height]);
  const adjust=(factor:number)=>setZoom(value=>Math.max(.25,Math.min(4,value*factor)));
  return <div className="code-visual-preview" ref={area}>
    <div className="diagram-controls" data-selection-ignore="" role="group" aria-label="图表显示" onMouseDown={event=>event.stopPropagation()} onMouseUp={event=>event.stopPropagation()}>
      <button type="button" aria-label="缩小图表" title="缩小" disabled={zoom<=.25} onClick={()=>adjust(1/1.25)}><Minus size={13}/></button>
      <output aria-label="图表缩放比例">{Math.round(zoom*100)}%</output>
      <button type="button" aria-label="放大图表" title="放大" disabled={zoom>=4} onClick={()=>adjust(1.25)}><Plus size={13}/></button>
      <button type="button" aria-label="重置图表缩放" title="适应大小" onClick={()=>setZoom(1)}><RotateCcw size={13}/></button>
      <button type="button" aria-label="全屏预览图表" title="全屏预览" onClick={()=>setViewing(true)}><Maximize2 size={13}/></button>
    </div>
    <div className="diagram-scroll"><img src={url} alt={alt} style={{width:width*fit*zoom,height:height*fit*zoom}} tabIndex={0} role="button" title="点击全屏预览" onClick={event=>{event.stopPropagation();setViewing(true);}} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();setViewing(true);}}}/></div>
    {viewing && <ImageViewer url={url} alt={alt} onClose={close}/>}
  </div>;
}
