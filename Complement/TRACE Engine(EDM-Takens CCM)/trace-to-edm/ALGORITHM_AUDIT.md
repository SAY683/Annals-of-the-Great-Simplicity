# ALGORITHM_AUDIT — trace-to-edm 方法学审计

> ROUND28 P0-02 交付物。本文档记录三层元因果控制论桥接系统的方法学限制、
> 诠释属性边界与 EDM 触发阈值，作为 `layer3_sacred.py` / `edm_trigger.py` /
> `layer2_semantic.py` 内嵌 disclaimer 的权威参考。
>
> 目标：让模型与运行诊断字段和诠释坐标的边界可被程序检查、可追溯，
> 避免将私域经书投影与模型估计并列误读。

---

## §0 审计动机

trace-to-edm 将模型估计、运行诊断、PCA 数值投影与诠释性坐标写入同一张
`narrative_meta_trajectories.csv`，再交由 EDM-Takens 处理。这带来一个核心风险：**下游无法仅凭列名判断字段的来源、构造方式或解释边界**。将 `z_福音` 等诠释坐标与 `ate` 数值并列，不代表两者具有相同证据属性。

本文档逐层声明输出性质、退化行为与使用边界，并在 §4 给出
程序化契约（常量名 / 字段名），供 `portable_verify.py` 与前端读取校验。

---

## §1 Layer 1 — 元 SCM 参数（模型与运行诊断，30 列）

### 1.1 输出性质：**方法与运行诊断，不等于因果有效性保证**

L1 由 `layer1_meta_scm.py` 从 TRACE 引擎的 `result.json` 提取。它记录特定输入、图、模型和运行路径下的估计与诊断；有区间、反驳或 p 值不等于验证了图、测量、数据来源或现实因果假设：

| 子组 | 列 | 字段性质 |
|------|----|----------|
| 因果效应 | `ate`, `ate_ci_lower/upper`, `ci_width` | 指定模型/估计器下的数值与区间；不验证图、来源或识别假设 |
| 反驳诊断 | `refuted_count`, `refutations_attempted` | 已执行反驳器在给定扰动下的结果；不是独立有效性验证 |
| 可识别性 | `identifiable` | 给定图下的识别判定；不验证图完整或变量测量正确 |
| 图结构 | `edge_count`, `adj_density`, `max_delta_nll` | 阈值筛选的候选边与矩阵摘要；不代表因果显著性 |
| 信号层级 | `signal_type`, `max_delta_nll_concept_level`, `concept_level_edge_count` | token-level vs concept-level 标注 |
| 数据诊断 | `concept_coverage`, `condition_number`, `unk_rate` | 分词 / 矩阵条件数 |
| CCM | `ccm_coverage_pct`, `ccm_verdict`, `ccm_algorithm_run` | 资格覆盖、调用记录与算法判定；不证明因果有效性 |
| EDM 内嵌 | `edm_rho_high`, `edm_rho_mid` | TRACE 内部 EDM ρ 分箱 |
| HAVOK | `havok_status`, `havok_linear_pct` | 六战士 HAVOK（可能 `unavailable`） |
| causallearn | `causallearn_consensus` | 当前路径记录的 causallearn 与 TRACE 边匹配计数；不等于独立验证 |
| 稳定性 | `edge_stability_mean`, `permutation_p_value` | 重采样/置换诊断值；统计解释依赖相应设计与假设 |
| 汇总分数 | `consensus_score`, `consensus_direction` | 代码规则产生的异质数值摘要/方向标签；不作为跨算法共识或有效性评分 |
| 剖面 | `total_ms` | 执行耗时 |

### 1.2 已知限制

- **`ccm_algorithm_run`**: 记录是否跨过 `ccm_with_convergence` 调用边界。只有开始调用时置 1；前置序列准备失败保持 0。该标志不表示收敛、统计显著或现实因果成立。上游 `result.json` 的 `ccm_run_status` 区分 `converged`、`completed`、`error`、`preparation_error` 与 `not_run`；它不是独立的 CSV 列，CSV 仅保留 `ccm_algorithm_run` 与 `ccm_verdict`。旧记录缺少显式调用标志时，`ccm_algorithm_run` 保持未知，不从裁决文本推断算法是否运行。不得把 `ccm_coverage_pct` 等同于 CCM 收敛证据。
- **`refutations_attempted`**: LIGHT 模式为 0（未尝试），DEEP/SUPER 模式为 3。
  `refuted_count=0` 在 LIGHT 下含义为"未检验"而非"全通过"。
