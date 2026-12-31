# OpenCLI 2.2.0 抖音适配器 · Codex × Muse 融合版

本包包含 `adapters/douyin`、`offline.mjs`、`results.json` 及校验清单。面向已有本地 `@jackwener/opencli@2.2.0` 的项目。无新增依赖。两条命令均由 `cli()` 注册，返回行数组，OpenCLI 负责 JSON 封装。**预览会联网，真实发送必须显式使用 `--publish`。**

## 快速使用

在已部署的 OpenCLI 项目根目录执行。先将占位值换成测试目标。

```sh
cli=./node_modules/.bin/opencli
"$cli" douyin feed --limit 5
"$cli" douyin reply "视频ID" --text "谢谢分享"
"$cli" douyin reply "视频ID" --comment-id "目标评论ID" --text "感谢解答"
"$cli" douyin reply "视频ID" --cid "子评论ID" --parent-cid "一级评论ID" --text "收到"
```

上述回复命令都只预览。先核对 `aweme_id`、`target_cid`、`parent_cid`、`target_user`、`target_text` 和 `text`。需要真实发送时由操作者单独确认目标、账号和正文。不要对写操作配置外部自动重试。

## 游客模式

在普通 Chrome 窗口打开一个 [抖音推荐页](https://www.douyin.com/?recommend=1)，等视频可以播放。页面有登录按钮时也可读取，出现登录浮层或验证提示时停止。

```sh
./node_modules/.bin/opencli douyin feed --source tab --limit 3
# 以下命令会在这个标签页点击一次“下一条”
./node_modules/.bin/opencli douyin feed --source tab --next --limit 1
```

- 默认 `--source auto` 用 OpenCLI 2.2.0 的 Browser Bridge 查找地址完全匹配的普通 Chrome 标签页。没有匹配时使用原有的独立页面模式。多个匹配时请只保留一个。只想读取已打开的页面时指定 `--source tab`。原有的响应捕获方式可用 `--source network` 指定。
- 标签页模式从当前卡片开始，只读取页面已经渲染的后续视频，不返回之前的视频，也不为凑足条数自动滚动。标题和计数来自页面，可能被缩写。JSON 的 `approximate_counts` 列出按万或亿换算的字段，缺失计数为 `null`。链接由两处相符的视频 ID 拼成。
- `--next` 只在已有的推荐页使用，最多点击一次，等待视频 ID 改变且播放器已加载。超时或有遮挡时停止。默认不点击。读取结束解除绑定，保留原标签页。
- 如果看到 AUTH_REQUIRED，说明检测到登录提示。EMPTY_RESULT 的 details.reason 可区分 no_next_card（没有后续卡片）、unchanged（有后续卡片但没切换）、active_card_missing（当前卡片消失）、player_pending 或 metadata_pending（已切换但播放或资料仍未就绪）。每次最多点击一次。若已切换，去掉 --next 读取，避免跳过视频。
- 本模式依赖 2.2.0 的浏览器会话接口、推荐页地址、播放器 DOM 和 data-e2e 属性。网页改版后可能需调整。

## 合并了什么

- **推荐流**　保留 Codex 分批、去重、非视频过滤和优先使用 `item_title` 的逻辑，吸收 Muse 的多种列表结构和 50 条上限。`--limit` 默认 10，范围 1–50。最多 8 批，有效条目不足时可能少于指定条数。输出 `rank, aweme_id, title, author, likes, comments, shares, url`。标题缺失回退到 `desc`，缺失的计数为 `null`。
- **独立页面首批读取**　通过 OpenCLI Browser Bridge 读取当前导航的同源推荐响应，识别旧版 GET `/aweme/v1/web/tab/feed/` 和页面发起的 POST `/aweme/v2/web/module/feed/`。导航后最多等待 30 个一秒间隔，页面检查时间另计。若首页跳转至精选页，会在确认无拦截后尝试点击一次可见的“推荐”链接。精选页数据不作为推荐返回。连接不支持捕获、未获得有效响应、出现验证或扫码登录提示时停止，不补发首批 GET。
- **响应与分页**　支持标准 JSON、逐行 JSON、Base64 封装以及 `aweme_list`、`data.aweme_list`、`list` 和 `data.list`。只在明确收到 v1 推荐数据且标记还有下一页时用 v1 GET 翻页。v2 只消费页面已加载的批次，不重放 POST，不跨接口续页。页面返回纯文本 `blocked` 时报告 `SECURITY_BLOCK`，扫码登录提示报告 `AUTH_REQUIRED`。遇到这些提示请停止。不会输出原始响应、请求头或会话信息。
- **定位回复**　`--cid`、`--comment-id` 等价。只有两个参数都省略才是直接评论。显式空值、冲突、非 10–25 位正整数一律拒绝。按 Muse 的思路限制文本长度并自动找父评论，保留 Codex 的手动指定和楼中楼分页。去除正文首尾空白后限 1–500 个 Unicode 码点，此限制属于本地策略。一级最多 10 页，每页 50 条。未指定父 ID 时最多查前 4 个有回复的有效楼层，每层最多 3 页，每页前等 5 秒。建议已知父 ID 时显式传 `--parent-cid`。
- **时间与安全**　GET 超时从 8 秒放宽到 30 秒。受命令总时限约束，默认预检预算 45 秒。核对失败、超时、遇登录墙或验证提示均停止，绝不将未找到的回复变成直接评论。输出 `status, aweme_id, title, target_cid, parent_cid, target_user, target_text, text, cid, url`。
- **单次提交**　沿用 Codex 的 `page.evaluateOnce`、同源表单、禁止重定向、提交前复核页面和 12 秒中止机制。回执需要成功状态、新评论 ID、原文和正确的回复关系。返回视频 ID 时也必须匹配。`preview` 表示未提交，`submitted` 表示取得匹配的回执，不保证审核结果或他人可见。`command_result_unknown`、超时或断连后先人工核对，不要重发。单次调用的保护无法阻止外部重复调用。

## 隔离部署与复测

将 `fusion` 目录放在已有 OpenCLI 项目根下，不要把文件散落到官方包。`_shared/official.js` 通过运行中的 OpenCLI 定位原包内部的共享函数，依赖 2.2.0 的目录结构。`adapters/douyin/package.json` 仅声明 ES 模块。下面用独立配置试装，不替换当前默认适配器。

```sh
set -e
cli=./node_modules/.bin/opencli
test "$("$cli" --version)" = "2.2.0"
(
  export OPENCLI_CONFIG_DIR="$PWD/.opencli-fusion-test"
  mkdir -p "$OPENCLI_CONFIG_DIR/clis"
  dest="$OPENCLI_CONFIG_DIR/clis/douyin"
  if [ ! -e "$dest" ] && [ ! -L "$dest" ]; then
    ln -s "$PWD/fusion/adapters/douyin" "$dest"
  fi
  test "$(readlink "$dest")" = "$PWD/fusion/adapters/douyin"
  "$cli" list --site douyin
  "$cli" adapter check douyin
  "$cli" douyin feed --help
  "$cli" douyin reply --help
)
# macOS 断网模拟测试。无需连接浏览器。
sandbox-exec -p '(version 1)(allow default)(deny network*)' node fusion/offline.mjs
```

其他系统可在禁网测试环境里执行 `node fusion/offline.mjs`。测试脚本使用模拟页面与合成 ID，不调用浏览器，不向抖音发请求。`results.json` 内的 `posts` 仅指模拟请求数量。OpenCLI 的 `adapter test` 会执行真实命令，不用于这套离线测试。

## 验证边界

在 Mac 上用 OpenCLI 2.2.0 运行了 82 组断网模拟，覆盖推荐批次、延迟加载、精选跳转、登录提示、HTTP 200 拦截、回复归属、回执和模拟提交次数。v2 成功响应使用合成数据，真实成功响应的字段尚未确认。

Mac 游客标签页实测成功。首次读取当前和预加载的两条视频，第一条互动数与浏览器显示相符。点击下一条后，当前 ID 与之前预加载的第二条一致，播放器时间前进。随后同一标签页停在第二条，连续切换未跑通。尚未验证 Windows、登录状态下的个性化推荐或评论发送。

旧版独立页面曾收到 v2 请求的 HTTP 200 纯文本 `blocked`，并出现扫码登录。未确认该请求与正在播放的推荐视频的关系，也未证实具体拦截原因。v2 成功数据仍为模拟，未实测独立页面的完整分页。
