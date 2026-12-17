# dsh-magpie · 宿主半 ↔ 浏览器半契约（v2 · 多网关）

浏览器半（`lib/client.js`）只通过同源 HTTP 路由与宿主半通信，不直接读文件、不直接访问网关。

- 端点：`POST /dsh-magpie/api`
- 请求头：`content-type: application/json` 且 `x-dsh-plugin: dsh-magpie`；若带 `Origin`，其 host 必须与 `Host` 一致；若带 `Sec-Fetch-Site`，只允许 `same-origin` / `none`
- 请求体：`{ op, lang?, ...args }`（`lang` 取 `zh` / `en`，缺省 `zh`；为 `en` 时宿主在 HTTP 边界把自带中文错误与配额文案转为英文，见 3.5h）
- 响应体：`{ ok: true, value } | { ok: false, error }`

本文件是两半之间的**规范**：两边对不上时，说明其中一边错了。

## 概念：网关是一行一等公民

一个 profile 可以存**多个**网关。每个网关是独立连接，有自己的密钥、自己的模型目录、自己的显隐与顺序。

| 字段 | 类型 | 含义 |
|---|---|---|
| `id` | string | 稳定 slug，生成一次，永不复用 |
| `name` | string | 用户可见名称；同时是 DSH provider 名的后缀 |
| `baseUrl` | string | 网关 API 根地址，带不带 `/v1` 都可以 |
| `apiKey` | string | 网关密钥；**任何 op 都不回传明文** |
| `adminKey` | string | 管理端 `?k=` 密钥；只写不读，**任何 op 都不回传明文** |
| `adminBaseUrl` | string | 管理端根地址（可选；缺省取 `baseUrl` 的 origin） |
| `adminUrl` | string | 旧版管理界面地址（仅保留兼容与旧配置迁移；`status` 不再返回它） |
| `enabled` | boolean | 是否注册进 DSH |

每个网关在 DSH 里成为 **`llm-pi-ai` 的一条 route**（即一个 provider）：

```
providerId（route 名） = "dsh-magpie-" + id
displayName           = "Magpie-" + name
```

因此两个网关不会共用 provider id，模型选择器里显示为 `Magpie-<网关名称>`，也就是「插件名称-网关名称」。

> **机制**：宿主半不注册适配器、不写传输代码。它把网关变换成一条 route profile，写入
> `llm-pi-ai` 的设置文档（`providers[<providerId>] = { displayName, api:'openai-completions',
> baseURL, apiKeyEnv, models[] }`）。请求由 DSH 自己的 pi-ai 适配器发出，因此 `User-Agent` 与
> 前缀缓存口径都是 DSH 的；`llm-pi-ai` 依据该文档自动在「设置 → 模型」为每条 route 生成卡片。
> 密钥不进文档：`apiKeyEnv` 只是引用名，值由 `ctx.credentials` 按 `MAGPIE_<ID>_API_KEY` 保存与解析。
> 模型目录的最后一次答案持久化在 `catalogCache`，供冷启动在网关应答前先写出 route。

每个网关的显隐与顺序存放在 `gatewayState[id] = { hidden: string[], order: string[] }`。之所以按网关分开：两个网关可能提供同名模型，必须能对同一个模型名做出相反的决定。

## op 一览

凡是作用于某个网关的 op 都带 `gatewayId`；作用于某网关某个模型的 op 同时带 `gatewayId` 和 `id`。

