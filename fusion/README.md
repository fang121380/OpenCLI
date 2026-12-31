# OpenCLI 抖音适配器 · Codex × Muse

在 Chrome 里读取推荐视频、切换下一条，或在发送前核对视频、一级评论和楼中楼的目标。项目固定使用本地 `@jackwener/opencli@2.2.0`，提供 `douyin feed` 和 `douyin reply` 两条扩展命令。预览会联网，默认不发送。

## 从零运行

准备 Git、Node.js ≥ 20.18.1、npm 和 Chrome。下面的命令可在 PowerShell 或 macOS 终端执行。已有仓库时直接进入 `fusion`。单独复制本目录也可使用，复制时排除已生成的 `node_modules` 和 `.opencli`。

```sh
git clone --depth 1 --branch douyin-fusion-v2.2.0 https://github.com/fang121380/OpenCLI.git
cd OpenCLI/fusion
npm ci --ignore-scripts
npm test
```

在新目录首次安装即可。测试会验证文件清单、实际命令注册、帮助、静态检查和 88 组模拟，无需启动 Chrome。预期为 `Commands checked: 23` 和 `Offline cases passed: 88`。

1. 在 Chrome 普通窗口安装 [OpenCLI Browser Bridge](https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk)。要复现本次测试的 1.0.29 版本，也可在 `chrome://extensions` 中开启开发者模式并加载本分支的 `extension/`。使用其中一种即可。
2. 运行 `npm run doctor`，确认 `data.ok` 和 `extensionConnected` 都为 true。
3. 打开一个 [抖音推荐页](https://www.douyin.com/?recommend=1)。若落到精选页，点击左侧“推荐”。出现登录或验证要求时由本人在网页处理，等视频正常播放后再操作。

```sh
node run.mjs douyin feed --source tab --limit 3 -f json
node run.mjs douyin feed --source tab --next --limit 1 -f json
node run.mjs douyin search "电影" --limit 3
node run.mjs douyin detail "视频ID"
node run.mjs douyin comments "视频ID" --limit 5
```

## 安全预览

把引号中的 ID 换成实际数字，保留为字符串。先核对评论属于该视频。如果网页要求验证、出现 `blocked`、`SECURITY_BLOCK` 或登录墙，停止相关请求，交由本人处理。

```sh
node run.mjs douyin reply "视频ID" --text "谢谢分享"
node run.mjs douyin reply "视频ID" --comment-id "一级评论ID" --text "感谢解答"
node run.mjs douyin reply "视频ID" --cid "子评论ID" --parent-cid "一级评论ID" --text "收到"
```

三条示例均应返回 `status=preview`、`cid=null`。检查 `aweme_id`、`target_cid`、`parent_cid`、`target_user`、`target_text` 和 `text`。显式传入 `--publish` 才会触发实际发送，禁止对发送操作自动重试。官方 `comments --replies` 的总行数包含一级评论。小额度可能全部用于一级评论，可在视频详情页展开指定楼层核对父子关系。

## 推荐页读取规则

在普通 Chrome 窗口打开一个 [抖音推荐页](https://www.douyin.com/?recommend=1)，等视频可以播放。页面有登录按钮时也可读取，出现登录浮层或验证提示时停止。

```sh
./node_modules/.bin/opencli douyin feed --source tab --limit 3
# 以下命令会在这个标签页点击一次“下一条”
./node_modules/.bin/opencli douyin feed --source tab --next --limit 1
```

- 默认 `--source auto` 用 OpenCLI 2.2.0 的 Browser Bridge 查找地址完全匹配的普通 Chrome 标签页。没有匹配时使用原有的独立页面模式。多个匹配时请只保留一个。只想读取已打开的页面时指定 `--source tab`。原有的响应捕获方式可用 `--source network` 指定。
- 标签页模式从当前卡片开始，只读取页面已经渲染的后续视频，不返回之前的视频，也不为凑足条数自动滚动。标题和计数来自页面，可能被缩写。JSON 的 `approximate_counts` 列出按万或亿换算的字段，缺失计数为 `null`。链接由两处相符的视频 ID 拼成。
- `--next` 只在已有的推荐页使用，最多点击一次，等待视频 ID 改变且播放器已加载。超时或有遮挡时停止。默认不点击。读取结束解除绑定，保留原标签页。
- 窗口中央是直播卡片时，普通读取返回 `EMPTY_RESULT`、`details.reason=live_card` 和 `clicks=0`。显式指定 `--next` 可离开直播一次。若落在直播，返回 `live_card` 和 `clicks=1`，不会自动再翻一页。当前视频资料不完整时，禁止用预加载视频顶替。
- 如果看到 AUTH_REQUIRED，说明检测到登录提示。EMPTY_RESULT 的 details.reason 可区分 no_next_card（没有后续卡片）、unchanged（有后续卡片但没切换）、active_card_missing（当前卡片消失）、player_pending 或 metadata_pending（已切换但播放或资料仍未就绪）。每次最多点击一次。若已切换，去掉 --next 读取，避免跳过视频。
- 本模式依赖 2.2.0 的浏览器会话接口、推荐页地址、播放器 DOM 和 data-e2e 属性。网页改版后可能需调整。

## 合并了什么

- **推荐流**　保留 Codex 分批、去重、非视频过滤和优先使用 `item_title` 的逻辑，吸收 Muse 的多种列表结构和 50 条上限。`--limit` 默认 10，范围 1–50。最多 8 批，有效条目不足时可能少于指定条数。输出 `rank, aweme_id, title, author, likes, comments, shares, url`。标题缺失回退到 `desc`，缺失的计数为 `null`。
- **独立页面首批读取**　通过 OpenCLI Browser Bridge 读取当前导航的同源推荐响应，识别旧版 GET `/aweme/v1/web/tab/feed/` 和页面发起的 POST `/aweme/v2/web/module/feed/`。导航后最多等待 30 个一秒间隔，页面检查时间另计。若首页跳转至精选页，会在确认无拦截后尝试点击一次可见的“推荐”链接。精选页数据不作为推荐返回。连接不支持捕获、未获得有效响应、出现验证或扫码登录提示时停止，不补发首批 GET。
- **响应与分页**　支持标准 JSON、逐行 JSON、Base64 封装以及 `aweme_list`、`data.aweme_list`、`list` 和 `data.list`。只在明确收到 v1 推荐数据且标记还有下一页时用 v1 GET 翻页。v2 只消费页面已加载的批次，不重放 POST，不跨接口续页。页面返回纯文本 `blocked` 时报告 `SECURITY_BLOCK`，扫码登录提示报告 `AUTH_REQUIRED`。遇到这些提示请停止。不会输出原始响应、请求头或会话信息。
- **定位回复**　`--cid`、`--comment-id` 等价。只有两个参数都省略才是直接评论。显式空值、冲突、非 10–25 位正整数一律拒绝。按 Muse 的思路限制文本长度并自动找父评论，保留 Codex 的手动指定和楼中楼分页。去除正文首尾空白后限 1–500 个 Unicode 码点，此限制属于本地策略。一级最多 10 页，每页 50 条。未指定父 ID 时最多查前 4 个有回复的有效楼层，每层最多 3 页，每页前等 5 秒。建议已知父 ID 时显式传 `--parent-cid`。
- **时间与安全**　GET 超时从 8 秒放宽到 30 秒。受命令总时限约束，默认预检预算 45 秒。核对失败、超时、遇登录墙或验证提示均停止，绝不将未找到的回复变成直接评论。输出 `status, aweme_id, title, target_cid, parent_cid, target_user, target_text, text, cid, url`。
- **单次提交**　沿用 Codex 的 `page.evaluateOnce`、同源表单、禁止重定向、提交前复核页面和 12 秒中止机制。回执需要成功状态、新评论 ID、原文和正确的回复关系。返回视频 ID 时也必须匹配。`preview` 表示未提交，`submitted` 表示取得匹配的回执，不保证审核结果或他人可见。`command_result_unknown`、超时或断连后先人工核对，不要重发。单次调用的保护无法阻止外部重复调用。

## 运行隔离与复测

启动器 `run.mjs` 只在子进程中设置 `OPENCLI_CONFIG_DIR`。它在项目的 `.opencli/clis/douyin` 创建指向适配器源码的目录链接，Windows 使用目录联接。已有不同目标时停止，保留原文件。可执行 `node run.mjs list --site douyin` 和 `node run.mjs adapter check douyin` 单独复查。将整个项目移动后若旧链接失效，可重新解压到新目录。

`_shared/official.js` 依赖 OpenCLI 2.2.0 的内部目录结构。升级前需重新验证。模拟程序 `offline.mjs` 使用合成 ID、模拟页面和模拟请求。`results.json` 的 posts 仅指模拟次数。不要用会执行真实命令的 `adapter test` 替代离线测试。SHA256SUMS 按 Git 中的 LF 字节生成，修改源文件后需重新核对结果并更新清单。

## Windows 实测范围

Windows 11、Node 24.19.0、Chrome for Testing 161、Bridge 1.0.29。未登录时遇到登录提示并停止。登录后，实测推荐卡片读取、页面方向键、连续 4 次下一条、从直播切换到短视频、搜索 3 条、视频详情、5 条一级评论、三种预览。一次详情请求返回 HTTP 504，后续官方详情与前台预览成功。单次成功不能保证网络长期稳定。没有实测真实发送。

## 早期 Mac 验证记录

在 Mac 上用 OpenCLI 2.2.0 运行了 82 组断网模拟，覆盖推荐批次、延迟加载、精选跳转、登录提示、HTTP 200 拦截、回复归属、回执和模拟提交次数。v2 成功响应使用合成数据，真实成功响应的字段尚未确认。

Mac 游客标签页实测成功。首次读取当前和预加载的两条视频，第一条互动数与浏览器显示相符。点击下一条后，当前 ID 与之前预加载的第二条一致，播放器时间前进。随后同一标签页停在第二条，连续切换未跑通。当时未覆盖 Windows 或真实评论发送。

旧版独立页面曾收到 v2 请求的 HTTP 200 纯文本 `blocked`，并出现扫码登录。未确认该请求与正在播放的推荐视频的关系，也未证实具体拦截原因。v2 成功数据仍为模拟，未实测独立页面的完整分页。
