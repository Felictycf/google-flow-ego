# google-flow-ego

在 **一个** Google Flow（flow.google.com）项目标签页里批量生成图片和视频，最多 3 个同时进行，生成完自动下载到本地并校验。

浏览器用 [Ego Browser](https://lite.ego.app/)，复用你已经登录的 Google 账号，消耗的是你自己 Flow 账号的点数。不调用 Google Cloud / Vertex API，也不导出 Cookie。

[English summary](#english-summary)

> [!WARNING]
> 这是非官方工具，和 Google 没有任何关系。它在网页上模拟真人操作，自动化仍可能违反 Google 服务条款，账号可能因此受限。用不用、怎么用由你自己判断，风险自负。生成会消耗 Flow 点数，请自己确认每次的费用。

## 它做什么

- 只用一个标签页：不开新标签页，不刷新页面，不跳转，也不进视频详情页。
- 连续提交：同时在途最多 3 个，完成一个补一个。
- 按回执对应结果：Flow 对每次提交和每次完成都会返回一条回执，里面有完整的提示词原文和素材 ID。工具靠它把结果对应回提示词，不靠卡片标题（标题是 Flow 自动起的，会重名）。
- 下载走卡片菜单：悬停卡片 → `⋮ 更多选项` → `下载` → 选清晰度，和你手动右键下载一样。
- 扣点保护：提交前核对页面报价；视频每提交一个就核对一次余额，扣点不对就停止继续提交。4K 必须单独批准。
- 下载后用 `ffprobe` 校验；720p 视频还会核对文件字节数和服务器报的是否一致。

## 环境要求

- macOS 或 Linux，Python 3.10+，Node 不需要单独装（Ego 自带）
- `ffmpeg` / `ffprobe`
- [Ego Browser](https://lite.ego.app/)，`ego-browser` 在 PATH 里
- [hualun-hajimi-flow](https://github.com/JasonHualun/hualun-hajimi-flow)：本工具借用它的 `configure`（设置模型、比例、时长）和 `quote`（读取点数报价）

## 安装

```bash
# 1. 依赖：hualun-hajimi-flow（默认放在这个路径；放别处就设置 HUALUN_FLOW_HOME）
git clone https://github.com/JasonHualun/hualun-hajimi-flow ~/.local/share/hualun-hajimi-flow
chmod +x ~/.local/share/hualun-hajimi-flow/hualun-flow

# 2. 本仓库
git clone https://github.com/Felictycf/google-flow-ego
```

想当作 Agent Skill 使用，就把仓库放进 Agent 的 skills 目录（例如 `~/.gemini/config/skills/google-flow-ego`），Agent 会读取 [SKILL.md](SKILL.md)。

## 准备浏览器

1. 把已登录 Google 账号的浏览器资料导入 Ego（`ego-browser import --browser chrome --profile "<资料目录>" --no-default`），确认能打开 Flow。
2. 在 Ego 里建一个名叫 `hualun-flow` 的任务空间（名字可用 `FLOWQ_SPACE` 改），在里面打开**一个** Flow 项目页。
3. 关掉输入框旁边的「Flow 智能体」开关，它开着时传统参数面板会被隐藏。

## 用法

```bash
# 3 张图（Nano Banana 2 Lite 为 0 点），下载 1K 原始尺寸
python3 scripts/flowq.py run --kind image --jobs examples/images.txt \
  --model 'Nano Banana 2 Lite' --aspect 9:16 --approve-credits 0 --out out/images

# 3 个视频（Omni 1.2 Flash，4 秒，默认按 720p 生成和下载，每个 12 点）
python3 scripts/flowq.py run --kind video --jobs examples/videos.txt \
  --model 'Omni 1.2 Flash' --aspect 9:16 --duration 4 --approve-credits 12 --out out/videos
```

| 参数 | 说明 |
| :--- | :--- |
| `--jobs` | `.txt` 每行一个提示词；或 `.json`：`[{"id": "s01", "prompt": "..."}]`，文件按 id 命名。同一批提示词不能重复 |
| `--approve-credits` | 每个的生成点数，必须和页面报价一致，否则不提交 |
| `--download` | 视频 `720p`（默认）/ `1080p` / `4K`；图片 `1K`（默认）/ `2K` / `4K` |
| `--approve-4k-credits` | 只有 `--download 4K` 时需要，填菜单上显示的每个点数（视频 4K 目前 50 点）|
| `--concurrency` | 同时在途数量，1–3，默认 3 |
| `--skip-configure` | 不改输入框当前设置（仍会核对报价）|
| `--resume` | 中断后从 `<out>/flowq_state.json` 继续，已提交的不会重复提交 |

环境变量：`FLOWQ_SPACE`（Ego 空间名，默认 `hualun-flow`）、`HUALUN_FLOW_HOME`（hualun-hajimi-flow 路径）、`FLOWQ_HUALUN_STATE`（hualun-flow 的队列目录）。

## 实测（2026-12-03）

| 项目 | 结果 |
| :--- | :--- |
| 3 张图同时生成 | 约 10 秒内全部完成；1K = 768×1376 |
| 3 个视频同时生成（4 秒） | 约 1 分钟全部完成；720×1280，字节数和服务器一致 |
| 720p 视频下载 | 约 1 秒 |
| 1080p 视频下载 | 约 57 秒（服务器高清重塑）；1080×1920 |

## 原理

页面里装一个只读的网络记录器（不刷新页面），记下 Flow 的 batchexecute 回执：

- `YhhmEf`：视频提交回执，含提示词、素材 ID、视频文件 ID、扣点后余额。
- `as29s`：完成回执，记录结构是 `[文件ID, 项目ID, 素材ID, null, null, [时间, 提示词, …, [状态], 1, 封面地址, [], null, 字节数]]`。视频状态 `[6]` 表示生成中、`[3]` 表示完成；图片没有状态字段，出现封面地址就算完成。

用完成回执里封面地址的 `/asb/<标识>` 在网格中找到唯一对应的卡片，再从卡片菜单下载。Flow 的下载文件名里带文件 ID，和记录的不一致就不保存。

页面里还放了一个标记 `window.__fqMarker`，标记消失说明页面被刷新过，工具会立即停止，避免重复提交。

## 已知限制

- 1080p / 2K / 4K 要等服务器重塑，目前逐个等待，期间不补交新任务。连续多个 1080p 时，总耗时约是 720p 的 2.5–3 倍。
- 生成失败目前只能靠超时判断（默认 600 秒），超时的任务标记为 `timeout`，不会自动重交。
- 依赖 Flow 网页的结构和回执格式，Google 改版后可能需要调整。

## 致谢

- [hualun-hajimi-flow](https://github.com/JasonHualun/hualun-hajimi-flow)（作者：AI训练师花伦）：报价核对、参数配置，以及 Ego 浏览器桥接的思路。
- [Ego Browser](https://lite.ego.app/)

## English summary

Batch-generate Google Flow images and videos from **one** browser tab (Ego Browser, your own signed-in account and credits). Up to 3 jobs in flight; results are matched to prompts through Flow's own submit/completion replies (not card titles) and downloaded via the card menu (720p by default; 1080p/2K/4K only on request, 4K requires explicit credit approval). No reloads, no navigation, no detail pages, no extra tabs. Unofficial, use at your own risk. MIT licensed.