| op | 参数 | 返回 value |
|---|---|---|
| `status` | — | 完整聚合快照（见下） |
| `gateways` | — | `{ gateways: GatewayRow[] }` |
| `setGroupQuotaView` | `{ value: "whole"\|"provider" }` | 完整快照 |
| `setWebSearchMode` | `{ value: "replace"\|"register" }` | 完整快照（含 `webSearchMode`） |
| `setSkillSyncEnabled` | `{ value: boolean }` | 完整快照（含 `skillSync`） |
| `setSkillConflictChoice` | `{ name, value: "local-first"\|"gateway-first" }` | 完整快照（含 `skillSync.conflicts`） |
| `setSkillEnabled` | `{ name, enabled: boolean }` | 完整快照（含 `skillSync` 计数） |
| `skillList` | — | Skill 明细（`skillSync` 摘要 + `skills[]` + `skipped[]`，不联网） |
| `skillSync` | `{ force?: boolean }` | Skill 明细 + `notModified`（条件请求；304 时 `notModified: true`） |
| `saveGateway` | `{ id?, name?, baseUrl?, apiKey?, adminKey?, adminBaseUrl?, adminUrl?, enabled? }` | 完整快照 |
| `removeGateway` | `{ id }` | 完整快照 |
| `setGatewayEnabled` | `{ id, enabled }` | 完整快照 |
| `refreshModels` | `{ gatewayId }` | 完整快照 |
| `setVisible` | `{ gatewayId, id, visible }` | 完整快照 |
| `setAllVisible` | `{ gatewayId, visible, ids?: string[] }` | 完整快照 |
| `keepRoutingGroups` | `{ gatewayId }` | `{ kept, hid, ...快照 }` |
| `move` | `{ gatewayId, id, dir: "up"\|"down" }` | 完整快照 |
| `setOrder` | `{ gatewayId, order: string[] }`（兼容旧字段 `ids`） | 完整快照 |
| `resetOrder` | `{ gatewayId }` | 完整快照 |
| `quota` | `{ force?: boolean }`（默认 15 秒 TTL 缓存，`force: true` 强制重读） | `{ gateways: GatewayQuota[] }` |
| `routeGroups` | `{ gatewayId? }` | `{ groups: [{ id, name, members: [{ provider, model, name, accounts, ready, providerOff }] }] }`（`providerOff: true` 表示网关侧已停用该上游） |
| `usage` | `{ gatewayId, period? }` | 网关用量摘要与请求列表（透传网关数据） |
| `probe` | `{ gatewayId?, baseUrl?, apiKey?, adminKey?, adminBaseUrl? }` | `{ models, modelError, quota: { key, lastError, alerts, allowanceSource }, mcpServers, mcpError, checkedAt }` |
| `mcpList` | `{ gatewayId }` | `{ gatewayId, servers, skippedServers, hub, rows, lastError }` |
| `mcpSync` | `{ gatewayId }` | `{ added, replaced, removed, skipped, servers, skippedServers, hub, restartRequired, patchPath }` |
| `mcpSetEnabled` | `{ gatewayId, id, enabled }` | `{ rows }` |
| `consoleApi` | `{ gatewayId, path, method?, body? }` | 转发到网关控制台；`path` 必须以 `/api/` 开头，且不得经 `..`、百分号编码或反斜杠逃逸出该前缀 |
| `consoleIcon` | `{ gatewayId, name }` | `{ name, found, kind?, data?, error? }` |
| `vendorBundle` | — | `{ css, kernel, usageI18n, usageClient, i18n, context, page, globals, app: "" }` |
| `build` | — | `{ id, version, stamp }` |

`probe` 取密钥的规则：带 `gatewayId` 时只能解析到该网关，未知 id 报「没有网关 …」，
表单留空的 `apiKey` / `adminKey` 只回退到该网关自己的存储值；带 `baseUrl` 但没有
`gatewayId` 的草稿视为新网关，绝不借用任何已存密钥或管理配置。

`apiKey` / `adminKey` 只写不读：`saveGateway` 接受它们，`status`/`gateways` 永远不回显明文（只给 `keyConfigured` / `adminKeyConfigured: boolean`），也不回传 `adminUrl`。保存时 `apiKey` / `adminKey` 为空表示「保持已存的密钥不变」。设置文件 `settings.json` 以仅属主可读写的权限写入（POSIX 0600）。

## `status` 形态

