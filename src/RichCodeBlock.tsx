import { useEffect, useId, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import DOMPurify from 'dompurify';
import { useAppState } from './client';

export function RichCodeBlock({language, value, children, streaming}: {language?: string | null; value: string; children: React.ReactNode; streaming: boolean}) {
  const {settings} = useAppState();
  const lang = (language || 'text').split(/\s/)[0].toLowerCase();
  const supported = ['mermaid','svg','html'].includes(lang);
  const allowed = supported && (lang !== 'html' || settings?.htmlPreview !== false);
  const [source, setSource] = useState(false);
  return <div className="rich-code-block">
    <div className="code-block-tools" contentEditable={false} onMouseDown={e=>e.stopPropagation()} onMouseUp={e=>e.stopPropagation()}><span>{lang}</span>{supported && <button type="button" disabled={!allowed} aria-label={source ? '预览代码块' : '查看代码块源码'} title={!allowed ? 'HTML 预览已在安全性设置中关闭' : source ? '预览' : '源码'} aria-pressed={!source && allowed} onClick={e=>{e.stopPropagation();setSource(!source);}}>{source ? <Eye size={14}/> : <EyeOff size={14}/>}</button>}</div>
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
  const [result,setResult]=useState<{key:string;url?:string;html?:string;error?:boolean}>();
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
        if(active)setResult({key,url:`data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`});
      }catch{if(active)setResult({key,error:true});}
    })(),streaming?450:0);
    return ()=>{active=false;clearTimeout(timer);};
  },[key,language,value,dark,id,streaming]);
  if(result?.key!==key || result.error) return <>{result?.key===key && !streaming && <span className="code-preview-note">暂时无法预览，请检查源码。</span>}{fallback}</>;
  if(result.url)return <div className="code-visual-preview"><img src={result.url} alt={language==='mermaid'?'Mermaid 图表':'SVG 图形'}/></div>;
  const csp="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'";
  const html=`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"><style>:root{color-scheme:${dark?'dark':'light'}}body{margin:16px;background:${dark?'#202020':'#fcfcfc'};color:${dark?'#dedede':'#303030'};font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}img,svg{max-width:100%}</style></head><body>${result.html || ''}</body></html>`;
  return <iframe className="html-code-preview" title="HTML 预览" sandbox="" referrerPolicy="no-referrer" srcDoc={html}/>;
}