- **`havok_status=unavailable`**: HAVOK 在短序列 / 高噪声下不可用，
  `havok_linear_pct=-1.0` 为哨兵值，不得解读为"0% 线性能量"。
- **`consensus_score=-1.0`**: 计算异常时的哨兵值（ROUND28 P2-05 修缮），
  表示"不可用"，CSV 中应被识别为缺失值，**不得**解读为"完全无共识"。
- **`signal_type`**: SUPER 模式用 `delta_nll`，LIGHT/DEEP 用 `co_occurrence`。
  EDM 不得将不同 `signal_type` 的 `max_delta_nll` 视为同质时间序列。

### 1.3 退化行为

| 退化场景 | 表现 | 处理 |
|----------|------|------|
| TRACE 失败 | `trace_status=FAILED`, `trace_error` 记录原因 | CSV 行仍写入，L1 列为默认值 |
| LIGHT 模式 | `refuted_count=0`, `ccm_verdict=N/A` | 前端应标注"LIGHT 模式，未运行反驳/CCM" |
| SUPER 模式 | `signal_type=delta_nll` | EDM 应按 signal_type 分组分析 |

---

## §2 Layer 2 — PCA 数值表示（4 列）

### 2.1 数值分解摘要（不等于统计或语义有效性保证）

L2 由 `layer2_semantic.py` 对 Qwen2.5-1.5B 最后一层隐藏状态做 PCA：

| 列 | 含义 |
|----|------|
| `z_pca_1/2/3` | 世俗语义流形的前 3 个主轴坐标 |
| `secular_entropy` | 投影分布的熵（话语多样性） |

### 2.2 已知限制 — 小样本 PCA 退化（P1-04 披露）

- **`LAYER2_MIN_SAMPLES_FOR_PCA = 10`**: 样本 <10 时，PCA 无法从项目自身
  协方差矩阵估计主轴。此时降级为**背景 PCA**：基于 8 个神圣向量的协方差
  构造主轴（非随机），确保第一条文本就有有意义的 `z_pca_1`。
- **退化披露**: 背景 PCA 的主轴与项目真实话语流形无关，`z_pca_*` 在
  样本 <10 时仅反映"相对神圣坐标轴的世俗投影"，不反映"项目内话语变异"。
  `edm_trigger.check_readiness()` 应在小样本时披露此退化。
- **`explained_variance_ratio`**: L2 在 ≥10 样本时记录各主轴的方差占比，
  背景 PCA 模式下方差占比无意义（主轴由神圣向量确定，非数据驱动）。

### 2.3 使用边界

- L2 是**数据驱动**的（PCA 由项目语料拟合），主轴语义随项目变化。
- `z_pca_1` 在项目 A 与项目 B 之间**不可直接比较**（主轴定义不同）。
- 跨项目比较需先对齐 PCA 基底（当前未实现）。

---

## §3 Layer 3 — 八正道神圣坐标轴（诠释层，48 列）

### 3.1 方法学属性声明（P0-01 核心）

> **Layer 3 是诠释性框架 (Interpretive Framework)，非统计推断。**
> z_* 值由八个定义文本的零样本余弦相似度确定；数值计算结果不验证这些坐标轴的构念效度或现实意义。

| 子组 | 列数 | 列前缀 | 含义 |
|------|------|--------|------|
| 绝对投影 | 8 | `z_{轴}` | 世俗文本与神圣坐标轴的余弦相似度 |
| 一阶差分 | 8 | `dz_{轴}` | Δz/Δt — 语义漂移速度 |
| 二阶差分 | 8 | `d2z_{轴}` | Δ²z/Δt² — 语义加速度 |
| z-score（Phase 2） | 8 | `z_{轴}_zscore` | per-project 滚动窗口归一化 |
| dz z-score | 8 | `dz_{轴}_zscore` | 一阶差分归一化 |
| d2z z-score | 8 | `d2z_{轴}_zscore` | 二阶差分归一化 |

`{轴}` ∈ {福音, 吉祥, 奥美, 存在, 自孕, 弥赛亚, Alice, 觉爱}（见 `config.SACRED_BOOKS`）。

### 3.2 为何标注为"诠释"而非"统计"

| 维度 | Layer 1（模型/运行输出） | Layer 3（诠释表示） |
|------|--------------------------|---------------------|
| 坐标/变量来源 | 当前输入、模型图与计算规则 | 所选定义文本与当前编码器 |
| 有效性检查 | 运行诊断不验证因果识别或外部效度 | 数值投影不验证构念效度 |
| 可重复性 | 固定数据、配置、模型版本与依赖可复算 | 固定数据、文本、编码器与依赖可复算 |
| 跨项目解释 | 需核对图、来源、量纲与估计设定 | 共享坐标定义不保证跨语料语义等价 |
| 使用边界 | 不是现实因果证据的自动认证 | 需标为诠释输出，不得与模型估计等同解读 |