```jsonc
{
  "configured": true,                  // 至少一个已启用且可用的网关
  "webSearchMode": "replace",           // 原生搜索桥接模式：replace | register
  "skillSync": {                        // 纯虚拟 Skill 同步摘要
    "enabled": true,
    "gatewayId": "gw-1",
    "gatewayName": "Runic",
    "libraryCount": 26,                 // /magpie/library 的 skills 条目总数
    "eligibleCount": 26,                // agents 含 "dsh" 的条目数（文件校验前）
    "skillCount": 24,                   // 成功缓存的虚拟 Skill 总数
    "enabledCount": 22,                 // 其中未被单独停用的数量
    "disabledCount": 2,                 // 其中被 setSkillEnabled 单独停用的数量
    "skippedCount": 2,                  // 解析失败或重复的跳过数
    "loadedAt": 1794386700000,
    "checkedAt": 1794386700000,
    "syncing": false,
    "lastError": "",
    "conflicts": [
      { "name": "grill-me", "localProvider": "filesystem", "localSource": "user-dsh", "choice": "local-first" }
    ],
    "activeAgentScopes": 0              // 已注册 agent scope 覆盖的活跃 agent 数
  },
  "gateways": [
    {
      "id": "gw-1",
      "name": "Runic",
      "providerId": "dsh-magpie-gw-1", // DSH provider id
      "displayName": "Magpie-Runic",   // 选择器里显示的名字
      "baseUrl": "https://magpie.starss.cc/v1",
      "adminBaseUrl": "",
      "adminKeyConfigured": false,
      "enabled": true,
      "keyConfigured": true,
      "keyName": "Runic",              // 网关给这把钥匙起的名字
      "version": "0.1.3728",
      "lastError": "",
      "refreshing": false,
      "counts": { "total": 36, "routingGroups": 32, "visible": 36 },
      "models": [
        {
          "id": "auto/deepseek-v4.1-flash",  // == wireId，即网关自己的 id
          "wireId": "auto/deepseek-v4.1-flash",
          "name": "DeepSeek V4.1 Flash · trae-cn",
          "baseName": "DeepSeek V4.1 Flash",
          "owner": "trae-cn",                // 网关字段 owned_by
          "routingGroup": true,
          "visible": true,
          "order": 0,
          "image": true,
          "reasoning": true,
          "efforts": ["low","medium","high","xhigh"],
          "contextWindow": 1048576,
          "maxTokens": 384000,
          "fromGateway": true
        }
      ]
    }
  ]
}
```

设置页只用 `gateways[]` 里的连接字段与 `enabled`；**不渲染额度**。

## `quota` 形态

额度只在**网关管理面板**显示，设置页不显示。

```jsonc
{
  "gateways": [
    {
      "id": "gw-1",
      "name": "Runic",
      "fetchedAt": 1794386708001,
      "lastError": "",
      "cardsHidden": false,
      // 从哪儿读到的额度清单：'console' = 管理端 /api/usage/quotas（更全，
      // 含只有余额没有窗口的上游）；'key' = 密钥域 /v1/magpie/quotas（更窄）。
      "allowanceSource": "console",
      "usage": {
        "today": { "calls": 720, "cost": 0.0067, "credits": 0.46 },
        "7d":    { "calls": 720, "cost": 0.0067, "credits": 0.46 },
        "30d":   { "calls": 720, "cost": 0.0067, "credits": 0.46 }
      },
      "topModels": [ { "model": "DeepSeek V4.1 Flash", "calls": 412 } ],
      "speeds":    [ { "model": "DeepSeek V4.1 Flash", "tps": 62.1, "ttftMs": 780 } ],
      "alerts":    [ { "level": "warn", "text": "OpenCode Go 已用 86%" } ],
      // 已由宿主按「供应商 → 账号 → 窗口」三级分组，与网关自己的用量控制台对齐：
      // 一张卡 = 一家供应商；卡内每个账号一块；账号内是它的各个窗口。
      "cards": [
        {
          "provider": "kiro",
          "name": "Kiro",
          "kind": "subscription",
          "plan": "Kiro Free",
          "accountCount": 2,
          "accounts": [
            {
              "user": "a@b.c (Google)",
              "plan": "Kiro Free",
              // 钱包型账号：有钱，但没有窗口，也没有百分比刻度。
              "balance": "$5001.80",
              // 网关读到的错误（余额不足 / 额度用尽 / 401），空串表示没有。
              "error": "",
              "windows": [
                { "name": "积分",
                  "used": 0, "limit": 100, "remaining": 100,
                  "remainingPercent": 100, "usedPercent": 0,
                  // 这个窗口有没有刻度。false = 只有金额或只有网关原话，
                  // 没有百分比，也没有进度条。
                  "hasShare": true,
                  // 绝对用量与上限（网关的 used 是百分比，这两个才是数）。
                  "amount": 0, "count": "0 / 100",
                  "display": "100 / 100",
                  "unit": "credits",
                  "resetsAt": "2026-12-01T00:00:00Z",
                  "resetsIn": "20 天后",
                  "pace": "+33%",
                  "holdsWhy": "low" }
              ]
            }
          ]
        }
      ],
      "readAt": "2026-11-11T17:20:08+08:00"
    }
  ]
}
```

