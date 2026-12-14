# TRACE Engine — Algorithm Audit (元审计 P0 补全)

> 创建: 2026-07-20（元审计 P0 修缮）
> 状态说明: 本文包含按日期/轮次记录的历史审计结果。除本轮明确复核或运行的项目外，历史完成标记、阈值、路径与测试数量不代表当前实现状态；方法描述也不构成科学效度或现实因果验证。
> 关联: [DESIGN_SIX_IN_ONE.md](examples/counterfactual_hybrid/DESIGN_SIX_IN_ONE.md) | [forbidden_rules.md](examples/counterfactual_hybrid/references/forbidden_rules.md) | [edge_cases.md](examples/counterfactual_hybrid/references/edge_cases.md)

---

## 0. 审计目的

本文档对 trace-engine 的六勇士集成进行**算法层深度审计**，回答四个元问题：

1. **名实相符性**：每个组件是算法实现、模型诊断，还是启发式？
2. **边界局限**：算法在什么数据画像下失效？失效是设计意图还是缺陷？
3. **解释边界**：哪些输出是模型内估计或候选信号，哪些不能推出现实因果结论？
4. **降级路径**：依赖缺失时如何降级？降级后输出语义是否变化？

> **审计哲学**：错误不是"bug"，而是"系统错位的影子"。本审计不掩盖启发式回退，
> 而是让其显式化、可追溯、可消费——这是"异质性诊断联盟"的设计本意。

---

## 1. 六勇士架构等级声明（Tier System）

### 1.1 Tier-A 算法实现路径（4 名）— 不是因果证据等级

| # | 勇士 | 实现位置 | 算法核心 | 范围提示 |
|---|------|---------|---------|---------|
| 1 | 🔴 TRACE | [run_real_pipeline.py:178-262](examples/counterfactual_hybrid/run_real_pipeline.py) | ΔNLL 掩码比较 + BPE token 对 | 输出为模型依赖候选信号 |
| 2 | ⚫ HAVOK | [six_warriors.py:_deploy_havok](examples/counterfactual_hybrid/six_warriors.py) | Hankel 矩阵 + SVD + 强迫项代理指标 | 使用代理指标，非标准完整 v_r 路径 |
| 3 | 🟡 DoWhy+CF | [counterfactual_bridge.py:166-1138](examples/counterfactual_hybrid/counterfactual_bridge.py) | 给定图下的识别/估计与 Pearl 式模型反事实 | 依赖模型图、输入与后端 |
| 4 | ⬜ causallearn | [causallearn_validator.py:19-161](examples/counterfactual_hybrid/causallearn_validator.py) | PC + GES + FCI 路径 | 搜索与边集比较受数据和设定影响 |

> Tier 描述实现路径，不是科学证据等级。算法被调用、输出可追溯或方法本身是标准实现，均不能替代对数据来源、测量、图、识别假设和外部效度的验证。

**HAVOK 实现说明（历史记录 ROUND27）**：当时的代码审阅指出实现使用 `forcing_raw` 残差能量比与 `forcing_col` 峰值列定位等代理量，而不是标准 HAVOK 时变强迫项 v_r。该记录未构成质量评级；当前实现细节以代码和本轮复核为准。

### 1.2 Tier-B 诊断路径（2 名）— 含启发式或条件性算法路径

| # | 勇士 | 实现位置 | 算法核心 | 依赖/限制 |
|---|------|---------|---------|-----------|
| 5 | 🔵 CCM | [six_warriors.py:_deploy_ccm](examples/counterfactual_hybrid/six_warriors.py) | 资格覆盖诊断与条件性 CCM 调用 | 依赖 edm-takens `ccm_with_convergence` 与文本派生序列 |
| 6 | 🟡 EDM | [six_warriors.py:_deploy_edm](examples/counterfactual_hybrid/six_warriors.py) | 间隔变异系数启发式 `rho_proxy` | 不执行 Sugihara Simplex/S-Map 预测 |

### 1.3 设计意图（“不是投票，是测绘”）

> 引用 [DESIGN_SIX_IN_ONE.md:69-73](examples/counterfactual_hybrid/DESIGN_SIX_IN_ONE.md)

六合一的语义不是“六个等价算法投票取多数”，而是异质性方法与诊断并列呈现；不同输出不构成对同一现实因果结构的独立验证：

