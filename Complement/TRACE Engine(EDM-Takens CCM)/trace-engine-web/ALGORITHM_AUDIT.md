# TRACE Engine 全量算法检察报告（元思维追踪）

> **方法论：** 不只看"影子"（输出结果），而是追踪"投影过程"（每步数据如何变形、维度如何坍缩、信息如何重组）。每个阶段问三个问题：输入是什么形状、输出是什么形状、什么东西被丢弃了。

---

## 0. 管线运行剖面（配置默认值，不是固定性能规格）

| 维度 | LIGHT | DEEP |
|------|-------|------|
| 概念上限 | 默认 12 | 默认 24 |
| 传入 DoWhy 的候选边上限 | 默认预设 8 | `deep` 预设 15；可由配置调整 |
| ATE 估计 | Web LIGHT 使用 OLS/HC3 快速区间路径 | 默认调用 `backdoor.linear_regression` 并请求区间；估计器、区间实现可随配置/后端变化 |
| 反驳测试 | 不运行 | 请求 3 种指定扰动；各项可能因错误而未产生结果 |
| 六战士 | 跳过深度诊断 | 按资格、依赖和运行状态执行或回退 |
| 稳定性 | 跳过 | 运行路径按模式/配置尝试诊断，并报告实际结果 |
| 耗时 | 依赖输入、配置与运行环境；不提供固定时间规格 | 同左 |

边数、阈值、分词限制和估计参数都可配置；上表的数值仅是所列预设/默认值。历史审计中出现的固定 bootstrap 次数、单次耗时和“每个反驳器约 100 次模拟”没有作为当前规格复核，不应据此估算运行性能。

---

## Stage 1: read — 输入文本加载

```
输入:  stdin / 文件路径
输出:  text (Python str, 纯 Unicode)
丢弃:  文件元数据（路径、编码、时间戳）
```

**输入保留边界：** 文本作为字符串进入后续处理；文件路径、原始编码等文件元数据不由 `text` 字段保留。具体解码和规范化行为取决于调用入口，不能笼统称为无损读取；需结合入口实现核对编码错误与预处理影响。

**需注意：** BOM、混合编码和零宽字符可能影响解码后字符串；具体会被保留、替换还是拒绝，取决于调用入口的读取规则。

---

## Stage 2: tokenize — 分词 + 概念过滤

```
输入:  text (str, N 个字符)
       │ jieba.lcut()（当当前运行路径使用 jieba 时）
       ▼
中间:  tokens (list, T 个 token)
       │ _is_valid_concept_web() ← 单层过滤
       │   ① _token_filters.is_valid_concept(): 标点/空格/纯数字/单字 BPE 碎片  → 丢弃
       │ ② 停用字符与词表过滤（列表随版本/调用路径变化）                         → 丢弃
       ▼
输出:  valid_tokens (list, V 个有效概念 token)
丢弃:  T-V 个 token（标点、停用词、虚词、代词、BPE 碎片）
```

**元思维：** 这里发生的是文本表示与过滤规则带来的信息收缩。分词器、停用词表和 `classical_mode` 会影响哪些 token 被保留；被过滤项可能携带语义，需结合语料与任务检查，不能概括为因果意义已经被测量或坍缩。

**潜在地雷：**
- 停用规则包含硬编码列表，分析领域词可能被过滤；请按当前实现和目标语料核查
- `classical_mode`、分词器与停用列表会改变古汉语虚词及领域词的保留结果；应针对目标语料检查，不应据过滤结果推断因果信息是否存在
- 领域词覆盖有限，不同领域专有名词可能被切分或过滤

---

## Stage 3: concepts — 高频概念提取

```
输入:  valid_tokens (list, V 个 token)
       │ Counter() → most_common(max_concepts)
       │ concept_names 默认上限: LIGHT=12 / DEEP=24；可由当前输入配置调整
       ▼
输出:  concept_names (list, C 个唯一概念名, C ≤ max_concepts)
       │ concept_frequencies ({name: count})
       │ ccm_eligible: CCM 单独统计中，频次 ≥3 的 token 子集
丢弃:  概念名列表本身不保留完整 token 序列的顺序与上下文；图构建阶段另从 valid token 序列计算局部共现
       所有未进入 top-C 的低频 token（其重要性取决于研究问题）
```

**元思维：** Top-C 截断是维度压缩策略，会舍弃低频 token 的位置和语境信息。低频词是否重要取决于研究问题；出现频率本身不构成因果价值判断。

**数据变换：**
```
valid_tokens: ["新","党","建设","推进","社会主义","政治","现代化","时代","习近平","中国共产党","自我","中国",...]
              ↓ 频率排序 + top-12 截断
concept_names: ["新","党","建设","推进","社会主义","政治","现代化","时代","习近平","中国共产党","自我","中国"]
```

