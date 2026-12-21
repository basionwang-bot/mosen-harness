# Mosen Harness

**面向生产环境与终端编码的极速 TypeScript Agent Harness（`@mosen/harness`）与类 Claude Code 命令行工具（`@mosen/cli`）。**

[English README](./README.md)

![Mosen Code CLI — Monolith Editorial 终端界面（深色 / 浅色双主题）](./docs/mosen-cli-preview.png)

Mosen Harness 专为真实多轮编码与生产级 Agent 负载打造——解决真实场景中 60%–80% 的耗时、Token 浪费与翻车痛点：流式吐字干等工具启动、工具瞬态超时或参数小错白烧整轮模型、超大日志淹没上下文或截丢报错行、以及模型陷入死循环空转。

---

## 核心特性

1. **流式工具抢跑（Streaming Early Tool Execution）**
   - 监听 `toolcall_delta` 完整闭合 JSON 对象与 `toolcall_end` 双信号，对显式声明 `readOnly + speculativeSafe` 的只读工具立即后台预执行；
   - 严格串行屏障（遇到写/串行工具立即设障）、`AbortController` 抢占式取消挂死工具、并在 `message_end` 后按标准顺序提交事件与结果，零副作用污染。
2. **懒加载安全参数纠偏（Lazy Schema Repair）**
   - 仅在首次 Schema 校验失败时介入（正常调用零开销），自动修复数字/布尔字符串、JSON 字符串容器、无歧义 `snake_case ↔ camelCase` 字段映射与枚举大小写，同时严格防御 `__proto__`/`constructor`/`prototype` 原型污染。
3. **幂等只读微重试（Idempotent Transient Micro-Retry）**
   - 在单一逻辑工具生命周期内对只读/幂等工具的 `ETIMEDOUT` / `ECONNRESET` / `429` / `502` / `503` / `504` 自动做可中断短退避微重试，省掉一整轮 LLM 报错往返。
4. **鬼打墙检测与破局器（ThrashingGuard）**
   - 跨轮次识别重复失败、滑窗频发失败、连续错误与 A-B-A-B 振荡（绝不误伤同轮并行调用）；首击注入不破坏前缀缓存的恢复引导，持续空转时干净停止（`stopReason: "thrashing"`）。
5. **前缀缓存友好型上下文优化 + 大输出外置（ContextOptimizer & ToolOutputStore）**
   - 严守“只投影不改原文”原则（检查点与会话记录 100% 无损）；按步进水位折叠旧工具返回锁死 KV 前缀缓存；超大日志外置存储并同时识别真实换行与 JSON 转义 `\\n` 保留 `ERROR` 诊断行，配套 `read_tool_output` 工具按需切片回读。
6. **原生多轮前软熔断（`beforeModelCall`）+ Monolith Editorial 极简刊物风终端（`mosen`）**
   - 每轮调用模型前可动态裁剪 `maxOutputTokens` 或干净软停（`stopReason: "budget"`）；
   - `@mosen/cli` 采用零方框瑞士刊物排版 + 陶土暖橙单强调色（深色/浅色终端自动适配 + `/theme` 切换），具备左侧 `▌` 引文对话流、右对齐毫秒级并发工具时间线（流式抢跑 `⚡` 标注）、真实 LCS Hunk Diff 审批卡、语法高亮代码块与 Markdown 表格渲染、键入 `/` 实时下拉命令面板与可搜索 `/model` 切换器。

---

## 国际通用三赛道实测对比

我们按照国际通用的系统基准与编码 Agent 评测规范（`hyperfine` 冷启动统计、Terminal-Bench / SWE-bench 风格的隔离沙箱 + 隐藏 Held-Out 测试集、以及确定性回环与成对 A/B 压力测试），给出全部原始数据与可复现脚本：