- **方法输出对照**：TRACE 候选信号与 causallearn 搜索结果按当前边集规则比较；`CONSENSUS/DIVERGENT/TRACE_ONLY` 只描述本次结果间的一致性。
- **Tier-B 是启发式或输入诊断**：`NARRATIVE_TEXT`、`HEURISTIC_STRONG_NARRATIVE_STRUCTURE` 等标签对应实现规则下的覆盖率或间隔规律性，不判定文本的真实类别。
- **降级不等于失败**：Tier-B 的 `status=fallback` 携带 `verdict=HEURISTIC_FALLBACK` 标签，消费方可据此区分启发式输出。

---

## 2. 各勇士算法深度审计

### 2.1 TRACE — ΔNLL 候选结构信号

**算法核心**（[run_real_pipeline.py:178-262](examples/counterfactual_hybrid/run_real_pipeline.py)）：
```
对每对 token (i, j):
  1. 计算 P(j | 完整上下文) → nll_normal
  2. mask token i，计算 P(j | 上下文\\i) → nll_masked
  3. ΔNLL(i→j) = nll_masked - nll_normal
  4. ΔNLL > threshold → 保留为候选结构信号 i→j；不等于现实因果边或效应识别
```

**边界局限**：
- 计算量 O(N²) — 对当前实现输入对逐项比较；无稳定的通用边数/性能对应关系
- max_position 限制 — 长文本需分段（max_segments 参数）
- UNK 率 > 30% 时 ΔNLL 信号失真（[test_case.py:test_10e](examples/counterfactual_hybrid/test_case.py) 覆盖）

**实现范围**：文档记录了 TRACE 候选信号计算、缓存与过滤路径；此说明仅描述软件实现，不表示结果质量或科学验证等级。

### 2.2 ⚫ HAVOK — Hankel/SVD 代理诊断

**算法核心**（[six_warriors.py:_deploy_havok](examples/counterfactual_hybrid/six_warriors.py)）：
```
1. 构造 Hankel 矩阵 H (embedding_dim × n_snapshots)
2. SVD: H = U Σ V^T
3. 截断至 90% 能量: U_r, Σ_r, V_r
4. 强迫项代理: forcing_raw = s[r:].max() / s[0]  (残差能量比)
5. 强迫项定位: forcing_col = argmax(|U[:, r]|)  (左奇异向量峰值)
```

> **P0-A 修复 (ROUND27 12维度核对)**: 原文档描述了标准 HAVOK 的线性算子 A 和强迫向量 v_r
> (Brunton et al. 2017), 但实际代码使用**代理指标**而非标准强迫项:
> - `forcing_raw` = 残差奇异值最大值 / 首奇异值 (标量能量比, 非时变向量)
> - `forcing_col` = 第 r+1 左奇异向量的最大投影位置 (定位, 非完整 v_r)
>
> 当前实现在离散的文本派生序列上使用简化代理量；本审计不主张其比标准 HAVOK 更鲁棒，也不据此分类动力系统或文本类型。该代理量不能替代标准 HAVOK 的时变强迫项，也未以 surrogate 检验评估峰值显著性。
>
> 标准 HAVOK 路径（如未来实现并验证）涉及：
>   A = U_r^T · H_shift · V_r · Σ_r^{-1}
>   v_r = (I - U_r · U_r^T) · (H_shift · V_r)

**边界局限**：
- 输入是 token 频率时序，非连续动力系统——HAVOK 的连续时间假设在离散 token 上有失真
- Hankel 比例约束 p/q ≥ 10（[edm-takens forbidden_rules](../edm-takens/references/forbidden_rules_reference.md)）在 N<22 时无法满足
- 强迫项峰值定位的统计显著性未做 surrogate 检验
- **代理指标 vs 标准 v_r**: forcing_raw 是标量比率, 无法定位具体非线性事件时刻;
  forcing_col 仅定位峰值列, 非完整时变强迫信号

- 当前实现以 SVD 与残差奇异值代理量计算输入表示摘要；该实现说明不等于与标准 HAVOK 的性能比较。

### 2.3 🟡 DoWhy+CF — do-calculus + Pearl 三步

**算法核心**（[counterfactual_bridge.py:166-1138](examples/counterfactual_hybrid/counterfactual_bridge.py)）：
- `identify()`：do-calculus 后门调整
- `estimate()`：backdoor.linear_regression + 置信区间
- `refute()`：三层反驳（random_common_cause / placebo / data_subset）
- `counterfactual()`：Pearl 三步（Abduction → Action → Prediction）