### 额度窗口的口径（网关的原话，别猜）

网关的窗口字段是这么用的，和它自己的控制台一致：

| 字段 | 含义 |
|---|---|
| `used` | **已经用掉的百分比**（不是绝对值） |
| `amount` | 绝对用量；`limit` 是绝对上限，两者相除才是比例 |
| `remaining` | 剩余的**百分比** |
| `balance` | 钱包还剩多少钱/积分：没有刻度，不能算百分比 |
| `text` / `used == null` | 网关只说了原话，没有刻度 |
| `forModels` | 这个窗口管哪些模型 |

宿主把每个窗口归一化成 `usedPercent` / `remainingPercent`（没有刻度时**不写这两个字段**，
只写 `hasShare: false`）与 `count`（`amount / limit` 的绝对写法）。
把 `used` 当绝对值除以 `limit`，会把「已用 1.15833% 的 1 亿 token 窗口」算成剩余 100%。

### 额度清单的来源

| 来源 | 范围 |
|---|---|
| `/v1/magpie/quotas`（密钥域） | 密钥能看到的上游订阅卡；不含只有余额没有窗口的钱包 |
| `/api/usage/quotas`（管理端） | 控制台自己的清单：更全，含钱包余额与读取失败的原因 |

配了管理密钥时宿主读管理端（更全），并在 `allowanceSource` 里说明来源；
没有管理密钥时退回密钥域，来源记为 `key`。

### 为什么 `cards` 是三级结构

`GET /v1/magpie/quotas` 返回的是**一份订阅窗口集一个条目**，不是一家供应商一个：这个网关的 35 个条目只对应 14 家供应商，多条共享同一个 `name`，同一个供应商下还有多个账号（`user` 不同）。

所以宿主按「供应商 → 账号 → 窗口」分组，面板照这个层级绘制，形状就与网关自己的用量控制台一致：一张卡一家供应商，卡头写「全部 N 个账号」，卡内按账号分块，每块列出该账号的窗口进度条、剩余百分比和重置时间。

第一版把 35 个条目直接当 35 张卡渲染，结果一屏都叫「窗口」——这正是分组要解决的问题。

## 路由义务

对每个已启用的网关，宿主把该网关写成 `llm-pi-ai` 的一条 route（见「概念」）：

- route 只包含该网关中 `visible` 的模型；隐藏全部模型或网关停用/删除时，对应 route 被移除。
- 每个模型的 `id` 等于网关自己的 id（**不剥离 `auto/`**），因为网关要收到的就是这个 id。
- `name` 为 `display_name + " · " + owned_by`；若网关自己的 `magpie_label` 已含 ` · ` 标记，则原样采用；路由组标 ` · routing group`。
- 模型带 `contextWindow`、`maxTokens`、`input` 与 `reasoningEfforts`；密钥只通过 `apiKeyEnv` 引用保存在 `ctx.credentials`，route 文档不含明文。

## MCP 同步

网关的 MCP 目标是按网关计算的：

1. `GET <apiRoot>/magpie/mcp` 读取独立端点；若响应自带 `hub` / `mcpHub` / `hubPath` / `hubUrl` 字段则直接采纳。
2. 否则，配置了 `adminKey` 时读管理端 `GET /api/library` 的 `mcpHub`、`hubPath`、`hubName`。
3. 仍未知时（无管理密钥或管理端无该字段），向 `<origin>/mcp/magpie/hub` 发 MCP `initialize`，响应 `result.instructions` 以网关的 hub 关闭文案（`magpie's MCP hub is off…`）开头则视为关闭，否则视为开启。

