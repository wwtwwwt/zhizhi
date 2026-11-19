# 09 · 文档导入

## 入口与消息

首页「想从哪里开始？」下方统一为「导入文档」。窗口采用上方Markdown、左下论文链接、右下其他文档转换的布局；其他文档引导至https://mineru.net/OpenSourceTools/Extractor（MinerU）转换后再导入，也可直接提问。导入成功创建独立会话，首条为已完成user消息，document_name保存文件名、document_source保存论文来源。

导入不创建generation、不调用LLM，首次打开定位文档开头。文档正文自动切块，可编辑、选择追问／笔记、继续主流对话；非图片块有分支后可重新解释。

## Markdown和本地图片

Electron通过原生文件选择器选择Markdown，自动读取其所在目录内实际引用的本地图片（含子目录）；真实路径检查阻止符号链接或`..`越出所选目录，不枚举或上传无关文件。单个Markdown的Web文件选择器没有相邻目录权限，因此Web预览按浏览器权限处理。仅在缺图时提示补选文件夹；包含单个Markdown的文件夹可自动选中文档。保留目录路径，处理相对路径、`..`和URL编码；平面选择仅在文件名唯一时匹配。缺失、冲突或非法资源在事务前拒绝，不创建半成品会话。

| 内容 | 支持与限制 |
|---|---|
| Markdown | UTF-8，正文最多2 MiB |
| 本地图片 | PNG／JPG／GIF／WebP／SVG，单图最多5 MiB，总计12 MiB |
| 上传资源列表 | API最多200项 |
| 远程图片 | 保留规范化HTTP(S)地址，依赖原站可用性 |
| 内嵌图片 | raster base64 data URL转本地资源；不接受任意data协议 |
| HTML／压缩包 | 不解析任意HTML布局，不自动解压资料包 |

AST解析引用式图片／链接，将定义解析为可独立渲染的引用。图片从段落、列表、格式或表格中提取为独立块，周围文字序列化保持格式；代码中的图片语法仍为代码。所有流共用渲染，图片失败显示占位。点击图片（或聚焦后Enter／空格）打开居中图片查看器，初始适配可用空间，提供25%–800%缩放；鼠标滚轮直接缩放（以鼠标位置为中心），触摸板双指平移、捏合连续缩放；通过wheel的ctrl／meta标记识别捏合，像素级横向／小步滚动识别双指平移（浏览器不提供设备类型，按事件特征区分），按住鼠标左键拖拽平移图片，松开停止；重置同时恢复缩放和居中位置。支持缩放按钮，关闭按钮、背景或Escape返回正文；原分支保持。

本地图片以原字节及MIME存document_resources，通过`GET /api/document-resources/:id`读取，设置nosniff及sandbox CSP，SVG只作img展示。资源随会话删除，并在块／版本删除后回收不再使用的图片。

resolve用AST移除展示图片，不展开document_resources，普通对话、冻结祖先、预算和重构一致处理。用户主动在输入框发送的图片附件仍进入模型请求。

## 论文导入方式

设置 → 通用 → 论文导入方式，可选「arXiv 官方 HTML」（默认）或「InkToMd 转换」，自动保存至现有preferences.paperImportMode，下一次导入生效；已有文章不变。导入窗口显示当前方式，保留同一个论文链接／ID入口。

### arXiv 官方 HTML

服务端直接GET官方`https://arxiv.org/html/论文ID`，不发送到第三方转换服务。接受新／旧格式ID及abs／pdf／html链接，保留版本号；非arXiv链接提示切换InkToMd。允许最多3次同站HTTPS HTML路径重定向，其他地址拒绝；超时120秒、HTML最多12MiB、生成Markdown最多2MiB，取消导入即取消获取。

`server/arxiv.ts`使用现有htmlparser2解析正文article.ltx_document，仅提取论文，不保留站点导航、脚本、样式及页脚。标题、作者、摘要、段落、列表、代码、参考文献及图注转为Markdown；MathML优先alttext／TeX annotation，转换为行内或独立LaTeX公式。公式布局表格合并其中的TeX片段为独立公式；数据表格转换为Markdown表格，跨行／跨列保留内容及空白占位，不复刻HTML合并单元格外观。一级表头沿用首行，复杂表格的精确布局可能与原文不同。

图片及链接按实际官方HTML地址解析为绝对地址，图片继续作为远程展示资源，不自动下载持久化、不会作为模型图片附件进入上下文。原始HTML不执行、不直接注入网页，导入结果复用现有Markdown白名单渲染、切块及图片查看器。缺少TeX注释的公式保留可读文字；不保证任意论文复杂排版与原网页逐像素一致。

404、摘要页或无论文article时明确提示没有可用HTML，可在设置手动切换InkToMd；不自动回退到第三方服务或PDF。

### InkToMd 转换

保留[InkToMd API](https://www.inktomd.com/api-docs)及[arXiv入口](https://www.inktomd.com/arxiv-to-markdown)。服务端POST `https://www.inktomd.com/api/convert-url`，JSON为`{ "url": "..." }`，读取返回markdown，不要求Key。支持公开论文链接及arXiv新／旧ID、abs／pdf／html链接。arXiv优先HTML，失败时尝试PDF；限流、大小超限及取消不触发PDF重试。

按标题生成文档名，移除arXiv站点导航和错误说明尾部。相对资源按实际全文地址解析；PDF返回无法定位的相对图片时拒绝，并提示下载Markdown与图片后本地导入。转换器未返回的图片不自动补齐。请求超时120秒，关闭窗口取消，代理跟随通用设置；此模式会将论文地址交给InkToMd。

## 验证与限制

自动化覆盖缺图回滚、资源持久化／删除、独立图片块、文档后续对话、图片不进入上下文，以及HTML优先、PDF回退、标题和限流处理。

转换接入曾在真实服务核查，但此处不承诺外部服务的实时可用性、额度、内容完整性或图片数量。无PDF完整性保证；自动化采用本机stub，不将转换成功推断为学习效果或LLM理解能力。

桌面文件选择通过受鉴权保护的`GET /api/documents/picker`探测能力，`POST`打开系统文件选择器，返回文档及找到的引用资源；不接受前端传入任意文件路径。未找到的图片由原导入校验统一提示；仍须点击导入才写入数据库。

其他文档的手动转换入口使用 [MinerU](https://mineru.net/OpenSourceTools/Extractor)，用户转换为 Markdown 后回来导入。论文链接根据通用设置选择官方HTML或InkToMd，代理跟随通用设置。

论文转换结果中，若InkToMd将内嵌图片截断为`data:image/png;base64...`等省略号占位，转换阶段移除无效图片引用并保留替代文字，避免网站LOGO阻止正文导入；仅处理这种明确的截断占位，不放宽普通Markdown导入的图片校验。正文远程图片照常保留。
