# dsh-magpie

把 [Magpie](https://github.com/yetone/magpie) 网关接进 DSH（DeepSeek Harness）：网关上的模型自动出现在模型选择器里，密钥花了多少、还剩多少一眼能看到，网关自己提供的 MCP 服务一键注册，还可以把网关的搜索 MCP 桥接成 DSH 原生 `web_search` / `web_fetch`，并把网关 Library 的 Skill 以纯虚拟方式接入 DSH（不落盘、逐同名 Skill 可选本地优先或远程优先）。

## 它做什么

### 1. 网关模型自动注册，多个网关互不干扰

每个网关在 DSH 里注册成一个 provider：

```
providerId  = dsh-magpie-<网关 id>
displayName = Magpie-<网关名称>          → 选择器里显示为「Magpie-Starss」
```

所以两个网关不会抢同一个 provider id，模型选择器里也能一眼看出哪个模型来自哪个网关。

**模型 id 用网关自己的 id，不做前缀剥离。** `auto/deepseek-v4.1-flash` 注册进去就是这个名字——这正是网关计费与用量的键，改写了会让用量页里的每一行都变成未知模型。

### 2. 悬停即见额度

鼠标停在输入框的模型名上，弹出额度卡片给出这个密钥的用量：今日 / 7 天 / 30 天的调用次数与花费、额度告警。卡片用 portal 渲染、只在悬停时出现，不抢点击——那个位置属于选择器自己。

### 3. 模型显隐与顺序，按供应商分 tab

模型管理按「路由组 + 每个直连供应商」分 tab，因为这两类模型的显隐策略通常相反：

```
[路由组 32] [corecode 4]
```

- 每个 tab 带计数，「全部显示 / 全部隐藏」只作用于**当前 tab**，不会误伤别的组。
- **只保留路由组**：一键隐藏所有直连渠道模型，只留路由组。路由组会在账号之间自动调度，正是通常想要的那一类；「全部显示」可撤销。
- 上移 / 下移调整顺序，恢复默认顺序回到网关目录顺序。

**为什么路由组标的是 `routing group` 而不是供应商名**：`auto/kimi-k3` 今天由 `sensenova` 承接，下一次调用可能换一家。用当班供应商命名，模型一动名字就错了，还会让人误以为这个模型属于那家供应商。所以路由组标组本身，直连渠道才标渠道名：

```
DeepSeek V4.1 Flash · routing group     ← auto/ 通道
Claude Opus 5.5 · corecode              ← 直连渠道
```

### 4. 网关 MCP 服务自动注册

**配好网关那一刻，它的 MCP 服务就已经登记好了**——保存或启用一个网关时，插件读取网关的 MCP 信息，写成本 profile 里的官方 `@deepseek-ai/dsh-mcp-manager/server` 行（因此会出现在官方内置的「连接器 → 自定义 MCP 服务器」里），之后由 MCP 管理器统一启停。设置页的「MCP 服务」是同一件事的可视化与手动重来。

- **网关配置了 hub 时只同步 hub**：优先读管理端 `/api/library` 的 `mcpHub / hubPath`；没有管理密钥时向 `/mcp/magpie/hub` 发 MCP `initialize`，按网关关闭文案判断开关。hub 开启时只写一条 `magpie-mcp-<网关id>-hub`（`serverName: magpie-hub-<网关id>`，URL 为 `<网关 origin>/mcp/magpie/hub`，去掉尾斜杠），不再同步各独立端点；hub 关闭时同步各独立端点 `magpie-mcp-<网关id>-<serverName>`。
- **独立搜索端点跟随搜索桥接模式**：`webSearchMode` 为 `replace` 时，独立端点中的 `magpie-web-search` 不再单独登记（原生搜索已直接调用它），执行同步会清理本插件旧的 `magpie-mcp-<网关id>-magpie-web-search` 行；`register` 模式与 hub 开启时仍按原规则列出并同步。
- 只创建、更新和清理自己命名的行（`magpie-mcp-*`，且套餐为 `@deepseek-ai/dsh-mcp-manager/server` 或旧 `@deepseek-ai/dsh-mcp-client`）：同步 hub 时会清理本插件的旧行（含旧 `dsh-mcp-client` 行），但**不会覆盖或删除其他网关的行、外部/手写的 MCP 行**。
- 写入前把 patch 文件备份成 `cordis.patch.yml.bak-dsh-magpie`。
- 密钥通过官方凭据引用保存：patch 里只有 `Authorization: Bearer ${credential:MCP_<SERVERNAME>_TOKEN}`，密钥值写入 `ctx.credentials`；没有 credentials 服务或写入失败时回退明文 Bearer。
- 两个列表（网关提供 / 已注册到 DSH）**默认折叠**，只是看一眼状态时不会铺满一页。
- profile patch 由 DSH HMR 监听；若官方「连接器」列表没有立即刷新，重启 DSH 即可。

### 5. 网关搜索 MCP 桥接 DSH 原生搜索


插件把网关的 `magpie-web-search` MCP（`web_search` / `web_fetch`）注册为 DSH `ctx.web` 的 search / fetch provider（id `magpie-web-search`），DSH 原生 `web_search` / `web_fetch` 工具会走它。

- **两种模式**：`replace`（默认）自动把 DSH 的 `web.searchProvider` / `web.fetchProvider` 指向 `magpie-web-search`，不需要在 DSH 设置里手动选择，同时 MCP 同步跳过独立 `magpie-web-search` 端点并清理旧独立行；`register` 只注册 provider，不改 DSH 选择，独立端点照旧同步。可在设置页顶部「原生搜索桥接」切换，或配置插件 `Config.webSearchMode`；切换模式本身不会自动改写 profile patch，需要时点一次「同步」。
- **不泄漏密钥**：MCP 调用只在宿主半使用网关 `apiKey` 作为 Bearer；错误信息不包含密钥。
- **限制**：取第一个已启用且配置完整的网关；网关 MCP 文本没有 HTTP 状态码时 `web_fetch` 状态按 200 处理；切换/卸载前建议在设置页切到 `register`（或先在 DSH 设置里另选 provider），否则 DSH 配置里可能残留指向 `magpie-web-search` 的选择。

### 6. Magpie Library Skill 纯虚拟同步

插件把网关 Library 里 `agents` 含 `dsh` 的 Skill 以**纯虚拟**方式接入 DSH：只把 `SKILL.md` 正文注册进 `ctx.skills`，**不写 `DSH_HOME/skills`、不建符号链接/Junction、不改 profile `cordis.patch.yml`**。

- **数据源与缓存**：取第一个已启用且配置完整的网关，`GET <apiRoot>/magpie/library`（Bearer 网关 `apiKey`）；`SKILL.md` 为 Base64，按 DSH 相同的 YAML frontmatter 规则解析。响应 `ETag` 只存内存，后续同步带 `if-none-match`，304 时不重复下载 6MB+ 正文；拉取失败保留旧缓存并显示 `lastError`。
- **纯虚拟**：只同步 `SKILL.md` 正文，其他附属文件不读取、不可引用；`resourceBase` 为 `opaque` 说明。插件自己的 `settings.json` 只保存 `skillSyncEnabled`（或配置项 `Config.skillSyncEnabled`）、`skillConflictChoices` 与 `skillDisabled`（单独停用的 Skill 名称）。
- **逐同名 Skill 独立选择**：默认**本地优先**（全局 provider rank 1000，本地同名 Skill 覆盖它）；同名冲突列表里可把某一个 Skill 单独改成**远程优先（网关覆盖本地）**：插件只在活跃 agent 的 agent scope 注册 rank 0、仅包含被选名称的 provider，从而覆盖本地同名 Skill。选择按名称存入 `settings.json.skillConflictChoices`（仅保存 `gateway-first` 项，切回本地优先即删除）；停用同步、切换选择或 agent 结束时自动解除对应覆盖。
- **逐 Skill 启用开关**：「已同步 Skill」列表里每个 Skill 右侧都有独立启用开关（停用后标为「已停用」）。停用的 Skill 不再出现在全局与 agent 作用域 provider 中，`get()` 返回空；它的同名冲突选择会保留，重新启用后恢复（若是「远程优先」且当前有活跃 Agent，会重新附加覆盖）。状态与明细返回 `enabledCount` / `disabledCount` 与 `skills[].enabled`。
- **设置页**：顶部「Magpie Skill 虚拟同步」卡片提供启停开关、「读取 Skill 状态」「立即同步」、来源网关与统计（Library 条目 / 含 dsh 条目 / 已缓存 / 已启用 / 已停用 / 跳过 / 活跃 Agent 作用域）、逐项「本地优先 / 远程优先（网关覆盖本地）」下拉、每个 Skill 的启用开关、已同步 Skill 与跳过原因列表。
- **边界**：远程优先仅对活跃 agent 的模型目录与 `skill` 工具 / `/name` 调用生效；冷会话或 preset scope 视图仍显示本地同名 Skill。冲突扫描依赖 DSH `ctx.skills.list`（优先默认 preset scope，回退活跃 agent / 全局），项目级 cwd 局部技能可能不在默认扫描内。只读网关 Library，不回写其 `agents`。

### 7. 左侧栏的网关管理面板

导航列表里多一个「网关管理」，打开是一个面板，专放**用量**：

- 连接状态、密钥名、网关版本、模型数
- 今日 / 7 天 / 30 天的调用与花费
- **按供应商分组的额度卡**：一张卡一家供应商，卡内按账号分块，每块是该账号的窗口进度条、剩余百分比与重置倒计时——与网关自己的用量控制台同一套层级
- 内嵌官方用量控制台：Overview / Requests / Context，含按供应商分组的额度卡

额度与用量只在这里看；设置页只管**连接、模型、MCP、Skill**。

## 安装

```bash
dsh plugin add dsh-magpie
```

本地目录安装：

```bash
dsh plugin add link:/path/to/dsh-magpie
```

## 配置

设置 → **Magpie 网关**，可以有任意多个网关，每个都能单独启用/停用：

| 字段 | 说明 |
|---|---|
| 名称 | 显示名后缀，即 `Magpie-<名称>`；留空时从地址推导 |
| API 地址 | 网关根地址，带不带 `/v1` 都可以 |
| 网关密钥 | 只写不读：保存后任何接口都不回传明文，界面只显示「已设置」 |
| 管理密钥 | 管理页 `?k=` 后面的密钥，只写不读；用于换取控制台会话、读取更全的额度卡；留空则只用网关密钥能读到的数据 |
| 管理页地址（可选） | 管理端与 API 不同址时填写（如 `http://192.168.2.16:8000`）；留空取 API 地址的 origin |
| 启用 | 关掉则保留配置但不注册进 DSH |

保存时密钥留空表示**保持原密钥不变**，所以改地址不必重填密钥。

设置页顶部另有「原生搜索桥接」选择（插件配置字段 `webSearchMode`，默认 `replace`）：`替换原生搜索` 让 DSH 的 `web_search` / `web_fetch` 直接走网关的 `magpie-web-search` MCP，并在 MCP 同步时跳过独立的 `magpie-web-search` 端点；`仅注册 provider` 只在 DSH `ctx.web` 注册 provider，不修改 DSH 的搜索/抓取选择，独立 MCP 仍照常同步。

「Magpie Skill 虚拟同步」卡片控制同名与纯虚拟同步：开关对应插件运行时字段 `skillSyncEnabled`（未设置时跟随 `Config.skillSyncEnabled`，默认 `true`）；同名冲突默认本地优先，可在卡片内逐个同名 Skill 选择「本地优先」或「远程优先（网关覆盖本地）」，选择保存在 `settings.json.skillConflictChoices`（只记录 `gateway-first` 名称）；「已同步 Skill」列表里每个 Skill 右侧的开关单独停用/启用该 Skill，停用名称保存在 `settings.json.skillDisabled`（重新启用即删除）。

升级时，旧版单网关配置里的地址、密钥、显隐与顺序会自动搬进 gateway #1，不用重配。

## DSH-GO 手机端

DSH-GO 是手机端独立应用，手机本机引擎有独立的 `DSH_HOME` / profile，不读取本机桌面端的插件安装和配置。原生界面按官方 `docs/plugins/` 协议实现：

| 位置 | 清单声明 | 宿主实现 |
|---|---|---|
| 聊天页输入框上方状态条 | `composer.strip`：`id` `summary`、`panel` `quota` | 首个启用网关的今日花费与请求数（≤ 24 字），点击打开额度面板 |
| 额度面板 | `panels`：`id` `quota`、`placement` `session.tab` / `features` / `chat.panel` / `plugin` | 今日花费/请求/上游卡、状态行、四列表格与刷新按钮；`plugin` 位置显示在插件详情页（较新 App 支持，老 App 自动回退到会话页签） |
| 设置 | 导出 `Config`（schemastery）+ `apply` 中注册 `ctx.inject(['settings'], … settings.configure({ auto: false }, ctx.fiber))` | 插件详情页和 设置 › 引擎参数 › 插件 展示原生配置表单；因插件自带网页设置页，页首提供「在网页版设置」入口打开完整的多网关配置页 |

安装到手机本机引擎（在 App 的「终端」执行，插件目录需保留在手机文件系统上）：

```sh
# 建议把插件目录放在 /root/.dsh/dsh-go/plugins/dsh-magpie/
dsh plugin --profile web add /root/.dsh/dsh-go/plugins/dsh-magpie
```

- 只改了 `package.json` 的 `dshGo` 时桥接会按文件修改时间自动重读；**改了 `lib/` 里的代码必须在 App 的「引擎」页重启引擎**，卸载重装不会重新加载已载入的代码。
- 状态条只出现在聊天页；额度面板在对话详情「插件」页签、全部功能、聊天页输入框上方胶囊行最后的「插件」弹层和插件详情页。
- 若两者都没出现，在插件详情页核对「原生界面」是否列出 `summary` / `quota`、各位置是否被单独关闭、Loader「加载状态」是否有组件失败，并确认插件装在手机本机的 `web` profile 且引擎已重启。DSH-GO 原生协议 v1 没有独立的设置类原生 contribution，设置界面走上面的原生表单与「在网页版设置」入口。

## 排除故障
| 现象 | 原因与处理 |
|---|---|
| 选择器里没有模型 | 看设置页该网关的 `lastError`；地址或密钥不对、网关不可达都会显示在那里 |
| 显示名还是旧的网关名 | 改名后刷新一次页面：DSH 在注册时捕获 provider 名 |
| 面板显示「未配置」 | 该网关没有密钥，或已停用 |
| 额度卡为空 | 网关的 `/magpie/quotas` 对受限密钥返回 403，此时面板隐藏卡片而不是报错 |
| MCP 同步后未生效 | 配置已写入 profile patch，DSH 通常自动重载；若官方「连接器」列表未刷新，重启 DSH 即可 |
| Skill 虚拟同步没有生效 / 同名仍是本地版本 | 先在设置页「Magpie Skill 虚拟同步」点「读取 Skill 状态」看 `lastError`、同名冲突与每个 Skill 的启用开关（「已停用」的 Skill 不注册）；默认本地优先，需逐项改为「远程优先（网关覆盖本地）」；该覆盖只在活跃 Agent 作用域生效，冷会话或 preset 视图仍显示本地同名。网关 `agents` 不含 `dsh` 的条目不纳入 |
| DSH-GO 看不到状态条或额度面板 | 手机端需在 App 的「终端」把插件装进手机本机 `web` profile；更新过 `lib/` 后在「引擎」页重启引擎；再到插件详情页「原生界面」核对 `summary` / `quota` 是否正常 |

## 开发

```bash
npm run build                  # src/ → lib/（测试读 lib/，改 src/ 后先构建）
npm test                       # pretest 自动构建，依次运行 host / boot / client-render
node test/live-gateway.mjs     # 对已配置网关的真实读取（需要 DSH_HOME 里有配置；内存设置，不写真实配置）
```

`lib/index.js` 是宿主半，`lib/client.js` 是浏览器半（`window.__ModuleLoader__`），
`tools/page-globals.js` 生成 `lib/usage-globals.js`，`src/vendor/` 复制到 `lib/vendor`
（其中 `app.js` 仅作为 `tools/build-globals4.mjs` 的输入保留在 `src/`，不进入发布包）。
`docs/CONTRACT.md` 是两半之间的规范。

## 许可

MIT