hub 开启时：

- `servers` 只返回一项 hub（`hub: { name, title, path, url }`，`servers[0].hub === true`），`mcpSync` 只写 hub 行；hub 关闭时 `hub: null`，返回并同步各独立端点。
- hub 地址统一规范化为 `<origin>/mcp/magpie/hub`（去掉尾斜杠；管理端 `hubPath: "/mcp/magpie/hub/"` 也按此处理）。
- **独立搜索端点跳过同步**：有效 `webSearchMode` 为 `replace`（默认）且 `hub` 关闭时，独立端点中 `name === "magpie-web-search"` 的项不进入 `unit.mcpServers`，而是记入 `unit.mcpSkipped`（`mcpList` / `mcpSync` 返回 `skippedServers: ["magpie-web-search"]`）；`unit.mcpGatewayServers` 仍保留 `/magpie/mcp` 返回的全量端点，供原生搜索桥接发现 path。`register` 模式与 hub 开启时保持原同步规则。
- 因 `wantedById` 不含该独立行，`mcpSync` 会按清理规则删除本网关旧的独立搜索行（如 `magpie-mcp-<slug>-magpie-web-search` 与历史 `magpie-mcp-magpie-web-search`）；若过滤后没有任何可同步目标但存在被跳过的端点，`mcpSync` 视为有效空目标，继续执行以清理旧行（`servers: 0`、`skippedServers` 非空）；其他情况下空目标仍报错 `网关没有列出任何 MCP 服务`。

写入 profile patch 的行格式（官方 `@deepseek-ai/dsh-mcp-manager/server` 行）：

```yaml
- insert:
    - id: magpie-mcp-gw-1-hub          # hub：magpie-mcp-<网关 slug>-hub；独立端点：magpie-mcp-<网关 slug>-<serverName>
      name: '@deepseek-ai/dsh-mcp-manager/server'
      config:
        serverName: magpie-hub-gw-1    # hub：magpie-hub-<网关 slug>；符合 [A-Za-z0-9_-]{1,32}，全局唯一
        transport: streamable-http
        url: https://magpie.example/mcp/magpie/hub
        headers:
          Authorization: "Bearer ${credential:MCP_MAGPIE_HUB_GW_1_TOKEN}"
```

- 密钥写入 `ctx.credentials`，引用名按官方规则 `MCP_<SERVERNAME>_TOKEN`（大写，非 `[A-Z0-9_]` 字符转 `_`）；`ctx.credentials` 不可用或写入失败时回退为明文 `Bearer <key>`。凭据引用格式可被官方 `@deepseek-ai/dsh-client-ui-connectors` 识别为已保存的 token。
- 行级开关是 `disabled: true`，`config` 中**不写** `enabled`（官方 server row schema 拒绝 `config.enabled`）。
- 清理规则：只处理 `id` 以 `magpie-mcp-` 开头且 `name` 为 `@deepseek-ai/dsh-mcp-manager/server` 或 `@deepseek-ai/dsh-mcp-client` 的行；同步时删除当前网关不再需要的旧行（含旧 `dsh-mcp-client` 行），保留其他网关当前命名空间（`magpie-mcp-<其他网关 slug>-`）的行与任何外部/手写行。
- 更新已存在的同 id 行时保留其 `disabled` 状态与未知的扩展配置字段；写入前备份 `cordis.patch.yml.bak-dsh-magpie`，文件采用临时文件 + rename 原子替换。
- `mcpList.servers` 在 hub 开启时只有 hub 一项，在 `replace` 模式的独立列表里不含 `magpie-web-search`；`probe.mcpServers` 同样是过滤后的有效目标数（hub 开启时为 1，`replace` 且仅列出搜索端点时为 0）。
- `skipped[]` 原因：`该 id 已被其他行占用，未覆盖`、`serverName 已被其他 MCP 行占用，未覆盖`、`serverName 重复，未写入`。
- `mcpSetEnabled` 对 profile patch 中任意 `insert` 组的行 id 设置/移除 `disabled`，返回该网关的 `rows`（含 `id, serverName, url, enabled, managed, package, hub`）。

