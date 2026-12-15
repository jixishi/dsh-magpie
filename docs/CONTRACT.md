# dsh-magpie · 宿主半 ↔ 浏览器半契约（v2 · 多网关）

浏览器半（`lib/client.js`）只通过同源 HTTP 路由与宿主半通信，不直接读文件、不直接访问网关。

- 端点：`POST /dsh-magpie/api`
- 请求头：`content-type: application/json` 且 `x-dsh-plugin: dsh-magpie`
- 请求体：`{ op, ...args }`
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
| `adminUrl` | string | 网关自己的管理界面地址（可为空） |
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
| `saveGateway` | `{ id?, name?, baseUrl?, apiKey?, adminUrl?, enabled? }` | 完整快照 |
| `removeGateway` | `{ id }` | 完整快照 |
| `setGatewayEnabled` | `{ id, enabled }` | 完整快照 |
| `refreshModels` | `{ gatewayId }` | 完整快照 |
| `setVisible` | `{ gatewayId, id, visible }` | 完整快照 |
| `setAllVisible` | `{ gatewayId, visible }` | 完整快照 |
| `keepRoutingGroups` | `{ gatewayId }` | `{ kept, hid, ...快照 }` |
| `move` | `{ gatewayId, id, dir: "up"\|"down" }` | 完整快照 |
| `setOrder` | `{ gatewayId, order: string[] }` | 完整快照 |
| `resetOrder` | `{ gatewayId }` | 完整快照 |
| `quota` | — | `{ gateways: GatewayQuota[] }` |
| `routeGroups` | `{ gatewayId? }` | `{ groups: [{ id, name, members: [{ provider, model, name, accounts, ready }] }] }` |
| `probe` | `{ baseUrl?, apiKey? }` | `{ models, modelError, quota, mcpServers, mcpError, checkedAt }` |
| `mcpList` | `{ gatewayId }` | `{ servers, rows, lastError }` |
| `mcpSync` | `{ gatewayId }` | `{ added, skipped, replaced, servers, restartRequired }` |
| `mcpSetEnabled` | `{ id, enabled }` | `{ changed }` |

`apiKey` 只写不读：`saveGateway` 接受它，`status`/`gateways` 永远不回显，只给 `keyConfigured: boolean`。保存时 `apiKey` 为空表示「保持已存的密钥不变」。

## `status` 形态

```jsonc
{
  "configured": true,                  // 至少一个已启用且可用的网关
  "gateways": [
    {
      "id": "gw-1",
      "name": "Runic",
      "providerId": "dsh-magpie-gw-1", // DSH provider id
      "displayName": "Magpie-Runic",   // 选择器里显示的名字
      "baseUrl": "https://magpie.starss.cc/v1",
      "adminUrl": "https://magpie.starss.cc/?k=…",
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

## 适配器义务

对每个已启用的网关，宿主按该网关的 provider id 注册适配器：

- `listModels(provider)` 只返回该网关中 `visible` 的模型。
- 每个模型的 `id` 等于网关自己的 id（**不剥离 `auto/`**），因为网关要收到的就是这个 id，这也是 `dsh-magpie-connect` 的注册格式。
- `name` 为 `display_name + " · " + owned_by`；若网关自己的 `magpie_label` 已含 ` · ` 标记，则原样采用。

## 界面归属

| 界面 | 负责什么 |
|---|---|
| 设置 → Magpie 网关 | 网关列表：新增、删除、**启用/停用**、连接字段（地址、密钥、管理界面 URL）。**不显示额度。** |
| 左侧栏 → 网关管理（`main` 面板） | 每个网关一块：连接状态、用量统计、**按供应商分组的额度卡**、MCP 同步、打开管理界面。 |
| 输入框模型标签 | 悬停显示当前网关的额度摘要。 |