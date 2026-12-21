# 番茄小说书源（映屏自建 · 官方直连）

给手机上的「阅读」(Legado) 用的番茄小说书源。**不用任何第三方书源**，规则全部自己写、可逐行阅读。

- 成品：`番茄小说-映屏自建.json`（可直接导入阅读）
- 字形映射表：`pua_map.json`（362 个被番茄网页字体替换的字符 → 真实字符）
- 生成脚本：`tools/build_tomato_source.py`（读 `pua_map.json`，重新产出成品 JSON）

## 为什么可以放心

| 环节 | 用到的地址 | 说明 |
|---|---|---|
| 搜索 | `novel.snssdk.com/api/novel/channel/homepage/search/search/v1/` | 番茄官方搜索接口，公开参数即可用 |
| 详情 | `fanqienovel.com/page/{book_id}` | 番茄官网书籍页，读页面内嵌的 `__INITIAL_STATE__` |
| 目录 | `fanqienovel.com/api/reader/directory/detail?bookId=` | 番茄官网目录接口 |
| 正文 | `fanqienovel.com/reader/{itemId}` | 番茄官网阅读页，读页面内嵌的章节正文 |
| 锁定章正文（可选） | `sdkapi.fanqieopen.com/open_sdk/reader/content/v1` | 番茄官方阅读 SDK 接口；**仅在你主动登录后**，带登录态请求（见「B 方案」） |

- 只访问 `fanqienovel.com`、`novel.snssdk.com`、`sdkapi.fanqieopen.com` 三个番茄官方域名，**没有任何第三方中转**（对比：旧书源里 `api-x.shrtxs.cn`、`test.devv`、`m.zym888.com`、`v1.gyks.cf`、`fanqie.hnxianxin.cn` 等都是别人的服务器）。
- 规则里没有混淆代码（对比：旧「番茄小说（优+++）」书源里塞了一段 16KB 的混淆 JS 给 `sdkapi.fanqieopen.com` 算签名，无法审计）。本自建书源的签名只有一行 md5 公式，见「B 方案」。
- 不登录时只访问网页版，**不传 Cookie**；登录是可选的，只有你手动在书源里登录番茄账号后，才会用你的登录态请求官方内容接口。不模拟看广告、不调用 `inspire_unlock`。

## 它是怎么工作的

1. **搜索**：官方搜索接口返回 `data.ret_data[*]`，取 `title / author / abstract / category / score / thumb_url / book_id`，`bookUrl` 拼成 `https://fanqienovel.com/page/{book_id}`。
2. **详情**（`ruleBookInfo.init`）：请求书籍页，取 `window.__INITIAL_STATE__` 里的 `page` 对象，整理成 `name/author/cover/intro/kind/wordCount/lastChapter`，同时 `java.put("book_id", ...)` 供目录用。
3. **目录**：`tocUrl` 用 `@get:{book_id}` 拼官方目录接口，`$.data.chapterListWithVolume[*].*` 摊平各卷章节，`chapterUrl` 为 `https://fanqienovel.com/reader/{itemId}`。
4. **正文**（`ruleContent.content`）：请求阅读页，取 `window.__INITIAL_STATE__` 里的 `reader.chapterData.content`，再把其中的私用区字符（U+E000–U+F8FF）按 `pua_map.json` 还原成真字；同时把正文插图还原成真实地址（见下）。

### 正文插图

网页源码里的图片是模板形式，前端脚本再替换成真实地址：

```
<img src="{{image_domain}}{"image_type": 1, "width": 640, "height": 427, "web_uri": "novel-static/30a4ebc186fd03217fed9c6538360117"}">
```

书源在 JS 里做同样的还原：`https://p3-novel.byteimg.com/<web_uri>~tplv-resize:<width>:0.image`（实测 640 宽约 34KB；不带 `~tplv-resize` 会 400，`/origin/` 原图 3MB 太大）。

> 注意：阅读会把**规则字符串**里的 `{{...}}` 先当 JS 表达式求值，所以 `@js` 规则里不能出现字面量 `{{`。`fixImg` 里的 `{{image_domain}}` 是用 `"{"+"{image_domain}"+"}"` 运行时拼出来的；构建脚本里有 `assert '{{' not in content_js` 防止再犯（否则会报 `ReferenceError: "image_domain" is not defined` / 获取正文失败）。

### 网页版限制：第 11 章起只有约 200 字试读

番茄官网网页版对未登录访客只放**前 10 章**全文。以《十日终焉》为例：目录 1496 章里 1486 章 `isChapterLock=true`，阅读页的 `chapterData.content` 只有约 200 字（开头试读），`chapterWordNumber` 才是全章字数。换别的书（抽查 2 本）同样是第 11 章起锁定。网页端只做导流，登录网页版也不能解锁，全文只在番茄 App 里。

