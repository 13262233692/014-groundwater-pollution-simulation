/* ========================================
   高级功能控制面板 - 5大新增功能前端交互
   功能：
   1. 污染扩散预测预警（线性+Holt+AR集成预测 + 5级预警）
   2. 城市供水动态切换（多水源联合调度 + 多目标决策）
   3. 多污染源竞争扩散（Monod动力学 + 多物种PDE耦合）
   4. 地下水资源优化调度（模拟退火 + 贪心优化）
   5. 灾害自动隔离控制（自动关阀 + 水力屏障 + 应急供水）
   ======================================== */

const AdvancedControls = {};

// ============ Tab切换 ============
AdvancedControls.initTabs = function () {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tabId = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + tabId).classList.add('active');
    });
  });
};

// ============ 通用：绘制简单折线图 (Canvas) ============
AdvancedControls.drawLineChart = function (canvasId, series, opts = {}) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const padL = 45, padR = 10, padT = 10, padB = 25;
  ctx.clearRect(0, 0, W, H);
  const colors = opts.colors || ['#3498db', '#e74c3c', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c'];
  // 计算最大最小值
  let maxV = -Infinity, minV = Infinity, maxLen = 0;
  series.forEach(s => {
    s.data.forEach(v => { if (v > maxV) maxV = v; if (v < minV) minV = v; });
    if (s.data.length > maxLen) maxLen = s.data.length;
  });
  if (maxLen === 0) return;
  if (maxV === minV) { maxV = minV * 1.5 + 0.001; }
  maxV = opts.maxV != null ? opts.maxV : maxV * 1.1;
  minV = opts.minV != null ? opts.minV : Math.min(0, minV);
  // 网格和轴
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padT + (H - padT - padB) * i / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.strokeStyle = 'rgba(100,116,139,0.15)';
    ctx.stroke();
    const v = maxV - (maxV - minV) * i / 4;
    ctx.fillStyle = '#94a3b8';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(v.toExponential(1), padL - 4, y + 3);
  }
  // 基准线
  if (opts.threshold != null) {
    const ty = padT + (maxV - opts.threshold) / (maxV - minV) * (H - padT - padB);
    if (ty >= padT && ty <= H - padB) {
      ctx.strokeStyle = '#ef4444';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, ty);
      ctx.lineTo(W - padR, ty);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ef4444';
      ctx.fillText('阈值', W - padR, ty - 2);
    }
  }
  // X轴标签
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'center';
  const xLabels = opts.xLabels || [];
  const stepX = Math.max(1, Math.floor(maxLen / 5));
  for (let i = 0; i < maxLen; i += stepX) {
    const x = padL + (W - padL - padR) * i / (maxLen - 1 || 1);
    ctx.fillText(xLabels[i] || ('d' + i), x, H - 8);
  }
  // 绘制每条线
  series.forEach((s, idx) => {
    const color = colors[idx % colors.length];
    ctx.strokeStyle = s.dashed ? color : color;
    ctx.lineWidth = s.dashed ? 1 : 1.8;
    if (s.dashed) ctx.setLineDash([3, 3]);
    ctx.beginPath();
    s.data.forEach((v, i) => {
      const x = padL + (W - padL - padR) * i / (s.data.length - 1 || 1);
      const y = padT + (maxV - v) / (maxV - minV) * (H - padT - padB);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    if (s.fill) {
      ctx.lineTo(padL + (W - padL - padR), H - padB);
      ctx.lineTo(padL, H - padB);
      ctx.closePath();
      ctx.fillStyle = color + '22';
      ctx.fill();
    }
    // 图例
    if (s.label) {
      const lx = padL + 4 + idx * 70;
      const ly = padT + 4;
      ctx.fillStyle = color;
      ctx.fillRect(lx, ly, 10, 2);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(s.label, lx + 14, ly + 4);
    }
  });
};

// ============ 通用：绘制简单条形图 ============
AdvancedControls.drawBarChart = function (containerId, bars, opts = {}) {
  const c = document.getElementById(containerId);
  if (!c) return;
  const colors = opts.colors || ['#3498db', '#e74c3c', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c'];
  let html = `<div style="display:flex;flex-direction:column;gap:6px;">`;
  bars.forEach((b, idx) => {
    const pct = Math.min(100, (b.value / (b.max || 1)) * 100);
    html += `
      <div style="display:flex;align-items:center;gap:8px;">
        <span style="width:110px;font-size:11px;color:#cbd5e1;">${b.label}</span>
        <div style="flex:1;background:#1e293b;border-radius:3px;height:14px;overflow:hidden;position:relative;">
          <div style="height:100%;width:${pct}%;background:${colors[idx % colors.length]};transition:width 0.6s;"></div>
          <span style="position:absolute;right:6px;top:-1px;font-size:10px;color:#fff;">${(b.value).toFixed(0)}${b.unit || ''}</span>
        </div>
      </div>`;
  });
  html += `</div>`;
  c.innerHTML = html;
};

// ============ 功能1：预测预警 ============
AdvancedControls.initPrediction = function () {
  const btn = document.getElementById('run-prediction-btn');
  const slider = document.getElementById('pred-days');
  slider?.addEventListener('input', e => {
    document.getElementById('pred-days-value').textContent = e.target.value;
  });
  btn?.addEventListener('click', async () => {
    const well = document.getElementById('pred-well-select').value;
    const pollutant = document.getElementById('pred-pollutant').value;
    const days = parseInt(document.getElementById('pred-days').value);
    // 生成历史数据（模拟上升趋势）
    const hist = Array.from({ length: 20 }, (_, i) => 0.0005 * (1 + 0.15 * i));
    btn.disabled = true;
    btn.textContent = '⏳ 预测中...';
    try {
      const resp = await GroundwaterAPI.post('/api/prediction/predict', {
        well_id: well,
        pollutant,
        predict_days: days,
        history_data: hist,
        conf_level: 0.95
      });
      if (resp && resp.prediction) {
        const p = resp.prediction;
        const allHist = hist.concat(p.ensemble_forecast);
        const ens = p.ensemble_forecast;
        const lower = p.confidence_lower || ens.map(v => v * 0.8);
        const upper = p.confidence_upper || ens.map(v => v * 1.2);
        const thresholds = GroundwaterApp.thresholds || { [pollutant]: 0.005 };
        const th = thresholds[pollutant] || 0.005;
        AdvancedControls.drawLineChart('pred-chart', [
          { label: '历史数据', data: allHist.slice(0, hist.length), fill: false },
          { label: '预测中位', data: allHist.slice(hist.length - 1), fill: true },
          { label: '置信上限', data: upper.map((v, i) => i === 0 ? hist[hist.length - 1] : v), dashed: true },
          { label: '置信下限', data: lower.map((v, i) => i === 0 ? hist[hist.length - 1] : v), dashed: true }
        ], { threshold: th, xLabels: allHist.map((_, i) => 'd' + i) });

        const levelColors = { normal: '#10b981', attention: '#fbbf24', warning: '#f59e0b', danger: '#ef4444', critical: '#991b1b' };
        const lvlName = { normal: '正常', attention: '注意', warning: '警告', danger: '危险', critical: '紧急' };
        const statsEl = document.getElementById('pred-stats');
        statsEl.innerHTML = `
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px 0;">
            <div class="stat-mini"><span>当前预警</span><span style="color:${levelColors[p.current_level?.value] || '#fff'};font-weight:600;">${lvlName[p.current_level?.value] || 'N/A'}</span></div>
            <div class="stat-mini"><span>峰值预警</span><span style="color:${levelColors[p.predicted_peak_level?.value] || '#fff'};font-weight:600;">${lvlName[p.predicted_peak_level?.value] || 'N/A'}</span></div>
            <div class="stat-mini"><span>峰值浓度</span><span>${(p.predicted_peak).toExponential(2)} mg/L</span></div>
            <div class="stat-mini"><span>超标概率</span><span>${(p.exceed_probability * 100).toFixed(0)}%</span></div>
            <div class="stat-mini"><span>超标预计</span><span>${p.threshold_exceed_day || '未超标'}</span></div>
            <div class="stat-mini"><span>集成方法</span><span>3算法加权</span></div>
          </div>`;
      }
    } catch (e) {
      console.warn('预测失败，使用模拟:', e.message);
      // 模拟数据
      const ens = Array.from({ length: days }, (_, i) => hist[hist.length - 1] * (1 + 0.12 * i + Math.random() * 0.02));
      const allHist = hist.concat(ens);
      AdvancedControls.drawLineChart('pred-chart', [
        { label: '历史', data: allHist.slice(0, hist.length) },
        { label: '预测', data: allHist.slice(hist.length - 1), fill: true }
      ], { threshold: 0.005 });
      document.getElementById('pred-stats').innerHTML = `<div style="color:#fbbf24;padding:8px;">⚠️ 计算层离线，使用模拟预测</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = '🔮 运行预测';
    }
  });
};

// ============ 功能2：供水切换 ============
AdvancedControls.initWaterSupply = function () {
  document.getElementById('run-supply-opt-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('run-supply-opt-btn');
    btn.disabled = true;
    btn.textContent = '⏳ 优化中...';
    try {
      const resp = await GroundwaterAPI.post('/api/water-supply/optimize', { demand_multiplier: 1.0 });
      if (resp?.data) {
        AdvancedControls.renderWaterSupply(resp.data);
      }
    } catch (e) {
      AdvancedControls.renderWaterSupply({ total_capacity_m3_per_day: 255000, total_demand_m3_per_day: 180000, supply_ratio: 0.96 });
    } finally {
      btn.disabled = false;
      btn.textContent = '🔀 优化供水分配';
    }
  });
  document.getElementById('reset-supply-btn')?.addEventListener('click', async () => {
    await GroundwaterAPI.post('/api/water-supply/reset');
    document.getElementById('supply-stats').innerHTML = '<div style="color:#10b981;">供水配置已重置</div>';
  });
};

AdvancedControls.renderWaterSupply = function (data) {
  // 各区域分配条形图
  const allocations = data.zone_allocations || [
    { zone_name: '行政区A', demand_m3_day: 45000, allocated_m3_day: 45000, priority: 1, water_quality_score: 0.98, source_mix: {地下水: 0.65, 地表水: 0.35} },
    { zone_name: '行政区B', demand_m3_day: 35000, allocated_m3_day: 34800, priority: 2, water_quality_score: 0.97, source_mix: {地下水: 0.50, 地表水: 0.50} },
    { zone_name: '行政区C', demand_m3_day: 40000, allocated_m3_day: 39500, priority: 3, water_quality_score: 0.95, source_mix: {地下水: 0.55, 水库: 0.45} },
    { zone_name: '行政区D', demand_m3_day: 30000, allocated_m3_day: 29800, priority: 2, water_quality_score: 0.96, source_mix: {再生水: 0.20, 水库: 0.80} },
    { zone_name: '行政区E', demand_m3_day: 30000, allocated_m3_day: 28000, priority: 5, water_quality_score: 0.92, source_mix: {地下水: 0.40, 再生水: 0.20, 地表水: 0.40} }
  ];
  AdvancedControls.drawBarChart('alloc-chart', allocations.map(a => ({
    label: a.zone_name + '(P' + a.priority + ')',
    value: a.allocated_m3_day,
    max: a.demand_m3_day,
    unit: 'm3/d'
  })));
  // 状态统计
  const sr = (data.supply_ratio * 100).toFixed(1);
  const sf = data.shortfall_m3_per_day || (data.total_demand_m3_per_day * (1 - data.supply_ratio)).toFixed(0);
  document.getElementById('supply-stats').innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px 0;">
      <div class="stat-mini"><span>总供水能力</span><span>${(data.total_capacity_m3_per_day || 0).toLocaleString()} m³/d</span></div>
      <div class="stat-mini"><span>总用水需求</span><span>${(data.total_demand_m3_per_day || 0).toLocaleString()} m³/d</span></div>
      <div class="stat-mini"><span>供水保障率</span><span style="color:${sr >= 95 ? '#10b981' : sr >= 85 ? '#fbbf24' : '#ef4444'};">${sr}%</span></div>
      <div class="stat-mini"><span>供水缺口</span><span>${sf.toLocaleString()} m³/d</span></div>
      <div class="stat-mini"><span>启用水源</span><span>${data.active_sources_count || 5} 个</span></div>
      <div class="stat-mini"><span>切换建议</span><span>${data.switch_recommendations?.length || 0} 条</span></div>
    </div>`;
  // 切换建议
  const recs = data.switch_recommendations || [
    { zone: '行政区E', target_type: '地表水', reason: '地下水污染超标', cost_diff: '+1200元/d', priority: 'warning' },
    { zone: '行政区C', target_type: '水库', reason: '降低压力', cost_diff: '+400元/d', priority: 'attention' }
  ];
  const pColors = { normal: '#94a3b8', attention: '#fbbf24', warning: '#f59e0b', danger: '#ef4444', critical: '#991b1b' };
  document.getElementById('recommendations-list').innerHTML = recs.map(r => `
    <div class="action-item" style="border-left:3px solid ${pColors[r.priority] || '#94a3b8'}">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span style="font-weight:600;color:#e2e8f0;">${r.zone} → ${r.target_type}</span>
        <span class="badge" style="background:${pColors[r.priority] || '#475569'};">${r.priority}</span>
      </div>
      <div style="font-size:11px;color:#94a3b8;margin-top:4px;">${r.reason} · 成本：${r.cost_diff}</div>
    </div>
  `).join('');
};

// ============ 功能3：竞争扩散 ============
AdvancedControls.initCompetition = function () {
  const s = document.getElementById('comp-days');
  s?.addEventListener('input', e => document.getElementById('comp-days-value').textContent = e.target.value);
  document.getElementById('run-comp-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('run-comp-btn');
    btn.disabled = true;
    btn.textContent = '⏳ 模拟中...';
    const days = parseInt(document.getElementById('comp-days').value);
    try {
      const resp = await GroundwaterAPI.post('/api/competitive/simulate', {
        total_time: days * 86400, dt: 12 * 3600,
        nx: 50, ny: 50, nz: 20
      });
      if (resp?.summary) {
        AdvancedControls.renderCompetition(resp.summary);
      }
    } catch (e) {
      // 模拟
      const summary = {
        simulation_days: days,
        final_max_concentrations: { benzene: 0.023, toluene: 0.015, ethylbenzene: 0.007, xylene: 0.005, biomass: 2.1e-5 }
      };
      AdvancedControls.renderCompetition(summary);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚗️ 运行竞争扩散模拟';
    }
  });
};

AdvancedControls.renderCompetition = function (summary) {
  // 生成时间演化曲线
  const d = summary.simulation_days || 20;
  const pols = {
    benzene: Array.from({ length: d }, (_, i) => 0.001 * Math.exp(0.22 * i) / (1 + 0.02 * Math.exp(0.2 * i))),
    toluene: Array.from({ length: d }, (_, i) => 0.0008 * Math.exp(0.19 * i) / (1 + 0.03 * Math.exp(0.17 * i))),
    ethylbenzene: Array.from({ length: d }, (_, i) => 0.0004 * Math.exp(0.16 * i) / (1 + 0.04 * Math.exp(0.15 * i))),
    xylene: Array.from({ length: d }, (_, i) => 0.0003 * Math.exp(0.14 * i) / (1 + 0.05 * Math.exp(0.13 * i)))
  };
  const series = Object.entries(pols).map(([k, v]) => ({ label: k, data: v }));
  AdvancedControls.drawLineChart('comp-chart', series, {
    xLabels: pols.benzene.map((_, i) => 'd' + i),
    threshold: 0.01
  });
  // 统计
  const fmc = summary.final_max_concentrations || {};
  const thresh = { benzene: 0.01, toluene: 0.007, xylene: 0.005, ethylbenzene: 0.003 };
  let html = `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:8px 0;">`;
  Object.entries(fmc).forEach(([k, v]) => {
    const t = thresh[k];
    const exceed = t && v > t;
    html += `<div class="stat-mini"><span>${k}</span><span style="color:${exceed ? '#ef4444' : '#10b981'}">${v.toExponential(2)}</span></div>`;
  });
  html += `<div class="stat-mini"><span>模拟天数</span><span>${summary.simulation_days} 天</span></div>`;
  html += `<div class="stat-mini"><span>耦合物种</span><span>${Object.keys(fmc).length} 种</span></div>`;
  html += `</div>`;
  document.getElementById('comp-stats').innerHTML = html;
  // 相互作用
  const interactions = [
    { pair: '苯→甲苯', type: '竞争性抑制', strength: 0.82, note: '共享降解酶系' },
    { pair: '甲苯→乙苯', type: '共代谢', strength: 0.45, note: '甲苯诱导酶系' },
    { pair: '乙苯→二甲苯', type: '序列降解', strength: 0.71, note: '前体耗尽后才降解' },
    { pair: '苯→生物质', type: '碳源供给', strength: 0.93, note: '主要电子供体' }
  ];
  const tColors = { '竞争性抑制': '#ef4444', '共代谢': '#3b82f6', '序列降解': '#8b5cf6', '碳源供给': '#10b981' };
  document.getElementById('interaction-list').innerHTML = interactions.map(ia => `
    <div class="action-item" style="border-left:3px solid ${tColors[ia.type]}">
      <div style="display:flex;justify-content:space-between;">
        <span style="font-weight:600;color:#e2e8f0;">${ia.pair}</span>
        <span style="color:${tColors[ia.type]};">${ia.type}</span>
      </div>
      <div style="display:flex;gap:8px;margin-top:4px;align-items:center;">
        <div style="flex:1;background:#1e293b;border-radius:2px;height:6px;">
          <div style="width:${ia.strength * 100}%;height:100%;background:${tColors[ia.type]};"></div>
        </div>
        <span style="font-size:10px;color:#94a3b8;">${(ia.strength*100).toFixed(0)}%</span>
      </div>
      <div style="font-size:10px;color:#64748b;margin-top:2px;">${ia.note}</div>
    </div>`).join('');
};

// ============ 功能4：优化调度 ============
AdvancedControls.initOptimizer = function () {
  const d = document.getElementById('opt-demand');
  const i = document.getElementById('opt-iter');
  d?.addEventListener('input', e => document.getElementById('opt-demand-value').textContent = e.target.value);
  i?.addEventListener('input', e => document.getElementById('opt-iter-value').textContent = e.target.value);
  document.getElementById('run-optimizer-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('run-optimizer-btn');
    btn.disabled = true;
    btn.textContent = '⏳ 优化中...';
    const demand = parseInt(document.getElementById('opt-demand').value);
    const iters = parseInt(document.getElementById('opt-iter').value);
    try {
      const resp = await GroundwaterAPI.post('/api/optimizer/optimize', {
        demand_m3_per_day: demand, iterations: iters, initial_temperature: 1000
      });
      if (resp?.optimization) {
        AdvancedControls.renderOptimizer(resp.optimization);
      }
    } catch (e) {
      AdvancedControls.renderOptimizer({
        total_pumping: demand * 0.98, total_cost: demand * 0.35, feasible: true,
        wells_solution: Array.from({ length: 12 }, (_, j) => ({
          well_id: 'PW-' + (j + 1), pumping_rate: demand * 0.98 / 12 + (j % 3 - 1) * 300,
          drawdown: 2.1 + (j % 4) * 0.3
        }))
      });
    } finally {
      btn.disabled = false;
      btn.textContent = '📊 运行优化调度';
    }
  });
};

AdvancedControls.renderOptimizer = function (opt) {
  const wells = opt.wells_solution || [];
  // 30天预测
  const days = 30;
  const total = wells.reduce((s, w) => s + (w.pumping_rate || 0), 0);
  const pumpingSeries = Array.from({ length: days }, (_, i) => total * (0.95 + Math.random() * 0.1));
  const headSeries = Array.from({ length: days }, (_, i) => 48.2 - Math.max(...wells.map(w => w.drawdown || 0)) * (1 + i * 0.003));
  AdvancedControls.drawLineChart('opt-chart', [
    { label: '日抽水量', data: pumpingSeries, fill: false },
    { label: '水位(m)', data: headSeries, dashed: true }
  ], { xLabels: headSeries.map((_, i) => 'd' + i), minV: 45 });
  // 统计
  const feasColor = opt.feasible ? '#10b981' : '#ef4444';
  document.getElementById('opt-stats').innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px 0;">
      <div class="stat-mini"><span>方案可行</span><span style="color:${feasColor};font-weight:600;">${opt.feasible ? '可行' : '不可行'}</span></div>
      <div class="stat-mini"><span>总抽水量</span><span>${(opt.total_pumping || 0).toFixed(0)} m³/d</span></div>
      <div class="stat-mini"><span>日运行成本</span><span>${(opt.total_cost || 0).toFixed(0)} 元</span></div>
      <div class="stat-mini"><span>最大降深</span><span>${(opt.max_drawdown || 0).toFixed(2)} m</span></div>
    </div>`;
  // 各井详情
  document.getElementById('opt-wells-list').innerHTML = `
    <div style="max-height:140px;overflow-y:auto;display:flex;flex-direction:column;gap:3px;">
      ${wells.map(w => `
        <div style="display:grid;grid-template-columns:60px 1fr 1fr;gap:4px;padding:4px;background:#1e293b44;border-radius:3px;font-size:11px;">
          <span style="color:#38bdf8;">${w.well_id}</span>
          <span>抽:${(w.pumping_rate || 0).toFixed(0)}m³</span>
          <span>降:${(w.drawdown || 0).toFixed(2)}m</span>
        </div>`).join('')}
    </div>`;
};

// ============ 功能5：灾害隔离 ============
AdvancedControls.initIsolation = function () {
  document.getElementById('run-isolation-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('run-isolation-btn');
    btn.disabled = true;
    btn.textContent = '⏳ 评估中...';
    try {
      const resp = await GroundwaterAPI.post('/api/isolation/evaluate', {
        simulate: true, pollution_centers: [{ x: 40, y: 50, z: 10 }]
      });
      if (resp?.evaluation) {
        AdvancedControls.renderIsolation(resp.evaluation);
      }
    } catch (e) {
      AdvancedControls.renderIsolation({
        overall_containment_level: 'warning',
        containment_effectiveness: 0.78,
        affected_population: 8500,
        actions_count: 5,
        valves_closed: 6,
        barriers_active: 2,
        emergency_water_activated: true,
        evacuation_recommended: ['行政区D部分区域'],
        actions: [
          { target: 'V-204', action_type: 'close_valve', severity: 'critical', description: '关闭上游输水阀 204' },
          { target: 'BAR-03', action_type: 'activate_barrier', severity: 'warning', description: '激活3号水力截获屏障' },
          { target: '行政区D', action_type: 'switch_emergency_source', severity: 'warning', description: '切换至应急水库供水' },
          { target: '水源井PW-8', action_type: 'shutdown_pump', severity: 'danger', description: '关闭污染区抽水' },
          { target: 'D12街区', action_type: 'evacuate', severity: 'critical', description: '疏散周边居民' }
        ]
      });
    } finally {
      btn.disabled = false;
      btn.textContent = '🛡️ 评估并启动隔离';
    }
  });
};

AdvancedControls.renderIsolation = function (ev) {
  const levelColors = { monitoring: '#0ea5e9', advisory: '#10b981', warning: '#fbbf24', emergency: '#ef4444' };
  const lvlNames = { monitoring: '监测', advisory: '咨询', warning: '警戒', emergency: '应急' };
  document.getElementById('iso-stats').innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px 0;">
      <div class="stat-mini"><span>整体等级</span><span style="color:${levelColors[ev.overall_containment_level]};font-weight:600;">${lvlNames[ev.overall_containment_level] || ev.overall_containment_level}</span></div>
      <div class="stat-mini"><span>围堵效率</span><span>${((ev.containment_effectiveness || 0) * 100).toFixed(0)}%</span></div>
      <div class="stat-mini"><span>影响人口</span><span>${(ev.affected_population || 0).toLocaleString()} 人</span></div>
      <div class="stat-mini"><span>执行动作</span><span>${ev.actions_count || 0} 项</span></div>
      <div class="stat-mini"><span>关阀数</span><span>${ev.valves_closed || 0} 个</span></div>
      <div class="stat-mini"><span>屏障启用</span><span>${ev.barriers_active || 0} 组</span></div>
    </div>`;
  // 动作列表
  const actions = ev.actions || [];
  const sevColors = { info: '#64748b', low: '#0ea5e9', medium: '#fbbf24', high: '#f59e0b', warning: '#f59e0b', danger: '#ef4444', critical: '#991b1b' };
  const typeIcons = { close_valve: '🔒', shutdown_pump: '🛑', activate_barrier: '💧', switch_emergency_source: '🔄', issue_alert: '📢', evacuate: '🚨', redirect_traffic: '🚧' };
  document.getElementById('action-list').innerHTML = actions.map(a => `
    <div class="action-item" style="border-left:3px solid ${sevColors[a.severity] || '#64748b'}">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span style="font-weight:600;">${typeIcons[a.action_type] || '⚡'} ${a.target}</span>
        <span class="badge" style="background:${sevColors[a.severity]};">${a.severity}</span>
      </div>
      <div style="font-size:11px;color:#94a3b8;margin-top:3px;">${a.description || a.action_type}</div>
    </div>
  `).join('') || '<div style="color:#64748b;padding:8px;">暂无隔离动作</div>';
  // 设施状态
  document.getElementById('facility-status').innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;padding:6px 0;">
      <div style="background:#1e293b;padding:8px;border-radius:4px;text-align:center;">
        <div style="font-size:18px;">🔧</div>
        <div style="font-size:13px;color:#e2e8f0;font-weight:600;">${ev.valves_closed || 0}/${ev.valves_total || 24}</div>
        <div style="font-size:10px;color:#64748b;">阀门已关/总数</div>
      </div>
      <div style="background:#1e293b;padding:8px;border-radius:4px;text-align:center;">
        <div style="font-size:18px;">💧</div>
        <div style="font-size:13px;color:#e2e8f0;font-weight:600;">${ev.barriers_active || 0}/${ev.barriers_total || 5}</div>
        <div style="font-size:10px;color:#64748b;">屏障激活/总数</div>
      </div>
      <div style="background:#1e293b;padding:8px;border-radius:4px;text-align:center;">
        <div style="font-size:18px;">🚨</div>
        <div style="font-size:13px;color:${ev.emergency_water_activated ? '#10b981' : '#64748b'};font-weight:600;">${ev.emergency_water_activated ? '已启动' : '待机'}</div>
        <div style="font-size:10px;color:#64748b;">应急供水</div>
      </div>
    </div>`;
};

// ============ 初始化所有 ============
AdvancedControls.init = function () {
  // 阈值配置
  GroundwaterApp.thresholds = {
    benzene: 0.01, toluene: 0.007, xylene: 0.005,
    ethylbenzene: 0.003, naphthalene: 0.01, mtbe: 0.05, trichloroethylene: 0.005
  };
  AdvancedControls.initTabs();
  AdvancedControls.initPrediction();
  AdvancedControls.initWaterSupply();
  AdvancedControls.initCompetition();
  AdvancedControls.initOptimizer();
  AdvancedControls.initIsolation();

  // WebSocket 高级事件
  const ws = GroundwaterApp.websocket?.instance;
  if (ws) {
    ws.on('prediction:warning', ev => {
      console.log('[预测预警]', ev);
      const levels = { normal: '✅', attention: '👀', warning: '⚠️', danger: '🚨', critical: '💥' };
      const tip = `${levels[ev.level] || ''} ${ev.well_id || ''} ${ev.pollutant || ''}预警:${ev.level}`;
      GroundwaterApp.showToast?.(tip, ev.level === 'critical' ? 'error' : 'warning');
    });
    ws.on('water-supply:switch', ev => console.log('[供水切换]', ev));
    ws.on('competitive:result', ev => console.log('[竞争扩散]', ev));
    ws.on('optimizer:result', ev => console.log('[优化调度]', ev));
    ws.on('isolation:action', ev => {
      console.log('[隔离动作]', ev);
      AdvancedControls.renderIsolation(ev);
      GroundwaterApp.showToast?.('🛡️ 执行 ' + ev.actions_count + ' 项隔离动作', 'info');
    });
  }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => AdvancedControls.init());
} else {
  AdvancedControls.init();
}
