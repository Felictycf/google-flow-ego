---
name: google-flow-ego
description: 用 Ego Browser 在单个 Google Flow（flow.google.com）项目标签页里批量生成图片/视频并下载到本地（最多 3 个同时进行），按提交回执把结果对应回提示词。当用户要求用 Google Flow / Veo / Omni / Nano Banana 生成图片或视频并下载时使用。
---

# Google Flow 单标签页批量生成（`flowq`）

## 硬性规则（每次都要遵守）

1. **只用一个标签页**：Ego 空间 `hualun-flow`（可用环境变量 `FLOWQ_SPACE` 改名）里那一个 Flow 项目主界面标签页。不开新标签页，不建多个空间或"槽位"。
2. **不刷新、不跳转**：不 `reload`、不 `goto`、不改地址栏。页面里有一个标记 `window.__fqMarker`，标记消失就说明页面被刷新过，工具会立刻停止。必须刷新时先问用户。
3. **不进详情页**：下载一律走卡片菜单：悬停卡片 → `⋮ 更多选项` → `下载` → 选清晰度。
4. **最多 3 个同时进行**：同一批只做一种类型（全图片或全视频），同时在途最多 3 个，完成一个补一个。
5. **默认 720p**：视频一律按 720p 生成、按 720p 原始尺寸下载；图片下载 1K 原始尺寸。**只有用户额外要求时**才下载 1080p / 2K（服务器高清重塑，每个约多等 1 分钟，0 点）或 4K。
6. **4K 要扣点，必须用户明确要求**：视频 4K 每个 50 点。使用时加 `--download 4K --approve-4k-credits 50`；菜单上显示的点数和批准的不一致就不点。
7. **「Flow 智能体」开关保持关闭**：开着时传统参数面板会被隐藏。

## 工具

- 入口：`python3 <skill目录>/scripts/flowq.py run …`（`<skill目录>` 是本 Skill 所在目录）
- 浏览器端脚本：`scripts/flowq_bridge.mjs`（由 `flowq.py` 注入参数后交给 `ego-browser nodejs` 执行）
- 依赖 [hualun-hajimi-flow](https://github.com/JasonHualun/hualun-hajimi-flow)（默认路径 `~/.local/share/hualun-hajimi-flow`，可用 `HUALUN_FLOW_HOME` 指定），只用它的 `configure`（设置模型/比例/时长）和 `quote`（读点数报价）。`flowq` 会先在页面里装好它需要的网络记录器，所以它不会再刷新页面。

### 前置条件
- Ego 里 `hualun-flow` 空间中**恰好有 1 个** Flow 项目主界面标签页（不是详情页）。没有就请用户自己打开，不要替用户跳转。
- 同一批里提示词不能重复（结果按提示词对应）。

### 用法

```bash
# 图片（Nano Banana 2 Lite 为 0 点；下载 1K 原始尺寸，或 2K 已高清重塑）
python3 <skill目录>/scripts/flowq.py run \
  --kind image --jobs prompts.txt --model 'Nano Banana 2 Lite' --aspect 9:16 \
  --approve-credits 0 --download 1K --out out/flow/<任务名>

# 视频（Omni 1.2 Flash 4 秒 720p 为 12 点/个；下载 720p 原始尺寸，或 1080p 已高清重塑）
python3 <skill目录>/scripts/flowq.py run \
  --kind video --jobs prompts.txt --model 'Omni 1.2 Flash' --aspect 9:16 --resolution 720 --duration 4 \
  --approve-credits 12 --download 720p --out out/flow/<任务名>
```

- `--jobs`：`.txt` 每行一个提示词（id 自动编号），或 `.json` 格式 `[{"id":"s01","prompt":"…"}]`，文件名按 id 保存。
- `--approve-credits`：每个的预期生成点数，必须和页面报价一致，否则不提交。提交视频后还会核对账户余额，每个扣点不符就停止继续提交。
- `--download`：视频 `720p`（默认）/ `1080p` / `4K`；图片 `1K`（默认）/ `2K` / `4K`。`--resolution` 不写时视频默认按 720 生成。
- `--approve-4k-credits`：只有 `--download 4K` 时需要，填菜单上显示的每个点数（视频 50）。
- `--skip-configure`：保留输入框当前设置（仍会报价核对）。
- `--resume`：中断后从 `<out>/flowq_state.json` 继续；已提交的不会重复提交。
- `--concurrency`：1–3，默认 3。

## 工作原理（排错时看）

1. **提交**：在输入框输入提示词 → 点「开始生成」，两次提交间隔 2.5–4 秒随机。每次提交前核对输入框参数没变。
2. **对应**：页面里装了只读网络记录（`window.__fqNet`）。Flow 对每次提交、每次完成都会回一条 batchexecute 回执，里面有**完整提示词原文**和 ID：
   - 视频提交回执 `YhhmEf`：素材 ID、视频文件 ID、扣点后余额。
   - 完成回执 `as29s`：记录结构 `[文件ID, 项目ID, 素材ID, null, null, [时间, 提示词, …, [状态], 1, 封面地址, [], null, 文件字节数]]`。视频状态 `[6]` 生成中、`[3]` 完成；图片没有状态字段，出现封面地址就是完成。
   - 不靠卡片标题对应（标题是 Flow 自动起的短名，会重名）。
3. **找卡片**：用完成回执里封面地址的 `/asb/<标识>` 去匹配网格卡片里 `img/video/source` 的地址，必须恰好 1 张。
4. **下载**：卡片菜单下载，Ego 用 `waitForEvent('download')` 接住，直接存到 `<out>/<id>.<扩展名>`，不弹保存框。Flow 的下载文件名里带文件 ID，和记录的 ID 不一致就不保存。
5. **校验**：`ffprobe` 检查分辨率和时长；720p 视频还会核对文件字节数和服务器报的一致。

## 实测数据（2026-12-03）

| 项目 | 结果 |
| :--- | :--- |
| 3 张图同时生成（Nano Banana 2 Lite，9:16） | 约 10 秒内全部完成，下载 1K = 768×1376 |
| 视频 720p 下载 | 约 1 秒，720×1280，4.03 秒，字节数与服务器一致 |
| 视频 1080p 下载 | 约 57 秒（服务器高清重塑），1080×1920，3.92 秒 |
| 下载菜单选项 | 视频：270p GIF / 720p 原始尺寸 / 1080p 已高清重塑 / 4K（50 点）；图片：1K 原始尺寸 / 2K 已高清重塑 / 4K |

## 已知限制
- 1080p / 2K 下载要等服务器重塑，期间这一批暂停补交新任务（下载是逐个等待的）。
- Ego 的 `nodejs` 输出是批量返回的，进度以 `<out>/flowq_state.json` 为准。
- 生成失败目前只能靠超时（默认 600 秒）判断，超时的任务标记为 `timeout`，不会自动重交。