## 原生搜索桥接（ctx.web）

插件把网关的 `magpie-web-search` MCP（`web_search` / `web_fetch`）注册为 DSH 原生 `ctx.web` 的 search/fetch provider，供 DSH 内置 `web_search` / `web_fetch` 工具调用。

- **provider 注册**：`ctx.inject(['web'], …)` 中调用 `registerSearchProvider` / `registerFetchProvider`；provider id `magpie-web-search`，title `Magpie Web Search`。宿主没有 `ctx.web` 时只在宿主半保留网关模型能力，不写 DSH `web` 配置。
- **网关选择**：按网关列表顺序取第一个已启用且 `baseUrl` 与 `apiKey` 都非空的网关；多个可用网关时用列表第一个。`available()` / `ready()` 只检查本地配置，不发网络请求；无可用网关时返回 false。
- **MCP 调用**：端点 = 网关 origin + `mcpGatewayServers` 中 `name === "magpie-web-search"` 的 path（未刷新到列表时回退 `/mcp/magpie/web-search`）；Bearer 使用该网关 `apiKey`；每次调用先 `initialize`（protocolVersion `2025-06-18`）再 `tools/call`，响应支持 JSON 或 SSE `data:` 行，并转发响应头中的 `mcp-session-id`。
- **请求/结果映射**：`search` 发 `web_search { query, count? }`，`count = clamp(maxResults, 1, 20)`；文本按 `N. Title — URL` + snippet 解析为 `sources[{ url, title?, snippet? }]`，无法解析时把原文本放入 `content`。`fetch` 发 `web_fetch { url, max_chars: 100000 }`，解析 `URL:` / `Title:` 头与正文，正文标为 `{ kind: "text" }`，标题作为 `# Title` 前置；分页尾注 `[... more characters ... call web_fetch ... read on]` 视为 `truncated: true` 并从正文剥离。网关未提供 HTTP 状态码，`statusCode` 默认 200（若文本含 `Status: NNN` 则采用该值）。
- **错误**：MCP `isError: true`、JSON-RPC `error`、非 2xx 或网络错误抛 `Error`（`name: "WebError"`、`code: "WEB_PROVIDER_ERROR"`）；请求取消为 `WEB_ABORTED`。
- **配置 `webSearchMode`**：`replace`（默认）替代原生搜索，`register` 仅注册 provider；运行时可在设置页切换（`setWebSearchMode`）。生效优先级：插件运行时覆盖（`setWebSearchMode` 写入 `settings.json` 的 `webSearchMode`）> 插件 `Config.webSearchMode` > `replace`。
- **替代模式写入**：通过 `ctx.settings.describe()` 找到 `web` 命名空间，调用 `settings.replace('web', { ...当前显式选择, searchProvider: "magpie-web-search", fetchProvider: "magpie-web-search" }, revision)`；首次改写前把用户原有的显式 `searchProvider` / `fetchProvider` 存入插件 `settings.json` 的 `webSearchBridge { pinned: true, previous }`。若当前已是目标值则不重复写。
- **注册模式与恢复**：`register` 不修改 DSH `web` 选择；若记录为 `pinned: true` 且当前字段仍指向 `magpie-web-search`，写回 `previous` 中的原值（无原值时清除该字段），并保留用户在此期间改成的其他 provider。
- **与 MCP 同步的关系**：`replace` 模式下独立 `magpie-web-search` 端点跳过 MCP 同步，并会在执行 `mcpSync` 时清理本插件旧的独立搜索行；hub 聚合行与 `register` 模式的同步规则不变。切换模式本身不触发 MCP 同步（不自动改 profile patch），需在设置页执行同步或等待后续同步操作。

## 虚拟 Skill 同步（纯虚拟）

插件把网关 Library 中面向 `dsh` 的 Skill 以**纯虚拟**方式接入 DSH：只把 `SKILL.md` 正文注册进 `ctx.skills`，**不写 `DSH_HOME/skills`、不建符号链接/Junction、不修改 profile `cordis.patch.yml`**。

