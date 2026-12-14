/* TRACE Engine Web — 结果渲染与日志工具（debt-09 + debt-10）
 * ==========================================================
 * 抽取自原 index.html 内联 <script>。
 *
 * debt-10：renderResult 利用 RESULT_SCHEMA（由 schema.js 从 /api/schema 加载）
 *          驱动动态渲染——校验 required 字段是否齐全，缺失时显示空态提示。
 *
 * 本文件还提供跨脚本共享的纯工具函数：escapeHtml / safeFmt / showToast / log。
 *
 * 依赖（运行时由 app.js 提供 DOM 引用）：
 *   - terminal / logStageBadge / logFilters / pauseLogBtn / clearLogBtn / toast / resultPanel
 */

// ── 日志状态与配置 ────────────────────────────────────────────────────
const LOG_LEVELS = ['stage', 'info', 'warn', 'error', 'done', 'stderr'];
const LOG_ICONS = { stage: '▶', info: '◉', warn: '▲', error: '✖', done: '✓', stderr: '⚠' };
const MAX_LOG_LINES = 300;
const MAX_LOG_MSG_LENGTH = 2000;
let activeLogLevels = new Set(LOG_LEVELS);
let logAutoScroll = true;

// ── 共享纯工具函数 ────────────────────────────────────────────────────
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (m) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[m]));
}

// 安全数值格式化：null/undefined/NaN 等非数值返回 'N/A'，避免 toFixed 崩溃
const safeFmt = (v, n = 4) => (v != null && typeof v === 'number' && !isNaN(v)) ? v.toFixed(n) : 'N/A';

let _toastTimer = null;
function showToast(msg, type) {
  if (!toast) return;
  toast.textContent = msg;
  toast.className = 'toast ' + (type || 'hidden');
  toast.style.display = type ? 'block' : 'none';
  // Round 17 修缮：error 类型停留 6s，其他 4s 后自动消失
  if (_toastTimer) clearTimeout(_toastTimer);
  if (type && type !== 'hidden') {
    const ms = type === 'error' ? 6000 : 4000;
    _toastTimer = setTimeout(() => {
      toast.style.display = 'none';
      toast.className = 'toast';
    }, ms);
  }
}

// ── 日志渲染（cockpit 风格） ──────────────────────────────────────────
function applyLogFilters() {
  if (!terminal) return;
  for (const line of terminal.children) {
    if (line.classList.contains('log-paused-hint')) continue;
    const lvl = line.getAttribute('data-level') || 'info';
    line.classList.toggle('hidden', !activeLogLevels.has(lvl));
  }
  if (logAutoScroll) terminal.scrollTop = terminal.scrollHeight;
}

function updateLogFilterButtons() {
  const allActive = LOG_LEVELS.every(l => activeLogLevels.has(l));
  for (const btn of logFilters) {
    const lvl = btn.dataset.level;
    if (lvl === 'all') {
      btn.classList.toggle('active', allActive);
    } else {
      btn.classList.toggle('active', activeLogLevels.has(lvl));
    }
  }
}

