/**
 * TRACE Engine Web — 任务历史路由（debt-08）
 * =====================================
 * 包含：/api/jobs、/api/jobs/export、/api/jobs/clear、/api/jobs/:id
 */
const express = require('express');
const path = require('path');
const fs = require('fs');

const router = express.Router();

const state = require('../lib/state');
const utils = require('../lib/utils');
const { OUTPUT_DIR, INPUTS_DIR, CONFIG, activeJobs, jobHistory, resultCache } = state;
const { persistJobHistory, isValidId } = utils;

// P0-3 修复 (ROUND27 12维度核对): async 路由无 try/catch, 任一 reject 触发
// unhandledRejection → gracefulShutdown 整服关闭. asyncHandler 将 reject 转交
// Express error handler (middleware/index.js errorHandler), 仅返回 500 而不下线.
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// ── 任务历史列表 ────────────────────────────────────────────────────
router.get('/', (_req, res) => {
  res.json({
    success: true,
    active: Array.from(activeJobs.keys()),
    history: jobHistory.slice(-50),
    cacheSize: resultCache.size,
  });
});

// ── 导出任务历史（必须在 /api/jobs/:id 之前定义） ─────────────────
router.get('/export', (_req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="trace_jobs.json"');
  res.json({ success: true, exportedAt: new Date().toISOString(), jobs: jobHistory });
});

// ── 清空任务历史（debt-12：管理员路径，由 auth 中间件保护） ─────────
router.post('/clear', (_req, res) => {
  jobHistory.length = 0;
  persistJobHistory();
  res.json({ success: true, message: '任务历史已清空' });
});

// ── 批量删除任务历史（P1-c：批量工具栏后端支持） ───────────────────
router.post('/batch-delete', (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, error: 'ids 数组不能为空' });
  }
  // P4 修复 (Round 29 §11.4): 范围校验 — 限制单次批量删除上限, 防止 DoS.
  // 100 条/次已覆盖正常使用场景 (用户清理历史), 超过返回 400 避免服务阻塞.
  const MAX_BATCH_DELETE = 100;
  if (ids.length > MAX_BATCH_DELETE) {
    return res.status(400).json({
      success: false,
      error: `单次批量删除上限 ${MAX_BATCH_DELETE} 条, 当前 ${ids.length} 条`,
      code: 'BATCH_TOO_LARGE',
    });
  }
  // 安全校验：过滤非法 ID，防止注入
  const validIds = ids.filter(id => isValidId(id));
  if (validIds.length === 0) {
    return res.status(400).json({ success: false, error: '无有效任务 ID' });
  }
  // 不允许删除正在运行的任务
  const runningIds = validIds.filter(id => activeJobs.has(id));
  const deletableIds = validIds.filter(id => !activeJobs.has(id));
  let removed = 0;
  for (let i = jobHistory.length - 1; i >= 0; i--) {
    if (deletableIds.includes(jobHistory[i].id)) {
      jobHistory.splice(i, 1);
      removed++;
    }
  }
  persistJobHistory();
  res.json({
    success: true,
    removed,
    skipped: runningIds.length > 0 ? `${runningIds.length} 个任务正在运行，已跳过` : null,
  });
});

// ── 删除单条任务历史（P1-c：批量工具栏后端支持） ─────────────────────
router.delete('/:id', (req, res) => {
  const id = req.params.id;
  if (!isValidId(id)) {
    return res.status(400).json({ success: false, error: '非法的任务 ID' });
  }
  if (activeJobs.has(id)) {
    return res.status(409).json({ success: false, error: '任务正在运行，无法删除' });
  }
  const idx = jobHistory.findIndex(j => j.id === id);
  if (idx < 0) {
    return res.status(404).json({ success: false, error: '任务不存在' });
  }
  jobHistory.splice(idx, 1);
  persistJobHistory();
  res.json({ success: true, removed: 1 });
});