**边界局限**：
- 概念节点 > 50 时自动降级为 SimulationModel（[counterfactual_bridge.py:511-514](examples/counterfactual_hybrid/counterfactual_bridge.py)）— 经验阈值，未文档化在 forbidden_rules
- DoWhy identify 失败时回退到 SimulationModel（[counterfactual_bridge.py:687-695](examples/counterfactual_hybrid/counterfactual_bridge.py)）
- Pearl 反事实仅支持线性 SEM（OLS/ridge/lasso），非线性 SEM 未实现

- `data_df` 默认是依据当前候选图生成的 synthetic SEM 样本；DoWhy 的模型图和给定规则下的识别表达式不验证现实图完整性或来源。
- 只有真实运行路径执行 `identify()` 与 `estimate()` 后，才可描述对应识别/估计状态；后端回退需独立披露。
- DoWhy 适配、Pearl 式反事实和审计规则的实现覆盖度，不等于科学证据等级；反事实仍为当前 SEM 与输入条件下的模型计算。

### 2.4 ⬜ causallearn — PC/GES/FCI 边集比较

**算法核心**（[causallearn_validator.py:19-161](examples/counterfactual_hybrid/causallearn_validator.py)）：
- `run_pc()`：PC 算法（基于条件独立性测试）
- `run_ges()`：GES 算法（基于评分的贪婪等价搜索）
- `run_fci()`：FCI 算法（DOC-04 修复: 已实现, 含端点常量与节点索引修复, 输出 PAG 可识别潜在混淆）
- `compare_with_trace()`：双向边集对比

**边界局限**：
- 仅 top-12 概念参与，结果受概念筛选、样本量和条件独立性/评分假设影响。
- 小样本时 PC/GES/FCI 的搜索结果可能不稳定或缺乏检出能力；具体影响取决于变量数、分布、噪声及算法设置，不以固定 `N<200` 规则证明任何方法优劣。
- `TRACE_ONLY` 表示本次比较未得到匹配的 causallearn 边集，不证明 TRACE 更准确、不可替代或现实因果成立。

- `causallearn` 路径使用当前变量子集与边表示执行搜索/比较；具体调用集取决于使用的验证入口和配置。
- 搜索算法的结构假设、结果映射及边集比较不能替代独立数据或研究设计验证。

### 2.5 🔵 CCM — 交叉映射实现路径与输入诊断（Tier-B）

**算法核心**（[six_warriors.py:_deploy_ccm](examples/counterfactual_hybrid/six_warriors.py)）：
- 按出现频次门槛统计输入资格概念数（`ccm_eligible`）与覆盖率（`ccm_ratio`）；这一步本身不是 CCM 算法。
- 当依赖与序列准备可用时，调用 `ccm_with_convergence`，对由 token 滑动窗口计数构造的序列进行边级交叉映射收敛检查。
- 输入序列是文本表示的派生序列，不是独立采集的原始观测动力系统；资格覆盖、调用记录与收敛结果必须分别解释。

**运行状态**：
- `ccm_algorithm_run` 仅表示是否跨过真实算法调用边界。
- `preparation_error` / `CCM_PREPARATION_ERROR` 表示调用前的序列准备失败；`completed` / `CCM_RUN_NOT_CONVERGED` 表示已调用但未报告收敛；`error` / `CCM_RUN_ERROR` 表示调用异常；`converged` 表示当前输入和参数下算法报告收敛。
- `HEURISTIC_FALLBACK`、`not_run` 与旧记录中的未知状态不能解读为收敛或未收敛；`NARRATIVE_TEXT`、`LOW_TRUST` 等 verdict 是当前实现的资格/覆盖标签，不分类文本体裁。
- CCM 收敛状态是当前输入和参数下算法报告的运行结果；它不证明系统满足因果推断前提或真实世界因果关系。

### 2.6 🟡 EDM — 间隔变异系数近似（Tier-B 启发式）

**算法核心**（[six_warriors.py:_deploy_edm](examples/counterfactual_hybrid/six_warriors.py)）：
- 对 top tokens 计算出现间隔 `intervals = np.diff(positions)`
- 变异系数 `cv = std(intervals) / mean(intervals)`
- 启发式 ρ = 1 / (1 + cv) — 低 CV → 高规律性 → 高 ρ