- 可复现多 CLI 评测脚本：[`benchmarks/cli-eval-suite.py`](./benchmarks/cli-eval-suite.py)
- 完整 60 轮端到端 + 9 款 CLI 原始快照：[`benchmarks/results/2026-12-cli-benchmark.json`](./benchmarks/results/2026-12-cli-benchmark.json)
- 离线确定性 Harness 微基准：`pnpm bench`（[`benchmarks/loopback-bench.ts`](./benchmarks/loopback-bench.ts)）

### 赛道 1：9 款主流 CLI 冷启动延迟（`hyperfine` 规范）

每款 CLI 均在 Apple Silicon macOS（`Node.js v26.3.0`）上执行 2 轮预热（丢弃）+ 10 轮 `--version` 计时：

| 排名 | CLI | 版本 | 运行时形态 | `p50`（中位数） | `p95` | 均值 ± 标准差 |
|---:|---|---|---|---:|---:|---:|
| 1 | **Grok CLI** | `1.0.77` | 原生二进制 | `10.1 ms` | `10.5 ms` | `10.1 ± 0.3 ms` |
| 2 | **Codex CLI** | `0.179.0-alpha.5.1` | Rust 原生二进制 | `10.2 ms` | `10.3 ms` | `10.2 ± 0.3 ms` |
| 3 | **Claude Code** | `2.1.346` | 原生二进制 | `10.4 ms` | `19.7 ms` | `13.0 ± 4.3 ms` |
| 4 | **`mosen`（`@mosen/cli`）** | `0.1.0` | **Node.js（esbuild 单包）** | **`101.2 ms`** | **`131.9 ms`** | **`102.6 ± 27.7 ms`** |
| 5 | **OpenCode** | `1.17.11` | Go / Bun 二进制 | `235.6 ms` | `265.8 ms` | `241.3 ± 15.8 ms` |
| 6 | **Qwen Code** | `0.18.3` | Node.js CLI | `390.6 ms` | `444.7 ms` | `386.2 ± 38.0 ms` |
| 7 | **Kimi CLI** | `0.38.0` | Python / uv 二进制 | `453.2 ms` | `483.5 ms` | `443.3 ± 32.3 ms` |
| 8 | **Gemini CLI** | `0.46.0` | Node.js CLI | `604.1 ms` | `637.4 ms` | `594.5 ± 31.4 ms` |
| 9 | **Mimo CLI** | `0.1.1` | Node.js CLI | `623.7 ms` | `892.3 ms` | `675.1 ± 133.7 ms` |

> **结论**：原生编译二进制（`grok` / `codex` / `claude`）在裸启动上维持 ~10 ms 优势；在全部非原生/Node/Python 生态 CLI 中，**`mosen` 以 `101.2 ms` 稳居第一**，比 OpenCode、Qwen、Kimi、Gemini、Mimo 快 **2.3×–6.2×**。

---

### 赛道 2：受控端到端编码 Agent 评测（`N = 3` 轮随机顺序 × 5 类隔离任务）

#### 公平性与隔离控制（拒绝“偏袒测试”）
- **同模型正面交锋组**：`Mosen CLI`、`Claude Code`、`Codex CLI` 全部锁定同一底层模型（**`gpt-6.2-sol`**）与同一推理深度（**`medium`**）。其中 `Mosen CLI` 与 `Claude Code` 共用完全相同的 Anthropic 兼容接口；`Codex CLI` 走同模型的原生 Responses 接口。
- **彻底清零本机个性化干扰**：全部显式关闭个人 MCP 服务、浏览器插件、自定义 Hooks、子代理与磁盘会话持久化（Claude Code 传 `--strict-mcp-config --no-chrome --no-session-persistence`；Codex CLI 传 `--ignore-user-config --ephemeral --no-subagents`；Grok CLI 传 `--no-subagents`）。
- **真隔离 + 隐藏测试集（SWE-bench 范式）**：每次 `(轮次, 任务, 选手)` 均新建空白 `git init` 临时仓库、固定随机种子（`seed=20261221`）打乱先后顺序、对原测试文件做 SHA-256 防篡改校验、对只读任务校验 `git status` 洁净度，并在 `T3` 与 `T5` 中于 **Agent 完全退出后再注入隐藏 Held-Out 边界测试集** 独立验收。

