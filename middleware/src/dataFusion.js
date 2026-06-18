/**
 * 多监测井数据融合模块
 * 功能：
 * 1. 多源数据时间对齐
 * 2. 异常值检测与过滤
 * 3. 空间插值补全
 * 4. 数据质量评分
 */

const { v4: uuidv4 } = require('uuid');

/**
 * 数据融合类
 */
class DataFusion {
  constructor(options = {}) {
    // 配置参数
    this.options = {
      // 时间对齐窗口（毫秒）
      timeWindow: options.timeWindow || 2000,
      // 异常值判定：标准差倍数阈值
      outlierStdThreshold: options.outlierStdThreshold || 3,
      // 最小有效数据点数量
      minValidPoints: options.minValidPoints || 2,
      // 插值影响半径
      interpolationRadius: options.interpolationRadius || 1000,
      // 幂参数（IDW插值）
      powerParameter: options.powerParameter || 2,
      ...options
    };

    // 监测井注册表
    this.wellsRegistry = new Map();

    // 原始数据缓存 { wellId: [{timestamp, concentration, ...metadata}] }
    this.rawDataBuffer = new Map();

    // 已处理数据缓存
    this.processedDataBuffer = new Map();

    // 数据质量历史记录
    this.qualityHistory = new Map();
  }

  /**
   * 注册监测井
   * @param {Object} well - 监测井信息
   * @param {string} well.id - 井ID
   * @param {string} well.name - 井名称
   * @param {number} well.x - X坐标
   * @param {number} well.y - Y坐标
   * @param {number} well.depth - 井深（米）
   * @param {Array<string>} well.pollutants - 监测污染物列表
   */
  registerWell(well) {
    if (!well.id) {
      throw new Error('监测井ID不能为空');
    }

    const wellInfo = {
      id: well.id,
      name: well.name || `监测井-${well.id}`,
      x: well.x || 0,
      y: well.y || 0,
      depth: well.depth || 10,
      pollutants: well.pollutants || ['benzene', 'toluene'],
      registeredAt: Date.now(),
      ...well
    };

    this.wellsRegistry.set(well.id, wellInfo);

    // 初始化数据缓冲区
    if (!this.rawDataBuffer.has(well.id)) {
      this.rawDataBuffer.set(well.id, []);
    }
    if (!this.processedDataBuffer.has(well.id)) {
      this.processedDataBuffer.set(well.id, []);
    }
    if (!this.qualityHistory.has(well.id)) {
      this.qualityHistory.set(well.id, []);
    }

    console.log(`[DataFusion] 注册监测井: ${wellInfo.name} (${well.id})`);
    return wellInfo;
  }

  /**
   * 批量注册监测井
   */
  registerWells(wells) {
    return wells.map(well => this.registerWell(well));
  }

  /**
   * 获取所有已注册监测井
   */
  getAllWells() {
    return Array.from(this.wellsRegistry.values());
  }

  /**
   * 获取指定监测井信息
   */
  getWellById(wellId) {
    return this.wellsRegistry.get(wellId);
  }

  /**
   * 接收原始监测数据
   * @param {string} wellId - 监测井ID
   * @param {Object} data - 监测数据
   */
  ingestData(wellId, data) {
    if (!this.wellsRegistry.has(wellId)) {
      throw new Error(`未注册的监测井: ${wellId}`);
    }

    const dataPoint = {
      id: uuidv4(),
      wellId,
      timestamp: data.timestamp || Date.now(),
      receivedAt: Date.now(),
      concentrations: data.concentrations || {},
      temperature: data.temperature,
      ph: data.ph,
      flowRate: data.flowRate,
      rawData: data,
      flags: {
        isOutlier: false,
        isInterpolated: false,
        isAligned: false
      }
    };

    // 存入原始数据缓冲区
    const buffer = this.rawDataBuffer.get(wellId);
    buffer.push(dataPoint);

    // 限制缓冲区大小（保留最近1000条）
    if (buffer.length > 1000) {
      buffer.splice(0, buffer.length - 1000);
    }

    return dataPoint;
  }