**边界局限**：
- **非 Sugihara EDM 算法**——不做 Simplex/S-Map 预测，仅做间隔规律性统计
- 启发式 ρ 与 Sugihara ρ 语义不同：前者测"出现规律性"，后者测"可预测性"
- 始终启发式，无真算法导入路径

---

## 3. 边界局限总览（"元架构和处理机制的要带"）

### 3.1 数据画像触发的算法边界

| 数据画像 | 触发边界 | 影响勇士 | 设计响应 |
|---------|---------|---------|---------|
| N < 22 | Hankel 比例 p/q≥10 不可满足 | HAVOK | 标记 `unavailable`；不输出结果（实际阈值与状态以代码为准） |
| 可识别性状态 | 按当前识别规则执行判断 | DoWhy+CF | 仅表示给定图下的分析结果，不确认真实图或未观测混杂 |
| 概念数 > 50 | DoWhy DOT 图规模限制 | DoWhy+CF | 按实现回退至 SimulationModel；必须披露后端 |
| UNK 率较高 | ΔNLL 信号可能失真 | TRACE | 按实现给出输入质量警告，不视为校正或有效性证明 |
| CCM 资格概念不足 | CCM 算法不调用 | CCM | 记录资格/未运行状态，不据此判断文本体裁 |
| 无高频话语标记 | EDM 启发式目标不足 | EDM | 可能输出 `HEURISTIC_WEAK_STRUCTURE`；仅为规则诊断 |

### 3.2 降级链完整性

| 依赖 | 不可用时降级 | 降级后语义 |
|------|------------|-----------|
| DoWhy | SimulationModel | 失去 do-calculus，保留线性回归 |
| pandas | _MinimalDataFrame | 失去 DataFrame API，保留 dict-of-lists |
| PyYAML | _simple_yaml_parse | 失去 YAML 注释，保留键值解析 |
| causallearn | 跳过 Layer 6 | 失去 PC/GES 验证 |
| graphviz | 跳过可视化 | 保留文本报告 |
| edm-takens Skill | CCM 启发式回退 | Tier-B 标注 `HEURISTIC_FALLBACK` |

### 3.3 旧断点处理说明的复核状态

旧版本节将“50% 丢弃”描述为当前实现，并提出 Bai–Perron 的样本量、复杂度与升级门槛等具体断言。这些内容未在本轮与实现及方法学来源逐项核对，现不作为当前实现说明或方法建议；如需保留，应另行核验源码路径、数据保留行为、依赖和适用条件。

---

## 4. 审计规则 1:1 对应验证

### 4.1 forbidden_rules.md 9 条规则