---

## Stage 4: graph — 概念因果图构建

```
输入:  tokens (原始 T 个 token 序列)
       concept_names (最多 C 个概念；默认窗口大小 8，配置可变)
       │ ① 过滤出在 concept_names 中的 token → token_ids
       │ ② 滑动窗口 (window_size) 内共现计数 → adj[a,b] += 1
       │ ③ 按共现计数差执行方向修剪（不构成因果方向检验）
       │ ④ 按当前规则归一化候选权重
       ▼
输出:  adj (C×C 候选结构矩阵，对角为 0)
       n_edges (当前规则保留的非零项数)
丢弃:  窗口之外的 token 对关系
       方向修剪后未保留的计数差异
       归一化后的绝对共现频率
```

**元思维：** 该阶段由局部 token 共现与方向性规则生成有向候选矩阵。共现、位置先后与归一化权重本身不识别因果方向；窗口范围也只是实现参数，不能解释为现实因果作用尺度。

**数据变换（可感知的）：**
```
共现次数 → 有向修剪 → 归一化 ×8.0
原始:  adj[a,b]=23, adj[b,a]=14  →  方向 a→b, adj[a,b]=23, adj[b,a]=0
归一化后: adj[a,b]=23/max×8.0 = (假设 max=23) → 8.0
```

---

## Stage 5: bridge — TRACE2DoWhy 桥接

```
输入:  adj (C×C 概念级矩阵), concept_names (C 个)
       │ TRACE2DoWhy.__init__()
       │   存入 self.adj_matrix (即 adj), self.token_list (即 concept_names)
       │   注意: token_list 此时是概念名列表，不是原始 token 序列
       │
       │ 手动注入 (修复后的关键逻辑):
       │   bridge.concept_adj = adj
       │   bridge.concept_names = concept_names
       │   bridge.concept_idx = concept_idx
       │   这跳过了 aggregate_concepts() —— 因为概念聚合已在 py_bridge 侧完成
       │
       │ build_model():
       │   ① 边过滤: adj > threshold → 提取边 (source, target, strength)
       │   ② 概念有效性过滤: is_valid_concept() 二次检查（实际上已在概念提取时完成）
       │   ③ 边数截断: 若边数 > max_edges_for_dowhy → top-N 或 percentile 或 adaptive
       │   ④ DOT 图生成: 仅包含有效边中出现的节点
       │   ⑤ 数据来源分支:
       │       未提供 data_df → _simulate_data(C, n_samples=1000)
       │         按当前概念图生成 synthetic_sem 样本（不是外部观测数据）
       │       提供 data_df → 使用调用方输入并标记 observed（来源标签，未独立核验）
       │   ⑥ SEM 系数估计: 按当前路径和输入数据估计
       │   ⑦ 后端分支: DoWhy CausalModel 或 SimulationModel（与数据来源分别记录）
       ▼
输出:  bridge 对象
       ├── significant_edges: [(src, dst, strength), ...]（实现字段名；含义是当前规则保留的候选结构信号）
       ├── data_df: 输入或合成数据（来源标签不等于来源核验）
       ├── sem_coeff: 当前模型下估计的 SEM 系数矩阵
       ├── pearl_cf: Pearl 式模型反事实引擎
       ├── dot_graph: DOT 格式模型图
       ├── data_source / data_source_detail: 来源标签与说明
       └── backend: DoWhy 或 SimulationModel（模型计算后端）
```

1. **候选信号过滤**：threshold 与 max_edges_for_dowhy 筛选/截断算法输出；保留或删除都不表示现实因果边存在或不存在。

2. **数据来源**：默认路径由当前图结构生成 synthetic_sem；提供 `data_df` 时使用调用方输入并标记为 observed。`observed` 仅为来源标签，不是独立来源核验。合成路径上的估计只支持该生成模型下的管线与模型内部检查，不能作为现实 ATE 证据。

3. **模拟数据的拓扑排序陷阱**：如果合成路径中的图有环（A→B→C→A），拓扑排序会失败并退化为迭代近似，导致模拟数据未必精确反映输入边权重。

---

## Stage 6: identify — 因果效应识别

```
输入:  bridge.model (DoWhy CausalModel), treatment, outcome
       │ model.identify_effect()
       │   do-calculus: 判断 P(outcome | do(treatment=X)) 是否能从观测数据中计算
       │   自动选择识别策略（后门调整 / 前门调整 / 工具变量）
       ▼
输出:  bridge.identified_estimand
       identifiable (bool)
       │ True  → 在当前图和识别条件下存在对应识别表达式
       │ False → 当前图下所选识别规则未得到可识别表达式
       │ 两者都不检验现实图是否完整、测量是否正确或来源是否真实
```