  /**
   * 1. 多源数据时间对齐
   * 将不同监测井的数据按时间窗口对齐到同一时间点
   * @param {number} referenceTime - 参考时间戳（默认取当前时间）
   * @returns {Array<Object>} 对齐后的数据数组
   */
  alignDataByTime(referenceTime = Date.now()) {
    const alignedResults = [];
    const halfWindow = this.options.timeWindow / 2;

    for (const [wellId, buffer] of this.rawDataBuffer.entries()) {
      if (buffer.length === 0) continue;

      // 在时间窗口内查找最接近的点
      const candidates = buffer.filter(
        dp => Math.abs(dp.timestamp - referenceTime) <= halfWindow
      );

      let alignedPoint = null;

      if (candidates.length > 0) {
        // 选取时间最接近的点
        alignedPoint = candidates.reduce((closest, current) => {
          return Math.abs(current.timestamp - referenceTime) <
                 Math.abs(closest.timestamp - referenceTime)
            ? current : closest;
        });
        alignedPoint = { ...alignedPoint };
        alignedPoint.flags.isAligned = true;
        alignedPoint.alignedTimestamp = referenceTime;
      } else {
        // 没有在窗口内的数据，标记为需要插值
        alignedPoint = {
          id: uuidv4(),
          wellId,
          timestamp: referenceTime,
          alignedTimestamp: referenceTime,
          concentrations: {},
          flags: {
            isOutlier: false,
            isInterpolated: true,
            isAligned: true,
            needsInterpolation: true
          }
        };
      }

      alignedResults.push(alignedPoint);
    }

    return alignedResults;
  }

  /**
   * 2. 异常值检测与过滤
   * 使用3σ原则（标准差方法）检测异常值
   * @param {Array<Object>} dataPoints - 数据点数组
   * @returns {Object} { validPoints, outliers, statistics }
   */
  detectOutliers(dataPoints) {
    if (!dataPoints || dataPoints.length < this.options.minValidPoints) {
      return {
        validPoints: dataPoints || [],
        outliers: [],
        statistics: null
      };
    }

    const results = {
      validPoints: [],
      outliers: [],
      statistics: {}
    };

    // 获取所有污染物类型
    const pollutantTypes = new Set();
    dataPoints.forEach(dp => {
      if (dp.concentrations) {
        Object.keys(dp.concentrations).forEach(p => pollutantTypes.add(p));
      }
    });

    // 对每种污染物进行异常值检测
    for (const pollutant of pollutantTypes) {
      const values = dataPoints
        .map(dp => dp.concentrations?.[pollutant])
        .filter(v => typeof v === 'number' && !isNaN(v));

      if (values.length < this.options.minValidPoints) continue;

      // 计算统计量
      const stats = this._calculateStatistics(values);
      results.statistics[pollutant] = stats;

      // 判定阈值
      const threshold = stats.std * this.options.outlierStdThreshold;
      const lowerBound = stats.mean - threshold;
      const upperBound = stats.mean + threshold;

      // 标记异常值
      for (const dp of dataPoints) {
        const value = dp.concentrations?.[pollutant];
        if (typeof value !== 'number') continue;

        if (value < lowerBound || value > upperBound) {
          dp.flags.isOutlier = true;
          if (!dp.outlierInfo) dp.outlierInfo = {};
          dp.outlierInfo[pollutant] = {
            value,
            lowerBound,
            upperBound,
            deviation: value - stats.mean
          };
        }
      }
    }

    // 分类
    for (const dp of dataPoints) {
      if (dp.flags.isOutlier) {
        results.outliers.push(dp);
      } else {
        results.validPoints.push(dp);
      }
    }

    return results;
  }

  /**
   * 计算统计量（均值、标准差）
   */
  _calculateStatistics(values) {
    const n = values.length;
    const sum = values.reduce((a, b) => a + b, 0);
    const mean = sum / n;
    const squaredDiffs = values.map(v => Math.pow(v - mean, 2));
    const variance = squaredDiffs.reduce((a, b) => a + b, 0) / n;
    const std = Math.sqrt(variance);
    const sorted = [...values].sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    const median = sorted[Math.floor(n / 2)];

    return { n, sum, mean, variance, std, min, max, median };
  }