| 规则 | 强度 | 代码位置 | 验证 |
|------|------|---------|------|
| R1 Identifiability Gate | FAIL | [dowhy_auditor.py:167-192](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |
| R2 Refutation Triangulation | WARN | [dowhy_auditor.py:196-221](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |
| R3 SEM Coefficient Stability | WARN | [dowhy_auditor.py:225-262](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |
| R4 CF Extrapolation Guard | WARN | [dowhy_auditor.py:266-293](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |
| R5 Graph Completeness | FAIL | [dowhy_auditor.py:297-320](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |
| R6 Placebo Vanishing | WARN | [dowhy_auditor.py:324-346](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |
| R7 CI Non-Degeneracy | WARN | [dowhy_auditor.py:350-370](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |
| R8 Causal Direction Consistency | WARN | [dowhy_auditor.py:374-397](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |
| R9 Sparse Graph Sanity | ADVISORY | [dowhy_auditor.py:401-421](examples/counterfactual_hybrid/dowhy_auditor.py) | ✅ |

**采纳率**：9/9 fully adopted（[forbidden_rules.md:22](examples/counterfactual_hybrid/references/forbidden_rules.md)）

### 4.2 edge_cases.md 9 个边界情况

| EC | 描述 | 测试覆盖 | 验证 |
|----|------|---------|------|
| EC-1 | 空因果图 | [test_case.py:test_10a](examples/counterfactual_hybrid/test_case.py) | ✅ |
| EC-2 | 全低频 token | test_10b | ✅ |
| EC-3 | Pearl 反事实引擎 | test_10c | ✅ |
| EC-4 | 反馈回路检测 | test_10d | ✅ |
| EC-5 | ASCII 单字母 BPE 碎片 | test_10e | ✅ |
| EC-6~9 | 见 [edge_cases.md](examples/counterfactual_hybrid/references/edge_cases.md) | 文档覆盖 | ✅ |

---

## 5. 元审计发现与修缮记录

| # | 发现 | 严重度 | 修缮 | 状态 |
|---|------|--------|------|------|
| A1 | 六勇士"名实不符"——CCM/EDM 的算法路径和启发式诊断需区分 | P0 | 补充 Tier-A/B 与各自边界 | ✅ 已记录 |
| A2 | ALGORITHM_AUDIT.md 用户期望但不存在 | P0 | 创建本文件 | ✅ 已修 |
| A3 | secret_adoption_audit.md 引用断裂（5个文件不在 Skill） | P1 | 见 §5.2 | 🚧 待修 |
| A4 | causallearn FCI 未实现但未在边界局限文档化 | P2 | FCI 已实现 (DOC-04 修复), §2.4 更新 | ✅ 已修 |
| A5 | counterfactual_bridge.py:511-514 的 50 节点阈值未文档化 | P2 | 本文档 §2.3 已记录 | ✅ 已修 |

### 5.2 secret_adoption_audit.md 引用断裂修复

原文件引用了 5 个不在 Skill 目录的文件：
- `trace_plus.py` — 在 TRACE 主项目
- `pipeline_zhihu.py` — 在 TRACE 主项目
- `early_stop.py` — 在 TRACE 主项目
- `train_shenji_llama.py` — 在 TRACE 主项目
- `run_tests.py` — 标注为 ❌ DEFERRED

**修复方案**：保留原文件作为"设计规则采纳审计"，但补充说明这些文件位于 TRACE 主项目而非 Skill 目录。详见第 9 节引用范围说明。

### 5.3 2026-07-30 全量审计修缮（侦探级嗅探）

本次审计对 16 个核心 Python 文件 + 20 个 Web 服务文件进行了全量逐行审查，发现并修复以下问题：

#### P0 级修复（阻断/功能失效）

| # | 文件:行号 | 问题 | 修复 |
|---|----------|------|------|
| P0-1 | run_real_pipeline.py:271 | `TEXT_HASH` 未定义导致 `NameError` → `result.json` 永不生成（CLI 模式） | 在 text 读取后定义 `TEXT_HASH = hashlib.md5(text.encode('utf-8')).hexdigest()[:12]` |
| P0-2 | services/llamaWorker.js:45 | `execSync` shell 拼接命令注入风险（环境变量污染时） | 改用 `spawnSync` + 参数数组，避免 shell 解释 |
| P0-3 | server.js:116 | CSP `unsafe-inline` 放宽了 XSS 纵深防御 | **保留**（前端确有内联脚本，需后续重构为 nonce 模式） |

#### P1 级修复（崩溃风险/数学错误）

| # | 文件:行号 | 问题 | 修复 |
|---|----------|------|------|
| P1-1 | dowhy_auditor.py:386 | `ite=None` 时 `None < -0.1` 抛 `TypeError` → audit('full') 中断 | 添加 `if ite is not None and ...` 守卫 |
| P1-2 | test_case.py:237,214 | `np.isnan(None)` / `None > 0.1` 抛 `TypeError` | 添加 `r['ite'] is not None` / `cf_c['causal_effect'] is not None` 守卫 |
| P1-3 | counterfactual_bridge.py:1160 | 反驳阈值硬编码 `n_refuted >= 2` 在 n_total<2 时误导 | 改为 `n_refuted >= max(2, n_total_refuters // 2)` |
| P1-4 | counterfactual_bridge.py:807 | `method` 大小写敏感导致 `linear_regression` 匹配失败 | 统一 `method.lower()` |
| P1-5 | dowhy_auditor.py:246-262 | `min_n_per_v_ratio` 参数读取但未使用，硬编码 2x/5x | 启用 `self._min_n_per_v_ratio`，默认 5.0（向后兼容） |
| P1-6 | public/js/jobs.js:138 | `jobHistoryTerminal.addEventListener('change')` 在 `loadJobHistory()` 内重复绑定 → 内存泄漏 | 使用 `_batchChangeBound` 标志确保只绑定一次（事件委托） |
| P1-7 | sync_product.py:main() | 自包含布局下 `src == dst` 自我覆盖导致数据丢失 | 检测自包含布局，仅执行保守清理和验证 |

#### 跨文件失同步问题

| 编号 | 问题 | 涉及文件 | 状态 |
|------|------|---------|------|
| SYNC-1 | EDM ρ 阈值：six_warriors.py:473 用 0.8，compound_diagnostic.py:9 注释写 0.9 | six_warriors.py, compound_diagnostic.py | ✅ 已同步 (注释改为 0.8) |
| SYNC-2 | HAVOK 最小样本：six_warriors.py:512 用 T<20，文档记录 N<22 | six_warriors.py, 本文 §3.1 | ✅ 已同步 (阈值改为 22) |
| SYNC-3 | UNK 警告阈值：counterfactual_bridge.py:439 用 0.2，文档记录 0.3 | counterfactual_bridge.py, 本文 §3.1 | ✅ 已同步 (增加 0.3 级别) |
| SYNC-4 | 反驳阈值：dowhy_adapter.py:69 默认 0.3，simulation_model.py 各自硬编码 0.3/0.2/0.3，presets.yaml:36 定义 0.3 但未被代码读取 | dowhy_adapter.py, simulation_model.py, presets.yaml | ✅ 已同步 (参数化到 preset) |
| SYNC-5 | min_n_per_v_ratio：presets.yaml:54 定义，dowhy_auditor.py:116 读取但未使用 | presets.yaml, dowhy_auditor.py | ✅ 已修 (P1-5) |

#### SUPER 模式 n_edges=0 的算法解释

历史 SUPER 模式结果中部分任务 `n_significant_edges=0`，经核查确认这是**合理算法结果**而非 bug：
- TRACE ΔNLL 计算的值（如 0.0022）低于阈值（0.03）→ 无因果边被检出
- 这是 LLaMA 模型对某些文本类型的因果发现能力限制
- 使用 `llama` 预设（`threshold=0.01`）可检出更多非零边
- 建议在论文/报告中明确披露此边界

#### HAVOK 应用于非时序数据的方法学局限

`six_warriors.py:530` 将因果邻接矩阵的列和（空间聚合）作为"时序信号"输入 HAVOK：
- HAVOK 数学上要求**时间序列**输入（Hankel 矩阵捕捉时间延迟相关性）
- 列和是静态聚合，不是时间动力学
- verdict（LINEAR_DOMINANT / NONLINEAR_PRESENT）在此场景下因果解释力弱
- **建议**：在 verdict 中增加 disclaimer，或将 HAVOK 降为 Tier-B（后续优化）

#### EDM ρ 命名误导

`six_warriors.py:470` 的 `rho = 1.0 / (1.0 + cv)` 是间隔变异系数的倒数：
- **不是** Sugihara EDM 的交叉映射相关性 ρ
- 两者数学定义完全不同，但同名 "ρ" 会误导用户
- **建议**：重命名为 `interval_regularity` 或 `rho_proxy`（后续优化）

---

## 6. 后续优化方向

### 6.1 算法深化

1. **CCM 真算法桥接**：✅ 已完成 (ALG-02 修复, _deploy_ccm 实际调用 ccm_with_convergence)
2. **EDM 真算法桥接**：通过 MVE（多视角嵌入）实现真正的 Sugihara EDM，详见 [MVE_OPTIMIZATION.md](../edm-takens/docs/MVE_OPTIMIZATION.md)
3. **causallearn FCI 实现**：✅ 已完成 (DOC-04 修复, 含端点常量与节点索引修复)
4. **HAVOK surrogate 检验**：强迫项峰值的统计显著性检验

### 6.2 工程深化

1. **pytest 测试框架**：替换 subprocess + assert（[test_skill.py](tests/test_skill.py)）
2. **覆盖率测量**：集成 coverage.py
3. **TRACE 缓存失效策略**：基于文本 hash 的版本检查
4. **50 节点阈值文档化**：将经验阈值写入 [forbidden_rules.md](examples/counterfactual_hybrid/references/forbidden_rules.md)

---

## 7. 本文档结论与复核边界

本文记录算法/诊断路径及其解释边界，不提供总体质量等级，也不以实现覆盖度、测试数量或历史审阅勾选证明科学有效性。文中带日期或轮次的修复、规则映射和测试状态均为相应时点的记录；除本轮明确运行并报告的检查外，不应当作当前测试结果。