#### A. 同模型同深度正面对比（`gpt-6.2-sol`，`medium`，每款 15 次独立运行）

| 任务（客观自动化验收标准） | **Mosen CLI `0.1.0`** | **Claude Code `2.1.346`** | **Codex CLI `0.179.0`** | Mosen vs Claude（`p50`） | Mosen vs Codex（`p50`） |
|---|---|---|---|---:|---:|
| **T1：多文件代码理解** *（4 个跨文件常量 + 零修改）* | **3/3 · `11.97 s`** | 3/3 · `19.44 s` | 3/3 · `15.96 s` | **`-38.4%`**（`1.62×`） | **`-25.0%`**（`1.33×`） |
| **T2：双 Bug 定位修复** *（8/8 单测通过 + 原测试防篡改）* | **3/3 · `37.49 s`** | 3/3 · `40.28 s` | 3/3 · `38.66 s` | **`-6.9%`**（`1.07×`） | **`-3.0%`**（`1.03×`） |
| **T3：功能开发 + 隐藏测试** *（2 公开 + 5 隐藏边界测试）* | **3/3 · `44.70 s`** | 3/3 · `47.68 s` | 2/3 · `57.94 s` *（通过 `67.25 s`）* | **`-6.3%`**（`1.07×`） | **`-22.9%`** 且通过率更高 |
| **T4：64 KB 噪声日志排障** *（4 项精确故障事实 + 零修改）* | 3/3 · `9.88 s` | **3/3 · `9.42 s`** | 3/3 · `21.03 s` | `+4.9%` *（+0.46 s）* | **`-53.0%`**（`2.13×`） |
| **T5：跨文件兼容重构 + 隐藏测试** *（旧单测 + 4 隐藏测试）* | **3/3 · `66.66 s`** | 3/3 · `74.48 s` | 3/3 · `100.23 s` | **`-10.5%`**（`1.12×`） | **`-33.5%`**（`1.50×`） |
| **`Pass@1` 一次通过率（15 轮）** | **`15/15 (100.0%)`** | **`15/15 (100.0%)`** | `14/15 (93.3%)` | 持平 `100%` | **`+6.7 pp`** |
| **5 任务中位数几何均值** *（SPEC 规范总指标）* | **`26.56 s`** | `30.45 s` | `37.63 s` | **`-12.8%`**（`1.15×`） | **`-29.4%`**（`1.42×`） |
| **5 任务中位数总耗时** | **`170.69 s`** | `191.30 s` | `233.84 s` | **`-10.8%`**（`1.12×`） | **`-27.0%`**（`1.37×`） |
| **全量均值 / `p95` 尾延迟（15 次）** | `39.96 s` / `90.16 s` | **`39.60 s` / `80.39 s`** | `49.10 s` / `104.36 s` | 均值 `+0.9%` *（Claude 尾延迟更稳）* | 均值 **`-18.6%`** |
| **同轮成对胜率（更快次数）** | — | Mosen 赢 **`10/15`** | Mosen 赢 **`10/15`** | 成对几何加速 `1.05×` | 成对几何加速 `1.36×` |

#### B. 原生模型参考赛道（不同底层模型，单独列榜不混排）

我们在完全相同的 5 任务 × 3 轮随机顺序下，同步记录了 **Grok CLI `1.0.77`** 运行原生 **`grok-4.7`**（`medium` 深度）的参考数据：

| 选手（原生模型） | `Pass@1` | T1 `p50` | T2 `p50` | T3 `p50` | T4 `p50` | T5 `p50` | 几何均值 `p50` | 总中位数 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Grok CLI `1.0.77`**（`grok-4.7`） | `15/15 (100.0%)` | `11.62 s` | `20.58 s` | `40.87 s` | `13.81 s` | `44.37 s` | `22.67 s` | `131.25 s` |

