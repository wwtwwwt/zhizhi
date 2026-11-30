# 03 · 架构与技术选择

## 运行形态

当前为Electron桌面应用，并保留本机Web开发预览。两者共用页面、Express API、SQLite和模型adapter，桌面服务在主进程内运行，安全与打包见[12](12-electron.md)。Web预览：浏览器 → Express API → SQLite／模型 adapter。开发时 Vite 监听127.0.0.1:5173，`/api` 代理到3001；构建后 Express 同时提供 dist 与 API，默认监听127.0.0.1:3001。

浏览器不直接打开 SQLite，不直接调用外部模型；模型密钥只在本机服务读取。API 限制为本机应用来源，带 Origin 的请求检查允许的主机及端口，不作为公开代理或多用户服务器。

## 技术栈

| 层 | 当前使用 |
|---|---|
| 前端 | React 19、TypeScript、Vite、原生 CSS、Lucide 图标 |
| 本机服务 | Node.js 24、Express 5、Zod 输入校验 |
| 数据 | Node 内置 node:sqlite，server/schema.sql 初始化 |
| Markdown | unified、remark-parse／gfm／math／stringify，htmlparser2，KaTeX 公式 |
| 网络 | 原生 fetch 处理普通模型流；AI SDK Core及接口适配器处理联网与记忆工具循环；统一networkFetch处理模型、搜索、论文及更新请求；arxiv.ts解析官方HTML，documents.ts识别arXiv编号／DOI／链接并调用官方HTML解析 |
| 测试 | Vitest、临时 SQLite、本机 HTTP stub、Playwright |

## 模块与职责

| 位置 | 职责 |
|---|---|
| src/App.tsx | 侧栏、Conversation／MessageView／BlockView、选区、分支栈和重构预览 |
| src/SessionList.tsx | 两级文件夹、会话拖放归属／排序及分类操作 |
| src/client.ts | 可订阅状态、HTTP、SSE任务、流缓存与删除清理 |
| src/SendComposer.tsx | 主流／分支／选区共用输入及页面内草稿 |
| src/Markdown.tsx、selection.ts、StreamingMarkdown.tsx | 渲染、DOM选区桥接、Markdown复制和流式更新 |
| src/LinkViewer.tsx、shared/links.ts、electron/link-view.ts | 独立网页窗口、公开URL检查及隔离原生网页视图；不创建分支 |
| src/ReasoningPanel.tsx | 折叠思考摘要及临时计时 |
| server/memory.ts、memory-tools.ts | 全局主题文件、自动索引、版本／访问周期与四个循环工具 |
| src/MemorySettings.tsx | 主题自动保存编辑、删除、清空及来源管理 |
| src/SettingsPage.tsx、ModelManager.tsx | 设置分类、数据页和模型编辑 |
| src/WindowPanel.tsx、useCenteredResize.ts | 共用管理弹窗、窗口尺寸同步与记忆 |
| src/DocumentImport.tsx | 文件／论文导入入口 |
| shared/updates.ts、server/updates.ts | CI版本常量、语义版本比较、GitHub检查与尝试缓存 |
| server/app.ts | HTTP路由、校验、上游生成生命周期和SSE |
| server/store.ts、schema.sql | SQLite事务、节点／版本、上下文、重构及资源回收 |
| server/model-registry.ts、attachments.ts、documents.ts | 模型／密钥、消息附件、文档资源与转换 |
| server/providers/ | Chat Completions／Responses／Messages请求与事件适配、共用流式生命周期和固定模拟样本 |
| server/providers/agent.ts、server/web-search.ts、server/search-services.ts、server/search-config.ts | AI SDK轻量循环、DeepSeek／Tavily／Exa MCP搜索读取及供应商配置；本轮协议与网页缓存，不持久化执行记录 |
| src/SearchSettings.tsx、SearchProgressPanel.tsx、shared/search.ts | 搜索配置弹窗、当前生成查询状态和共用类型 |
| server/model-import.ts、model-connection.ts | 本机Claude Code／Codex配置解析及无密钥导入元数据、模型发现与可用性检测 |
| shared/ | 类型、Markdown AST／位置映射、预算估算、SSE解析和布局计算 |
| tests/ | 代码、协议、数据及无截图交互测试 |

## 状态与持久化

SQLite 是聊天、模型配置与偏好的权威数据源。前端按流ID缓存已加载消息，打开流时按需获取，不递归预载整个分支树。分支摘要由服务端查询，流式任务独立于弹窗挂载，关闭分支不停止生成。

前端保留当前弹窗栈、选区、菜单、页面内草稿及生成草稿。localStorage 只保存最近会话、上次模型、共享窗口尺寸及文件夹展开状态。刷新不恢复完整弹窗栈或输入草稿；网络断开结束模型流，服务重启恢复残留任务为 interrupted。

服务端与前端共用 Markdown 解析规则。规范选区为 UTF-16 半开范围，DOM文本片段映射到节点 selection_text；公式按原子长度处理。高亮在 AST 渲染阶段生成，不直接修改 React 管理的正文结构。原始 HTML 由 htmlparser2 转换为白名单 AST（shared/html.ts），仅输出允许的标签与结构属性，链接与图片仍按协议规则处理；不插入原始 HTML。

## 发布方向

GitHub tag触发Actions构建并上传Releases，正式下载产物为Windows x64／arm64安装包及macOS arm64 DMG。开发者签名、公证和自动安装更新后续处理；已有更新检查及手动下载引导。

现有dist仍依赖本机API，不能直接当作完整纯静态网页部署。PWA、云账号和同步未实现。
