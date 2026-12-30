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

## 合并了什么

- **推荐流**　保留 Codex 分批、去重、非视频过滤和优先使用 `item_title` 的逻辑，吸收 Muse 的多种列表结构和 50 条上限。`--limit` 默认 10，范围 1–50。最多 8 批，有效条目不足时可能少于指定条数。输出 `rank, aweme_id, title, author, likes, comments, shares, url`。标题缺失回退到 `desc`，缺失的计数为 `null`。
- **首批读取**　通过 OpenCLI Browser Bridge 读取当前导航的同源推荐响应，识别旧版 GET `/aweme/v1/web/tab/feed/` 和页面发起的 POST `/aweme/v2/web/module/feed/`。导航后最多等待 30 个一秒间隔，页面检查时间另计。若首页跳转至精选页，会在确认无拦截后尝试点击一次可见的“推荐”链接。精选页数据不作为推荐返回。连接不支持捕获、未获得有效响应、出现验证或扫码登录提示时停止，不补发首批 GET。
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

在 Mac 上用 OpenCLI 2.2.0 运行了 69 组断网模拟，覆盖推荐批次、延迟加载、精选跳转、登录提示、HTTP 200 拦截、回复归属、回执和模拟提交次数。v2 成功响应使用合成数据，真实成功响应的字段尚未确认。

Mac 现场排查发现旧版首批 GET 返回 HTTP 200 和 7 个字符的纯文本。页面原生 v2 请求也返回 HTTP 200，正文为 `blocked`，随后页面显示扫码登录。两个请求是否被同一环节拦截尚不确定。已停止线上测试，修复后的实际推荐列表与分页、评论预览和真实发布均未验证。没有发送真实评论。
