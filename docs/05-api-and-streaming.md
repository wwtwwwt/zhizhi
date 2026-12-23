# 05 · API 与模型流

## HTTP约定

路径以 `/api` 开头，JSON 输入经 Zod 校验；错误结构为 `{ error: { code, message } }`。requestId 为 UUID，创建生成任务及笔记使用幂等重放，冲突返回409。API不返回密钥。

| 方法／路径 | 输入与行为 |
|---|---|
| GET /health | 本机服务健康状态 |
| GET／POST /sessions | 获取概览／用可选title新建会话和主流 |
| GET /sessions/:id/map | 当前可见版本可达的消息树、文本预览、分支路径、revision 和已有 annotations（groups 与 pendingIds），见15 |
| POST /sessions/:id/map/annotations | 手动生成或增量更新，提交 modelId、revision，成功保存并返回 groups。Accept 为 text/event-stream 时发送 progress、complete 或 error，详见15。版本过期、消息未完成或任务冲突返回 409，断开连接取消 |
| GET /sessions/:id/map/search?q=关键词 | 搜索可见完整正文及分支首节点引用，返回messageId和命中片段；正文块命中附带slotId／nodeId，仅引用命中附带quote=true；q最多200字符 |
| PATCH／DELETE /sessions/:id | 更新title／停止相关生成并删除会话 |
| GET／POST /folders、PATCH／DELETE /folders/:id | 查询／创建／重命名／删除分类，删除分类不删除会话 |
| POST /folders/:id/move、POST /sessions/:id/move | 文件夹层级／排序与会话归属／排序；详细字段见14 |
| GET /streams/:id | 消息、块、当前节点、可用版本、anchors、source、待完成重构 |
| GET /streams/:id/context | 估算已用预算，可选sourceNodeId截取祖先前缀 |
| POST /streams/:id/messages | text、requestId、可选modelId／attachments／webSearch（off或auto，默认off），保存问题与回复任务 |
| POST /messages/:id/reedit | 原子删除最新问答及相关分支并返回text、attachments、streamIds、parentStreamId；流须空闲。空AI移除后也接受最新user的ID以恢复原问题；拒绝过期恢复 |
| DELETE /messages/:id | 删除整条消息及相关分支，返回streamIds、parentStreamId |
| POST /branches | sourceNodeId、start、end、selectedText、requestId、kind及正文，原子创建分支 |
| DELETE /branches/:id | 删除分支树，返回streamIds、parentStreamId |
| PATCH /slots/:id/content | markdown、expectedActiveNodeId，编辑并重新切块 |
| POST /slots/:id/after | markdown、expectedActiveNodeId，在下方插入独立块 |
| DELETE /slots/:id | expectedActiveNodeId、必填scope（all／current），返回被删streamIds |
| PATCH /slots/:id/active-version | nodeId、expectedActiveNodeId，切版后返回ok；客户端重载流 |
| POST /nodes/:id/rewrites | requestId、可选modelId／webSearch（界面传目标流输入框所选模型及模式），捕获后代上下文并创建重构任务 |
| POST /rewrite-proposals/:id/accept | expectedActiveNodeId，采用候选 |
| POST /rewrite-proposals/:id/reject | 保留原文，拒绝候选 |
| GET /generations/:id/events | 启动queued任务并订阅SSE，单任务只执行一次 |
| POST /generations/:id/cancel | 停止任务并保存草稿 |
| GET /updates | 当前构建版本、上次检查、已知Release、available及错误；不请求外部网络 |
| POST /updates/check | manual布尔值默认false；开发构建不检查，自动检查受偏好与12小时间隔限制，手动可绕过 |
| GET／PUT /settings | 获取／部分更新通用偏好、fakeDelay |
| GET／PUT /search-settings | 获取provider／configured／configuredProviders；更新provider（deepseek／tavily／exa）、apiKey或clear，不返回密钥、不触发外部检测 |
| GET／POST /models | 获取模型列表／添加模型 |
| PUT／DELETE /models/:id | 更新／删除模型，包含apiType、可选authType、图片能力和参数；fake只允许更新fakeDelay且不可删除 |
| 模型切换 | 在输入框模型菜单中选择并保存上次选择到浏览器 localStorage |
| POST /models/import-sources | 自动读取Claude Code／Codex用户级配置，返回无密钥的导入来源元数据，no-store |
| POST /models/discover | baseUrl、apiType（默认chat）、可选authType／apiKey／configuredModelId／importSourceId，读取上游模型列表并处理分页 |
| POST /models/check | 同discover加model，发送简短测试请求，返回ok和输出参数建议outputParameter，不创建模型或聊天记录 |
| GET /attachments/:id | 返回主动发送的附件内容 |
| POST /documents/import | name、markdown、可选documentPath及resources，导入文档 |
| POST /documents/paper | url，识别arXiv ID／DOI／官方链接，直接读取官方HTML并导入 |
| GET /document-resources/:id | 返回展示图片，设置nosniff及sandbox CSP |
| GET／DELETE /storage | 存储统计／以confirm=DELETE_ALL_DATA全量清除 |
| POST /fake/v1/chat/completions | 内置模拟端点，使用messages、stream和专用__fake字段 |