**元思维：** DoWhy 的识别检查针对所提供的图和识别条件。`identifiable=true` 表示目标量在该图与假设下存在识别表达式；不证明现实图完整、混杂变量已穷尽、测量正确或数据来源经过核验。

---

## Stage 7: estimate — 因果效应估计

```
LIGHT 路径:
  输入: bridge.data_df, treatment, outcome
        │ _fast_ols_ate_ci()
        │   ① 构造协变量: 除 treatment/outcome 外的所有数值列
        │   ② OLS 回归: y = β₀ + β₁·treatment + Σ βₖ·covariates[k]
        │   ③ HC3 异方差稳健标准误
        │   ④ ATE = β₁, CI = conf_int(treatment)
        ▼
  输出: estimate.value (β₁), CI [lower, upper]
  计算时间: 依赖输入规模、运行环境与实现，不作为固定规格

DEEP 路径（默认配置）:
  输入: bridge.model, bridge.identified_estimand
        │ bridge.estimate(method="backdoor.linear_regression", confidence_intervals=True)
        │ 具体估计与区间实现依赖所用模型、DoWhy 版本及传入配置
        ▼
  输出: estimate.value (ATE), CI [lower, upper]
  次数与耗时: 不作为固定规格；由估计器、配置、输入规模和运行环境决定
```

**路径差异与限制：** LIGHT 使用 OLS/HC3 解析区间；DEEP 按配置使用 bootstrap 或相应 DoWhy 估计器。二者采用不同计算方法，区间宽度或模式差异不能直接解释为精度等级。任何区间的覆盖率解释都依赖样本生成/抽取机制、估计模型和相应统计假设。合成 SEM 数据上的区间描述该生成模型下的估计，不是现实因果效应的证据；`observed` 也只是调用方来源标签。

---

## Stage 8: refute — 反驳测试（DEEP 独有）

```
输入:  bridge.model, bridge.identified_estimand, bridge.estimate_result
       │ 反驳器 1 — random_common_cause:
       │   随机添加一个共因变量 → 重新估计 ATE
- `refutation_deviation_threshold` 默认值为 0.3，可由配置调整。对随机共因/子集扰动以相对偏差判规则，对安慰剂以剩余效应相对比例判规则；反驳器尝试次数不等于成功运行次数。
       │
       │ 反驳器 2 — placebo_treatment_refuter:
       │   用随机变量替换 treatment → 重新估计 ATE
       │   规则: 新效应的相对量按配置阈值判定；与其他反驳器的指标语义不同
       │
       │ 反驳器 3 — data_subset_refuter:
       │   随机抽取 80% 数据子集 → 重新估计 ATE
       │   规则: 子集重估偏差按配置阈值判定，不是区间覆盖率检验
       ▼
输出:  refutations dict
       ├── 各反驳器: 当前扰动、重估结果、规则触发状态与显示指标
       └── 汇总状态: 仅描述本次已执行规则的结果；未执行与未触发必须区分
```

`refutation_deviation_threshold` 默认值为 0.3，可由配置调整。随机共因/子集扰动以相对偏差判规则，安慰剂以剩余效应相对比例判规则；反驳器尝试次数不等于成功运行次数。

三类反驳器分别对模型施加指定扰动：加入随机共因、替换 placebo treatment、对数据子集重估。`refuted=false` 仅表示该次规则未触发；若未执行则是未测试。两者都不构成因果识别、排除未观测混杂或效应稳健性的认证。反驳结果取决于实现、阈值、随机过程和输入数据来源。

---

## Stage 9: counterfactual — 反事实扫描

```
输入:  bridge.pearl_cf (PearlCounterfactual), top-5 edges
       │ 每条边:
       │   Abduction (溯因): U = Y_obs - (SEM 预测值)
       │       推断"外生噪声"——数据中不能被因果结构解释的部分
       │   Action   (行动): do(T = 1.0)  切断 treatment 的所有入边
       │       在因果模型中执行"干预"，而非"观测"
       │   Prediction(预测): Y_cf = SEM(do(T=1.0)) + U
       │       在干预后的因果图中重新计算 outcome
       │   trace_dnl: TRACE 候选信号数值
       │   model_input_outcome: 当前输入记录中的结果值（来源见 data_source）
       │   counterfactual_outcome: 当前结构模型在另一个 treatment 设定下的计算结果
       │   result_difference: 两种模型结果的差值（依赖模型与输入假设）
       ▼
输出:  scan_results（模型条件下的反事实计算，不自动等同现实个体因果效应）
```