**本节对数值操作的描述**采用余弦相似度、修正 Gram–Schmidt 与滚动 z-score 等实现名称；即使数值运算按定义执行，也不验证坐标轴的构念效度或现实解释。

### 3.3 已知限制 — 退化轴（P1-04 披露）

- **正交化退化**: 8 本经书的定义文本若语义高度重合，modified Gram-Schmidt
  正交化后某些轴会退化为近零向量。`get_orthogonality_report()` 报告
  Frobenius 距离，前端应在退化时标注。
- **零投影**: `z_*` 接近 0 表示当前编码下文本向量与指定轴接近正交；不能据此推断文本在本体论上为空。`dz_*` / `d2z_*` 是数值差分，不因取差分而自动具有更强的动力学解释。
- **经书选取主观性**: 更换经书集合会改变全部 `z_*` 值，且无法用数据驱动
  方式判定哪组经书"更正确"。

### 3.4 EDM 触发 L3 目标的边界

- EDM 可将 `z_*` / `dz_*` 作为数值目标；对这些列的预测只代表在当前数据、分段和模型设定下的数值预测，不能自动解释为语义或因果效应预测。
- 报告中 L3 目标须标注为诠释性表示，并与模型估计/诊断分开呈现其解释边界。
- `edm_trigger.list_recommended_targets()` 已将 L3 目标单独分组并附 disclaimer。

---

## §4 EDM 触发阈值边界（P0-04）

### 4.1 分级 confidence_level

`edm_trigger.check_readiness()` 返回 `confidence_level` 字段；该名称沿用 API 契约，取值是触发标签，不表示统计置信度。

| 级别 | 行数条件 | 含义 | 决策解释 |
|------|----------|------|----------|
| `insufficient` | `n < 15` | 按当前配置不触发 EDM | 不得将缺少输出解释为零效应 |
| `exploratory` | `15 ≤ n < 30` | 按当前配置标记为探索性 | 不是统计置信度，也不是决策许可 |
| `formal` | `n ≥ 30` | 按当前配置进入 formal 标签 | 仅为行数门槛；不认证预测效度或投资用途 |

### 4.2 阈值对齐依据

- `EDM_MIN_ROWS_FOR_ANALYSIS = 15`（config.py）— 触发下限。
- `EDM_FORMAL_THRESHOLD = 30`（edm_trigger.py）— 正式分析下限。
- EDM-Takens 的测试记录显示，特定数据和设置下 32 个样本仍可能不足以估计 Lyapunov 时间；不能将该示例推广为通用样本量定理。行数分级仅反映当前触发配置。

### 4.3 下游 EDM 输出解释边界

`confidence_level` 是行数触发标签，不构成 EDM 的统计保证。实际显著性和预测解释须核对具体流水线版本、目标序列构造、样本条件、零模型、检验假设及多重比较处理。`formal` 标签不替代这些核查；不能仅凭 ρ 值或相变标签下结论。

---

## §5 程序化契约（供 portable_verify / 前端 / 报告读取）

### 5.1 方法学常量（已实装）

| 模块 | 常量 | 值 | 用途 |
|------|------|----|------|
| `layer3_sacred` | `METHODOLOGY_TAG` | `"interpretive_zero_shot"` | L3 诠释属性标识 |
| `layer3_sacred` | `METHODOLOGY_DISCLAIMER` | （中文长字符串） | L3 disclaimer 文本 |
| `edm_trigger` | `EDM_FORMAL_THRESHOLD` | `30` | 正式分析行数下限 |
| `edm_trigger` | `check_readiness()` → `confidence_level` | `insufficient`/`exploratory`/`formal` | 按行数与配置生成的触发标签，不是统计置信度 |
| `edm_trigger` | `check_readiness()` → `confidence_disclaimer` | （中文长字符串） | 分级 disclaimer |
| `csv_builder` | `COLUMN_COUNT` | `89` | 列总数契约（Meta 7 + L1 30 + L2 4 + L3 48） |

### 5.2 前端披露契约（P1-04/05 + app.js）

`/api/status` 必须返回：
- `trajectory.confidence_level` — 当前行数/配置触发标签（不是统计置信度）
- `trajectory.confidence_disclaimer` — 分级 disclaimer 文本
- `trajectory.edm_targets[].interpretive` — L3 目标置 `true`，L1/L2 置 `false`
- `trajectory.edm_targets[].methodology_tag` — 目标的方法学标签