发送消息允许仅附件输入。分支kind默认question：问题放question，可携带模型和附件；kind=note必须以question提交非空笔记，不创建generation，返回streamId和branch。追问返回generationId、streamId、messageId、questionMessageId及branch。普通回复同样返回questionMessageId，以便在空回答被清理后准确恢复原问题，避免停止与订阅的时序竞争。模型和文档字段详见[08](08-models-and-attachments.md)与[09](09-document-import.md)。

流中anchor的preview包含question／answer／status，来自首条用户与AI消息当前可见块，纯文本各截取最多180字符。source带parent_stream_id供结束后刷新父流摘要；预览不进入模型上下文。

## 生成与SSE

创建任务为queued；首次订阅events启动，上游执行时标streaming。每流同一时刻最多一个未结束生成；其他流独立。重复执行同一任务返回冲突。

| 事件 | JSON data |
|---|---|
| start | generationId、kind |
| reasoning | text，服务商公开输出的思考摘要增量 |
| delta | text，正文增量 |
| search-progress | activities（工具、输入、状态、可选错误）、sources（编号、标题、URL）；仅当前生成，不落库 |
| complete | generationId、messageId；重构为proposalId、candidateNodeId |
| error | code、message |

complete只在数据库提交成功后发送。异常断流不能当完成；停止、错误和断连保存终态及草稿。任务完成时，前端同时替换持久化流并移除流式job，防止定稿正文与草稿同时出现。服务端约250ms节流保存正文草稿，终态立即保存。

SSE解析支持跨chunk UTF-8、CRLF、多行data、注释和多个事件；网络chunk不等于完整事件。关闭弹窗保留全局生成连接；离开页面／刷新断连会中断任务，不支持断点续传。普通回复手动停止时将已生成正文切块并纳入后续上下文，保留stopped状态；停止接口读取内存中的最新正文，避免遗漏尚未周期落库的末尾。失败／意外中断也切块已有正文并纳入上下文。无块的终态消息自动清理，前端停止／失败toast可恢复最新问题。重构停止不创建部分候选。不提供重试操作，用户可在底部继续提问。

## 三种生成协议

生成快照为 `{ modelConfig }`，密钥按模型ID在执行时读取。apiType选择chat／responses／messages，默认chat；`providers/protocol.ts`转换统一上下文及输出上限参数，本地预算context_length不发上游。

| 协议 | 路径及认证 | 正文／思考增量 | 完成标志 |
|---|---|---|---|
| Chat Completions | Base URL + /chat/completions，Bearer | choices[0].delta.content／reasoning_content | [DONE] |
| Responses | Base URL + /responses，Bearer | response.output_text.delta（含refusal.delta）／reasoning_summary_text.delta | response.completed |
| Anthropic Messages | Base URL + /v1/messages（已有/v1不重复），x-api-key或Bearer，附anthropic-version | content_block_delta中的text_delta／thinking_delta | message_stop |

Responses使用完整input及store=false，不依赖服务端会话。Messages将system从消息数组分离，图片转换为source。统一事件包含正文、思考、完成及协议metadata，关闭联网时生成只保存正文／思考，不执行工具调用。自动模式改由AI SDK Core执行联网循环，仍复用同一SSE、取消及收尾，见[16](16-agent-search.md)。工具结果和协议附加数据不落库。非SSE、错误JSON、错误事件、提前断连均进入错误路径；Responses incomplete按未完成处理，已有正文仍按现有错误流程保存切块。无块终态消息按共用规则清理。关闭联网时等待响应和事件间空闲超时为60秒；自动模式执行本轮3分钟及工具30秒限制；用户停止会abort上游，不自动重试或降级模拟模型。带密钥请求拒绝重定向，避免将凭据转发到另一地址。

