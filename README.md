# uTools AI 助手

一个轻量的 uTools 文本聊天插件。可以配置多个模型供应商、为助手设置固定系统提示词与默认模型参数，并在每个聊天中独立选择模型和参数。

## 开发与安装

开发环境需要 Node.js 22.12+；插件的 preload 只使用 Node.js 16 支持的原生 API。界面使用 Vue 3、TypeScript 和 Vite，运行时无需额外服务器。

```sh
npm ci
npm run dev
npm test
npm run build
```

浏览器开发地址由 Vite 输出。浏览器仅用于界面预览，数据保留在内存，刷新后清空；不能保存真实 API Key，也不会发送模型请求。

在 uTools 中使用：

1. 运行 `npm run build`。
2. 打开 uTools 的「开发者工具」，新建一个插件项目。
3. 选择本项目 **`dist/plugin.json`**，进入开发运行。
4. 输入指令「AI 助手」（或「AI 聊天」「模型对话」），点击「模型供应商」添加服务和模型。
5. 在「编辑助手」中选择默认模型，或在聊天输入框底部选择模型，然后发送消息。

修改代码后重新构建，并在开发者工具中重新加载插件。需要离线安装包时，通过开发者工具的「打包」操作填写版本并生成 **UPXS**，版本号需与 `package.json` 一致；可设置 `PLUGIN_VERSION=x.y.z npm run build` 提前核对。构建目录并不是 UPXS 安装包。

## 配置模型供应商

每个供应商包含名称、API 根地址、协议、可选 API Key 和手动维护的模型列表。模型 ID 使用供应商提供的真实值，显示名称可以自由设置。模型列表不会自动访问远端获取。

API 根地址示例：`https://api.example.com/v1`。插件保留路径前缀并追加 `/responses` 或 `/chat/completions`，不要在根地址中重复填写这两个末端路径。支持 HTTP 本地服务与 HTTPS 服务，遵循系统正常证书校验；不自动跟随重定向或重试请求。

- **Responses（默认）**：使用 `instructions` 和 `input`；最大输出长度为 `max_output_tokens`；设置 `store: false`，不使用服务端会话链。`store: false` 不是对第三方供应商数据保留行为的保证。
- **Chat Completions**：使用含系统消息的 `messages`；最大输出长度默认使用 `max_completion_tokens`，旧兼容服务可显式选择 `max_tokens`，不会同时发送两个字段。
- API Key 留空支持无需认证的本地服务。编辑已有供应商时，留空保持原密钥；勾选「清除已保存密钥」才会移除它。
- 保存前可点击「测试连接」：用表单中第一个已填写的模型发送一次最小非流式请求（Responses 上限 16 Token、Chat Completions 上限 1 Token，不携带自定义参数），只验证根地址、协议、密钥与模型可用性，不保存配置，也不写入聊天记录。测试中修改表单或切换供应商会丢弃旧结果；错误信息会隐藏 API Key。
- 删除仍被助手或聊天引用的供应商时，可把引用迁移到其他供应商的模型，或清空模型稍后手动选择。正在生成回复时不能修改或删除该供应商。

## 助手与聊天

助手包含名称、Emoji 头像、系统提示词、默认模型和默认模型参数（在编辑助手弹窗的「默认模型参数」中展开设置）。头像在编辑助手弹窗的名称左侧选择，内置约 160 个单码位系统 Emoji，支持分类、中文名搜索和最近使用；旧助手没有头像时显示默认 ✨。侧栏与空态展示当前助手的头像，切换助手即变化，头像不写入聊天快照。新建聊天会保存提示词快照、默认模型及一份默认参数；修改助手只影响以后新建的聊天，已有聊天保持不变。未创建聊天时输入区直接显示并采用助手默认参数。聊天顶部可以查看该聊天实际使用的系统提示词。

聊天支持新建、重命名、删除、模型切换、Markdown 和代码块复制。Enter 发送，Shift + Enter 换行；中文输入法确认候选文字时不会发送消息。每个聊天可进行一个请求，不同聊天可以同时生成。切换聊天或隐藏 uTools 不会停止原聊天的生成；点击「停止」会断开底层 HTTP 请求。

侧栏支持按聊天标题和消息内容搜索，命中内容的消息会显示摘要；每个聊天的操作菜单提供重命名、查看该聊天的系统提示词和删除。长聊天默认只渲染最近 30 条消息，点击顶部「加载更早的消息」按页展开并保持当前滚动位置。输入框草稿保存在本机浏览器存储中，切换聊天或重启插件后仍在，发送或删除聊天后清除；草稿只保存在当前设备，不参与 uTools 云端同步。

只有最后一次未完成的回复可以重试，重试复用原用户提问并替换失败的助手回复。若插件进程中途结束，已保存的提问会恢复为可重试状态；尚未落库的流式片段可能丢失。

## 聊天参数

| 参数           | 默认值   | 自定义行为                                                     |
| -------------- | -------- | -------------------------------------------------------------- |
| 模型温度       | 模型默认 | `0–2`，发送为 `temperature`                                    |
| Top-P          | 模型默认 | `0–1`，发送为 `top_p`                                          |
| 最大 Token 数  | 模型默认 | Responses 为 ≥16 的整数；Chat 为正整数；部分模型计入推理 Token |
| 流式输出       | 开启     | 逐步显示文本；关闭时等待完整响应                               |
| 保留最近消息数 | 不限制   | 空值不限，0 不带历史，正整数 N 保留最近 N 条历史消息           |

