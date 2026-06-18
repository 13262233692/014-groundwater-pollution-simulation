/* ========================================
   地下水污染可视化系统 - REST API调用模块
   功能：调用中台REST API接口获取数据
   ======================================== */

const API = {
  // 中台API基础地址
  baseUrl: 'http://localhost:3001/api',
  // 默认请求超时（毫秒）
  timeout: 10000,

  /* ========================================
     通用GET请求
     ======================================== */
  async get(endpoint, params = {}) {
    try {
      const url = this.buildUrl(endpoint, params);
      const response = await axios.get(url, { timeout: this.timeout });
      return this.handleResponse(response);
    } catch (error) {
      return this.handleError(error, endpoint);
    }
  },

  /* ========================================
     通用POST请求
     ======================================== */
  async post(endpoint, data = {}) {
    try {
      const url = this.baseUrl + endpoint;
      const response = await axios.post(url, data, { timeout: this.timeout });
      return this.handleResponse(response);
    } catch (error) {
      return this.handleError(error, endpoint);
    }
  },

  /* ========================================
     构建带查询参数的URL
     ======================================== */
  buildUrl(endpoint, params) {
    let url = this.baseUrl + endpoint;
    const keys = Object.keys(params);
    if (keys.length > 0) {
      const queryString = keys
        .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
        .join('&');
      url += (url.includes('?') ? '&' : '?') + queryString;
    }
    return url;
  },

  /* ========================================
     处理响应数据
     ======================================== */
  handleResponse(response) {
    if (response.status >= 200 && response.status < 300) {
      return response.data;
    }
    throw new Error(`HTTP错误: ${response.status}`);
  },

  /* ========================================
     处理请求错误
     ======================================== */
  handleError(error, endpoint) {
    console.warn(`[API] 请求失败 [${endpoint}]:`, error.message || error);

    // 网络错误时，不抛出异常，返回模拟数据标记
    if (error.code === 'ECONNREFUSED' ||
        error.code === 'ERR_NETWORK' ||
        !navigator.onLine ||
        error.message?.includes('timeout') ||
        error.message?.includes('Network Error')) {
      console.log('[API] 中台服务不可用，将使用前端模拟数据');
      return { __mockData: true, error: error.message };
    }

    throw error;
  },

  /* ========================================================================
     下面是具体业务API
     ======================================================================== */

  /* ========================================
     获取所有监测井列表
     ======================================== */
  async getMonitoringWells(params = {}) {
    const result = await this.get('/monitoring-wells', params);
    if (result.__mockData) {
      // 返回模拟数据
      return {
        success: true,
        data: GroundwaterApp.monitoringWells
          ? GroundwaterApp.monitoringWells.wells.map(w => ({
              id: w.id,
              x: w.x,
              y: w.y,
              depth: w.depth,
              status: 'active'
            }))
          : []
      };
    }
    return result;
  },

  /* ========================================
     获取指定监测井的历史数据
     @param {string} wellId - 监测井ID
     @param {object} params - { startTime, endTime, interval }
     ======================================== */
  async getWellHistory(wellId, params = {}) {
    const result = await this.get(`/monitoring-wells/${wellId}/history`, params);
    if (result.__mockData) {
      // 生成模拟历史数据
      const mockData = [];
      const now = Date.now();
      for (let i = 30; i >= 0; i--) {
        const t = now - i * 24 * 3600 * 1000;
        mockData.push({
          timestamp: new Date(t).toISOString(),
          concentration: (30 + i * 2 + Math.random() * 10).toFixed(2),
          ph: (6.8 + Math.random() * 0.4).toFixed(2),
          temperature: (14 + Math.random() * 2).toFixed(1)
        });
      }
      return { success: true, data: mockData };
    }
    return result;
  },

  /* ========================================
     获取污染浓度场数据
     @param {number} time - 时间点（天）
     @param {string} type - 数据类型 2d/3d
     ======================================== */
  async getPollutionField(time = 0, type = '3d') {
    const result = await this.get('/pollution/field', { time, type });
    if (result.__mockData) {
      return { success: true, data: null, useLocalCalculation: true };
    }
    return result;
  },

  /* ========================================
     获取污染源信息列表
     ======================================== */
  async getPollutionSources() {
    const result = await this.get('/pollution/sources');
    if (result.__mockData) {
      return {
        success: true,
        data: [GroundwaterApp.state ? GroundwaterApp.state.pollutionSource : {
          x: 50, y: 50, z: -10, intensity: 100, name: '默认污染源'
        }]
      };
    }
    return result;
  },

  /* ========================================
     添加或更新污染源
     ======================================== */
  async updatePollutionSource(sourceData) {
    const result = await this.post('/pollution/sources', sourceData);
    if (result.__mockData) {
      console.log('[API] 模拟：污染源已更新', sourceData);
      return { success: true, data: sourceData };
    }
    return result;
  },

  /* ========================================
     发起溯源计算请求
     @param {object} params - { wellId, startPoint, time }
     ======================================== */
  async getSourceTracing(params) {
    const result = await this.post('/analysis/tracing', params);
    if (result.__mockData) {
      // 返回mock标记，表示需要本地计算
      return null;
    }
    return result.data || result;
  },

  /* ========================================
     获取地质层数据
     ======================================== */
  async getGeologyLayers() {
    const result = await this.get('/geology/layers');
    if (result.__mockData) {
      return {
        success: true,
        data: [
          { name: '表层填土', top: 0, bottom: -5, color: '#8B7355' },
          { name: '粉质粘土', top: -5, bottom: -15, color: '#CD853F' },
          { name: '粉土', top: -15, bottom: -25, color: '#D2B48C' },
          { name: '砂层（含水层）', top: -25, bottom: -40, color: '#F4A460' },
          { name: '粉质粘土（隔水层）', top: -40, bottom: -50, color: '#8B4513' }
        ]
      };
    }
    return result;
  },

  /* ========================================
     获取统计数据（仪表盘用）
     ======================================== */
  async getStatistics() {
    const result = await this.get('/statistics/summary');
    if (result.__mockData) {
      return {
        success: true,
        data: {
          totalWells: GroundwaterApp.monitoringWells
            ? GroundwaterApp.monitoringWells.wells.length : 8,
          activeWells: 8,
          exceedanceWells: 2,
          avgConcentration: 32.5,
          maxConcentration: 87.2,
          currentSimulationTime: 0,
          layers: 5
        }
      };
    }
    return result;
  },

  /* ========================================
     获取告警列表
     ======================================== */
  async getAlerts(params = {}) {
    const result = await this.get('/alerts', params);
    if (result.__mockData) {
      return {
        success: true,
        data: [
          { id: 1, type: 'warning', wellId: 'MW-05', level: 'high',
            message: '污染物浓度超过阈值', time: new Date().toISOString() },
          { id: 2, type: 'info', wellId: 'MW-08', level: 'medium',
            message: 'pH值异常', time: new Date(Date.now() - 3600000).toISOString() }
        ]
      };
    }
    return result;
  },

  /* ========================================
     导出模拟数据
     ======================================== */
  async exportSimulationData(params = {}) {
    const result = await this.post('/simulation/export', params);
    if (result.__mockData) {
      console.log('[API] 模拟：数据导出请求已提交');
      return { success: true, message: '导出成功（模拟）' };
    }
    return result;
  },

  /* ========================================
     检查API服务可用性
     ======================================== */
  async checkHealth() {
    try {
      const result = await this.get('/health');
      return !result.__mockData;
    } catch (e) {
      return false;
    }
  },

  /* ========================================
     便捷方法：同时获取多个API（并行请求）
     ======================================== */
  async fetchAll(requests) {
    const promises = requests.map(req => {
      if (req.method === 'POST') {
        return this.post(req.endpoint, req.data || {});
      }
      return this.get(req.endpoint, req.params || {});
    });

    return Promise.all(promises);
  }
};