// ── 单任务查询 ──────────────────────────────────────────────────────
router.get('/:id', (req, res) => {
  const id = req.params.id;
  // Q9 P0-3 修复：校验 UUID 格式，防止 path.join(OUTPUT_DIR, id, ...) 路径遍历
  if (!isValidId(id)) {
    return res.status(400).json({ success: false, error: '非法的任务 ID', code: 'ERROR' });
  }
  const active = activeJobs.has(id);
  const history = jobHistory.find((j) => j.id === id);
  const outputExists = fs.existsSync(path.join(OUTPUT_DIR, id, 'result.json'));
  if (!active && !history && !outputExists) {
    return res.status(404).json({ success: false, error: '任务不存在' });
  }
  res.json({
    success: true,
    id,
    active,
    history: history || null,
    resultPath: outputExists ? `/api/result/${id}` : null,
    reportPath: fs.existsSync(path.join(OUTPUT_DIR, id, 'report.md')) ? `/api/report/${id}` : null,
  });
});

// ── 单任务详情聚合（历史任务详情查看：聚合 job 元数据 + 输入文本 + result.json + report.md） ─
// 注意：路径必须放在 GET /:id 之后；Express 会按定义顺序匹配，此处 /:id/detail 不会被 /:id 抢先。
router.get('/:id/detail', asyncHandler(async (req, res) => {
  const id = req.params.id;
  // 校验 UUID，防止 path.join 拼接出路径遍历
  if (!isValidId(id)) {
    return res.status(400).json({ success: false, error: '非法的任务 ID' });
  }
  // 从历史中查找任务元数据
  const job = jobHistory.find(j => j.id === id);
  if (!job) {
    return res.status(404).json({ success: false, error: 'job not found' });
  }

  // P0 修缮：safeReadFile 返回 { data, exists, reason } 三元组
  // 让前端能区分"未落盘/已被清理"vs"读取出错"vs"JSON 解析失败"，
  // 不再把所有 null 误判为"已过 TTL 清理"
  const safeReadFile = async (filePath, isJson = false) => {
    let exists = false;
    try {
      await fs.promises.access(filePath, fs.constants.R_OK);
      exists = true;
    } catch (_) {
      return { data: null, exists: false, reason: 'not_found' };
    }
    try {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      if (!isJson) return { data: raw, exists: true, reason: null };
      try {
        return { data: JSON.parse(raw), exists: true, reason: null };
      } catch (parseErr) {
        return { data: null, exists: true, reason: `json_parse_failed: ${parseErr.message}` };
      }
    } catch (readErr) {
      return { data: null, exists: true, reason: `read_error: ${readErr.code || readErr.message}` };
    }
  };

  const [inputRes, resultRes, reportRes] = await Promise.all([
    safeReadFile(path.join(INPUTS_DIR, `${id}.txt`), false),
    safeReadFile(path.join(OUTPUT_DIR, id, 'result.json'), true),
    safeReadFile(path.join(OUTPUT_DIR, id, 'report.md'), false),
  ]);

  // 同时返回结构化诊断字段，前端可据此给出准确提示
  // diagnostics 中包含 TTL 配置与路径，便于运维排查
  const diagnostics = {
    inputExists: inputRes.exists,
    inputReason: inputRes.reason,
    resultExists: resultRes.exists,
    resultReason: resultRes.reason,
    reportExists: reportRes.exists,
    reportReason: reportRes.reason,
    inputsTtlMs: CONFIG && CONFIG.inputsTtlMs ? CONFIG.inputsTtlMs : null,
    outputTtlMs: CONFIG && CONFIG.outputTtlMs ? CONFIG.outputTtlMs : null,
    inputsDir: INPUTS_DIR,
    outputDir: path.join(OUTPUT_DIR, id),
    jobCreatedAt: job && job.createdAt ? job.createdAt : null,
    jobEndedAt: job && job.completedAt ? job.completedAt : null,
  };

  res.json({
    success: true,
    job,
    inputText: inputRes.data,
    result: resultRes.data,
    report: reportRes.data,
    diagnostics,
  });
}));