前三项关闭自定义开关时，完全省略请求字段，不传 `null`。参数属于聊天，切换模型会保留参数，从下一次发送起生效，正在进行的请求保持原配置。助手的默认参数只作为新聊天的初始值，在聊天里修改参数不会改回助手默认，也不影响其他聊天。

每条用户或助手消息各计一条。系统提示词和本次输入不计入历史数量，始终保留。失败、拒绝、停止或截断的轮次不进入后续上下文。奇数 N 允许从一条助手消息开始，不额外按轮次向上取整。上下文裁剪不删除本地记录，也不自动做摘要；超出模型上下文窗口时请降低历史数量。

部分模型不支持温度或 Top-P 等参数。插件显示供应商原始错误及参数提示，不会自动移除参数、改协议或重发可能计费的请求。

## 数据与网络边界

- 供应商、助手、聊天、消息分别存入 uTools 数据库，使用版本号更新文档。消息文档按会话分键（`simple-ai/message/<会话ID>/<消息ID>`），启动时只读取供应商、助手和聊天，消息在打开对应聊天时按需加载；旧版平铺消息文档在首次读取时自动迁移并写入标记；搜索时按需扫描消息文档生成摘要。删除聊天会按会话前缀清理消息文档。是否同步到云端及其他设备由用户的 uTools 数据同步设置决定。
- API Key 仅交给 `dbCryptoStorage` 加密保存，不进入普通配置、聊天记录或构建产物。加密 API 不可用时会明确报错，不回退到明文存储。加密密钥只保存在本机，不随 uTools 数据同步到其他设备；换机后如供应商标记了已保存密钥却取不到本机密钥，会在「模型供应商」中提示重新填写，补填前发送消息会提示先填写密钥；仅修改其他配置并保存不会清除「已保存密钥」标记。
- 请求仅发送到当前选定的供应商地址，携带聊天提示词、选定历史、本次输入与模型参数。网络由 preload 的原生 `http/https` 执行，未接入 uTools 自带 AI 服务。
- 流式增量仅更新内存，在用户发送、生成完成、停止、失败和配置保存时落库。写入失败显示「尚未保存」及重试按钮，保留内存文本。
- 为满足 uTools 单文档不超过 1 MB 的限制，单条记录写入前检查 950,000 字节上限。超限会保留内存内容并提示复制备份，不静默裁剪。HTTP 响应限制为 16 MiB，无有效进展超时为 90 秒；流式请求的心跳注释不会延长等待。未收到完成事件时保留已生成文本并显示错误，不将其误标为成功。
- Markdown 不执行原始 HTML，不自动加载远端图片；仅允许 HTTP(S)/邮件链接，由用户点击后打开。界面资源全部随插件打包。
- 删除操作有确认提示；删除助手会级联删除其聊天与消息，至少保留一个助手。

## 验证与结构

```sh
npm run typecheck
npm test
npm run build
```

测试使用 Vitest、Vue Test Utils、模拟 uTools 数据库以及本地 HTTP/SSE 服务，不依赖真实模型或 API Key。覆盖两种协议的流式与非流式、UTF-8 分片、多行 SSE、参数映射、上下文裁剪、取消、超时、拒绝、断流、重试、快照、重启恢复、密钥隔离、连接测试、消息按会话存储与迁移、搜索摘要、草稿持久化、消息分页、助手默认参数、Emoji 头像和界面配置流程。

`npm test` 还会运行独立的 preload 兼容回归，在浏览器全局 `URL` 环境中验证原生 HTTP/HTTPS 请求构造，以及双协议的流式和非流式请求。preload 必须显式使用 `node:url`，避免 Node.js 16 将浏览器 URL 对象误判为请求配置。安装开发依赖后，也可使用实际 Node.js 16 复核：

```sh
npm exec --yes --package=node@16.20.2 -- node tests/preload-runtime.cjs
```

- `src/`：界面、聊天状态、上下文与参数合同。
- `public/preload.js`、`public/lib/`：原生网络、协议解析、存储桥接。
- `tests/`：回归测试及测试桩。
- `scripts/verify-build.mjs`：检查入口资源、相对路径及 preload 源码的逐字节一致性。

**preload 约束**：uTools 要求 preload 及其依赖保留清晰可读源码，不得打包、压缩或混淆。本项目将 `public/` 原样复制到 `dist/`，其中 `package.json` 显式设为 CommonJS，与开发工具使用的 ESM 配置分开。

真实环境验收：在 uTools 导入构建目录后，使用自行配置的供应商分别验证流式/非流式、停止、隐藏再进入、切换聊天、重启恢复及 API Key 保存。浏览器与模拟测试不能代替真实供应商兼容性验收。

## 官方文档

- [uTools 第一个插件](https://www.u-tools.cn/docs/developer/basic/first-plugin.html)
- [plugin.json](https://www.u-tools.cn/docs/developer/information/plugin-json.html)
- [preload 与 Node.js](https://www.u-tools.cn/docs/developer/information/preload.html)
- [数据存储](https://www.u-tools.cn/docs/developer/utools-api/db.html)
- [离线打包 UPXS](https://www.u-tools.cn/docs/developer/basic/offline-plugin.html)
- [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create)
- [Responses 流式事件](https://developers.openai.com/api/docs/guides/streaming-responses)
- [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)