function log(level, message) {
  if (!terminal) return;
  // 过滤无意义行：空行、纯分隔符行（ASCII #### ==== ---- **** 或 Unicode 制表符 ─━│┃═║ 等）
  const trimmed = String(message).trim();
  if (!trimmed) return;
  // 去除空格后检测纯分隔符（如 "── ── ──" → "────────"）
  const noSpaces = trimmed.replace(/\s+/g, '');
  if (/^[#=\-*+_~─━│┃═║╔╗╚╝╠╣╦╩╬]+$/.test(noSpaces)) return;
  // 过滤单字符重复 4 次以上的纯分隔行（如 ────── 或 ======）
  if (/^(.)\1{4,}$/.test(noSpaces)) return;
  // 过滤纯图标行（单个符号无实际内容）
  if (/^[◉▶▲✖✓✦○●◇◆□■△▽☆★]+$/.test(noSpaces)) return;

  const normalized = LOG_LEVELS.includes(level) ? level : 'info';
  const line = document.createElement('div');
  line.className = `terminal-line ${normalized}`;
  line.setAttribute('data-level', normalized);
  const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const icon = LOG_ICONS[normalized] || LOG_ICONS.info;
  // 截断超长消息，防止单行 DOM 节点过大导致渲染/内存爆炸
  let displayMessage = String(message);
  let truncated = false;
  if (displayMessage.length > MAX_LOG_MSG_LENGTH) {
    displayMessage = displayMessage.slice(0, MAX_LOG_MSG_LENGTH) + '…';
    truncated = true;
  }
  let msgHtml = escapeHtml(displayMessage);
  if (truncated) {
    msgHtml += ` <span style="color:var(--muted);font-size:0.6rem;">(截断, 原长 ${String(message).length})</span>`;
  }
  // 对关键系统信息做视觉强化
  if (/(耗时预估|超时阈值|研报级)/.test(message)) {
    line.classList.add('highlight');
    msgHtml = msgHtml.replace(/(\d+[\d\s]*)/g, '<strong>$1</strong>');
  }
  line.innerHTML = `<span class="log-icon">${icon}</span><span class="log-meta"><span class="log-ts">${ts}</span><span class="log-level">${normalized}</span></span><span class="log-msg">${msgHtml}</span>`;
  terminal.appendChild(line);

  // 限制 DOM 行数，避免超大日志卡顿
  while (terminal.children.length > MAX_LOG_LINES) {
    terminal.removeChild(terminal.firstChild);
  }

  if (!activeLogLevels.has(normalized)) {
    line.classList.add('hidden');
  }
  if (logAutoScroll) {
    terminal.scrollTop = terminal.scrollHeight;
  }
}

function setLogPaused(paused) {
  logAutoScroll = !paused;
  if (pauseLogBtn) {
    pauseLogBtn.textContent = paused ? 'RESUME' : 'PAUSE';
    pauseLogBtn.classList.toggle('active', paused);
  }
  if (!paused && terminal) terminal.scrollTop = terminal.scrollHeight;
}

// ── 结果渲染（debt-10：基于 RESULT_SCHEMA 动态校验字段） ──────────────
/**
 * 渲染分析结果。debt-10：若 RESULT_SCHEMA 可用，先校验 required 字段是否齐全，
 * 缺失字段在对应区段显示空态提示，而非抛出异常。
 */
function renderResult(data) {
  const r = data.result;
  if (!r) return;
  if (resultPanel) resultPanel.classList.remove('hidden');

  // 有结果后显示顶部状态墙
  const statusWall = document.getElementById('statusWall');
  if (statusWall) statusWall.classList.remove('awaiting-data');

  // debt-10：基于 resultSchema 校验必需字段（仅记录缺失，不阻断渲染）
  const missingFields = [];
  if (RESULT_SCHEMA && RESULT_SCHEMA.required) {
    for (const field of RESULT_SCHEMA.required) {
      if (r[field] === undefined || r[field] === null) {
        missingFields.push(field);
      }
    }
    if (missingFields.length > 0) {
      log('warn', `结果缺少 Schema 必需字段: ${missingFields.join(', ')}（已用空态占位）`);
    }
  }

  // 状态墙（顶部）+ 结果面板（详情）双更新；使用独立 ID 避免冲突
  function setMetric(id, value, styleFn) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = value;
    if (styleFn) styleFn(el);
  }

  const conceptsVal = r.concepts ? r.concepts.length : '-';
  const edgesVal = r.n_significant_edges ?? '-';
  const ateVal = safeFmt(r.ate, 4);
  const ciVal = r.confidence_interval
    ? `[${safeFmt(r.confidence_interval[0], 2)}, ${safeFmt(r.confidence_interval[1], 2)}]`
    : '-';
  const identifiableVal = r.identifiable === true ? 'YES (given graph)' : r.identifiable === false ? 'NO (given graph)' : 'UNKNOWN';
  const refutedVal = r.refutations
    ? `${r.refutations.filter(x => x.refuted).length}/${r.refutations.length}`
    : '-';
  // 已触发/未触发当前实现的反驳规则，不作为因果有效性或普遍稳健性的结论。
  const refutations = Array.isArray(r.refutations) ? r.refutations : [];
  const nRefuted = refutations.filter(ref => ref.refuted).length;
  const refutedSemantic = refutations.length === 0
    ? '<span class="badge warn" title="本次未执行反驳检查">未测试</span>'
    : nRefuted === 0
      ? '<span class="badge warn" title="当前指定扰动未触发反驳规则；不是因果有效性证明">指定扰动下未触发反驳</span>'
      : `<span class="badge fail">${nRefuted}/${refutations.length} 触发反驳</span>`;
  const modeVal = (r.analysis_mode || 'light').toUpperCase();
  const durationVal = r.execution_profile && r.execution_profile.total_ms != null
    ? `${safeFmt(r.execution_profile.total_ms / 1000, 2)}s`
    : '-';

  setMetric('mConcepts', conceptsVal);
  setMetric('rConcepts', conceptsVal);
  setMetric('mEdges', edgesVal);
  setMetric('rEdges', edgesVal);
  setMetric('mATE', ateVal);
  setMetric('rATE', ateVal);
  setMetric('rCI', ciVal);
  setMetric('mIdentifiable', identifiableVal, el => { el.style.color = r.identifiable === true ? 'var(--success)' : r.identifiable === false ? 'var(--fail)' : 'var(--muted)'; });
  setMetric('rIdentifiable', identifiableVal, el => { el.style.color = r.identifiable === true ? 'var(--success)' : r.identifiable === false ? 'var(--fail)' : 'var(--muted)'; });
  setMetric('mRefuted', refutedVal);
  setMetric('rRefuted', refutedVal);
  setMetric('mMode', modeVal);
  setMetric('rMode', modeVal);
  setMetric('rDuration', durationVal);

  // Parameters — 质谱级参数网格
  const paramGrid = document.getElementById('paramGrid');
  const priorWarning = document.getElementById('dataSourceWarning');
  if (priorWarning) priorWarning.remove();
  const dataSource = ['observed', 'synthetic_sem'].includes(r.data_source) ? r.data_source : 'unknown';
  const dataSourceLabel = dataSource === 'observed' ? 'observed' : dataSource === 'synthetic_sem' ? 'synthetic SEM' : 'unknown';
  const simulationBackend = r.simulation === true || /simulationmodel/i.test(String(r.backend || ''));
  const sourceNotice = document.createElement('div');
  sourceNotice.id = 'dataSourceWarning';
  sourceNotice.className = 'data-source-warning';
  const backendLabel = simulationBackend ? 'SimulationModel' : r.backend || '未记录';
  sourceNotice.textContent = simulationBackend
    ? `计算后端：${backendLabel}。结果为模型条件输出，不是现实观测因果效应。`
    : dataSource === 'synthetic_sem'
      ? '数据来源：合成 SEM。ATE / CI 为模型条件输出，不是现实观测因果效应。'
      : dataSource === 'observed'
        ? '数据来源：输入管线标记为观测数据，未独立核验；解释仍依赖图、测量与识别假设。'
        : '数据来源未知或未记录；不得将 ATE / CI 解释为现实世界因果效应。';
  paramGrid.parentElement.insertBefore(sourceNotice, paramGrid);
  paramGrid.innerHTML = '';
  const params = [
    { k: 'Treatment', v: r.treatment },
    { k: 'Outcome', v: r.outcome },
    { k: 'Threshold', v: r.threshold ?? 0.03 },
    { k: 'Window Size', v: r.window_size ?? 8 },
    { k: 'Concept Min Freq', v: r.concept_min_freq ?? 1 },
    { k: 'Max Concepts', v: r.max_concepts ?? 12 },
    { k: 'Analysis Mode', v: (r.analysis_mode || 'light').toUpperCase() },
    { k: 'LLaMA Model', v: r.model ? r.model : 'N/A' },
    { k: 'Backend', v: backendLabel },
    { k: 'Backend Fallback', v: r.simulation === true ? 'YES' : r.simulation === false ? 'NO' : 'UNKNOWN' },
    { k: 'Data Source', v: dataSourceLabel },
    { k: 'Estimand Type', v: r.estimand_type ?? 'N/A' },
    { k: 'N Samples', v: r.n_samples ?? '-' },
    { k: 'Confidence Method', v: r.confidence_method ?? '未记录' },
  ];
  params.forEach(p => {
    const div = document.createElement('div');
    div.className = 'param';
    div.innerHTML = `<span class="k">${p.k}</span><span class="v">${escapeHtml(String(p.v))}</span>`;
    paramGrid.appendChild(div);
  });

  // Execution profile
  const execProfile = document.getElementById('execProfile');
  execProfile.innerHTML = '';
  if (r.execution_profile && r.execution_profile.stages) {
    const table = document.createElement('table');
    table.innerHTML = '<thead><tr><th>STAGE</th><th>MS</th><th>%</th></tr></thead>';
    const tbody = document.createElement('tbody');
    const total = r.execution_profile.total_ms || 1;
    r.execution_profile.stages.forEach(s => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(String(s.stage))}</td><td>${escapeHtml(String(s.ms))}</td><td>${total > 0 ? safeFmt((s.ms / total) * 100, 1) : 'N/A'}%</td>`;
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    execProfile.appendChild(table);
  } else {
    execProfile.innerHTML = '<div style="color:var(--muted)">无执行时间数据</div>';
  }

  // Environment & bridge health
  const envDiagnostics = document.getElementById('envDiagnostics');
  envDiagnostics.innerHTML = '';
  const env = r.environment_diagnostics || {};
  const envParams = [
    { k: 'Python', v: env.python_version },
    { k: 'PyTorch', v: env.torch_version },
    { k: 'CUDA', v: env.cuda_available ? (env.cuda_device || 'YES') : 'NO' },
    { k: 'VRAM Free', v: env.vram_free_mb != null ? `${env.vram_free_mb} MB` : 'N/A' },
    { k: 'Model Dir Exists', v: env.model_dir_exists ? 'YES' : 'NO' },
    { k: 'Bridge Modules', v: env.bridge_modules_ok ? 'OK' : 'FAIL' },
    { k: 'Trace Root', v: env.trace_root },
  ];
  const envGrid = document.createElement('div');
  envGrid.className = 'param-grid';
  envParams.forEach(p => {
    const div = document.createElement('div');
    div.className = 'param';
    div.innerHTML = `<span class="k">${p.k}</span><span class="v">${escapeHtml(String(p.v ?? 'N/A'))}</span>`;
    envGrid.appendChild(div);
  });
  envDiagnostics.appendChild(envGrid);

  // Data & model diagnostics
  const dataDiagnostics = document.getElementById('dataDiagnostics');
  dataDiagnostics.innerHTML = '';
  const diag = r.data_diagnostics || {};
  // P1 修缮 (Round 23 §审计前端消费): signal_type 特殊标注, 区分共现计数 vs 真实ΔNLL
  const kpiHtml = Object.entries(diag).map(([k, v]) => {
    let display = v;
    if (typeof v === 'number') display = Number.isInteger(v) ? v : v.toFixed(4);
    // signal_type 字段特殊高亮
    if (k === 'signal_type') {
      const stype = String(v);
      const cls = stype === 'delta_nll' ? 'pass' : (stype === 'co_occurrence' ? 'warn' : '');
      const label = stype === 'delta_nll' ? '真实ΔNLL' : (stype === 'co_occurrence' ? '共现计数' : stype);
      return `<span class="kpi-pill"><span class="k">${escapeHtml(k)}:</span><span class="badge ${cls}" title="信号语义类型">${escapeHtml(label)}</span></span>`;
    }
    return `<span class="kpi-pill"><span class="k">${escapeHtml(k)}:</span>${escapeHtml(String(display))}</span>`;
  }).join('');
  // 附加反驳语义徽章
  const refutedBadgeHtml = `<span class="kpi-pill"><span class="k">refutations:</span>${refutedSemantic}</span>`;
  dataDiagnostics.innerHTML = `<div class="kpi-row">${kpiHtml}${refutedBadgeHtml || ''}</div>` + (kpiHtml ? '' : '<span class="kpi-pill">无诊断数据</span>');

  // Algorithm sufficiency
  const sufficiencyPanel = document.getElementById('sufficiencyPanel');
  sufficiencyPanel.innerHTML = '';
  const suff = r.algorithm_sufficiency || {};
  const suffOk = suff.sufficient;
  const suffBadge = suffOk
    ? '<span class="badge pass">SUFFICIENT</span>'
    : '<span class="badge warn">ADVISORY</span>';
  const suffRecs = (suff.recommendations || []).map(rec => `<div class="warrior-finding">→ ${escapeHtml(rec)}</div>`).join('');
  sufficiencyPanel.innerHTML = `
    <div style="display:flex;align-items:center;gap:0.8rem;margin-bottom:0.5rem;flex-wrap:wrap;">
      <span style="font-family:var(--font-mono);color:var(--muted);">ALGORITHM SUFFICIENCY:</span>
      ${suffBadge}
      <span class="kpi-pill"><span class="k">tokens:</span>${escapeHtml(String(suff.n_tokens ?? '-'))}</span>
      <span class="kpi-pill"><span class="k">concepts:</span>${escapeHtml(String(suff.n_concepts ?? '-'))}</span>
      <span class="kpi-pill"><span class="k">edges:</span>${escapeHtml(String(suff.n_edges ?? '-'))}</span>
    </div>
    ${suffRecs}
  `;

  // Identifiability & backend
  const identPanel = document.getElementById('identifiabilityPanel');
  identPanel.innerHTML = '';
  const ident = r.identifiability || {};
  const identifiableValue = ident.identifiable ?? r.identifiable;
  const identifiableLabel = typeof identifiableValue === 'boolean' ? (identifiableValue ? 'YES (given graph)' : 'NO (given graph)') : 'UNKNOWN';
  const identParams = [
    { k: 'Identifiable', v: identifiableLabel },
    { k: 'Estimand Type', v: ident.estimand_type ?? r.estimand_type ?? 'N/A' },
    { k: 'Backdoor Paths', v: ident.backdoor_paths ?? 'N/A' },
    { k: 'Adjustment Set', v: ident.adjustment_set ? ident.adjustment_set.join(', ') : 'N/A' },
    { k: 'Backend Engine', v: backendLabel },
    { k: 'DoWhy Available', v: r.dowhy_available ? 'YES' : 'NO' },
    { k: 'CausalLearn Available', v: r.causallearn_available ? 'YES' : 'NO' },
  ];
  const identGrid = document.createElement('div');
  identGrid.className = 'param-grid';
  identParams.forEach(p => {
    const div = document.createElement('div');
    div.className = 'param';
    div.innerHTML = `<span class="k">${p.k}</span><span class="v">${escapeHtml(String(p.v))}</span>`;
    identGrid.appendChild(div);
  });
  identPanel.appendChild(identGrid);

  // Concept vocabulary & frequency
  const conceptFreqBody = document.getElementById('conceptFreqBody');
  conceptFreqBody.innerHTML = '';
  const freqMap = r.concept_frequencies || {};
  const sortedConcepts = Object.entries(freqMap).sort((a, b) => b[1] - a[1]);
  if (sortedConcepts.length === 0) {
    conceptFreqBody.innerHTML = '<tr><td colspan="4" class="empty-state">无概念频率数据</td></tr>';
  } else {
    sortedConcepts.forEach(([concept, freq], idx) => {
      const eligible = (r.ccm_eligible_concepts || []).includes(concept) ? 'YES' : 'NO';
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(concept)}</td><td>${freq}</td><td>${idx + 1}</td><td>${eligible}</td>`;
      conceptFreqBody.appendChild(tr);
    });
  }

  // Adjacency matrix heatmap (default) + 3D topology toggle
  const adjMatrixWrap = document.getElementById('adjMatrixWrap');
  if (adjMatrixWrap) adjMatrixWrap.innerHTML = buildAdjacencyMatrixHTML(r);

  // 3D topology is hidden by default; toggle button swaps between 2D matrix and 3D view
  const mainMatrixView = document.getElementById('mainMatrixView');
  const mainTopologyView = document.getElementById('mainTopologyView');
  if (mainMatrixView && mainTopologyView) {
    mainMatrixView.classList.remove('hidden');
    mainTopologyView.classList.add('hidden');
  }
  const mainTopoToggle = document.getElementById('mainTopoToggle');
  if (mainTopoToggle && typeof setupTopologyToggle === 'function') {
    setupTopologyToggle(r, {
      matrixView: mainMatrixView,
      topologyView: mainTopologyView,
      topology2DView: document.getElementById('mainTopology2DView'),
      wrap: document.getElementById('topologyWrap'),
      canvas: document.getElementById('topologyCanvas'),
      wrap2D: document.getElementById('topology2DWrap'),
      canvas2D: document.getElementById('topology2DCanvas'),
      toggleBtn: mainTopoToggle,
      toggle2DBtn: document.getElementById('mainTopo2DToggle'),
      pauseBtn: document.getElementById('topoPauseBtn'),
      resetBtn: document.getElementById('topoResetBtn'),
      reset2DBtn: document.getElementById('topo2DResetBtn')
    });
  }

  // Stability & robustness
  const stabilityPanel = document.getElementById('stabilityPanel');
  stabilityPanel.innerHTML = '';
  const stability = r.stability_analysis || {};
  if (Object.keys(stability).length === 0) {
    const mode = r.analysis_mode || r.mode || 'light';
    const stabilityEmptyMsg = mode === 'light'
      ? 'LIGHT 模式未执行稳定性/排列检验。'
      : `${mode.toUpperCase()} 模式稳定性分析未返回数据（可能因数据量不足或分析失败）。请检查日志或增大文本长度。`;
    stabilityPanel.innerHTML = `<div class="empty-state">${stabilityEmptyMsg}</div>`;
  } else {
    const stabParams = [
      { k: 'Edge Stability Mean', v: stability.edge_stability_mean != null ? stability.edge_stability_mean.toFixed(4) : 'N/A' },
      { k: 'Edge Stability Std', v: stability.edge_stability_std != null ? stability.edge_stability_std.toFixed(4) : 'N/A' },
      { k: 'ATE Bootstrap Std', v: stability.ate_bootstrap_std != null ? stability.ate_bootstrap_std.toFixed(4) : 'N/A' },
      { k: 'Permutation p-value', v: stability.permutation_p_value != null ? stability.permutation_p_value.toFixed(4) : 'N/A' },
      { k: 'CV Folds', v: stability.cv_folds ?? 'N/A' },
      { k: 'CV ATE Mean', v: stability.cv_ate_mean != null ? stability.cv_ate_mean.toFixed(4) : 'N/A' },
      { k: 'CV ATE Std', v: stability.cv_ate_std != null ? stability.cv_ate_std.toFixed(4) : 'N/A' },
    ];
    const stabGrid = document.createElement('div');
    stabGrid.className = 'param-grid';
    stabParams.forEach(p => {
      const div = document.createElement('div');
      div.className = 'param';
      div.innerHTML = `<span class="k">${p.k}</span><span class="v">${escapeHtml(String(p.v))}</span>`;
      stabGrid.appendChild(div);
    });
    stabilityPanel.appendChild(stabGrid);
    if (stability.edge_stability_per_edge) {
      const t = document.createElement('table');
      t.className = 'stability-table';
      t.innerHTML = '<thead><tr><th>EDGE</th><th>STABILITY</th><th>VERDICT</th></tr></thead>';
      const tb = document.createElement('tbody');
      Object.entries(stability.edge_stability_per_edge).forEach(([edge, s]) => {
        const verdict = s > 0.7 ? 'STABLE' : (s > 0.4 ? 'MODERATE' : 'FRAGILE');
        const cls = s > 0.7 ? 'pass' : (s > 0.4 ? 'warn' : 'fail');
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${escapeHtml(edge)}</td><td>${safeFmt(s, 3)}</td><td><span class="badge ${cls}">${verdict}</span></td>`;
        tb.appendChild(tr);
      });
      t.appendChild(tb);
      stabilityPanel.appendChild(t);
    }
  }

  // Top edges
  const edgesBody = document.getElementById('edgesBody');
  edgesBody.innerHTML = '';
  const edgeList = r.top_edges || [];
  if (edgeList.length === 0) {
    const mode = r.analysis_mode || r.mode || 'light';
    const emptyMsg = mode === 'light'
      ? 'LIGHT 模式仅输出粗粒度结构候选信号。'
      : `${mode.toUpperCase()} 模式在当前阈值下未检出候选结构信号；这不表示文本不存在因果结构。`;
    edgesBody.innerHTML = `<tr><td colspan="4" class="empty-state">${emptyMsg}</td></tr>`;
  } else {
    edgeList.forEach(e => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(e.source)}</td><td>${escapeHtml(e.target)}</td><td>${safeFmt(e.strength, 3)}</td><td>${escapeHtml(e.direction || '→')}</td>`;
      edgesBody.appendChild(tr);
    });
  }

  // Counterfactual scan
  const scanBody = document.getElementById('scanBody');
  scanBody.innerHTML = '';
  const cfList = r.counterfactual_scan || [];
  if (cfList.length === 0) {
    const mode = r.analysis_mode || r.mode || 'light';
    const emptyMsg = mode === 'light'
      ? 'LIGHT 模式未执行反事实扫描。切换 DEEP / SUPER 模式可获得 ΔNLL / ITE 反事实估计。'
      : `${mode.toUpperCase()} 模式未生成模型反事实扫描结果（常见原因是当前没有候选边）。`;
    scanBody.innerHTML = `<tr><td colspan="5" class="empty-state">${emptyMsg}</td></tr>`;
  } else {
    cfList.forEach(s => {
      const tr = document.createElement('tr');
      const iteNum = typeof s.ite === 'number' ? s.ite : 0;
      const cls = iteNum > 0 ? 'pass' : (iteNum < 0 ? 'fail' : 'warn');
      const iteStr = (typeof s.ite === 'number' && s.ite >= 0) ? '+' : '';
      tr.innerHTML = `<td>${escapeHtml(s.source)} → ${escapeHtml(s.target)}</td><td>${safeFmt(s.trace_dnl, 3)}</td><td><span class="badge ${cls}">${iteStr}${safeFmt(s.ite, 4)}</span></td><td>${safeFmt(s.observed, 4)}</td><td>${safeFmt(s.counterfactual, 4)}</td>`;
      scanBody.appendChild(tr);
    });
  }

  // Refutations
  const refuteBody = document.getElementById('refuteBody');
  refuteBody.innerHTML = '';
  if (!r.refutations || r.refutations.length === 0) {
    const mode = r.analysis_mode || r.mode || 'light';
    const emptyMsg = mode === 'light'
      ? 'LIGHT 模式未执行指定扰动的反驳规则检查。反驳检查未触发不证明因果有效性。'
      : `${mode.toUpperCase()} 模式未执行反驳规则检查；本次无此项诊断结果。`;
    refuteBody.innerHTML = `<tr><td colspan="5" class="empty-state">${emptyMsg}</td></tr>`;
  } else {
  (r.refutations || []).forEach(ref => {
    const tr = document.createElement('tr');
    const cls = ref.refuted ? 'fail' : 'warn';
    const metricStr = ref.display_metric != null
      ? `${escapeHtml(ref.display_label)}=${ref.display_metric < 0.001 ? '&lt;0.01%' : safeFmt(ref.display_metric * 100, 2) + '%'}`
      : '-';
    tr.innerHTML = `<td>${escapeHtml(ref.method)}</td><td>${safeFmt(r.ate, 4)}</td><td>${safeFmt(ref.new_effect, 4)}</td><td>${metricStr}</td><td><span class="badge ${cls}" title="仅描述当前指定扰动下的反驳规则结果">${ref.refuted ? '触发反驳' : '未触发反驳规则'}</span></td>`;
    refuteBody.appendChild(tr);
  });
  }

  // Six warriors
  const warriorGrid = document.getElementById('warriorGrid');
  warriorGrid.innerHTML = '';
  const warriors = r.six_warriors || {};
  if (Object.keys(warriors).length === 0) {
    const mode = r.analysis_mode || r.mode || 'light';
    const warriorEmptyMsg = mode === 'light'
      ? 'LIGHT 模式未执行六战士深度诊断。切换 DEEP 或 SUPER 模式可获得 TRACE / CCM / EDM / HAVOK / DoWhy+CF / causallearn 的完整诊断。'
      : `${mode.toUpperCase()} 模式六战士诊断未返回数据（可能因分析失败）。请检查日志。`;
    warriorGrid.innerHTML = `<div class="empty-state">${warriorEmptyMsg}</div>`;
  } else {
  Object.entries(warriors).forEach(([key, card]) => {
    const div = document.createElement('div');
    div.className = `warrior-card ${card.status}`;
    const metrics = Object.entries(card.metrics || {}).map(([k, v]) => `${k}: ${v}`).join(' · ');
    const findings = (card.findings || []).map(f => `<div class="warrior-finding">→ ${escapeHtml(f)}</div>`).join('');
    const rawDetails = card.raw ? `<details><summary>raw metrics</summary><div style="font-family:var(--font-mono);font-size:0.72rem;color:var(--muted);white-space:pre-wrap;">${escapeHtml(JSON.stringify(card.raw, null, 2))}</div></details>` : '';
    // P2-10：warrior_id / name / status 来自后端结果，插入 innerHTML 前必须转义，防止 XSS
    // Round 17 P2 修缮：渲染 Tier-A/B 等级标签，让"四真算法 + 二启发式诊断"在前端显式化
    const safeWarriorId = escapeHtml(card.warrior_id);
    const safeName = escapeHtml(card.name);
    const safeStatus = escapeHtml(card.status);
    const safeTier = escapeHtml(card.tier || '');
    // Tier-A=真算法层(可追溯因果证据)，Tier-B=启发式诊断层(文本特征启发式)
    // 标签弱化显示，避免抢占主信息；hover/focus 时亮起，与 SECTOR 标签风格一致
    const tierTag = safeTier
      ? `<span class="warrior-tier tier-${safeTier}" title="Tier-${safeTier === 'A' ? 'A 真算法实现层（非因果验证等级）' : 'B 启发式诊断层'}">T${safeTier}</span>`
      : '';
    const verdictText = card.verdict || 'N/A';
    let ccmBadge = '';
    if (key === 'ccm') {
      if (verdictText === 'VERIFIABLE') {
        ccmBadge = '<span class="badge warn" title="CCM 输入序列上观察到收敛；不是现实因果关系的独立证明">CCM 模型内收敛</span>';
      } else if (verdictText === 'CCM_RUN_NOT_CONVERGED') {
        ccmBadge = '<span class="badge warn" title="真实 CCM 已调用，但当前输入序列未观察到收敛">CCM 已运行·未收敛</span>';
      } else if (verdictText === 'CCM_PREPARATION_ERROR') {
        ccmBadge = '<span class="badge warn" title="CCM 输入准备阶段失败，算法未调用">CCM 准备失败</span>';
      } else if (verdictText === 'CCM_RUN_ERROR') {
        ccmBadge = '<span class="badge warn" title="CCM 调用或结果处理发生异常">CCM 调用错误</span>';
      } else if (verdictText === 'ELIGIBLE_BUT_NOT_RUN') {
        ccmBadge = '<span class="badge warn" title="满足部分输入资格但未调用 CCM 算法">CCM 未运行</span>';
      } else if (verdictText === 'HEURISTIC_FALLBACK' || verdictText === 'LOW_TRUST') {
        ccmBadge = '<span class="badge warn" title="覆盖率启发式不是 CCM 算法结果">启发式覆盖率</span>';
      } else if (verdictText.startsWith('NARRATIVE_TEXT')) {
        ccmBadge = '<span class="badge warn" title="概念重复度不足，CCM 未运行">CCM 数据不足</span>';
      }
      if (!ccmBadge) {
        const run = card.metrics?.ccm_algorithm_run;
        ccmBadge = run === false
          ? '<span class="badge warn" title="记录明确标记算法未调用">CCM 未调用</span>'
          : run === true
            ? '<span class="badge warn" title="算法调用标志已记录，但没有明确 verdict">CCM 已调用·结论未知</span>'
            : '<span class="badge warn" title="旧任务未记录算法调用状态">CCM 状态未知</span>';
      }
    }
    div.innerHTML = `
      <div class="warrior-title">${safeWarriorId} · ${safeName} ${tierTag}<span class="warrior-status ${safeStatus}">${safeStatus}</span> ${ccmBadge}</div>
      <div class="warrior-metrics">${escapeHtml(metrics)}</div>
      ${findings}
      <div class="warrior-verdict">// ${escapeHtml(verdictText)}</div>
      ${rawDetails}
    `;
    warriorGrid.appendChild(div);
  });
  }

  document.getElementById('reportLink').href = data.reportPath || '#';
  document.getElementById('jsonLink').href = data.resultPath || '#';

  // 自动滚动到结果区
  resultPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── 拓扑边线温度色（按强度从冷到暖，正负方向分色相）────────────────────