  /**
   * 3. 空间插值补全
   * 使用IDW（反距离加权）方法对缺失数据进行空间插值
   * @param {Array<Object>} dataPoints - 数据点数组（包含已标记需要插值的点）
   * @returns {Array<Object>} 插值补全后的数据
   */
  spatialInterpolation(dataPoints) {
    const validPoints = dataPoints.filter(
      dp => !dp.flags.isOutlier && !dp.flags.needsInterpolation
    );

    const pointsToInterpolate = dataPoints.filter(
      dp => dp.flags.needsInterpolation ||
            Object.keys(dp.concentrations).length === 0
    );

    if (validPoints.length < this.options.minValidPoints) {
      return dataPoints;
    }

    // 获取所有污染物类型
    const pollutantTypes = new Set();
    validPoints.forEach(dp => {
      if (dp.concentrations) {
        Object.keys(dp.concentrations).forEach(p => pollutantTypes.add(p));
      }
    });

    // 对每个需要插值的点进行IDW插值
    for (const targetPoint of pointsToInterpolate) {
      const well = this.wellsRegistry.get(targetPoint.wellId);
      if (!well) continue;

      targetPoint.concentrations = targetPoint.concentrations || {};
      targetPoint.interpolationInfo = {
        method: 'IDW',
        referenceWells: [],
        timestamp: Date.now()
      };

      for (const pollutant of pollutantTypes) {
        // 收集该污染物的有效参考点
        const references = validPoints.filter(vp => {
          const vWell = this.wellsRegistry.get(vp.wellId);
          return vWell && typeof vp.concentrations?.[pollutant] === 'number';
        });

        if (references.length === 0) continue;

        // 计算IDW权重和插值结果
        let weightedSum = 0;
        let weightSum = 0;

        for (const ref of references) {
          const refWell = this.wellsRegistry.get(ref.wellId);
          if (!refWell) continue;

          // 计算欧氏距离
          const dx = well.x - refWell.x;
          const dy = well.y - refWell.y;
          const distance = Math.sqrt(dx * dx + dy * dy);

          // 跳过距离过近的点（自身）
          if (distance < 0.001) continue;

          // 超过影响半径不参与计算
          if (distance > this.options.interpolationRadius) continue;

          // IDW权重: w = 1 / d^p
          const weight = 1 / Math.pow(distance, this.options.powerParameter);
          const value = ref.concentrations[pollutant];

          weightedSum += weight * value;
          weightSum += weight;

          // 记录参考井信息
          targetPoint.interpolationInfo.referenceWells.push({
            wellId: ref.wellId,
            distance,
            weight,
            value
          });
        }

        if (weightSum > 0) {
          targetPoint.concentrations[pollutant] = weightedSum / weightSum;
        }
      }

      targetPoint.flags.isInterpolated = true;
      targetPoint.flags.needsInterpolation = false;
    }

    return dataPoints;
  }

  /**
   * 4. 数据质量评分
   * 综合评估数据质量（0-100分）
   * 评分维度：完整性、准确性、时效性、一致性
   * @param {string} wellId - 监测井ID
   * @param {Object} dataPoint - 数据点
   * @returns {Object} 质量评分详情
   */
  calculateQualityScore(wellId, dataPoint) {
    const scores = {
      completeness: 0,    // 完整性：数据字段是否齐全
      accuracy: 0,        // 准确性：是否为异常值
      timeliness: 0,      // 时效性：数据延迟程度
      consistency: 0,     // 一致性：与历史数据的符合程度
      overall: 0,         // 综合得分
      levels: {}          // 各维度等级
    };

    // 1. 完整性评分 (25%)
    const well = this.wellsRegistry.get(wellId);
    const expectedPollutants = well?.pollutants || [];
    const presentPollutants = Object.keys(dataPoint.concentrations || {});
    const completenessRatio = expectedPollutants.length > 0
      ? presentPollutants.filter(p =>
          expectedPollutants.includes(p) &&
          typeof dataPoint.concentrations[p] === 'number'
        ).length / expectedPollutants.length
      : 1;
    scores.completeness = Math.round(completenessRatio * 25);

    // 2. 准确性评分 (25%)
    if (dataPoint.flags?.isOutlier) {
      scores.accuracy = 5;
    } else if (dataPoint.flags?.isInterpolated) {
      scores.accuracy = 18;
    } else {
      scores.accuracy = 25;
    }

    // 3. 时效性评分 (25%)
    const age = Date.now() - (dataPoint.timestamp || 0);
    const timelinessRatio = Math.max(0, 1 - age / 10000); // 10秒内满分
    scores.timeliness = Math.round(timelinessRatio * 25);

    // 4. 一致性评分 (25%)
    const consistencyRatio = this._evaluateConsistency(wellId, dataPoint);
    scores.consistency = Math.round(consistencyRatio * 25);

    // 综合得分
    scores.overall = scores.completeness + scores.accuracy +
                     scores.timeliness + scores.consistency;

    // 评级
    scores.levels = {
      completeness: this._getLevel(scores.completeness / 25),
      accuracy: this._getLevel(scores.accuracy / 25),
      timeliness: this._getLevel(scores.timeliness / 25),
      consistency: this._getLevel(scores.consistency / 25),
      overall: this._getLevel(scores.overall / 100)
    };

    // 记录历史
    const history = this.qualityHistory.get(wellId) || [];
    history.push({
      timestamp: Date.now(),
      dataPointId: dataPoint.id,
      scores
    });
    // 保留最近100条记录
    if (history.length > 100) {
      history.splice(0, history.length - 100);
    }
    this.qualityHistory.set(wellId, history);

    return scores;
  }