模型列表超时20秒；分页按has_more及游标读取，最多100页，超出时明确报错并允许手动输入，不静默截断。连接／检测请求会在客户端断开时取消。可用性测试上限256 token、总超时60秒，可能计费；仅当Chat服务明确拒绝max_tokens并要求max_completion_tokens时，以后一参数重新检测，返回建议供新模型保存。普通对话不自动进行这种参数重试。导入id只在服务端解析密钥，绑定原地址、协议及认证方式；不随模型配置持久化。

fake经loopback调用内置端点，复用相同adapter和SSE解析器。固定样本覆盖Markdown、公式、分支与重构；先输出明确模拟的reasoning_content，再正文。默认间隔30ms，支持中途error／disconnect测试场景，不访问外部模型。当前输入框模型选择显示所选模型，无额外常驻状态灯。

## 错误与边界

400为无效输入、模型配置或预算问题；404为资源不存在；409为选区重叠、忙状态、版本或请求冲突；422为选区／公式校验或空笔记；502为上游和协议错误，504为模型等待超时。具体以错误code和message为准。

API面向本机应用，不支持任意跨域访问。模型协议已在本机stub验证；没有用真实外部模型做端到端验证，不保证每家供应商支持全部可选参数。

`DELETE /api/messages/:id`删除整条消息及其版本分支，返回`{streamIds,parentStreamId}`；生成中的流拒绝删除，客户端清除已删流缓存并重新读取父流。`DELETE /api/slots/:id`的scope支持all／current／history，history保留当前版本。

模型用量统计：`GET /usage?days=30|90|365` 或 `GET /usage?year=YYYY` 查询按日和模型聚合，并返回有记录的年份。`PUT /usage` 提交 `{enabled}` 切换统计，关闭需附 `confirmClear:true`。生成流及联网循环内部读取服务商 usage，详情见[17](17-model-usage.md)。

`POST /api/models/:id/copy`直接复制模型完整配置和服务端密钥，返回不含密钥的新模型；副本名称自动避重，不发起外部模型请求，固定模拟模型禁止复制。

流响应的anchor.size提供{messages,branches}，为当前可见版本下整棵分支树规模；branchSizes按streamId携带同会话规模索引，供客户端刷新祖先侧栏提示，不持久化。

记忆管理接口、文件revision及epoch规则见[18](18-memory.md)。生成settings_json增加memoryEnabled／memoryEpoch快照；memory-progress SSE仅保留本轮已读取／更新／删除的轻量状态，不把运行时记忆正文及工具协议写入原context_json。联网或记忆任一启用即进入同一AI SDK循环。

主文档通过GET／PUT /api/memory/main维护，revision冲突处理与主题相同。memory_update的topicId="main"使用content更新完整Markdown；主题category和条目section不再是固定枚举。主正文完整常驻，只有子主题索引可按相关性省略。

GET /api/streams/:id的每条message增加usage（无记录为null），提供所属generation的requests、reportedRequests、input、output、total、inputReportedRequests、outputReportedRequests。生成结束沿现有流刷新展示，无额外模型请求。PUT /api/settings支持showMessageTokens:boolean，默认false；控制展示和原始请求缓存，数值采集仍由统计开关管理。关闭/api/usage统计同时清除generation中的用量元数据，已开始请求的旧回调受usage-state周期保护。

GET /api/messages/:id/requests/status 返回此消息的缓存请求数，用于在 Token 浮窗中按需显示详情入口。GET /api/messages/:id/requests 按实际请求顺序返回 sequence、api、分类后的 input 与 output、usage 及已报告的 reasoningTokens。仅在该轮同时开启 showMessageTokens 和统计时捕获。最近 10 条消息共用进程内缓存，重启、关闭任一开关或删除消息时清理。接口沿用本机鉴权与 Origin 检查、Cache-Control:no-store。详情数据不落盘，见17。