Pearl 式流程将模型输入、参数化结构方程与反事实设定组合为模型条件预测。相同噪声项的使用是模型设定的一部分，不保证现实个体对应关系已被识别。若来源为 `synthetic_sem`，这些值属于生成模型内部结果；若标记 `observed`，其来源仍未独立核验。

---

## Stage 10: six_warriors — 六战士诊断（DEEP 独有）

```
输入:  adj (概念级邻接矩阵), tokens (原始 token 序列), bridge
       │ 🔴 TRACE:   当前规则保留的候选结构信号与输入诊断
       │ 🔵 CCM:     资格覆盖 / 算法调用 / 收敛或错误状态分开记录
       │ 🟡 EDM:     token 间隔变异系数启发式
       │ ⚫ HAVOK:    Hankel/SVD 代理指标（输入为文本派生序列）
       │ 🟡 DoWhy+CF: 给定图下的模型估计、反驳规则与模型反事实
       │ ⬜ causallearn: PC/GES/FCI 边集比较（受数据和设定影响）
       ▼
输出:  六个异质算法/诊断卡片；各自状态不合并为现实因果验证
```

**解释边界：** CCM 资格不足或未收敛只表示当前输入未满足对应条件；HAVOK/EDM 输出是对文本派生表示的算法或启发式诊断。它们不能单独给文本划分体裁或推断逻辑突变。`TRACE_ONLY` 仅表示本次边集比较未匹配，不证明 TRACE 更优或具有不可替代性。

---

## Stage 11: stability — 稳定性分析（DEEP 独有）

```
输入:  bridge, tokens, concept_names, adj, estimate
       │    edge_stability_mean: 重采样中候选边重复出现的比例（依赖当前采样方案）
       │
       │ ② Bootstrap ATE: 在当前模型/数据方案下重采样并估计
       │    at_bootstrap_std: 重采样分布的标准差，不自动校准区间覆盖率
       │
       │ ③ 置换诊断: 按实现规则置换 treatment 并重新估计
       │    permutation_p_value: 仅在置换设计与检验假设成立时可作相应统计解释
       │
       │ ④ K-fold CV: 计算各折估计摘要
       │    cv_ate_mean/std: 描述当前折分下的估计差异，不验证因果识别
       ▼
输出:  stability_analysis dict（模型/重采样稳定性诊断，不是现实因果有效性认证）
```

---

## Stage 12: report — 输出生成

```
输入:  所有上游产出
       │ bridge.report() → Markdown 报告 (7 章)
       │ result dict: 23 个顶层字段 → result.json
       │ SSE: {"type":"result","payload":{...}}
       ▼
输出:  result.json, report.md, SSE result event
```

---

## 全局数据流图

```
text (str)
  │ 来源: 文件或调用方输入（路径/编码等元数据可能不保留）
  ▼
tokens → valid_tokens → concept_names
  │ 按当前规则过滤、计数与截断
  ▼
adj → significant_edges
  │ 候选结构信号；受阈值、窗口和图过滤影响
  ▼
data_df
  ├── 未提供外部输入 → synthetic_sem（由当前图生成）
  └── 提供调用方数据 → observed 标签（未独立核验）
  │
  ▼
模型估计 / 指定反驳 / 模型条件反事实 / 六战士诊断
  │ 解释依赖来源、后端、图、测量与统计假设
  ▼
result.json + report.md
```

## 关键发现与潜在改进

### 值得注意的

1. **表示依赖性：** 整个管线从文本生成候选结构信号；局部共现和 ΔNLL 都不自动识别现实因果关系。SUPER 模式的 token-level ΔNLL 是另一种模型依赖的候选信号，不应仅凭其来源于 LLaMA 就称为更精确。

2. **两次截断的累积效应：** Stage 4 的 threshold 与 Stage 5 的 max_edges_for_dowhy 筛选共同决定输入模型的候选集合；被过滤的项不能据此判定现实中不存在关系。

3. **合成数据闭环：** 默认数据由当前图结构生成，后续 ATE/反事实结果受同一生成模型约束，只能检查模型内部流程，不能验证由文本得到的图是否正确。

4. **停用词表不可配置：** 80+ 硬编码停用词和 100+ 单字停用字是静态的。对特定领域（哲学/法律/教育），可能需要不同的停用策略。

#### 单次示例的数量级（非典型值或通用性能基准）

下列 token、概念与边数量只用于展示一次示例运行中的维度变化；它们不是固定输入、典型文本或算法性能指标。

```
示例输入: ~200 token
分词后: ~200 token
过滤后: ~132 valid tokens
概念化后: 12 个概念
候选边构建后: ~70 项
过滤后: 8 个当前规则保留项
```

这些阶段有信息压缩和筛选，但被过滤的项不必然是噪声，也不表示保留项是现实因果边。