因此书源对 `isChapterLock=true` 的章节会在开头加一段【映屏提示】，说明「只提供约 200 字试读、完整正文需在番茄 App 内阅读」，再接试读内容——避免看起来像解析截断。

想读全本只有两条路：① 用番茄 App；② 登录后走番茄官方 SDK 内容接口（见下「B 方案」）。本自建书源**不做**「模拟看广告解锁」（伪造广告曝光、违反用户协议，旧「优+++」书源的 `inspire_unlock` 调用本自建书源不实现）。

### B 方案：登录态 + 官方 SDK 内容接口（2026-12-20 深夜）

书源里写入了 `loginUrl: https://fanqienovel.com/`，并在 `ruleContent` 里加了锁定章的三段式逻辑：

1. **未登录**（`cookie.getKey("fanqienovel.com","sessionid")` 和 `source.getLoginInfoMap()["手动登录Token"]` 都取不到）：直接返回原来的【映屏提示】+ 网页版试读，不发任何额外请求。
2. **已登录**：取 `sessionid`，对锁定章调用番茄官方阅读 SDK 的内容接口：
   - `POST https://sdkapi.fanqieopen.com/open_sdk/reader/content/v1?novelsdk_aid=638505`
   - 请求体：`{"item_id":"<章节itemId>","need_book_info":0,"show_picture":1,"sdk_type":4,"sign":"<签名>"}`
   - 请求头：`Cookie: sessionid=<你的登录态>`
   - 调用写法沿用旧书源验证过的 `java.ajax("url,{method,body,headers}")` 单字符串形式。
3. **签名**（逆向自旧书源的混淆脚本，200 组随机输入与混淆脚本输出 0 差异；只依赖 `item_id`）：

   ```
   sign = md5("638505|" + item_id + "|0|1|4|0|0|33.1.0|5b1883d9-d7e9-4ad4-a60f-df82a415e432")
   ```

   规则里就是一行 `java.md5Encode(...)`，没有混淆代码。请求参数 `need_book_info=0, show_picture=1, sdk_type=4` 与公式中固定的 `0|1|4` 一一对应。
4. **响应处理**：接口可能返回 HTML 片段、JSON（`content` 字段）、或 JSON 字符串（`content` + `picInfos` 图片数组，图片拼成 `<img src="picUrl&__key=encrypt_key">`）；规则用递归 `findContent` 找 `content`，再按同样的字体映射解码、还原插图。如果接口返回空（无有效登录态时实测返回 **200 空 body**）或返回内容不比网页试读长，就回落到【映屏提示：已用你的番茄账号向官方接口请求本章，但仍只返回试读……】+ 网页试读。

**登录步骤**：阅读 → 我的 → 书源管理 → 找到「番茄小说（映屏自建·官方直连）」→ 编辑 → 右上角 ⋮ → 登录 → 在打开的番茄小说网页面点右上角头像登录（手机号/验证码等）→ 返回后点右上角 ✓ 保存 Cookie。之后回到章节点「刷新」。

**实测结果（2026-12-20 23:00，已登录账号「上地的坂井时风」）**：
- 登录态本身有效：`fanqienovel.com/api/user/info/v2` 带 `sessionid` 能返回账号昵称，说明 Cookie 读取与 `java.ajax` 请求头都正常。
- 但 `sdkapi.fanqieopen.com/open_sdk/reader/content/v1` 对本机登录态**返回 200 空 body**：锁定的 985/987 章如此，连**第 1 章（免费章）对照测试也是 0 字**。因此不是「这一章没解锁」，而是该接口对网页登录态 + 不调用解锁流程的请求不放行（旧「优+++」书源是每次先调 `inspire_unlock` 模拟看广告解锁、再调 `content/v1` 取正文；本自建书源不实现那一步）。
- 结论：B 方案能让书源识别登录态并真实发起官方接口请求，但**拿不到锁定章全文**；最终表现仍是【映屏提示】+ 约 200 字试读。登录入口和接口代码保留着（若以后账号/接口放行可直接用），提示文案会说明「已请求但接口没有返回正文」。

**限制与风险（务必知道）**：
- 想读全本请用番茄小说 App（在 App 内合法看广告/会员解锁）。
- 登录态保存在阅读的 Cookie 存储里（本机），书源只把它发给 `sdkapi.fanqieopen.com` 和 `fanqienovel.com`；使用非官方客户端请求接口存在被番茄风控（限流、登出、封号）的风险，是否登录由你决定。
- 不调用 `inspire_unlock`（看广告解锁接口），不伪造广告曝光。