- **数据源与网关选择**：与原生搜索桥接同一规则——按网关列表顺序取第一个已启用且 `baseUrl`、`apiKey` 都非空的网关。`GET <apiRoot>/magpie/library`，请求头 `authorization: Bearer <apiKey>`、`accept: application/json`；非 2xx 报 `网关 /magpie/library 返回 <status>`，非 JSON 报 `网关 /magpie/library 的响应不是 JSON`。
- **条件请求**：响应 `ETag` 仅保存在内存；后续 `skillSync` 带 `if-none-match`，304 时保留既有缓存并只更新 `checkedAt`（`notModified: true`），不重新下载；`force: true` 跳过条件请求。
- **持久化**：仅插件自己的 `settings.json` 保存 `skillSyncEnabled`、`skillConflictChoices`（只存 `gateway-first` 的名称）与 `skillDisabled`（只存被单独停用的名称，形如 `{ "<name>": true }`）；Skill 正文、ETag、跳过项与冲突缓存均在内存。
- **开关与优先级**：`setSkillSyncEnabled` 写入 `settings.json.skillSyncEnabled`；未设置时跟随 `Config.skillSyncEnabled`（默认 `true`）。停用时全局与 agent 作用域 provider 的 `list()` 返回空数组、`get()` 返回 `undefined`，并解除全部 agent 作用域覆盖。
- **逐 Skill 启用开关**：`setSkillEnabled({ name, enabled })` 只接受已缓存的 kebab-case 名称与布尔值；`enabled: false` 把名称写入 `settings.json.skillDisabled`，`enabled: true` 删除该键。停用的 Skill 不出现在全局/agent 作用域 provider 的 `list()` 中，`get()` 对指向它的 candidate 返回 `undefined`；同名冲突选择保留，重新启用后恢复（若为 `gateway-first` 且存在活跃 agent，会重新附加 agent 覆盖）。错误文案：`技能名非法：<name>`、`未知的 Skill 启用开关 <value>`、`没有这个 Skill：<name>`。
- **解析口径**（`parseVirtualSkillsPayload` / `parseVirtualSkillMarkdown`）：
  - 仅处理 `payload.skills[]`；`agents` 为字符串数组且包含 `"dsh"` 的条目才进入解析（`eligibleCount` 在文件校验前计数），其余静默跳过且不计入 `skipped`。
  - 取 `files["SKILL.md"]`，按 Base64 解码为 UTF-8 文本；`SKILL.md` 必须是字符串（为空串或空白记 `SKILL.md 不是 Base64 字符串`）。
  - 使用 `yaml` 包解析 frontmatter（与 DSH 本地 Skill 相同的 `---` 起始/闭合规则）；`name`、`description` 必填；`name` 需匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$`；`whenToUse` 仅取非空字符串；`metadata` 仅取对象；正文取 frontmatter 之后并 `.trim()`。
  - 调用策略：`disable-model-invocation`（布尔，支持 `true/false/1/0/yes/no/on/off`）为 true 时 `modelInvocable: false`；`user-invocable` 为 false 时 `userInvocable: false`。旧键 `disableModelInvocation` / `modelInvocable` / `userInvocable` 视为非法。
  - 同名（frontmatter `name`）保留首次出现的条目，后续记 `技能名重复：<name>`。
  - 失败项进入 `skipped[{ name, reason }]`，原因文案：`技能条目无效`、`缺少 SKILL.md`、`SKILL.md 不是 Base64 字符串`、`缺少 YAML frontmatter`、`frontmatter 解析失败：<原因>`、`缺少 name 或 description`、`技能名非法：<name>`、`调用策略非法：<原因>`、`技能名重复：<name>`。
- **统计口径**：`libraryCount = payload.skills.length`；`eligibleCount = agents 含 dsh 的条目数`；`skillCount = 成功缓存数`；`disabledCount = 已缓存 Skill 中 skillDisabled[name] === true 的数量`；`enabledCount = skillCount - disabledCount`；`skippedCount = skipped.length`；`skills[].fileCount = Object.keys(files).length`（仅计数，不读取其他文件）。
- **明细形状**（`skillList` / `skillSync`）：在 `skillSync` 摘要上追加 `skills: [{ name, enabled, description, whenToUse?, modelInvocable, userInvocable, fileCount }]` 与 `skipped: [{ name, reason }]`；`skillSync` op 另返回 `notModified`。
- **虚拟定义形状**：候选含 `name / description / whenToUse? / invocation / source: "magpie-gateway" / provider: "magpie-gateway" / resourceBase / rank / locator`；**不提供 `path`**；`resourceBase = { kind: "opaque", description: "Virtual skill from the Magpie gateway library; only SKILL.md is synced and other bundled files are not available." }`（DSH 渲染为 `Resources for this skill: <description>`）。`get(candidate)` 通过 `candidate.locator` 指向内存缓存对象；刷新、网关切换、全局停用或该 Skill 单独停用后旧 locator 返回 `undefined`。
- **分层与逐同名冲突策略**：
  - 全局 provider：`ctx.inject(["skills"], child => child.skills.registerProvider(...))`，`name: "magpie-gateway"`，rank `1000`（最低优先级），`list()` 返回全部已缓存且未被单独停用的 Skill。DSH `dsh-skill` 按 scope 近层优先（预设/本地层比 global 近），因此本地同名 Skill 默认胜出（**本地优先**）。
  - 逐项「远程优先（网关覆盖本地）」：`settings.json.skillConflictChoices[name] === "gateway-first"` 且同步开启、该 Skill 未被单独停用时，对每个活跃 agent 通过 `agent.ctx.get("skills").registerProvider(...)` 注册第二个 `magpie-gateway` provider，rank `0`，`list()` **只返回被选为 gateway-first 且已启用的名称**；agent scope 为最近层，覆盖本地同名 Skill。监听 `ctx.on("agent/created")` 附加、`ctx.on("agent/disposed")` 解除，并在同步、切换选择、启停时用 `agents.list()` 对齐；插件 effect 清理时解除全部注册。
  - `setSkillConflictChoice({ name, value })` 只接受 kebab-case 名称与 `local-first` / `gateway-first`；`gateway-first` 写入 map，`local-first` 删除该键（默认即本地优先），随后对齐 agent 覆盖并 invalidate 全部 control。
  - 冲突发现（`skillList` 与每次成功同步后）：调用 `ctx.skills.list({ scope })` 读取本地行，优先经 `agentPresets.acquireScope()` 取得默认 preset 的临时 scope（失败则取 `presets.list()[0].id`），否则回退首个活跃 agent 的 scope，最后回退 `{}`；过滤 `name` 在网关 Skill 名称集合内且 `provider !== "magpie-gateway"` 的行，记录 `{ name, localProvider, localSource }` 并排序。`skillSync.conflicts[]` 附带当前 `choice`。
- **边界**：远程优先只在活跃 agent 的 agent scope（模型可见技能目录、`skill` 工具与 `/name` 用户调用）生效；冷会话或 preset scope 视图仍显示本地同名 Skill。项目级 cwd 局部 Skill 可能不在默认 preset 扫描范围内，不会出现在冲突列表。网关选择固定取第一个启用且配置完整的网关；只读 GET，不回写网关 Library 的 `agents`。启动时仅在开启且存在可用网关时后台拉取一次，不阻塞模型路由与 op；拉取失败保留旧缓存并写 `lastError`。无可用网关时清空缓存并记 `lastError = 没有可用的 Magpie 网关`。

## 界面归属

| 界面 | 负责什么 |
|---|---|
| 设置 → Magpie 网关 | 网关列表：新增、删除、**启用/停用**、连接字段（名称、API 地址、网关密钥、管理密钥、管理页地址）、模型显隐与顺序、MCP 同步、**Skill 虚拟同步、逐同名冲突选择与逐 Skill 启用开关**。**不显示额度。** |
| 左侧栏 → 网关管理（`main` 面板） | 网关列表与切换、状态/刷新、**内嵌官方用量控制台**（Overview / Requests / Context，含按供应商分组的额度卡）。 |
| 输入框模型标签 | 悬停弹出额度卡片，显示当前网关的用量、额度与告警。 |