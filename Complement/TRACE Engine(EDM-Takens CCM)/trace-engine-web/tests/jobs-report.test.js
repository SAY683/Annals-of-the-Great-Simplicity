const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-report-test-'));
process.env.TRACE_WORK_DIR = workDir;

const express = require('express');
const state = require('../lib/state');
const jobsRouter = require('../routes/jobs');
const { buildSuperReport } = require('../services/analysis');

test('SUPER report describes source, graph conditions, refutations, and CCM execution', () => {
  const report = buildSuperReport({
    data_source: 'synthetic_sem',
    backend: 'DoWhy',
    identifiable: true,
    confidence_interval: [0, 0.4],
    top_edges: [{ source: '甲', target: '乙', strength: 0.2 }],
    refutations: [{ method: 'subset', new_effect: 0.1, refuted: false }],
    six_warriors: {
      ccm: {
        status: 'deployed',
        verdict: 'VERIFIABLE',
        metrics: { ccm_algorithm_run: true, ccm_run_status: 'converged' },
        findings: [],
      },
    },
  });

  assert.match(report, /合成 SEM 数据/);
  assert.match(report, /候选结构信号/);
  assert.match(report, /在提供图下可识别: 是/);
  assert.match(report, /区间包含零/);
  assert.match(report, /未触发不证明估计稳健/);
  assert.match(report, /算法已调用/);
  assert.match(report, /运行状态 converged/);
  assert.doesNotMatch(report, /✓ 效应稳健|Top 因果边|显著因果边/);
});

test('SUPER report preserves unknown identifiability and invalid interval endpoints', () => {
  const report = buildSuperReport({
    data_source: 'unverified-source',
    confidence_interval: [null, 1],
    six_warriors: {
      ccm: { verdict: 'LEGACY_UNKNOWN', metrics: {}, findings: [] },
    },
  });

  assert.match(report, /未知或未记录/);
  assert.match(report, /在提供图下可识别: 未记录/);
  assert.match(report, /95% CI: \[N\/A, N\/A\]/);
  assert.match(report, /无法判断区间是否包含零/);
  assert.match(report, /调用状态未知/);
});

test('human report endpoint exposes source and simulation limitations from isolated work data', async () => {
  const id = '123e4567-e89b-12d3-a456-426614174000';
  const job = { id, mode: 'deep', status: 'completed', createdAt: new Date().toISOString() };
  const outputDir = path.join(state.OUTPUT_DIR, id);
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify({
    treatment: '甲',
    outcome: '乙',
    ate: 0.2,
    confidence_interval: [0.1, 0.3],
    identifiable: true,
    data_source: 'observed',
    data_source_detail: 'fixture only',
    backend: 'DoWhy',
    simulation: true,
    refutations: [],
    top_edges: [{ source: '甲', target: '乙', strength: 0.2 }],
    concepts: [],
  }));
  state.jobHistory.push(job);

  const app = express();
  app.use('/api/jobs', jobsRouter);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/jobs/${id}/export/md`);
    const report = await response.text();

    assert.equal(response.status, 200);
    assert.match(report, /输入管线标记为观测数据/);
    assert.match(report, /fixture only/);
    assert.match(report, /\*\*计算后端\*\*: DoWhy \+ SimulationModel 回退/);
    assert.match(report, /不是现实世界因果效应证据/);
    assert.match(report, /给定图下可识别: 是/);
    assert.match(report, /最强候选结构信号/);
    assert.doesNotMatch(report, /最强因果边/);
  } finally {
    state.jobHistory.splice(state.jobHistory.indexOf(job), 1);
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