前端 `app.js` 必须：
- EDM 目标下拉中 L3 选项标注"(诠释)"前缀；
- 小样本（`exploratory`）时显示警告条幅；
- L3 列在轨迹表格中以不同色块标注诠释属性。

### 5.3 审计项（portable_verify.py 扩展）

`portable_verify.py` 新增三项审计：
1. `ALGORITHM_AUDIT.md` 存在性；
2. `layer3_sacred.METHODOLOGY_TAG` / `METHODOLOGY_DISCLAIMER` 可导入；
3. `csv_builder.COLUMN_COUNT` 与 `_EXPECTED_COLUMN_COUNT` 一致（=89）。

---

## §6 计算契约审阅记录（2026-08-04 历史记录）

> 本文档的公式记录与复核结论属于 2026-08-04 的历史审阅快照。历史上的勾选或“正确”措辞不代表当前实现已复测，也不证明数据、测量、构念或现实因果结论有效；当前状态以本轮明确列出的测试和代码检查为准。

### 6.1 Layer 1 历史公式记录

| 函数 | 数学实现 | 验证状态 |
|------|---------|---------|
| `_deep_get` | 嵌套字典点号路径取值，处理 None/非 dict/数组越界 | ✓ 鲁棒 |
| `_safe_percent` | 值域守卫 [0,100]，小数比例自动转百分比 | ✓ 正确（启发式） |
| `_safe_float` | 百分比字符串→float 转换 | ✓ 正确 |
| `consensus_score` | `1 - std/max_std`，给定 3 个 [0,1] 值的离散度变换 | ✓ 公式可复算（非共识/有效性评分） |
| `consensus_direction` | `positive`/`negative`/`ambiguous` | ATE 阈值符号标签；causallearn 匹配计数仅参与弱效应时的标签规则，CCM verdict 不参与方向判断（非方向确认） |

**`consensus_score` 公式复核（历史计算）**:
- 三个经各自规则归一化的数值会被计算标准差并转为 `1 - std/max_std`；公式可复算。
- 这些输入不是同一构念的可比指标，数值相等或接近不表示方法间对现实因果关系达成共识。
- 输入全为 0 时实现返回 0；该特殊值也不应解释为“完全无共识”。

**`consensus_direction` 字段限制**:
- 代码只根据 ATE 符号/阈值及 causallearn 匹配计数生成方向标签；CCM verdict 不参与计算。标签仅描述规则输出，不是因果方向验证。
- CCM 的方向或收敛标签与 ATE 的符号不是同一语义量；实现不建立二者的方向映射。

> 本节与表格属于 2026-08-04 历史快照，描述当时记录的计算路径；历史上的“正确”判定不替代当前实现复核，也不构成构念或科学有效性结论。

### 6.2 Layer 2 历史公式记录

| 函数 | 数学实现 | 验证状态 |
|------|---------|---------|
| `project` | PCA 投影：`z_pca_i = (x - mean) · components[i]` | ✓ 正确（含中心化） |
| `secular_entropy` | z²能量→概率→Shannon熵→归一化 | ✓ 数学正确 |
| `_refit_pca` | sklearn PCA 拟合，n_components=min(3,n,d) | ✓ 正确 |
| `_get_active_mean` | 优先项目PCA，回退背景PCA | ✓ 正确 |

**PCA 投影中心化验证** (Q9 P1-17 修复):
- 原实现：`z_pca_i = np.dot(embedding, components[i])`（未中心化）
- 修复后：`centered = embedding - mean; z_pca_i = np.dot(centered, components[i])`
- 数学正确性：PCA 投影必须减去训练时均值，否则 z_pca 包含常数偏移 mean·components[i] ✓

**世俗熵验证**:
- 能量定义：`energy_i = z_pca_i²`（等价于各主轴方差贡献）✓
- 概率归一化：`prob_i = energy_i / total_energy` ✓
- Shannon 熵：`entropy = -Σ prob_i · log(prob_i)` ✓
- 归一化：`secular_entropy = entropy / log(n_axes)`，值域 [0,1] ✓

### 6.3 Layer 3 历史公式记录