### 书源 JSON 的两个格式坑

- 阅读本地导入/文件关联只认**数组** `[{...}]`（导出格式就是数组），单对象文件会被判为「不受支持的文件」。
- 导入更新已有书源时，阅读用 `lastUpdateTime` 判断「新增/更新/已有」：`本地 lastUpdateTime < 导入的` 才会显示为「更新」并默认勾选。构建脚本每次都会写入当前毫秒时间戳，所以重新导入即可原地更新，不用先删除旧书源。

### 正文解析的稳健性（2026-12-20 晚补充）

- `extractState` 改成**字符串感知**的花括号配对（跳过 JSON 字符串内部的 `{ }`、处理 `\"` 转义），并允许 `__INITIAL_STATE__ =` 两侧有空白。
- 解析失败时规则会自己用 `java.ajax(baseUrl)` 再取 1~2 次（应对偶发的验证页/空包）。
- 仍失败时提示里带上「收到 N 字节，开头：…」，方便判断是空包、验证页还是页面结构变化。
- 手机上更新书源的办法：把新 JSON 放到手机能访问的 HTTP 上，用 `am start -a android.intent.action.VIEW -d 'legado://import/bookSource?src=<URL编码后的地址>'` 打开阅读的导入弹窗，确认即可；本机是用 scrcpy 窗口点击完成的。
- 书源只改了规则、没改 `bookSourceUrl`，所以导入时显示「更新」而不是新增；阅读里已缓存的旧章节内容需要「刷新/重新加载」才会重取。

### 关于字形映射表

番茄官网阅读页的正文有一层字体混淆：页面 CSS 里挂了一个 `awesome-font/c/dc027189e0ba4cd.woff2` 子集字体（362 个字形），把「的、一、是……」等常用字替换成私用区码位，网页上靠这个字体才能正常显示，纯文本抓下来就是乱码。

`pua_map.json` 是这么得到的：把该 woff2 下载下来，逐个字形与思源黑体 `SourceHanSansCN-Normal.otf` 的轮廓做容差匹配（同一字形的轮廓点只差几个单位），362 个字形全部匹配上，其中 62 个是拉丁字母/数字（如 `D`、`4`、`g`）。解码效果：

```
一个老旧的钨丝灯被黑色的电线悬在屋子中央，闪烁着昏暗的光芒。……
```

**局限**：如果番茄哪天换了字体（woff2 文件名 hash 变化、字形集合变化），新出现的私用区字符会原样显示成方框，需要重新做一次映射表并重新生成书源。映射表 362 个字符已全部覆盖当前字体，两章实测 0 个遗漏。

## 手机上已经做了什么（2026-12-20）

- 新书源 `番茄小说（映屏自建·官方直连）` 已写入 `/sdcard/Android/data/io.legado.app.release/files/bookSource.json` 并置顶、启用（分组「番茄」）。
- 11 个旧的番茄相关书源已**停用**（未删除）：
  番茄小说（优+++）、番茄四合一、番茄小说（优+）×3、番茄小说（优+）（mgz）、🍅 番茄小说（自制）、🌙 番茄HD、番茄短剧（优++）、番茄听书（优++）、🌟番茄小说(官方)。
- 原书源文件已备份到同目录 `bookSource.json.bak-20261220`（手机内，12.8MB），需要回滚时把它复制回 `bookSource.json` 再重启阅读即可。
- 未改动其他非番茄书源（七猫、起点、晴天聚合、大灰狼等保持原样）。

## 使用

1. 打开「阅读」→ 书架右上角搜索 → 输入书名（如「十日终焉」）→ 结果里选 **番茄小说（映屏自建·官方直连）**。
2. 首次打开书会拉详情和目录（约 1500 章的目录接口约 400KB，稍等片刻）。
3. 前 10 章为完整正文（含插图）；第 11 章起网页版只给约 200 字试读，书源会在试读前加【映屏提示】说明。
4. 想尝试读锁定章全文：按上面「B 方案」在书源里登录番茄账号，再刷新该章。登录后仍只有试读时，提示会变成「已用你的番茄账号向官方接口请求本章，但仍只返回试读……」。不登录就不发额外请求。
5. 没做「发现/榜单」（`enabledExplore: false`），需要的话可以再补 `exploreUrl`。

## 重新导入 / 重新生成