> *说明：`grok-4.7` 在其原生推理集群上的吐字吞吐（TPS）明显高于 `gpt-6.2-sol`，因此跨模型总耗时主要由模型推理速度决定；这也印证了国际评测中必须将“同模型 Harness 对比”与“跨模型参考”严格分榜的原因。即便面对更快的原生模型，Mosen 在 T4 日志排障（`9.88 s` vs `13.81 s`）上仍更快，T1（`11.97 s` vs `11.62 s`）基本持平。*

---

### 赛道 3：Harness 内核微基准（`@mosen/harness` v2 vs 传统基线循环）

在本地可直接运行 `pnpm bench` 复现离线确定性基准：

- **流式工具抢跑（确定性 3×200ms 读工具）**：耗时 **`-18.0%`**（中位数 `532ms → 436ms`，`overlapMs = 202ms`）；真实 DeepSeek 同轮读(500ms)+写长文档场景实测在流式期间重叠消化 **`502ms`**；
- **畸形参数自动纠偏（真实 DeepSeek 成对 3 轮）**：耗时 **`-45.5%`**（`2,020ms / 3 轮 → 1,101ms / 2 轮`）；
- **瞬态 `ETIMEDOUT` 自愈（真实 DeepSeek 成对 5 轮）**：耗时 **`-9.8%`**、输入 Token **`-29.2%`**，稳定少跑 1 整轮模型（离线确定性回环 **`-25.7%`**）；
- **4 轮 16KB 日志定位故障码（真实 DeepSeek 成对 2 轮）**：输入 Token 直降 **`-73.8%`**（`20,831 → 5,454`）且定位准确率保持 **`2/2 (100%)`**；
- **持续失败鬼打墙防护（真实 DeepSeek 成对 2 轮）**：耗时 **`-55.8%`**，无效调用减少 **`-69%`**。

---

### 诚实说明与评测边界

1. **尾延迟（`p95`）与均值**：同模型下 Mosen 在 4/5 题的中位数与 `10/15` 成对对局中领先 Claude Code（5 题中位数几何均值快 **`12.8%`**），但第 3 轮遇到两次上游接口长尾抖动（`T3: 77.96 s`、`T5: 118.65 s`），使 Claude Code 的 `p95`（`80.39 s` vs `90.16 s`）和算术均值（`39.60 s` vs `39.96 s`）略胜一筹。
2. **原生二进制冷启动**：`@mosen/cli` 基于 Node.js（`101.2 ms`），在裸跑 `--version` 时慢于 Rust/原生二进制（`~10 ms`）；但在实际 10–70 秒的多轮编码任务中，这 90 ms 占比不足 `0.3%`。
3. **样本规模与语言范围**：赛道 2 覆盖单台 macOS 上 5 个聚焦型 Node.js/JS 任务 × 3 轮（共 60 次运行），尚未覆盖大型 C++/Rust/Python 仓库级基准（如完整 SWE-bench Verified / Terminal-Bench 2.0）。
4. **Codex 传输协议差异**：`Mosen CLI` 与 `Claude Code` 共用同一 Anthropic 兼容接口，`Codex CLI` 则使用同模型（`gpt-6.2-sol`）的原生 Responses 接口。

---

## 快速上手

```bash
git clone https://github.com/basionwang-bot/mosen-harness.git
cd mosen-harness
pnpm install
pnpm build
pnpm test
pnpm bench

# 可选：自检或运行多 CLI 评测脚本
python3 benchmarks/cli-eval-suite.py --verify-fixtures

# 链接全局 mosen 命令并启动
ln -sf "$(pwd)/packages/cli/bin/mosen.mjs" ~/.local/bin/mosen
export DEEPSEEK_API_KEY="sk-..."   # 也支持 ANTHROPIC_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY
mosen
```

---

## 开源协议与致谢

- 采用 **Apache-2.0** 协议开源（见 [LICENSE](./LICENSE)）。
- 底层多厂商流式协议与模型目录复用 [`@earendil-works/pi-ai`](https://github.com/earendil-works/pi)（MIT 协议）；`@mosen/harness` 核心引擎对 `@earendil-works/pi-agent-core` **零依赖**。