| 函数 | 数学实现 | 验证状态 |
|------|---------|---------|
| `_project_with_vector` | 余弦相似度：`sim = w·h_x`（均已 L2 归一化） | ✓ 正确 |
| `encode_text` | SVD 聚合：以第一右奇异向量作为聚合表示 | 历史公式记录（不主张优于 mean-pooling） |
| `_gram_schmidt` | 经典 GS 正交化 | ✓ 正确 |
| `_modified_gram_schmidt` | 修正 GS 正交化 | ✓ 正确 |
| `project_with_orthogonalization` | `new_coords = Q.T @ h_x` | ✓ 正确 |
| `ZScoreNormalizer` | `(z - μ) / (σ + ε)`，滚动窗口 W=20 | ✓ 正确 |
| `compute_axis_weights` | per-axis off-diagonal 自适应降权 | ✓ 正确 |

**余弦相似度验证**:
- 两个 L2 归一化向量的点积 = 余弦相似度 ✓
- 值域 [-1, 1]，0 表示完全正交 ✓

**SVD 聚合（历史公式记录）**:
- 多 chunk 嵌入矩阵 M [n_chunks, hidden_size]
- SVD: M = U Σ V^T
- 第一右奇异向量 V^T[0] 是该嵌入矩阵的主方向；此性质不证明其是更好的文本聚合表示。

**Gram-Schmidt 正交化验证**:
- 经典 GS: `Q[:,i] -= (Q[:,j]·Q[:,i]) * Q[:,j]` 然后 `Q[:,i] /= ||Q[:,i]||` ✓
- 修正 GS: 先归一化 `Q[:,i]`，再从后续列减去投影 ✓
- 正交化后重投影: `new_coords = Q.T @ h_x`（Q 列张成与 W 相同子空间但彼此正交）✓

**Z-Score 归一化验证**:
- 公式: `z_score = (z - μ_rolling) / (σ_rolling + ε)` ✓
- 窗口 W=20，per-axis 独立 ✓
- 样本不足（<5）返回 0.0（中性）✓
- ddof=0（总体标准差），滚动窗口下无偏性不必要 ✓

### 6.4 csv_builder.py 89 列契约历史记录

| 列组 | 列数 | 来源 |
|------|------|------|
| Meta | 7 | time_step, text_hash, source_label, trace_status, trace_error, trace_mode, trace_data_source |
| Layer 1 | 30 | config.LAYER1_COLUMNS 动态构建（含 CCM 调用标记与诊断/方向标签；不等同算法共识） |
| Layer 2 | 4 | z_pca_1/2/3, secular_entropy |
| Layer 3 绝对投影 | 8 | f"z_{short}" for short in SACRED_BOOKS |
| Layer 3 一阶差分 | 8 | f"dz_{short}" |
| Layer 3 二阶差分 | 8 | f"d2z_{short}" |
| z-score 归一化 | 24 | z/dz/d2z × 8 轴 |
| **总计** | **89** | ✓ 契约完整 |

### 6.5 2026-08-04 审阅摘要

**历史审阅在当时所列公式与代码路径范围内未记录算术实现错误；这不构成科学有效性或现实因果效度的证明，也不代表当前实现已经复测。**

- `Layer 1` 中 CCM 字段记录调用/运行标签，`consensus_score` 不解释为跨算法因果共识；`consensus_direction` 不确认因果方向。
- `Layer 2` 的 PCA 投影中心化与熵数值按所列公式计算；该计算不保证构念或跨样本解释有效。
- `Layer 3` 的向量运算、正交化、归一化按所列数值流程检查；语义解释仍属于诠释框架。
- `csv_builder` 的 89 列契约由断言守卫；列契约不证明数据或模型有效。

---

## §7 修订记录

> 以下为历史修订日志；其中“已修/同步”等状态仅指记录时的状态，不代表当前版本复测。

| 轮次 | 项 | 摘要 |
|------|----|------|
| ROUND28 | P0-01 | L3 诠释属性声明（layer3_sacred.py disclaimer + 常量） |
| ROUND28 | P0-02 | 本文档创建 |
| ROUND28 | P0-03 | README 列数契约修正（54→89, L1 23→30） |
| ROUND28 | P0-04 | EDM 触发阈值分级（exploratory / formal） |
| ROUND28 | P1-04/05 | L3 退化轴 + 小样本 PCA 在前端/状态 API 披露 |
| ROUND28 | P2-03 | csv_builder 列总数断言守卫 |
| ROUND28 | P2-05 | consensus_score 哨兵值 -1.0 |
| ROUND28 | P2-06 | bridge L2/L3 失败标记 PARTIAL |
| ROUND48 | §6 | 三层算法数学验证：L1 consensus_score归一化、L2 PCA中心化、L3 Gram-Schmidt正交化全部正确 |