// ── P2 (§20.12): 一键导出人话版 Markdown 报告 ─────────────────────
// 将 result.json 转译为非技术读者可理解的中文报告.
// 设计目标: 用户读这份 .md 就能知道 "这次因果推断说了什么、可不可信、有哪些因果链".
//
// 报告结构:
//   1. 概览 (任务 ID, 模式, 处理 vs 结果, ATE + CI)
//   2. 可识别性诊断 (estimand 类型 + 是否可识别 + 解读)
//   3. 反驳测试 (Robust vs Refuted + 偏差)
//   4. TRACE 阈值筛选的候选结构边 (Top 10)
//   5. 反事实扫描 (ITE + ΔNLL)
//   6. 概念词汇 (频次 + CCM 资格)
//   7. 配置与执行附录
router.get('/:id/export/md', asyncHandler(async (req, res) => {
  const id = req.params.id;
  if (!isValidId(id)) {
    return res.status(400).json({ success: false, error: '非法的任务 ID' });
  }
  const job = jobHistory.find(j => j.id === id);
  if (!job) {
    return res.status(404).json({ success: false, error: 'job not found' });
  }

  // 复用 detail 端点的安全读取逻辑
  const safeReadFile = async (filePath, isJson = false) => {
    try {
      await fs.promises.access(filePath, fs.constants.R_OK);
    } catch (_) {
      return { data: null, exists: false };
    }
    try {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      if (!isJson) return { data: raw, exists: true };
      try {
        return { data: JSON.parse(raw), exists: true };
      } catch (parseErr) {
        return { data: null, exists: true, reason: `json_parse_failed: ${parseErr.message}` };
      }
    } catch (readErr) {
      return { data: null, exists: true, reason: `read_error: ${readErr.code || readErr.message}` };
    }
  };

  const resultRes = await safeReadFile(path.join(OUTPUT_DIR, id, 'result.json'), true);

  const r = resultRes.data || {};
  const inputTextPath = path.join(INPUTS_DIR, `${id}.txt`);
  let inputText = '';
  try {
    if (fs.existsSync(inputTextPath)) inputText = fs.readFileSync(inputTextPath, 'utf-8');
  } catch (_) { /* ignore */ }

  // P0 修复 (2026-07-29): 当 result.json 已被 TTL 清理或读取失败时,
  // 必须明确告知用户"原始数据不可用", 不能生成全是"未指定/0概念"的虚假报告.
  // 这是用户反馈"粗制滥造"的核心根因之一.
  if (!resultRes.exists || !r || Object.keys(r).length === 0 || (r.treatment == null && r.outcome == null && r.ate == null && (!r.concepts || (Array.isArray(r.concepts) ? r.concepts.length === 0 : true)))) {
    const reason = !resultRes.exists
      ? `result.json 不存在 (任务输出已被 TTL 清理或从未生成)`
      : resultRes.reason
        ? `result.json 读取失败: ${resultRes.reason}`
        : `result.json 为空对象 (任务异常退出, 未写入有效结果)`;
    const ttlHint = (CONFIG && CONFIG.outputTtlMs) ? `TTL=${Math.round(CONFIG.outputTtlMs / 3600000)}h` : 'TTL=?';
    const html = [
      `# 任务 ${id.slice(0, 8)}… 数据不可用`,
      ``,
      `> **状态**: 原始分析结果已过期或损坏, 无法生成论证报告.`,
      `> **原因**: ${reason}`,
      `> **任务元数据**: mode=${job.mode || '?'}, status=${job.status || '?'}, 创建=${job.createdAt ? new Date(job.createdAt).toLocaleString('zh-CN', { hour12: false }) : '?'}, 结束=${job.completedAt ? new Date(job.completedAt).toLocaleString('zh-CN', { hour12: false }) : '?'}`,
      `> **输出 TTL**: ${ttlHint}`,
      ``,
      `## 修复建议`,
      ``,
      `1. **重新运行分析**: 该任务的输出文件已被自动清理, 请重新提交输入文本触发一次新的分析.`,
      `2. **延长 TTL**: 如需长期保留结果, 请在服务端配置中增大 \`outputTtlMs\`.`,
      `3. **检查任务状态**: 如 status 不是 \`completed\`, 说明任务当时异常退出, 需排查日志.`,
      ``,
      `---`,
      `_本提示由 TRACE Engine Web 数据可用性守护生成. 不生成虚假报告是数据可信度的底线._`,
    ].join('\n');
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('X-Data-Unavailable', 'true');
    return res.send(html);
  }

  // 辅助函数
  const fmt = (v, d = 4) => (v == null ? 'N/A' : (typeof v === 'number' ? v.toFixed(d) : String(v)));
  const fmtTs = (iso) => {
    if (!iso) return 'N/A';
    try { return new Date(iso).toLocaleString('zh-CN', { hour12: false }); } catch (_) { return String(iso); }
  };

  const mode = (r.analysis_mode || job.mode || 'light').toString().toUpperCase();
  const dataSource = ['synthetic_sem', 'observed'].includes(r.data_source) ? r.data_source : 'unknown';
  const dataSourceLabel = dataSource === 'synthetic_sem' ? '合成 SEM 数据'
    : dataSource === 'observed' ? '输入管线标记为观测数据（未独立核验）'
      : '未知或未记录';
  const dataSourceDetail = typeof r.data_source_detail === 'string' ? r.data_source_detail : '';
  const simulationBackend = r.simulation === true || /simulationmodel/i.test(String(r.backend || ''));
  const dataOriginNote = simulationBackend
    ? '本次使用 SimulationModel 后端；ATE、置信区间和反驳结果是模型条件下的输出，不是现实世界因果效应证据。'
    : dataSource === 'synthetic_sem'
      ? '本次数据由从文本推得的图生成。ATE、置信区间和反驳结果只反映该生成模型下的内部一致性，不能作为现实世界因果效应证据。'
      : dataSource === 'observed'
        ? '输入管线将数据标记为外部观测数据；估计仍依赖所给因果图、变量测量和识别假设，不能单独证明现实因果关系。'
        : '数据来源未知或未记录。不得把本次估计解释为现实世界的观测因果效应。';
  const backendLabel = simulationBackend
    ? `${r.backend || '未记录'} + SimulationModel 回退`
    : r.backend || '未记录';
  const refutationScope = typeof r.refutation_scope === 'string' && r.refutation_scope
    ? r.refutation_scope
    : dataSource === 'synthetic_sem' ? 'internal_consistency_on_synthetic_sem' : 'unknown';
  const identifiable = typeof r.identifiable === 'boolean' ? r.identifiable : null;
  const ate = r.ate;
  const ci = Array.isArray(r.confidence_interval) ? r.confidence_interval : [];
  const refutations = r.refutations || [];
  const topEdges = r.top_edges || [];
  const cfScan = r.counterfactual_scan || [];
  const concepts = r.concepts || [];
  const conceptFreq = r.concept_frequencies || {};
  const ccmEligible = r.ccm_eligible_concepts || [];
  const execProfile = r.execution_profile || {};
  const refutedCount = refutations.filter(x => x.refuted).length;
  const robustCount = refutations.length - refutedCount;

  const lines = [];
  const _sw = r.six_warriors || {};
  const _getWarrior = (id) => {
    if (Array.isArray(_sw)) return _sw.find(w => w && w.warrior_id === id) || null;
    if (typeof _sw === 'object') {
      const key = id.toLowerCase().replace(/_/g, '');
      for (const k of Object.keys(_sw)) {
        if (k.toLowerCase().replace(/_/g, '') === key) return _sw[k];
      }
    }
    return null;
  };
  const ccmWarrior = _getWarrior('CCM');

  const treatment = r.treatment || '(未指定)';
  const outcome = r.outcome || '(未指定)';
  const ateSign = ate != null ? (ate > 0 ? '正向' : ate < 0 ? '负向' : '零') : '未知';
  const effectStrength = ate == null ? '未知幅度' : Math.abs(ate) > 0.5 ? '较大数值' : Math.abs(ate) > 0.1 ? '中等数值' : Math.abs(ate) > 0.01 ? '较小数值' : '接近零';
  const thesis = dataSource === 'synthetic_sem' && !simulationBackend
    ? `本次在 ${mode} 模式下得到 ${treatment} → ${outcome} 的模型条件估计 ATE=${fmt(ate)} (${ateSign}, ${effectStrength})。输入为由推得图生成的合成 SEM 数据，该数值仅用于模型内部一致性与管线检查，不代表现实世界效应。`
    : dataSource === 'observed' && !simulationBackend
      ? `本次在 ${mode} 模式下，对被标记为观测数据的输入估计 ${treatment} → ${outcome} 的 ATE=${fmt(ate)} (${ateSign}, ${effectStrength})。解释依赖所给图、测量和识别假设；输入来源未经独立核验，结果本身不证明因果关系。`
      : `本次在 ${mode} 模式下得到 ${treatment} → ${outcome} 的模型条件估计 ATE=${fmt(ate)} (${ateSign}, ${effectStrength})。数据来源或计算后端不支持将此结果解释为现实世界因果效应。`;

  // ── 论文标题 ──
  lines.push(`# ${treatment} → ${outcome}: 因果推断论证报告\n`);
  lines.push(`> **数据来源**: ${dataSourceLabel}`);
  if (dataSourceDetail) lines.push(`> **来源详情**: ${dataSourceDetail}`);
  lines.push(`> **计算后端**: ${backendLabel}`);
  lines.push(`> **反驳范围**: ${refutationScope}`);
  lines.push(`> **生成时间**: ${fmtTs(new Date().toISOString())} | **任务ID**: \`${id}\` | **模式**: ${mode}`);
  lines.push(`> ${dataOriginNote}`);
  lines.push('');

  // 摘要
  lines.push('## 摘要\n');
  lines.push(thesis);
  lines.push('');
  if (ccmWarrior) {
    const ccmMetrics = ccmWarrior.metrics || {};
    const ccmRun = ccmMetrics.ccm_algorithm_run;
    const ccmRunLabel = ccmRun === true ? '算法已调用' : ccmRun === false ? '算法未调用' : '调用状态未知';
    const ccmRunStatus = ccmMetrics.ccm_run_status || '未记录';
    const ccmRho = ccmMetrics.ccm_rho ? `，ρ=${ccmMetrics.ccm_rho} (方向: ${ccmMetrics.ccm_direction || 'N/A'}, E=${ccmMetrics.ccm_E || 'N/A'})` : '';
    lines.push(`六战士诊断中，CCM 判定为 \`${ccmWarrior.verdict || 'N/A'}\`；${ccmRunLabel}，运行状态 ${ccmRunStatus}${ccmRho}。`);
    lines.push('CCM 调用、收敛与覆盖率是不同的运行信息；模型内收敛不是现实因果关系的独立证明。');
    lines.push('');
  }

  // ── 1. 研究问题 ──
  lines.push('## 1. 研究问题与因果假设\n');
  lines.push(`**因果问题**: 干预 ${treatment} 是否会因果地改变 ${outcome} 的取值?\n`);
  lines.push(`**研究语境**: 基于 ${concepts.length} 个概念词汇的分析，TRACE 阈值筛选出 ${topEdges.length} 条候选边；这些边描述当前算法对输入文本的结构化信号，不等同于经统计检验确认的现实因果关系。\n`);
  if (inputText) {
    const preview = inputText.slice(0, 300) + (inputText.length > 300 ? '...' : '');
    lines.push(`**输入文本摘要**: ${preview.replace(/\n/g, ' ')}\n`);
  }

  // ── 2. 方法论 ──
  lines.push('## 2. 方法论\n');
  lines.push(`**分析模式**: ${mode} — ` +
    (mode === 'LIGHT' ? '快速简化流程, 跳过 DoWhy 反驳和 CCM 真算法.'
    : mode === 'DEEP' ? '完整六战士分析, 包含稳定性检查和 DoWhy 反驳.'
    : mode === 'SUPER' ? '使用 LLaMA 模型进行 TRACE 提取, 最深度分析.'
    : '未知模式.'));
  lines.push(`**算法栈**: TRACE (ΔNLL 掩码干预) → DoWhy (Pearl 三步反事实) → CCM (收敛交叉映射) → HAVOK (Hankel SVD) → causallearn (PC/GES)\n`);
  lines.push(`**样本量**: ${r.n_samples ?? '未记录'} ${r.n_samples == null ? '未记录' : r.n_samples < 30 ? '较小；需结合设计与数据生成过程解读' : '已记录；样本数本身不保证估计有效'}\n`);

  // ── 3. 核心发现 ──
  lines.push('## 3. 核心发现\n');
  lines.push('### 3.1 因果效应估计\n');
  lines.push(`**ATE (平均因果效应)**: ${fmt(ate)} (${ateSign}${effectStrength}效应)\n`);
  if (ci.length === 2) {
    const ciLo = ci[0];
    const ciHi = ci[1];
    const ciBoundsAvailable = ciLo != null && ciHi != null
      && Number.isFinite(Number(ciLo)) && Number.isFinite(Number(ciHi))
      && Number(ciLo) <= Number(ciHi);
    const ciLower = ciBoundsAvailable ? Number(ciLo) : null;
    const ciUpper = ciBoundsAvailable ? Number(ciHi) : null;
    const ciWidth = ciBoundsAvailable ? (ciUpper - ciLower).toFixed(4) : 'N/A';
    const ciContainsZero = ciBoundsAvailable && ciLower <= 0 && ciUpper >= 0;
    lines.push(`**95% 置信区间**: [${ciBoundsAvailable ? fmt(ciLower) : 'N/A'}, ${ciBoundsAvailable ? fmt(ciUpper) : 'N/A'}] (宽度 ${ciWidth})`);
    lines.push(!ciBoundsAvailable
      ? '> 区间端点缺失或无效；无法判断区间是否包含零。\n'
      : ciContainsZero
        ? '> 区间包含零；不能据此排除零效应。\n'
        : '> 区间不含零；这只是在当前估计器与统计假设下的区间结果，不验证因果识别假设。\n');
  }
  const identifiableLabel = identifiable === true ? '是' : identifiable === false ? '否' : '未记录';
  lines.push(`**可识别性**: ${identifiableLabel}${identifiable === true ? ' — 仅针对给定图，不验证图、测量或数据来源是否正确' : identifiable === false ? ' — 给定图下不可识别；不应将估计解释为因果效应' : ' — 未记录，不能据此判断'}\n`);
  const condNum = r.execution_profile?.condition_number ?? r.condition_number;
  if (condNum != null && isFinite(condNum)) {
    const cv = typeof condNum === 'number' ? condNum : parseFloat(condNum);
    if (isFinite(cv)) {
      const condStr = cv.toExponential(2);
      if (cv > 1e10) {
        lines.push(`**设计矩阵条件数**: ${condStr} ⚠️ 严重病态，可能导致数值不稳定；需检查设计矩阵、共线性与区间估计。\n`);
      } else if (cv > 1e6) {
        lines.push(`**设计矩阵条件数**: ${condStr} ⚠️ 条件数较大，需结合矩阵与估计器诊断解读。\n`);
      } else {
        lines.push(`**设计矩阵条件数**: ${condStr} (记录值；阈值不能单独判定估计有效性)。\n`);
      }
    }
  }

  lines.push('### 3.2 TRACE 候选结构信号\n');
  if (topEdges.length > 0) {
    lines.push(`TRACE 阈值筛选出 ${topEdges.length} 条候选边 (展示前 10)；边方向和强度依赖当前表示与阈值：\n`);
    lines.push('| 排名 | 源 → 目标 | 强度 (ΔNLL) | 方向 |');
    lines.push('|------|-----------|-------------|------|');
    topEdges.slice(0, 10).forEach((e, i) => {
      lines.push(`| ${i + 1} | \`${e.source}\` → \`${e.target}\` | ${fmt(e.strength, 3)} | ${e.direction || '→'} |`);
    });
    lines.push('');
    // 因果结构叙事
    const strongest = topEdges[0];
    lines.push(`> **结构洞察**: 最强候选结构信号为 \`${strongest.source}\` → \`${strongest.target}\` (ΔNLL=${fmt(strongest.strength, 3)}), ` +
      `表明在当前文本语境中, "${strongest.source}" 概念的出现对 "${strongest.target}" 概念的预测信息量贡献最大.\n`);
  } else {
    lines.push('未得到通过当前阈值的候选边；这不能推出文本中不存在因果结构，也可能与信号强度、表示方式或阈值有关。\n');
  }

  lines.push('### 3.3 指定扰动反驳诊断\n');
  if (refutations.length > 0) {
    lines.push(`本次反驳测试 ${robustCount}/${refutations.length} 项未触发其反驳规则，${refutedCount} 项触发反驳：\n`);
    lines.push('| 方法 | 原 ATE | 新 ATE | 偏差 | 判定 |');
    lines.push('|------|--------|--------|------|------|');
    refutations.forEach(ref => {
      const verdict = ref.refuted ? '✗ 触发反驳规则' : '未触发反驳规则';
      lines.push(`| ${ref.method || '?'} | ${fmt(ate)} | ${fmt(ref.new_effect)} | ${fmt(ref.display_metric, 3)} | ${verdict} |`);
    });
    lines.push('');
    lines.push(`> **反驳诊断**: ${robustCount}/${refutations.length} 项在本次指定扰动下未触发反驳，${refutedCount} 项触发反驳。该结果只描述已执行的测试，不证明估计稳健或因果假设成立。\n`);
  } else {
    lines.push('未运行反驳测试 (LIGHT 模式或样本量不足). 本次没有可报告的反驳诊断.\n');
  }

  if (cfScan.length > 0) {
    lines.push('### 3.4 反事实扫描\n');
    lines.push(`对 ${cfScan.length} 条因果边执行反事实干预 (展示前 5):\n`);
    lines.push('| 边 | ΔNLL | ITE | 观测值 | 反事实值 |');
    lines.push('|----|------|-----|--------|----------|');
    cfScan.slice(0, 5).forEach(c => {
      lines.push(`| \`${c.source}\`→\`${c.target}\` | ${fmt(c.trace_dnl, 3)} | ${fmt(c.ite, 2)} | ${fmt(c.observed, 1)} | ${fmt(c.counterfactual, 1)} |`);
    });
    lines.push('');
  }

  lines.push('## 4. 运行诊断（非置信度评分）\n');
  lines.push('| 可观察指标 | 数值 | 解释边界 |');
  lines.push('|------|------|----------|');
  const ccmMetrics = ccmWarrior?.metrics || {};
  const ccmAlgorithmRun = ccmMetrics.ccm_algorithm_run;
  const ccmRunStatus = ccmMetrics.ccm_run_status || (ccmAlgorithmRun === true ? 'called' : ccmAlgorithmRun === false ? 'not_run' : 'unknown');
  lines.push(`| CCM 算法调用 | ${ccmAlgorithmRun === true ? '已调用' : ccmAlgorithmRun === false ? '未调用' : '未知（旧记录未标记）'} | 调用、收敛与覆盖率是不同状态 |`);
  lines.push(`| CCM 运行状态 | ${ccmRunStatus} (${ccmWarrior?.verdict || 'N/A'}) | 收敛或覆盖诊断不是独立因果验证 |`);
  lines.push(`| 反驳测试 | ${refutations.length > 0 ? `${robustCount}/${refutations.length} 未触发规则` : '未运行'} | 仅描述本次指定扰动结果 |`);
  lines.push(`| 样本数 | ${r.n_samples ?? '未记录'} | 样本数本身不保证估计有效 |`);
  lines.push(`| CCM 覆盖 | ${ccmWarrior?.metrics?.CCM_coverage || 'N/A'} | 资格/覆盖比例，不等于收敛显著性 |`);
  lines.push('');

  // ── 5. 局限性声明 ──
  lines.push('## 5. 局限性声明\n');
  const limitations = [];
  if (r.n_samples && r.n_samples < 30) {
    limitations.push(`**样本量记录**: n=${r.n_samples}。样本数阈值不自动保证统计功效或方向可靠性，需结合数据生成过程和设计评估。`);
  }
  if (r.n_samples && r.n_samples < 100 && r.n_samples >= 30) {
    limitations.push(`**样本量记录**: n=${r.n_samples}。中等样本数不能单独确定方向估计的可靠性，需结合数据生成过程和设计评估。`);
  }
  if (identifiable === false) {
    limitations.push('**给定图下不可识别**: 当前声明的图与估计策略不能识别目标效应；这是模型条件判断，不是对现实混杂路径的完整测量。');
  }
  if (condNum != null && isFinite(condNum)) {
    const cv = typeof condNum === 'number' ? condNum : parseFloat(condNum);
    if (isFinite(cv) && cv > 1e6) {
      limitations.push(`**设计矩阵病态**: 条件数 ${cv.toExponential(2)} > 1e6, OLS 估计方差膨胀, CI 不可信.`);
    }
  }
  if (dataSource === 'synthetic_sem') {
    limitations.push('**合成数据边界**: 本次数据由从文本推得的图生成；ATE、置信区间和反驳仅用于生成模型下的内部一致性检查，不是现实世界因果效应证据。');
  } else if (dataSource === 'observed') {
    limitations.push('**观测数据边界**: 来源标签未经独立核验。可识别性仅针对给定因果图；未建模混杂、测量误差和模型设定仍可能使估计偏误。');
  } else {
    limitations.push('**来源不明**: 未记录足够的数据来源信息，ATE 和区间不得解释为现实世界因果效应。');
  }
  if (simulationBackend) {
    limitations.push('**模型后端回退**: 本次使用 SimulationModel 后端；结果是模型条件下的模拟量。');
  }
  if (mode === 'LIGHT') {
    limitations.push('**LIGHT 模式限制**: 跳过 DoWhy 反驳和 CCM 真算法, 稳健性和方向验证缺失.');
  }
  if (mode === 'SUPER') {
    limitations.push('**SUPER 模式声明**: 相关结论基于 LLaMA 模型推理, 未做运行时验证 (L1 代码阅读层级).');
  }
  limitations.push('**共同驱动不可区分**: CCM 无法区分真实因果与共同驱动 (Z→X, Z→Y), 这是 Sugihara 原论文已承认的根本不可识别性限制.');
  if (limitations.length > 0) {
    limitations.forEach(l => lines.push(`- ${l}`));
    lines.push('');
  }

  // ── 6. 结论边界 ──
  lines.push('## 6. 结论边界\n');
  lines.push(thesis);
  lines.push(`\n给定图下可识别: ${identifiableLabel}；此属性不验证图结构或因果假设。数据来源: ${dataSourceLabel}；反驳范围: ${refutationScope}。`);
  lines.push('本报告不提供经过校准的因果置信等级、投资评级或现实因果效应证明。\n');
  lines.push(`> **运行记录**: ${concepts.length} 个概念 / ${topEdges.length} 条候选边 / ${refutations.length} 项反驳检查 / ${cfScan.length} 项反事实扫描。这些是实现路径和模型条件输出的记录，不构成独立科学验证。\n`);

  // ── 附录 ──
  lines.push('---\n');
  lines.push('## 附录 A: 概念词汇 (Top 15)\n');
  if (concepts.length > 0) {
    lines.push('| 概念 | 频次 | CCM 可用 |');
    lines.push('|------|------|----------|');
    concepts.slice(0, 15).forEach(c => {
      const freq = conceptFreq[c] ?? 0;
      const eligible = ccmEligible.includes(c) ? '✓' : '—';
      lines.push(`| \`${c}\` | ${freq} | ${eligible} |`);
    });
    lines.push('');
  }

  lines.push('## 附录 B: 执行画像\n');
  if (execProfile && Object.keys(execProfile).length > 0) {
    lines.push('| 字段 | 值 |');
    lines.push('|------|----|');
    for (const [k, v] of Object.entries(execProfile)) {
      if (v == null) continue;
      let val = v;
      if (typeof v === 'number') val = (v > 1000 ? v.toLocaleString() : v);
      if (typeof v === 'object') val = JSON.stringify(v);
      lines.push(`| \`${k}\` | \`${val}\` |`);
    }
    lines.push('');
  }

  if (inputText) {
    lines.push('## 附录 C: 输入文本\n');
    lines.push('```text');
    lines.push(inputText.slice(0, 2000) + (inputText.length > 2000 ? '\n... (已截断)' : ''));
    lines.push('```\n');
  }

  lines.push('---');
  lines.push(`_本论证报告由 TRACE Engine Web 根据任务结果字段自动转译于 ${fmtTs(new Date().toISOString())}；这是模型条件下的估计与运行诊断，不是经校准的因果置信等级、投资评级或现实因果效应证明。_`);

  const mdContent = lines.join('\n');

  // P1 fix (Round 25 §2): 人话版报告落盘到任务输出目录, 方便文件系统查阅.
  // 用户要求: "应当等同于我们的日志在项目的文件夹中，进行生成"
  try {
    const humanReportPath = path.join(OUTPUT_DIR, id, 'human_report.md');
    await fs.promises.writeFile(humanReportPath, mdContent, 'utf-8');
  } catch (e) {
    // 落盘失败不影响浏览器展示
  }

  // P2 fix (Round 24 §10): 改为直接展示 (text/markdown), 不触发浏览器下载.
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.send(mdContent);
}));


module.exports = router;