  /**
   * 评估与历史数据的一致性
   */
  _evaluateConsistency(wellId, dataPoint) {
    const history = this.processedDataBuffer.get(wellId);
    if (!history || history.length < 5) return 0.8;

    const recentHistory = history.slice(-20);
    const pollutants = Object.keys(dataPoint.concentrations || {});

    if (pollutants.length === 0) return 0.5;

    let totalConsistency = 0;
    let count = 0;

    for (const pollutant of pollutants) {
      const historyValues = recentHistory
        .map(dp => dp.concentrations?.[pollutant])
        .filter(v => typeof v === 'number');

      if (historyValues.length < 3) continue;

      const stats = this._calculateStatistics(historyValues);
      const currentValue = dataPoint.concentrations[pollutant];

      // 使用变异系数评估一致性
      if (stats.mean === 0) {
        totalConsistency += currentValue === 0 ? 1 : 0.5;
      } else {
        const deviation = Math.abs(currentValue - stats.mean) / stats.mean;
        const consistency = Math.max(0, 1 - deviation);
        totalConsistency += consistency;
      }
      count++;
    }

    return count > 0 ? totalConsistency / count : 0.7;
  }

  /**
   * 根据得分获取等级
   */
  _getLevel(ratio) {
    if (ratio >= 0.9) return 'excellent';
    if (ratio >= 0.75) return 'good';
    if (ratio >= 0.6) return 'fair';
    if (ratio >= 0.4) return 'poor';
    return 'critical';
  }

  /**
   * 完整的数据融合流水线
   * 执行：时间对齐 -> 异常检测 -> 空间插值 -> 质量评分
   * @param {number} referenceTime - 参考时间
   * @returns {Object} 融合结果
   */
  processFusionPipeline(referenceTime = Date.now()) {
    // 步骤1：时间对齐
    const alignedData = this.alignDataByTime(referenceTime);

    // 步骤2：异常值检测
    const { validPoints, outliers, statistics } = this.detectOutliers(alignedData);

    // 步骤3：空间插值（合并有效点和待插值点）
    const allPoints = [...validPoints, ...outliers];
    const interpolatedData = this.spatialInterpolation(allPoints);

    // 步骤4：质量评分
    const qualityResults = [];
    for (const dp of interpolatedData) {
      const quality = this.calculateQualityScore(dp.wellId, dp);
      dp.qualityScore = quality.overall;
      dp.qualityDetails = quality;
      qualityResults.push({
        wellId: dp.wellId,
        quality,
        dataPoint: dp
      });

      // 存入已处理数据缓存
      const processedBuffer = this.processedDataBuffer.get(dp.wellId);
      if (processedBuffer) {
        processedBuffer.push(dp);
        if (processedBuffer.length > 500) {
          processedBuffer.splice(0, processedBuffer.length - 500);
        }
      }
    }

    return {
      id: uuidv4(),
      timestamp: referenceTime,
      processedAt: Date.now(),
      totalWells: this.wellsRegistry.size,
      dataPoints: interpolatedData,
      qualityResults,
      outliers,
      statistics,
      summary: {
        totalPoints: interpolatedData.length,
        validCount: validPoints.length,
        outlierCount: outliers.length,
        interpolatedCount: interpolatedData.filter(dp => dp.flags.isInterpolated).length,
        averageQualityScore: interpolatedData.length > 0
          ? Math.round(
              interpolatedData.reduce((sum, dp) => sum + (dp.qualityScore || 0), 0) /
              interpolatedData.length
            )
          : 0
      }
    };
  }

  /**
   * 获取监测井的历史数据
   * @param {string} wellId - 井ID
   * @param {number} limit - 返回条数限制
   * @param {boolean} processed - 是否返回处理后数据
   */
  getWellHistoryData(wellId, limit = 100, processed = true) {
    const buffer = processed
      ? this.processedDataBuffer.get(wellId)
      : this.rawDataBuffer.get(wellId);

    if (!buffer) return [];

    const data = buffer.slice(-limit);
    return [...data].reverse();
  }

  /**
   * 获取数据质量历史
   */
  getQualityHistory(wellId, limit = 50) {
    const history = this.qualityHistory.get(wellId);
    if (!history) return [];
    return [...history.slice(-limit)].reverse();
  }

  /**
   * 清空所有数据
   */
  clearAll() {
    this.rawDataBuffer.forEach(v => v.length = 0);
    this.processedDataBuffer.forEach(v => v.length = 0);
    this.qualityHistory.forEach(v => v.length = 0);
    console.log('[DataFusion] 已清空所有数据缓存');
  }
}

module.exports = {
  DataFusion,
  // 便捷创建方法
  createDataFusion: (options) => new DataFusion(options)
};
