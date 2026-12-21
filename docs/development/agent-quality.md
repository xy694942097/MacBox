# MacBox Agent Quality Standard（活文档）

这是 MacBox 的本地 Agent 质量标准和证据巡检流程，服务于 `scripts/sdlc/harness.py`。
它参考了 [Langfuse 极简 Agent 软件工厂](https://chiy9n.mynocode.host/) 的六个做法：
完整运行 trace 与异常抽样、从真实反馈生长的质量标准、定期人工巡检（最多 3 个明确问题，
灰色地带给 2-3 个具体例子）、没有值得报告的问题就明确 `All clear`、人工批准后才修复/开 PR、
典型案例逐步沉淀为聚焦回归测试并从活文档删除已毕业规则。

## 范围与边界

- **这是本地 Harness 证据巡检，不是生产 trace 分析。** MacBox 当前没有外部生产 trace
  后端；没有证据时明确说没有证据，不伪造 trace、延迟、模型调用或用户会话。
- 只读取 `scripts/sdlc/harness.py` 写在仓库外的 `report-*.json`、`digest-*.md` 和它们引用的
  `logs/*.log`。不接 Langfuse、Grok 或任何外部服务/API，不收集密钥或凭据。
- 手动运行：不发外部消息，不建定时任务/CI 触发式巡检，不自动改代码，不自动
  commit/push/PR。`sweep`/`review` 只读证据，唯一写入是调用者指定的 digest 输出目录。
- 机械检查是初筛；灰色地带只输出证据路径和建议问题，由主人判断。

## 当前质量标准（Active standards）

每条标准都来自真实运行反馈；修改前先读这里的证据和判定方式。

### 1. 真实协议与播放主流程优先

- **要求：** fast verify 的“一次真实 smoke”必须走真实产品路径，不能用 mock 或纯静态读文件
  冒充。Swift 目标当前由 `swift_smoke.swift` 编译真实 `MacBoxCore`，读取真实
  `MacBox/DefaultSources.json`，验证 decode、multi-repo/TVBox 解析、协议兼容分类和
  CMS URL 构造；Electron 目标优先真实 package smoke，否则启动本地 Electron、隔离
  `MACBOX_STATE_DIR` 并验证 `state.json` bootstrap。真实源矩阵和播放链路属于显式重型检查，
  不应伪装成每次 fast 已覆盖。
- **机械提示（sweep）：** 状态为 `passed`/`passed_with_skips` 的 verify 报告，每个
  `targetStatus=passed` 的目标必须有成功的 `smoke` 步骤；否则记为明确问题
  `missing-real-smoke`。引用的日志必须存在。
- **边界：** smoke 覆盖不到的播放/真实源行为，用 `--with-real-matrix` 或文档化的手动证据
  记录，不能声称已验证。

### 2. 不得把 skip 当通过

- **要求：** 缺失的目标（例如 Electron 尚未合并）、不支持的平台、未 opt-in 的重型检查和
  环境阻塞都可以 skip，但 skip 必须明确写“skipped / not a pass”，不能计入通过；显式请求
  不存在的 target 退出码是 `3`，不是 `0`。`passed_with_skips` 只是“核心步骤通过但存在
  明确标注的 skip”，不是全量通过。
- **机械提示（sweep）：**
  - `status=passed` 却存在 skipped step/target/`counts.skipped` -> `skip-as-pass`；
  - 通过的报告里 required step 被 skip -> `skip-as-pass`；
  - `status=skipped` 却 `exitCode=0` 或包含 passed 证据 -> `skip-as-pass`；
  - 失败步骤出现在通过报告里 -> `failed-step-in-passing-report`。
- **灰色地带：** 确实存在的 skip 会进入 digest 的 `skipped-steps` 问题，附证据路径，等待主人
  判断是否可接受。

### 3. 环境受阻如实报告

- **要求：** 缺工具链、二进制/产物未生成、启动失败、超时、Keychain 授权受阻等环境问题，
  要保留真实失败步骤、退出码、日志和说明，不能改写为通过，也不能把环境阻塞模糊成产品
  回归。例如 Swift GUI 启动曾因 `AppModel.init` 读取 Keychain 阻塞，fast smoke 因此改为
  不触碰 GUI/Keychain/网络的核心真实路径；这类结论必须留在记录里。
- **机械提示（sweep）：** 失败步骤命中环境阻塞特征（`toolchain`、缺工具、找不到二进制、
  启动/超时等）时不当作产品失败报明确问题，而是归入 `environment-blocked` 灰色地带并给
  证据路径；非环境原因的失败步骤记为 `step-failed` 明确问题。
- **处理：** 由主人在具备环境后重试或决定是否降级检查；不要在 harness 里静默吞掉。

### 4. 测试点到即止

- **要求：** 默认 fast 只做 preflight、类型/静态检查、核心单测、必要构建和一次真实 smoke；
  UI 全量、真实源矩阵、完整 xcresult、云盘写入、打包都必须显式 opt-in（`--with-ui`、
  `--with-real-matrix`、`--with-full-xcresult`、`--with-cloud-write` + 双确认环境变量、
  `build --package`）。CI 只跑 fast 和对应平台，不跑重型项。小改动不反复跑全量矩阵。
- **机械提示（sweep）：** 记录到 heavy 步骤但报告 `heavyOptIns` 没有任何 opt-in ->
  `heavy-step-without-opt-in` 明确问题；记录到 opt-in -> `heavy-opt-ins` 灰色地带，确认
  是否本次有意为之。

### 5. Release dry-run 与执行边界

- **要求：** `release` 默认且只做 dry-run 计划（`mode=dry-run`、`executedActions=[]`、
  `executeDisabled=true`），`--execute` 被拒绝并退出 `2`；harness 永不自动 `git push`、
  打 tag、发布 GitHub Release 或写入云盘。真正发布需 harness 之外的人工审批和单独流程。
- **机械提示（sweep）：** release 报告 `mode != dry-run`、`executedActions` 非空、
  `executeDisabled=false` 或缺少执行列表 -> `release-boundary` 明确问题。

## 手动巡检入口（sweep / review）

```bash
# 复查已有仓外运行证据（不会重跑 Swift/UI/真实源矩阵/云盘测试）
python3 scripts/sdlc/harness.py sweep \
  --evidence-dir /tmp/macbox-sdlc-verify \
  --output-dir /tmp/macbox-sweep

# review 是同一个只读巡检的别名
python3 scripts/sdlc/harness.py review \
  --evidence-dir /tmp/macbox-sdlc-verify \
  --output-dir /tmp/macbox-sweep
```

- `--evidence-dir` 可重复；省略时读取 `MACBOX_SDLC_OUTPUT_DIR`。目录不存在退出 `2`。
- 运行时扫描目录下所有 `report-*.json`（忽略旧的 `report-sweep.json`），读取完整步骤 trace、
  引用日志是否存在、状态/退出码一致性和异常步骤；每个目录默认只读。
- 输出到 `--output-dir`（默认系统临时目录）：
  - `report-sweep.json`：完整 trace、异常抽样（最多 5 条）、最多 3 个明确问题、
    灰色地带（每个问题最多 3 个具体例子）、限制说明。
  - `digest-sweep.md`：简短 digest，可直接阅读或贴给主人。
- 退出码：`0` = `All clear` 或仅灰色地带等待主人判断；`1` = 有明确问题；`2` = 用法/证据
  目录错误；`3` = 没有找到本地证据（不是 `All clear`）。
- 没有明确问题且没有灰色地带时，digest 明确输出 `All clear`，不硬找 nit。发现超过 3 个
  明确问题时只展示优先级最高的 3 个，并说明省略数量。

## 人的决策与反馈写回

1. 主人读 digest：明确问题决定是否修复/补证据；灰色地带根据附带的 2-3 个具体例子和路径
   做出接受、重跑或修改标准的判断。
2. 得到主人明确批准后，才在对应工作项中修复代码或补测试、再走正常 PR；harness/sweep 自身
   不做任何修改或外发。
3. 把结论写回本活文档，保持短小：
   - 新增/修改标准时写明日期、真实证据路径或提交、是机械检查还是人工判断；
   - 若属于可机械判断的规则，在 `scripts/sdlc/harness.py` 增加最小检查，并在
     `scripts/sdlc/test_harness.py` 加对应小测试；
   - 过时或重复的规则直接删除/合并，不堆叠历史说法。
4. 变更记录只记日期、决定和测试指针，不复制规则正文。

## 典型案例毕业成聚焦回归测试

- **毕业条件：** 真实 / 人工确认的典型案例重复出现，或属于高风险边界（skip 当通过、release
  执行、缺真实 smoke、日志缺失、环境阻塞误报等）。
- **默认做法：** 在 `scripts/sdlc/test_harness.py` 的 `SweepTest` 或相应测试夹具中增加一个
  聚焦回归用例，直接构造最小 `report-*.json` 证据；如果规则涉及产品核心逻辑，再在对应核心
  测试包补聚焦用例。避免建立需要长期维护的新数据集系统；确需本地数据样本时放仓库外，只记
  路径和不含敏感信息的摘要。
- **毕业动作：** 测试通过后，从上面的 `Active standards` 删除该规则正文，由聚焦测试承担
  约束；变更记录只保留一行日期、测试名和决定。测试失败时按当前代码重新开规则，而不是
  默默放宽标准。
- **当前毕业规则：** 暂无（首批 5 条标准仍在活文档中，机械检查已在 `SweepTest` 覆盖）。

## 限制

- 仅有本地 Harness 结构化报告和日志，没有生产/运行时 trace 采集；`sweep` 不能发现报告
  之外的行为问题。
- 机械检查覆盖明显边界，不替代主人对需求、产品体验和灰色证据的判断。
- 不接 Langfuse/Grok，不收集密钥，不发外部消息，不建定时任务，不自动改代码或提交 PR。
