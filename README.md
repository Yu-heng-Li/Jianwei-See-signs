[README.md](https://github.com/user-attachments/files/35931628/README.md)
 见微 · 本期 demo（2026-12-05）

把「设备导入的一天」变成一条时间轴和三类发现；页面长什么样，由你在首次打开时选的那几个用途决定。
本目录同时是**这一场的分工实验记录**：六个角色、六种模型，按契约各自开工，最后由一个独立角色验收。

## 跑起来

```bash
node 见微-电脑端/看板/server.mjs          # 默认 8899
# 打开 http://127.0.0.1:8899/
```

首次打开会进「用途选择」两屏（可跳过，跳过也算选过），之后看板就是这个用途下的排序。
测试用 8898：`node 见微-电脑端/看板/server.mjs --port 8898`，可用 `YJWW_DATA_DIR` 指向临时数据目录做隔离。

## 这一场做了什么

- 数据：2026-09-03 ~ 12-04 共 28 天、62 条事件（跑步 25 + 日常 37）。**全部为合成数据**，每条带 `note:"demo 数据"`、`value.demo=true`；数字精确复现总设计文档里的 4'55"/8'02"/1.63 倍、10 月 6'38"/11 月 6'36" 等。
- 页面：今天 / 近 7 天 / 近 30 天三档；每条记录标来源（设备测的、你说的、从截图读的）；发现区 D1 配速极值、D2 月度均值、D3 隔了几天，数据不足时给「需要至少 N 条，当前 M 条」而不是硬算。
- 不做：反馈层（名额池、忙闲、卡片、profile、推送）—— 一期没这层。

## 目录

| 路径 | 内容 |
| --- | --- |
| `CONTRACT.md` | **唯一真源**：范围、九条裁决、数据契约、接口签名、逐字文案、写域表、验收 A1–A7 |
| `见微-电脑端/看板/` | 页面 `index.html`、服务 `server.mjs`、事实层 `lib/discover.mjs`、用途层 `lib/orientation.mjs`、数据 `data/`、`config.json`、`tests/` |
| `tools/` | `gen-data.mjs` 造数据、`check-data.mjs` 数据自检（83 项）、`gfit.mjs` Google Fit CSV 解析、`gfit-to-events.mjs`、`layout-cdp.mjs` 用 Edge 量真实布局数字（见下） |
| `fixtures/` | 导入样例：`export-google-fit.csv`、`data-mini`（三天小样本） |
| `expected.json` | 所有期望数字（月条数、极值、均值、条数、D1–D3 文案） |
| `verify/` | 独立验收脚本 `accept.mjs` + 机器结果 `accept-result.json` |
| `reports/accept.md` | 验收报告（含 6 条 findings 原文） |
| `plan/taskcards.md` | 规划层从契约翻出来的六张任务卡 |
| `plugin/dsh-jiewanwu-panel/` | DSH 插件包：会话页「见微」视图，点开即用，自带本地服务 |
| `_baseline_原始/` | 本轮改动之前的原始看板副本，可 diff |
| `_scratch/` | 过程中的一次性脚本（可删） |

## 四道闸，全过

```
node tools/check-data.mjs                        # 83 项数据自检
node 见微-电脑端/看板/tests/lib/run.mjs           # 2/2 个测试文件通过
node 见微-电脑端/看板/tests/ui/smoke.mjs          # 3 项页面/接口 smoke
node verify/accept.mjs                           # 63 项独立验收，10 组全通过

# 布局不再靠肉眼：起服务后用无头 Edge 按不同窗口尺寸量「谁越界、谁溢出、几列卡片」
node 见微-电脑端/看板/server.mjs --port 8881 &
node tools/layout-cdp.mjs --target http://127.0.0.1:8881 --sizes 800x560,900x640,1200x800,1500x900
# 末行「LAYOUT 全部尺寸通过」= 没有横向溢出、没有越出视口；细节见 reports/ui-critique.md
```

验收脚本**不 import 看板任何代码**，自己读 `data/**/events.jsonl` 重算 295/482/1.63/月均/日期差，再打 HTTP 比对页面与接口文案；另做一次变异验证（把 295 改成 296 后脚本必须失败），证明它不会自证。

## 分工怎么走的

| 角色 | 模型 | 干什么 | 写域 |
| --- | --- | --- | --- |
| 规 gui | gpt-6.2-astra（high） | 读契约翻任务卡 | `plan/` |
| 数 shu | deepseek-v4.1-flash | 造 62 条数据、自检脚本、CSV 转换 | `看板/data/`、`config.json`、`fixtures/`、`expected.json`、`tools/` |
| 码 ma | claude-fable-5-1（high） | 事实层：配速/均值/倍率/日期差 | `看板/lib/discover.mjs` |
| 用 ori | qwen3.5-plus | 用途层：用途→权重、落盘 | `看板/lib/orientation.mjs`、`data/orientation.json` |
| 面 mian2 | gpt-6.1-sol | 页面与服务 | `index.html`、`server.mjs`、`tests/ui/` |
| 审 shen | claude-opus-5-5（high） | 独立验收，只读源码 | `verify/`、`reports/` |
| lead（我） | deepseek-v4.1-flash | 守契约、核数字、集成、最终裁决 | `CONTRACT.md`、`tests/lib/run.mjs` |

原则一句话：**算数的用推理强的，搬数字的用最便宜的，验收的最贵**——跟品牌无关，跟谁最可能算错有关。

### 本场对分工的结论

1. **能跑通，而且模型差异是真的**：同一个契约下，事实层那个模型（fable）自己把「倍率 1.63、月均四舍五入到秒、日期差按日历天」全算对了；数据层那个便宜模型造的 62 条数据一次过 83 项自检。反过来，把用途层和事实层塞给同一个模型，两个模型会去改同一个目录——**按目录切人比按层切人可靠**。
2. **一个模型跑不动整条链**：呈现层第一任（gemini-4-neon 路由）拿到任务时环境里没有任何执行工具，只能交回「无法执行」。换 gpt-6.1-sol 后一次交付通过。这条不是分工设计的问题，是**选模型时要先确认这条路由带不带工具**。
3. **必须有一个不写代码的验收人**：6 条 findings 里 5 条是实现者自己看不见的（推算/建议语气、来源回退文案不一致、测试残留目录、pace 与 distance 不自洽），最后一条还是**数据层与事实层的口径冲突**——只有第三方重算才暴露。
4. **拆解层不单设**：本期就六张卡，再加一层只多一次传导失真。规划层（规）的产出是任务卡，不是"把任务再拆一遍"。

## findings 处置（详见 `reports/accept.md`）

| 编号 | 问题 | 处置 |
| --- | --- | --- |
| F1 | 来源标注出现「推算的」 | 改「从截图读的」，符合契约 §2 |
| F2 | 接口返回评价/建议语气 | 全部改成陈述句，结构不动（老字段不变） |
| F3 | 17 条 pace 与 distance 自算对不上 | 距离改 3 位小数，使 `round(600/km)` 恰等于记录里的配速；`check-data` 增加自洽检查 |
| F4 | 未知来源回退成「从截图读的」 | 统一回退「来源未标明」 |
| F5 | 测试残留 `data-test-orientation` | 清理改 `after(cleanup)`，残留删除 |
| F6 | 空态引导只在记录列表 | 保留（A2 按"不白屏"判过），不阻塞 |

## 桌面版（免安装便携版，2026-12-06）

两种分发，压缩包在 `release/`：

| 文件 | 大小 | 适合谁 |
| --- | --- | --- |
| `release/见微-桌面版.zip` | 137 KB | 机器上已经有 Node 22 或 DSH |
| `release/见微-桌面版（带Node）.zip` | 33 MB | 什么都没有的机器 |

解压到固定目录（**别在压缩包里直接双击**），双击 `启动见微.cmd`，或 `见微.vbs` 无窗口启动。启动器按顺序找运行时：包内 node.exe → 系统 Node → DSH 自带的 Node。

- 数据在 `%APPDATA%/见微/data`；目录为空时第一次从包内 `panel/data` 播种 28 天演示数据（每条带 demo 数据 字样）。想从零开始：删掉 `%APPDATA%/见微/data` 再启动。
- 日志在 `%APPDATA%/见微/panel.log`，起不来先看它。
- 不带 Node 那份可以原地升级：把任意 Node 22 的 node.exe 放进解压根目录即可，启动器会优先用它。
- 重建：`bash desktop/build-portable.sh`（`build-panel.sh` 从 `见微-电脑端/看板` 整份复制，只删 tests、README、`data/orientation.json`）。

早期做过 Electron 打包 exe，两条路都堵死了：未签名会被 SmartScreen 拦，而且本机沙箱里 Electron 建窗口一律退 0x80000003 STATUS_BREAKPOINT。已放弃，改回“借机器上已有的 Node + 浏览器”。

---

## 界面风格：深海 / Galaxy（2026-12-06 上午加）

设置页顶栏多一行「界面风格」，两套皮肤：

| 名字 | 长相 |
|---|---|
| 深海（默认） | 现在的样子：深蓝底、16–20px 大圆角、蓝紫渐变按钮 |
| GitHub Galaxy | 照 GitHub Primer 深色做：`#0d1117` 底、1px `#30363d` 细边、6px 圆角、绿 `#2ea043` 主按钮、卡片 12px |

- 换完立刻生效，记在 `localStorage.jw_skin`；网址加 `?skin=galaxy` 可以直接看这一套。
- 查证过的事：GitHub 自家的 Galaxy 设计系统**没有公开仓库**（`github/galaxy` 404）；搜到最像的 `uiverse-io/galaxy` 是 3000+ 社区小组件，不是整页模板 ⇒ 皮肤是照 Primer 的视觉规矩手写的，不是套模板。
- 量过（无头 Edge，1500×950）：deep → .box #14171f / 16px、卡片 #171f24 / 20px、按钮蓝紫渐变；galaxy → body #0d1117、.box #0d1117 / 6px / 边 #30363d、卡片 #161b22 / 12px、主按钮 rgb(46,160,67)→rgb(35,134,54)。两套都过了 10 个尺寸的布局自检。

## 在浏览器打开：选哪个浏览器（2026-12-06 上午加）

心率卡上的「在浏览器打开」不再是盲开系统默认浏览器，而是先列一遍本机检测到的浏览器：

- `GET /api/browsers` → `{ok, browsers:[{id,name,path,serial,app}], recommended}`；只认装了 exe 的（Edge / Chrome / Brave / Vivaldi / Firefox），`serial` 标它能不能读串口，`recommended` 取第一个能读串口的。
- `POST /api/pulse/open-browser {browser}`：Chromium 系用 `--app=URL`（没有地址栏，像个小软件）；Firefox 直接 400「不支持 Web Serial」；`{dry:true}` 只回将要执行的 cmd 不真开（测试用）。
- 实测（本机）：检测到 Edge `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`（serial true，推荐）+ Firefox（serial false）；dry → `msedge.exe --app=http://127.0.0.1:8902/`；指定 firefox → 400。
- 单测 `tests/lib/browsers.test.mjs` 6 例（什么都没装 / 只装 Edge / Firefox+Edge 推荐 Edge / 只有 Firefox / `--app` 参数 / 只认绝对路径）。

## 已知限制

- 数据是合成的，真实那 25 条跑步记录不在本机；`fixtures/export-google-fit.csv` 可走真实导入路径（`POST /api/import`，正文 `{content: csv 原文, filename}`，服务端嗅探首行 `Start time` 自动转事件包）。
- D3 主样本只有 1 天间隔（判"不触发"）；「9 天了」那句放在 `expected.json` 的 `d3Example`，用来验文案模板。
- 真实浏览器未参与验收（本机没有开调试端口的 Chrome），页面验的是"内联 JS 能执行 + 必需文案存在 + HTTP 字段齐全"。

## 插件包

`plugin/dsh-jiewanwu-panel/dsh-jiewanwu-panel-0.4.24.tgz`（最新）
左侧应用栏注册「见微」图标（`sidebar.panellist`），整页本体在 `main` 槽位（同一个 id 寻址）；会话标题栏右侧另有一个「浏览器打开」小按钮。第一次请求时自动拉起包内服务（`panel/server.mjs`，端口自动挑），数据落在 `~/.dsh/见微/data`（首次从包内播种），日志 `~/.dsh/见微/panel.log`。

装法（Windows 双击即可）：

```text
install.cmd        # 解包 + 写 dependencies link: + 加 bundles + 建 node_modules junction
```

装完必须重启 DSH。装之前先停掉正在跑面板的 node 进程，否则目录被占用（`Device or resource busy`）。

## 实验模式 + 手机端（2026-12-06 凌晨加）

演示用。顶栏点「实验模式」，出一块面板：局域网地址、4 位配对码、已连几台、四步演示流程，外加一个「卡片推出时自动落一条记录」的开关（一次会话只落一条，不点保存也留证）。

手机端是同一个服务上的 `/m` 页面，不用装 App：手机连同一个 Wi-Fi，浏览器打开面板上那条 `http://<局域网 IP>:<端口>/m`，输一次 4 位数配对码（换来的 token 存在手机 localStorage）。

- 页面上：三档心率大字（正常/过高/过低，阈值只读 `看板/config.json` 的 `hr`）+ 鲸鱼 + 当前那句人话；往下是推送卡（紧张卡优先，其余是 D1–D3）；再往下是今天的生活线，每条带来源。
- 实时通道是 SSE（`/api/m/stream?k=<token>`）：每来一行心率推一次，紧张卡推出时推一张，落盘后通知刷新；断线自动退回 2 秒轮询。
- 手机上点一次「打开提醒」，卡片来了能响（安卓 Chrome；iOS Safari 不支持网页推送，只能看页面闪一下 + 震）。

安全边界：服务默认监听 `0.0.0.0`，但**非本机请求只放行** `/m`、`/api/m/pair`、`/api/m/summary`、`/api/m/stream`、`/api/health`，其余 403；token 只发给本机。只想给本机用：`YJWW_HOST=127.0.0.1 node 看板/server.mjs`。

第一次手机连进来时 Windows 会弹防火墙询问，勾「专用网络」允许。允许不了就换个办法：手机开热点，电脑连热点，再用面板上那条地址。

## 内核：她替你管时间轴和卡片（2026-12-06 凌晨加）

底部输入栏和每张卡里的「就这张卡说一句」走同一个内核：`看板/lib/agent.mjs` + `POST /api/agent/ask`。

- 一句话先分类：**记录**（「记一下，下午三点喝了杯冰美式」→ 落时间轴 15:00）、**问询**（取数回话）、**控制**（「把今天的卡片调出来」→ 那天记录摆到右栏）、**闲聊**（只回一句）。
- 模型只回 JSON `{say, actions:[{tool,args}]}`，动作由服务端执行 —— 她动数据必须过工具。六个工具：`query_timeline` / `pull_cards` / `create_card` / `dismiss_card` / `record_event` / `memory_note`。
- 每条线程各记各的：底部栏一条，每张卡一条（`card:<id>`）；回话只出现在发起处，卡里的会显示在卡底部灰条。
- 模型走 DSH 赞助额度 `CC_SWITCH_DSH_OPENNEXT`（进程没继承环境变量时读 `~/.dsh/.credentials.yaml` 的 refs），没有 key 就退到本地规则，页面照样能跑（右侧提示「本地口径」）。
- 状态在 `~/.dsh/见微/data/_agent/state.json`：线程 24 条/线程、记忆 40 条（同一句不重复堆）、她推的卡 20 张、收起来的 200 条。
- **跨天记忆**：每天一份日结 `data/_agent/days/<date>.json`（纯本地算，不花 token），提问时把近 7 天概览（条数/分类/睡均值/最近三句）注入提示词；工具动过盘就立刻重算当天那份。
- **问询分两步**：先 `query_timeline`（支持 `{from,to,q}`，命中也看类型的中文别名），再把工具返回喂回去让她真答一句（mode `llm+read`）——不会只说「我查一下」就没下文。
- **没成会改口**：工具失败时二次调用让她解释（mode `+retry`），没有 key 就拼成「（没成：工具：原因）」，不会嘴上说「记上了」而盘上没写。
- **收起的卡能放回**：卡里说「收起来」→ `dismissed`；设置页「她收起来的卡」逐个放回或全部放回（`POST /api/agent/restore`）。
- `YJWW_LLM_OFF=1` 强制走本地规则（验收/离线演示，不联网不花额度），页面显示「本地口径」。

实测（端口 8876，临时数据，真模型 deepseek-v4.1-flash）：

| 你说 | 她的模式 | 动作 | 话 |
| --- | --- | --- | --- |
| 我最近睡得怎么样 | llm+read | query_timeline(近 6 天, q=睡) | 这几天睡了 6 条记录，平均 7 小时左右，起床时间在 6:40 到 7:40 之间，挺稳的。 |
| 我最近跑步怎么样 | llm+read | query_timeline(近 7 天, q=跑) | 这周跑得算稳，12-02、12-04 各两公里，12-04 配速 5 分整；12-03 没跑，但补了两组深蹲。 |
| 帮我记一下，下午三点喝了一杯冰美式 | llm | record_event(meal, 15:00) | 记上了，下午三点的冰美式。 |
| 我今天有点累，晚上不想再改东西了 | llm | memory_note | 记下了，晚上不碰改动。 |
| 在卡里问「这张卡什么意思」（D1） | llm | — | 就是把你跑步配速最快那天（11-27，4分55）和最慢那天（10-19，8分02）摆一起比，差了1.63倍… |

坑（都修了，记一笔）：①宿主把 `HTTP_PROXY=127.0.0.1:7890` 一起传进来，Node 22 会照着走 → 外部请求 ECONNREFUSED；必须**在加载 http/https 模块之前**摘掉代理变量（静态 import 会让代理先装上）。②模型有时直接回人话不给 JSON，`parseReply` 现在把纯文字当 `say` 收下，不再丢话。

### 设置里的「接入模型」：默认跟 DSH 走，也能自己配（2026-12-06 上午加）

默认不填任何东西，内核就用 **DSH 当前选的那个模型 + DSH 已经配好的 key**（读 `~/.dsh/storages/session_projcache/sessions` 里最近的会话，拿到 provider/model，再按 provider 找接口地址和凭证名）。设置页只显示一行「内核（DSH 默认）| 模型名 | 来源」。

想单独给见微一套（换模型、换中转、用自己的 key），在下面填 **接口 / 模型 / API key**：

- 「保存并使用」→ 写 `data/_agent/llm.json`，内核立刻切过去（`source: 自己配的`）。key 留空就借 DSH 那把 —— 只换模型不用重填 key。
- 「测一下」→ 真发一句「只回两个字：在的」，回显毫秒数和她的原话；不通就说清楚是 HTTP 几、超时还是没有 key。
- 「用回 DSH 默认」→ 删掉那份文件，回到默认。

接口：`GET /api/llm`（key 只回 `hasKey` 布尔，不吐明文）、`POST /api/llm`（`{mode:'custom',base,model,key}` 或 `{mode:'dsh'}`）、`POST /api/llm/test`。`YJWW_LLM_OFF=1` 时连自配的也挡住（验收要一条外部请求都不发）。

## 联系算法：先后、习惯、一件事的全貌（2026-12-06 凌晨加）

三块，都是纯函数、不碰 IO：

- **先后（顺序）联系** `lib/episodes.mjs` → `sequenceLinks()`
  - S1 相邻 ≤45 分钟：`接着：08:40 之后，隔 20 分钟`
  - S2 同主题 ≤180 分钟：`同一件事的后续`
  - S3 相邻但隔得稍远（45–180 分钟、主题不同）：`后来：09:40 之后，隔 110 分钟`——午饭 → 下午开发 → 额度，就是这么串起来的
  - 界面上画成带箭头的虚线（别的联系是原本的曲线），方向就是时间顺序。
- **习惯 vs 偶然** `lib/habits.mjs` → `findHabits()`：按星期几、按时段（中位数 ±MAD）、深夜屏幕、晚睡分类，`days ≥3 且 ratio ≥0.5` 判 `habit`，2 天 `emerging`，1 天 `occasional`。结果既进 `/api/day` 的 `habits`，也拼成一句话进 AI 的 systemPrompt（`patterns`），AI 还能用 `query_patterns` 自己取。
- **一件事的全貌** → `episodes()`：把相邻的事切成「段」，每段带上融合信号（`fuseSignals`：条数、心率区间、屏幕分钟、心情均值）。右栏第一张卡就是「今天有 N 段时间是连着的，最长的一段是「开发」」，内容含起止时间、条数与 summary——**这不是多模态**，是把同一段时间里的不同来源对齐，回答「那段时间到底在干什么」。

判据在代码里：`SEQ_GAP_MIN`、`SEQ_SAME_THEME_MIN`、`HABIT_MIN_DAYS`、`HABIT_MIN_RATIO`、`HABIT_MIN_RATIO`、`HOUR_BAND_MAD`、`LATE_SCREEN_MIN`。

## 手指心率（硬件，2026-12-05 晚加）

链路：**KY-039 → ESP32-S3 → USB 串口 → 浏览器（Web Serial）→ 本地服务 → 时间线一条 hr 记录**。

- 串口**只能在顶层浏览器页面里读**（Web Serial 要用户手势 + 安全上下文）；DSH 里嵌的 iframe 拿不到权限，所以 DSH 里点「浏览器打开」（页面里或标题栏）用 Chrome/Edge 打开同一页再连设备。
- 服务只接收原始行：`POST /api/pulse/line {line|lines}` → `GET /api/pulse/state` → `POST /api/pulse/save`。
- 协议与接法见 [硬件-交接契约.md](硬件-交接契约.md)（v1.3，含 KY-039 接法、止损、`sim` 可选字段）。
- 没有板子也能验硬件方的文件：把含 `serialLines` 的 json（如 [refs/硬件-模拟信号-10秒.json](refs/硬件-模拟信号-10秒.json)）**拖进右上「导入生活数据」框**（它跟手环 CSV、手机 events.jsonl 同一个入口，心率文件自动走心率那条路，不会混进生活记录），直接看到读数与落盘来源。文件顶层 `simulated:true` 或每行 `"sim":true` 都会落成「模拟数据」。
- **读数只有三档：正常（60–100）/ 过高（>100）/ 过低（<60）**。心率卡上是一只鲸鱼：正常绿呼吸带喷水、过高红心跳（节奏随 bpm 变）、过低蓝慢摆，旁边一个大数字和一句人话（「心率 74，在正常范围（60–100）。」）。阈值只放在 `config.json` 的 `hr` 里，代码不写字面量。三档只做**状态提示**，递不递关心卡仍看紧张判据 —— 两套东西并存，别混。
- **三个演示按钮**：「演示：正常」（12 行 68–78）、「演示：过高」（40 行抬到 112）、「演示：过低」（16 行 46–50），都是假设备，落盘标「模拟数据」。
- **演示用「演示：过高」**：假设备前 12 秒静息、之后抬到 112（设备时间 40 秒，墙钟约 7 秒），心脏卡会把「心率一直偏高」推到右栏卡片流。判据是 8 秒窗口均值 > 基线 + 25bpm、持续 8 秒（急升 35bpm 时 5 秒），时间基准是报文里的 `elapsedMs` 不是墙钟——所以整份文件一次灌进来也能立刻判完。
- 硬件方反馈：[refs/硬件-模拟信号-反馈.md](refs/硬件-模拟信号-反馈.md)（10 行全收、自算 72 bpm 一致、模拟标记必须补、需 3–5 分钟长文件）。
- 没有硬件也能走通整条链：`POST /api/pulse/mock {scenario:"good"}` 或页面上「用假设备演示」，落盘会标 `confidence:"simulated"`（显示「模拟数据」），不冒充 measured。
- 验收：`verify/accept.mjs` 的 A8 段（送行 → 落一条 hr → 判重 → 模拟不冒充实测），以及 `tests/ui/smoke.mjs` 的心率段。