- 重新导入：把 `番茄小说-映屏自建.json` 传到手机，阅读 → 我的 → 书源管理 → 右上角菜单 → 导入书源 → 本地文件；或直接把 JSON 发给阅读打开，或手机上打开 `legado://import/bookSource?src=<URL>` 深链（书源文件放 HTTP 上即可）。已有同名书源时会显示「更新」并自动勾选，点确认即原地替换。
- 更新规则后，阅读里已缓存的旧章节不会自动变，需要在阅读页菜单点「刷新/重新加载」或退出章节重进。
- 重新生成书源（改规则后）：`python tools/build_tomato_source.py`，会覆盖 `番茄小说-映屏自建.json`。
- 字体变了要重做映射：`tools/` 里的 `match_font6.py`（轮廓容差匹配）、`match_font7.py`（补拉丁字母/数字）、`finalize_map.py`（规范化并输出 `pua_map_full.json`）是当时用的脚本，路径写死为 `qa/_fq/` 工作目录，需按实际目录调整；依赖 `fonttools`、`brotli`、`numpy`。


## 附：旧「番茄小说（优+++）」书源修复（2026-12-20 23:10，23:16 补搜索）

书源库里的旧「番茄小说（优+++）」登录脚本在现版本阅读里不可靠，已修复并重新导入手机（同名「更新」覆盖，原正文/搜索/目录规则未动，仅改登录相关字段）：

- 修复 `login_` 里 `java.ajax` 的用户信息校验：`headers` 改为 `JSON.stringify({Cookie: "sessionid=..."})`（与正文规则里验证可用的写法一致，避免请求头丢失导致登录明明成功却提示「未获取到登录凭据」）。
- 修复 `cookie_` 拼接与空值判断：`cookie.getKey` / `source.getLoginInfoMap()` 都为空时不再拼出 `sessionid=undefined`；手动登录Token 优先读取 `手动登录Token`，兼容 `sessionid`。
- `java.startBrowserAwait` 打不开登录页时自动回退 `java.startBrowser` 并提示登录完成后点 [登录检查]；`l2(a,b)` 出错时直接 toast 报错，不再静默失败。
- `enabledCookieJar` 由 `false` 改为 `true`，让网页登录保存的 `fanqienovel.com` Cookie 能被书源正常读取；`enabled` 设为 `true`。
- 登录界面仍为 4 项：手动登录Token、[账号登录]、[退出登录]、[登录检查]；登录界面 JSON 改为标准双引号格式。
- 已导入手机并确认「已有」；修复后的副本保存在 `番茄小说-优+++（映屏登录修复）.json`，可重新导入。
- 测试方法：书源管理 → 番茄小说（优+++）→ 编辑 → 右上角 ⋮ → 登录 → 点 [登录检查]，已登录会提示「欢迎 你的昵称 登录成功！」；换账号先点 [退出登录] 再点 [账号登录]。

### 搜不到书的原因与修复（23:16）

- **原因**：旧「优+++」的 `searchUrl`、`ruleBookInfo`、`ruleToc`、`exploreUrl` 都调用 `xGorgon(...)`、`getBookId(...)`、`replaceCover(...)`、`splitArray(...)`、`gzip(...)` 等函数，这些函数**并不在书源 JSON 里**，而是「洛雅橙改版阅读Σ」等改版阅读内置的 JS 库；在标准阅读 3.22 里搜索时直接 `ReferenceError: "xGorgon" is not defined`，所以搜不到任何书（详情/目录/发现页同样会报错）。
- **修复**：
  - 搜索：改用官方公开搜索接口 `novel.snssdk.com/api/novel/channel/homepage/search/search/v1/`，`ruleSearch` 按 `$.data.ret_data[*]` 解析 `title/author/category/score/thumb_url/abstract/book_id`，`bookUrl` 指向 `https://fanqienovel.com/page/{book_id}`（与自建书源同一套已验证规则）。
  - 详情：改用 `fanqienovel.com/page/{book_id}` 页面内嵌 `window.__INITIAL_STATE__` 的 `page` 数据（`@get:{book_id}` 传给目录）。
  - 目录：改用官方目录接口 `fanqienovel.com/api/reader/directory/detail?bookId=`，章节地址 `https://fanqienovel.com/reader/{itemId}`。
  - 正文：保留原官方 SDK 解锁/取正文流程与原有混淆签名脚本，只修了两处取值：`item_id` 优先从 `baseUrl` 的 19 位数字取（失败再回退原 hex 解码），`book_id` 从 `book.tocUrl` 的 `bookId=` 或 `book.bookUrl` 取；`inspire_unlock` 返回非 JSON 时不再抛异常中断。
  - 发现页依赖缺失函数，先 `enabledExplore: false` 停用（清空 exploreUrl/ruleExplore），避免进发现页报错。
- 已重新导入手机（弹窗「更新」→「已有」），文件：`番茄小说-优+++（映屏修复）.json`。搜索「十日终焉」应能同时出现自建源和优+++两个结果。
