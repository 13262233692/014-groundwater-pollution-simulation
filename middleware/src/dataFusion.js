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
      // 乱序延迟窗口（毫秒）- 用于等待迟到的消息
      outOfOrderDelay: options.outOfOrderDelay || 500,
      // 异常值判定：标准差倍数阈值
      outlierStdThreshold: options.outlierStdThreshold || 3,
      // 最小有效数据点数量
      minValidPoints: options.minValidPoints || 2,
      // 插值影响半径
      interpolationRadius: options.interpolationRadius || 1000,
      // 幂参数（IDW插值）
      powerParameter: options.powerParameter || 2,
      // 是否启用归一化
      enableNormalization: options.enableNormalization !== false,
      // 归一化方法： 'minmax' | 'zscore' | 'relative'
      normalizationMethod: options.normalizationMethod || 'minmax',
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

    // 归一化参考值 { pollutant: { min, max, mean, std } }
    this.normalizationRefs = {};
    
    // 乱序统计
    this.outOfOrderStats = {
      totalMessages: 0,
      outOfOrderCount: 0,
      maxDelayMs: 0
    };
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
      concentrations: { ...data.concentrations } || {},
      temperature: data.temperature,
      ph: data.ph,
      flowRate: data.flowRate,
      rawData: data,
      flags: {
        isOutlier: false,
        isInterpolated: false,
        isAligned: false,
        isOutOfOrder: false,
        isNormalized: false
      }
    };

    // 更新归一化参考统计（必须在归一化之前）
    this._updateNormalizationRefs(dataPoint.concentrations);

    // 归一化浓度值（使用更新后的参考值）
    if (this.options.enableNormalization) {
      this._normalizeConcentrations(dataPoint);
    }

    // 存入原始数据缓冲区（保持按时间戳排序）
    const buffer = this.rawDataBuffer.get(wellId);
    
    // 检测乱序消息
    this.outOfOrderStats.totalMessages++;
    const lastTimestamp = buffer.length > 0 ? buffer[buffer.length - 1].timestamp : 0;
    
    if (dataPoint.timestamp < lastTimestamp) {
      // 乱序消息 - 统计并标记
      this.outOfOrderStats.outOfOrderCount++;
      const delay = lastTimestamp - dataPoint.timestamp;
      this.outOfOrderStats.maxDelayMs = Math.max(this.outOfOrderStats.maxDelayMs, delay);
      dataPoint.flags.isOutOfOrder = true;
      dataPoint.flags.outOfOrderDelayMs = delay;
      
      // 二分查找插入位置，保持buffer有序
      const insertIndex = this._binarySearchInsertIndex(buffer, dataPoint.timestamp);
      buffer.splice(insertIndex, 0, dataPoint);
      
      console.debug(`[DataFusion] 乱序消息检测: 井${wellId}, 延迟${delay}ms`);
    } else {
      // 正常顺序，直接追加
      buffer.push(dataPoint);
    }

    // 更新归一化参考统计
    this._updateNormalizationRefs(dataPoint.concentrations);

    // 限制缓冲区大小（保留最近1000条）
    if (buffer.length > 1000) {
      buffer.splice(0, buffer.length - 1000);
    }

    return dataPoint;
  }

  /**
   * 二分查找插入位置（升序）
   * @private
   */
  _binarySearchInsertIndex(buffer, timestamp) {
    let low = 0;
    let high = buffer.length;
    
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (buffer[mid].timestamp < timestamp) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    
    return low;
  }

  /**
   * 更新归一化参考统计
   * @private
   */
  _updateNormalizationRefs(concentrations) {
    if (!concentrations) return;
    
    for (const [pollutant, value] of Object.entries(concentrations)) {
      if (typeof value !== 'number' || !isFinite(value)) continue;
      
      if (!this.normalizationRefs[pollutant]) {
        this.normalizationRefs[pollutant] = {
          min: value,
          max: value,
          sum: value,
          sumSq: value * value,
          count: 1
        };
      } else {
        const ref = this.normalizationRefs[pollutant];
        ref.min = Math.min(ref.min, value);
        ref.max = Math.max(ref.max, value);
        ref.sum += value;
        ref.sumSq += value * value;
        ref.count++;
        
        ref.mean = ref.sum / ref.count;
        const variance = (ref.sumSq / ref.count) - ref.mean * ref.mean;
        ref.std = Math.sqrt(Math.max(variance, 0));
      }
    }
  }

  /**
   * 对数据点的浓度进行归一化
   * 添加 normalizedConcentrations 字段
   * @private
   */
  _normalizeConcentrations(dataPoint) {
    if (!dataPoint.concentrations) return;
    
    const normalized = {};
    const method = this.options.normalizationMethod;
    
    for (const [pollutant, value] of Object.entries(dataPoint.concentrations)) {
      if (typeof value !== 'number' || !isFinite(value)) {
        normalized[pollutant] = null;
        continue;
      }
      
      const ref = this.normalizationRefs[pollutant];
      
      if (!ref || ref.count < 2) {
        // 参考数据不足，使用相对值
        normalized[pollutant] = value;
        continue;
      }
      
      switch (method) {
        case 'minmax':
          const range = ref.max - ref.min;
          normalized[pollutant] = range > 0 ? (value - ref.min) / range : 0.5;
          break;
          
        case 'zscore':
          normalized[pollutant] = ref.std > 0 ? (value - ref.mean) / ref.std : 0;
          break;
          
        case 'relative':
          // 相对浓度（相对于平均值）
          normalized[pollutant] = ref.mean > 0 ? value / ref.mean : 1;
          break;
          
        default:
          normalized[pollutant] = value;
      }
    }
    
    dataPoint.normalizedConcentrations = normalized;
    dataPoint.flags.isNormalized = true;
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
   * 在归一化空间进行插值以避免量级差异影响
   * @param {Array<Object>} dataPoints - 数据点数组（包含已标记需要插值的点）
   * @returns {Array<Object>} 插值补全后的数据
   */
  spatialInterpolation(dataPoints) {
    const validPoints = dataPoints.filter(
      dp => !dp.flags.isOutlier && !dp.flags.needsInterpolation
    );

    const pointsToInterpolate = dataPoints.filter(
      dp => dp.flags.needsInterpolation ||
            Object.keys(dp.concentrations || {}).length === 0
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

    const useNormalized = this.options.enableNormalization &&
                          validPoints.every(dp => dp.normalizedConcentrations);

    // 对每个需要插值的点进行IDW插值
    for (const targetPoint of pointsToInterpolate) {
      const well = this.wellsRegistry.get(targetPoint.wellId);
      if (!well) continue;

      targetPoint.concentrations = targetPoint.concentrations || {};
      if (useNormalized) {
        targetPoint.normalizedConcentrations = targetPoint.normalizedConcentrations || {};
      }
      targetPoint.interpolationInfo = {
        method: 'IDW',
        useNormalized,
        referenceWells: [],
        timestamp: Date.now()
      };

      for (const pollutant of pollutantTypes) {
        // 收集该污染物的有效参考点
        const references = validPoints.filter(vp => {
          const vWell = this.wellsRegistry.get(vp.wellId);
          const hasValue = useNormalized
            ? typeof vp.normalizedConcentrations?.[pollutant] === 'number'
            : typeof vp.concentrations?.[pollutant] === 'number';
          return vWell && hasValue;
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
          const value = useNormalized
            ? ref.normalizedConcentrations[pollutant]
            : ref.concentrations[pollutant];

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
          const interpolatedValue = weightedSum / weightSum;
          
          if (useNormalized) {
            // 保存归一化插值结果
            targetPoint.normalizedConcentrations[pollutant] = interpolatedValue;
            // 反归一化得到原始浓度
            const ref = this.normalizationRefs[pollutant];
            if (ref && ref.count >= 2) {
              switch (this.options.normalizationMethod) {
                case 'minmax':
                  const range = ref.max - ref.min;
                  targetPoint.concentrations[pollutant] = range > 0
                    ? interpolatedValue * range + ref.min
                    : ref.min;
                  break;
                case 'zscore':
                  targetPoint.concentrations[pollutant] = interpolatedValue * ref.std + ref.mean;
                  break;
                case 'relative':
                  targetPoint.concentrations[pollutant] = interpolatedValue * ref.mean;
                  break;
                default:
                  targetPoint.concentrations[pollutant] = interpolatedValue;
              }
            } else {
              targetPoint.concentrations[pollutant] = interpolatedValue;
            }
          } else {
            targetPoint.concentrations[pollutant] = interpolatedValue;
          }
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
    this.normalizationRefs = {};
    this.outOfOrderStats = {
      totalMessages: 0,
      outOfOrderCount: 0,
      maxDelayMs: 0
    };
    console.log('[DataFusion] 已清空所有数据缓存');
  }

  /**
   * 获取乱序统计信息
   */
  getOutOfOrderStats() {
    return {
      ...this.outOfOrderStats,
      outOfOrderRate: this.outOfOrderStats.totalMessages > 0
        ? this.outOfOrderStats.outOfOrderCount / this.outOfOrderStats.totalMessages
        : 0
    };
  }

  /**
   * 获取归一化参考统计
   */
  getNormalizationRefs() {
    return { ...this.normalizationRefs };
  }

  /**
   * 生成融合浓度热力图数据
   * 使用IDW插值生成全场浓度分布
   * @param {Object} options - 生成选项
   * @param {string} pollutant - 污染物类型
   * @param {number} options.gridSize - 网格分辨率
   * @param {number} options.referenceTime - 参考时间
   * @returns {Object} 浓度热力图数据
   */
  generateConcentrationMap(pollutant, options = {}) {
    const gridSize = options.gridSize || 20;
    const referenceTime = options.referenceTime || Date.now();

    // 获取最新融合数据
    const fusionResult = this.processFusionPipeline(referenceTime);
    const validPoints = fusionResult.dataPoints.filter(
      dp => !dp.flags.isOutlier &&
            typeof dp.concentrations?.[pollutant] === 'number'
    );

    if (validPoints.length === 0) {
      return {
        pollutant,
        gridSize,
        values: [],
        bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
        error: '无有效数据点'
      };
    }

    // 计算边界
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minVal = Infinity, maxVal = -Infinity;

    for (const dp of validPoints) {
      const well = this.wellsRegistry.get(dp.wellId);
      if (!well) continue;
      minX = Math.min(minX, well.x);
      maxX = Math.max(maxX, well.x);
      minY = Math.min(minY, well.y);
      maxY = Math.max(maxY, well.y);
      minVal = Math.min(minVal, dp.concentrations[pollutant]);
      maxVal = Math.max(maxVal, dp.concentrations[pollutant]);
    }

    // 扩展边界
    const paddingX = (maxX - minX) * 0.1 || 100;
    const paddingY = (maxY - minY) * 0.1 || 100;
    minX -= paddingX; maxX += paddingX;
    minY -= paddingY; maxY += paddingY;

    const stepX = (maxX - minX) / (gridSize - 1);
    const stepY = (maxY - minY) / (gridSize - 1);

    // 生成网格
    const gridValues = [];
    const useNormalized = this.options.enableNormalization &&
                          validPoints.every(dp => dp.normalizedConcentrations?.[pollutant] != null);

    for (let j = 0; j < gridSize; j++) {
      for (let i = 0; i < gridSize; i++) {
        const x = minX + i * stepX;
        const y = minY + j * stepY;

        // IDW插值
        let weightedSum = 0;
        let weightSum = 0;

        for (const dp of validPoints) {
          const well = this.wellsRegistry.get(dp.wellId);
          if (!well) continue;

          const dx = x - well.x;
          const dy = y - well.y;
          const distance = Math.sqrt(dx * dx + dy * dy);

          if (distance < 0.001) {
            weightedSum = dp.concentrations[pollutant];
            weightSum = 1;
            break;
          }

          const weight = 1 / Math.pow(distance, this.options.powerParameter);
          const value = useNormalized
            ? dp.normalizedConcentrations[pollutant]
            : dp.concentrations[pollutant];

          weightedSum += weight * value;
          weightSum += weight;
        }

        let value = weightSum > 0 ? weightedSum / weightSum : null;

        // 反归一化
        if (useNormalized && value != null) {
          const ref = this.normalizationRefs[pollutant];
          if (ref && ref.count >= 2) {
            switch (this.options.normalizationMethod) {
              case 'minmax':
                const range = ref.max - ref.min;
                value = range > 0 ? value * range + ref.min : ref.min;
                break;
              case 'zscore':
                value = value * ref.std + ref.mean;
                break;
              case 'relative':
                value = value * ref.mean;
                break;
            }
          }
        }

        gridValues.push({
          x, y,
          value,
          gridX: i,
          gridY: j
        });
      }
    }

    return {
      pollutant,
      gridSize,
      values: gridValues,
      bounds: { minX, maxX, minY, maxY },
      valueRange: { min: minVal, max: maxVal },
      useNormalized,
      wellCount: validPoints.length
    };
  }
}

module.exports = {
  DataFusion,
  // 便捷创建方法
  createDataFusion: (options) => new DataFusion(options)
};
