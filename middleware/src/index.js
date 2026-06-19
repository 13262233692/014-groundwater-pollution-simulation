/**
 * 地下水污染中台服务 - 主入口
 * 功能：
 * 1. REST API服务（端口3001）
 * 2. WebSocket实时推送服务
 * 3. 定时模拟监测井数据生成
 * 4. Python计算层代理接口
 * 5. Kafka消息桥接
 */

const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

// 引入自定义模块
const { Kafka, TOPICS, createKafka } = require('./kafkaMock');
const { DataFusion, createDataFusion } = require('./dataFusion');

// ============== 服务配置 ==============
const PORT = 3001;
const PYTHON_API_BASE = 'http://localhost:5000';
const DATA_GENERATE_INTERVAL = 2000; // 数据生成间隔：2秒
const FUSION_INTERVAL = 2000; // 数据融合间隔：2秒

// ============== 默认监测井配置 ==============
// 配置5个监测井，分布在不同区域
const DEFAULT_WELLS = [
  {
    id: 'WELL-001',
    name: '西北监测井',
    x: 100,
    y: 900,
    depth: 15,
    region: '西北区',
    pollutants: ['benzene', 'toluene', 'xylene']
  },
  {
    id: 'WELL-002',
    name: '东北监测井',
    x: 900,
    y: 850,
    depth: 20,
    region: '东北区',
    pollutants: ['benzene', 'toluene', 'ethylbenzene']
  },
  {
    id: 'WELL-003',
    name: '中心监测井',
    x: 500,
    y: 500,
    depth: 25,
    region: '中心区',
    pollutants: ['benzene', 'toluene', 'xylene', 'ethylbenzene']
  },
  {
    id: 'WELL-004',
    name: '西南监测井',
    x: 150,
    y: 150,
    depth: 18,
    region: '西南区',
    pollutants: ['benzene', 'xylene']
  },
  {
    id: 'WELL-005',
    name: '东南监测井',
    x: 850,
    y: 100,
    depth: 22,
    region: '东南区',
    pollutants: ['benzene', 'toluene', 'xylene', 'ethylbenzene']
  }
];

// 污染物浓度阈值（mg/L），超过则触发告警
const POLLUTANT_THRESHOLDS = {
  benzene: 0.01,
  toluene: 0.7,
  xylene: 0.5,
  ethylbenzene: 0.3
};

// ============== 核心实例初始化 ==============
const app = express();
const server = http.createServer(app);

// Socket.IO WebSocket服务
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  path: '/ws'
});

// Kafka模拟客户端
const kafka = createKafka({ clientId: 'groundwater-middleware' });
const kafkaProducer = kafka.producer();
const kafkaConsumer = kafka.consumer({ groupId: 'middleware-group' });

// 数据融合引擎
const dataFusion = createDataFusion({
  timeWindow: 3000,
  outlierStdThreshold: 3,
  interpolationRadius: 2000,
  powerParameter: 2
});

// ============== 全局状态存储 ==============
const appState = {
  // 最新的监测数据快照
  latestData: new Map(),
  // 告警事件队列
  alerts: [],
  // 模拟数据生成器状态
  simulationRunning: true,
  // Python计算层可用性
  pythonAvailable: false,
  // 连接的客户端统计
  connectedClients: 0
};

// ============== 中间件配置 ==============
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// 请求日志中间件
app.use((req, res, next) => {
  console.log(`[HTTP] ${req.method} ${req.url} - ${new Date().toISOString()}`);
  next();
});

// ============== REST API 接口 ==============

/**
 * 健康检查接口
 */
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: Date.now(),
    uptime: process.uptime(),
    services: {
      kafka: true,
      dataFusion: true,
      python: appState.pythonAvailable,
      simulation: appState.simulationRunning
    },
    stats: {
      wellsCount: dataFusion.getAllWells().length,
      connectedClients: appState.connectedClients,
      alertsCount: appState.alerts.length,
      kafkaMessageCounts: {
        pollution: Kafka.getTopicMessageCount(TOPICS.POLLUTION_DATA),
        alerts: Kafka.getTopicMessageCount(TOPICS.MONITORING_ALERTS),
        simulation: Kafka.getTopicMessageCount(TOPICS.SIMULATION_EVENTS)
      }
    }
  });
});

/**
 * 获取监测井列表
 * GET /api/monitoring/wells
 */
app.get('/api/monitoring/wells', (req, res) => {
  try {
    const wells = dataFusion.getAllWells();
    const enrichedWells = wells.map(well => {
      const latest = appState.latestData.get(well.id);
      return {
        ...well,
        latestData: latest ? {
          timestamp: latest.timestamp,
          concentrations: latest.concentrations,
          qualityScore: latest.qualityScore
        } : null
      };
    });

    res.json({
      success: true,
      count: enrichedWells.length,
      data: enrichedWells
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * 获取单井详情
 * GET /api/monitoring/wells/:wellId
 */
app.get('/api/monitoring/wells/:wellId', (req, res) => {
  try {
    const well = dataFusion.getWellById(req.params.wellId);
    if (!well) {
      return res.status(404).json({
        success: false,
        error: '监测井不存在'
      });
    }

    const latest = appState.latestData.get(well.id);
    res.json({
      success: true,
      data: {
        ...well,
        latestData: latest || null
      }
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * 获取单井历史数据
 * GET /api/monitoring/data/:wellId
 * Query: limit, processed
 */
app.get('/api/monitoring/data/:wellId', (req, res) => {
  try {
    const wellId = req.params.wellId;
    const limit = parseInt(req.query.limit) || 100;
    const processed = req.query.processed !== 'false';

    const well = dataFusion.getWellById(wellId);
    if (!well) {
      return res.status(404).json({
        success: false,
        error: '监测井不存在'
      });
    }

    const history = dataFusion.getWellHistoryData(wellId, limit, processed);

    res.json({
      success: true,
      wellId,
      count: history.length,
      data: history
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * 获取数据质量历史
 * GET /api/monitoring/quality/:wellId
 */
app.get('/api/monitoring/quality/:wellId', (req, res) => {
  try {
    const wellId = req.params.wellId;
    const limit = parseInt(req.query.limit) || 50;

    const well = dataFusion.getWellById(wellId);
    if (!well) {
      return res.status(404).json({
        success: false,
        error: '监测井不存在'
      });
    }

    const history = dataFusion.getQualityHistory(wellId, limit);

    res.json({
      success: true,
      wellId,
      count: history.length,
      data: history
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * 获取告警列表
 * GET /api/alerts
 */
app.get('/api/alerts', (req, res) => {
  try {
    const level = req.query.level;
    const limit = parseInt(req.query.limit) || 100;

    let alerts = [...appState.alerts];
    if (level) {
      alerts = alerts.filter(a => a.level === level);
    }

    res.json({
      success: true,
      count: Math.min(alerts.length, limit),
      data: alerts.slice(-limit).reverse()
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

/**
 * 执行数据融合
 * POST /api/fusion/execute
 */
app.post('/api/fusion/execute', (req, res) => {
  try {
    const referenceTime = req.body.timestamp || Date.now();
    const result = dataFusion.processFusionPipeline(referenceTime);

    res.json({
      success: true,
      data: result
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

// ============== Python计算层代理接口 ==============

/**
 * 代理：启动数值模拟
 * POST /api/simulation/start
 */
app.post('/api/simulation/start', async (req, res) => {
  try {
    const response = await axios.post(
      `${PYTHON_API_BASE}/api/simulation/start`,
      req.body,
      { timeout: 10000, validateStatus: () => true }
    );

    appState.pythonAvailable = true;

    // 发送模拟事件到Kafka
    await kafkaProducer.send({
      topic: TOPICS.SIMULATION_EVENTS,
      messages: [{
        key: uuidv4(),
        value: {
          type: 'SIMULATION_START',
          params: req.body,
          timestamp: Date.now()
        }
      }]
    });

    res.status(response.status).json(response.data);
  } catch (err) {
    appState.pythonAvailable = false;
    res.status(502).json({
      success: false,
      error: 'Python计算层连接失败',
      details: err.message,
      fallback: '当前使用内置模拟数据模式'
    });
  }
});

/**
 * 代理：停止模拟
 * POST /api/simulation/stop
 */
app.post('/api/simulation/stop', async (req, res) => {
  try {
    const response = await axios.post(
      `${PYTHON_API_BASE}/api/simulation/stop`,
      req.body,
      { timeout: 10000, validateStatus: () => true }
    );

    await kafkaProducer.send({
      topic: TOPICS.SIMULATION_EVENTS,
      messages: [{
        key: uuidv4(),
        value: {
          type: 'SIMULATION_STOP',
          timestamp: Date.now()
        }
      }]
    });

    res.status(response.status).json(response.data);
  } catch (err) {
    appState.pythonAvailable = false;
    res.json({
      success: true,
      message: '已停止数据生成（内置模拟模式）',
      fallback: true
    });
    appState.simulationRunning = false;
  }
});

/**
 * 代理：获取模拟状态
 * GET /api/simulation/status
 */
app.get('/api/simulation/status', async (req, res) => {
  try {
    const response = await axios.get(
      `${PYTHON_API_BASE}/api/simulation/status`,
      { timeout: 5000, validateStatus: () => true }
    );
    appState.pythonAvailable = true;
    res.status(response.status).json(response.data);
  } catch (err) {
    appState.pythonAvailable = false;
    res.json({
      success: true,
      running: appState.simulationRunning,
      mode: 'built-in-simulation',
      pythonAvailable: false,
      message: '当前使用内置模拟数据模式'
    });
  }
});

/**
 * 代理：切换模拟参数
 * POST /api/simulation/params
 */
app.post('/api/simulation/params', async (req, res) => {
  try {
    const response = await axios.post(
      `${PYTHON_API_BASE}/api/simulation/params`,
      req.body,
      { timeout: 10000, validateStatus: () => true }
    );
    appState.pythonAvailable = true;
    res.status(response.status).json(response.data);
  } catch (err) {
    appState.pythonAvailable = false;
    res.status(502).json({
      success: false,
      error: 'Python计算层不可用',
      details: err.message
    });
  }
});

/**
 * 手动推送监测数据（用于测试）
 * POST /api/monitoring/data/push
 */
app.post('/api/monitoring/data/push', (req, res) => {
  try {
    const { wellId, data } = req.body;
    if (!wellId || !data) {
      return res.status(400).json({
        success: false,
        error: 'wellId和data参数必填'
      });
    }

    const dataPoint = dataFusion.ingestData(wellId, data);
    appState.latestData.set(wellId, dataPoint);

    // 发送到Kafka
    kafkaProducer.send({
      topic: TOPICS.POLLUTION_DATA,
      messages: [{ key: wellId, value: dataPoint }]
    }).catch(err => console.error('[Kafka] 发送失败:', err));

    // WebSocket推送
    io.emit('monitoring:data', {
      wellId,
      data: dataPoint
    });

    // 检测并触发告警
    checkAndTriggerAlerts(wellId, dataPoint);

    res.json({
      success: true,
      data: dataPoint
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

// ============== WebSocket 服务 ==============

/**
 * Socket.IO连接处理
 */
io.on('connection', (socket) => {
  appState.connectedClients++;
  const clientId = socket.id;
  console.log(`[WebSocket] 客户端已连接: ${clientId}, 当前连接数: ${appState.connectedClients}`);

  // 发送初始数据 - 所有井的最新数据
  const initialData = [];
  for (const [wellId, data] of appState.latestData.entries()) {
    initialData.push({ wellId, data });
  }
  socket.emit('monitoring:initial', {
    wells: dataFusion.getAllWells(),
    latestData: initialData,
    recentAlerts: appState.alerts.slice(-20).reverse()
  });

  // 订阅历史数据请求
  socket.on('request:history', (params) => {
    try {
      const { wellId, limit = 50 } = params || {};
      if (wellId) {
        const history = dataFusion.getWellHistoryData(wellId, limit);
        socket.emit('history:data', { wellId, data: history });
      } else {
        const allHistory = {};
        for (const well of dataFusion.getAllWells()) {
          allHistory[well.id] = dataFusion.getWellHistoryData(well.id, limit);
        }
        socket.emit('history:data:all', allHistory);
      }
    } catch (err) {
      socket.emit('error', { message: err.message });
    }
  });

  // 订阅手动控制数据生成
  socket.on('simulation:control', (params) => {
    if (params && typeof params.running === 'boolean') {
      appState.simulationRunning = params.running;
      io.emit('simulation:status', { running: appState.simulationRunning });
      console.log(`[WebSocket] 模拟状态已更新: ${appState.simulationRunning}`);
    }
  });

  // 断开连接处理
  socket.on('disconnect', () => {
    appState.connectedClients--;
    console.log(`[WebSocket] 客户端已断开: ${clientId}, 当前连接数: ${appState.connectedClients}`);
  });
});

// ============== 告警检测与处理 ==============

/**
 * 检测污染物浓度阈值并触发告警
 */
function checkAndTriggerAlerts(wellId, dataPoint) {
  if (!dataPoint.concentrations) return;

  const well = dataFusion.getWellById(wellId);
  const triggeredAlerts = [];

  for (const [pollutant, value] of Object.entries(dataPoint.concentrations)) {
    const threshold = POLLUTANT_THRESHOLDS[pollutant];
    if (!threshold || typeof value !== 'number') continue;

    // 判断告警级别
    let level = null;
    let ratio = value / threshold;

    if (ratio >= 5.0) {
      level = 'critical';
    } else if (ratio >= 2.0) {
      level = 'warning';
    } else if (ratio >= 1.0) {
      level = 'info';
    }

    if (level) {
      const alert = {
        id: uuidv4(),
        wellId,
        wellName: well?.name || wellId,
        pollutant,
        value,
        threshold,
        ratio: parseFloat(ratio.toFixed(2)),
        level,
        message: `${well?.name || wellId} - ${pollutant}浓度${
          level === 'critical' ? '严重' : level === 'warning' ? '超过' : '达到'
        }阈值`,
        timestamp: Date.now(),
        acknowledged: false
      };

      triggeredAlerts.push(alert);
      appState.alerts.push(alert);

      // 限制告警队列大小
      if (appState.alerts.length > 1000) {
        appState.alerts.splice(0, appState.alerts.length - 1000);
      }

      // 发送到Kafka告警topic
      kafkaProducer.send({
        topic: TOPICS.MONITORING_ALERTS,
        messages: [{ key: alert.id, value: alert }]
      }).catch(err => console.error('[Kafka Alert] 发送失败:', err));

      // WebSocket实时推送告警
      io.emit('alert:new', alert);

      // 严重告警额外广播
      if (level === 'critical') {
        io.emit('alert:critical', alert);
        console.error(`[告警-严重] ${alert.message} | 值:${value} 阈值:${threshold}`);
      } else if (level === 'warning') {
        console.warn(`[告警-警告] ${alert.message} | 值:${value} 阈值:${threshold}`);
      }
    }
  }

  return triggeredAlerts;
}

// ============== 模拟数据生成器 ==============

// 污染物基准浓度（随井位置变化）
const baseConcentrations = {
  'WELL-001': { benzene: 0.002, toluene: 0.05, xylene: 0.03, ethylbenzene: 0.02 },
  'WELL-002': { benzene: 0.008, toluene: 0.3, xylene: 0.1, ethylbenzene: 0.15 },
  'WELL-003': { benzene: 0.02, toluene: 0.8, xylene: 0.6, ethylbenzene: 0.4 },
  'WELL-004': { benzene: 0.003, toluene: 0.08, xylene: 0.05, ethylbenzene: 0.03 },
  'WELL-005': { benzene: 0.015, toluene: 0.5, xylene: 0.3, ethylbenzene: 0.25 }
};

/**
 * 生成带随机波动的模拟浓度数据
 */
function generateMockConcentration(wellId) {
  const base = baseConcentrations[wellId] || {};
  const result = {};
  const well = dataFusion.getWellById(wellId);

  // 增加随时间变化的趋势（模拟扩散）
  const timeFactor = 1 + Math.sin(Date.now() / 60000) * 0.15;

  for (const [pollutant, baseValue] of Object.entries(base)) {
    // 如果井不监测该污染物，跳过
    if (well?.pollutants && !well.pollutants.includes(pollutant)) {
      continue;
    }

    // 添加随机波动 ±30%
    const randomFactor = 0.7 + Math.random() * 0.6;
    // 偶尔产生异常高值（5%概率）
    const spikeFactor = Math.random() < 0.05 ? (2 + Math.random() * 3) : 1;

    const value = baseValue * timeFactor * randomFactor * spikeFactor;
    result[pollutant] = parseFloat(value.toFixed(6));
  }

  return result;
}

/**
 * 模拟监测井数据生成
 */
function generateMonitoringData() {
  if (!appState.simulationRunning) return;

  const wells = dataFusion.getAllWells();
  const generatedData = [];

  for (const well of wells) {
    const data = {
      timestamp: Date.now(),
      concentrations: generateMockConcentration(well.id),
      temperature: parseFloat((12 + Math.random() * 8).toFixed(2)),
      ph: parseFloat((6.8 + Math.random() * 1.4).toFixed(2)),
      flowRate: parseFloat((0.5 + Math.random() * 2.5).toFixed(3))
    };

    // 存入数据融合引擎
    const dataPoint = dataFusion.ingestData(well.id, data);
    appState.latestData.set(well.id, dataPoint);
    generatedData.push({ wellId: well.id, data: dataPoint });

    // 发送到Kafka
    kafkaProducer.send({
      topic: TOPICS.POLLUTION_DATA,
      messages: [{ key: well.id, value: dataPoint }]
    }).catch(err => {});

    // 检测告警
    checkAndTriggerAlerts(well.id, dataPoint);
  }

  // WebSocket批量推送
  if (generatedData.length > 0) {
    io.emit('monitoring:data:batch', {
      timestamp: Date.now(),
      data: generatedData
    });
  }

  return generatedData;
}

/**
 * 执行数据融合并广播结果
 */
function executeFusionPipeline() {
  try {
    const result = dataFusion.processFusionPipeline(Date.now());

    // 广播融合结果
    io.emit('fusion:result', {
      timestamp: Date.now(),
      summary: result.summary,
      dataPoints: result.dataPoints,
      statistics: result.statistics
    });

    return result;
  } catch (err) {
    console.error('[Fusion] 数据融合执行失败:', err);
    return null;
  }
}

// ============== Kafka消息桥接 ==============

/**
 * 初始化Kafka消费者，监听计算层消息
 */
async function initKafkaConsumer() {
  try {
    await kafkaConsumer.connect();
    await kafkaConsumer.subscribe({
      topics: [TOPICS.POLLUTION_DATA, TOPICS.MONITORING_ALERTS, TOPICS.SIMULATION_EVENTS],
      fromBeginning: false
    });

    await kafkaConsumer.run({
      eachMessage: async ({ topic, message }) => {
        // 桥接计算层的结果到WebSocket
        if (topic === TOPICS.SIMULATION_EVENTS && message.value?.type === 'SIMULATION_RESULT') {
          console.log('[Kafka Bridge] 收到计算结果，推送前端');
          io.emit('simulation:result', message.value);
        }

        // 处理告警消息（来自计算层的告警）
        if (topic === TOPICS.MONITORING_ALERTS && message.value?.fromPython) {
          io.emit('alert:new', message.value);
          appState.alerts.push(message.value);
        }
      }
    });

    console.log('[Kafka Bridge] 消息桥接已启动');
  } catch (err) {
    console.error('[Kafka Bridge] 初始化失败:', err.message);
  }
}

// ============== Python计算层健康检查 ==============

async function checkPythonAvailability() {
  try {
    await axios.get(`${PYTHON_API_BASE}/api/health`, { timeout: 3000 });
    if (!appState.pythonAvailable) {
      console.log('[Python] 计算层连接成功');
    }
    appState.pythonAvailable = true;
  } catch {
    if (appState.pythonAvailable) {
      console.warn('[Python] 计算层连接断开，切换到内置模拟模式');
    }
    appState.pythonAvailable = false;
  }
}

// ============== 服务启动 ==============

async function startServer() {
  console.log('========================================');
  console.log('   地下水污染中台服务启动中...');
  console.log('========================================');

  try {
    // 1. 启动Kafka生产者
    await kafkaProducer.connect();
    console.log('[Kafka] 生产者已就绪');

    // 2. 启动Kafka消费者（桥接）
    await initKafkaConsumer();

    // 3. 注册默认监测井
    dataFusion.registerWells(DEFAULT_WELLS);
    console.log(`[Wells] 已注册 ${DEFAULT_WELLS.length} 个监测井:`);
    DEFAULT_WELLS.forEach(w => {
      console.log(`  - ${w.id}: ${w.name} (${w.region}) [${w.x},${w.y}]`);
    });

    // 4. 检查Python计算层可用性
    await checkPythonAvailability();

    // 5. 启动HTTP服务
    server.listen(PORT, () => {
      console.log('========================================');
      console.log(`   HTTP服务: http://localhost:${PORT}`);
      console.log(`   WebSocket: ws://localhost:${PORT}/ws`);
      console.log(`   模式: ${appState.pythonAvailable ? 'Python计算层' : '内置模拟'}`);
      console.log('========================================');
      console.log('[Server] 启动成功，开始运行');
    });

    // 6. 启动定时任务：数据生成
    setInterval(() => {
      generateMonitoringData();
    }, DATA_GENERATE_INTERVAL);

    // 7. 启动定时任务：数据融合
    setInterval(() => {
      executeFusionPipeline();
    }, FUSION_INTERVAL);

    // 8. 启动定时任务：Python健康检查
    setInterval(() => {
      checkPythonAvailability();
    }, 30000);

    // 发送启动事件
    kafkaProducer.send({
      topic: TOPICS.SIMULATION_EVENTS,
      messages: [{
        key: 'system-start',
        value: {
          type: 'SYSTEM_START',
          timestamp: Date.now(),
          port: PORT,
          wellsCount: DEFAULT_WELLS.length
        }
      }]
    }).catch(() => {});

    console.log('[Scheduler] 定时任务已启动:');
    console.log(`  - 数据生成: 每 ${DATA_GENERATE_INTERVAL / 1000} 秒`);
    console.log(`  - 数据融合: 每 ${FUSION_INTERVAL / 1000} 秒`);
    console.log(`  - Python健康检查: 每 30 秒`);

  } catch (err) {
    console.error('[Server] 启动失败:', err);
    process.exit(1);
  }
}

// ============== 高级功能扩展 API ==============
/**
 * 通用：检查计算层高级功能可用性
 */
app.get('/api/advanced/available', async (req, res) => {
  try {
    const resp = await axios.get(`${PYTHON_API_BASE}/api/advanced/available`, { timeout: 4000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.json({ success: true, available: false, modules: [], note: '计算层离线，使用内置模拟' });
  }
});

/**
 * 获取所有高级功能状态
 */
app.get('/api/advanced/status', async (req, res) => {
  try {
    const resp = await axios.get(`${PYTHON_API_BASE}/api/advanced/status`, { timeout: 4000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.json({
      success: true,
      data: {
        modules_available: false,
        prediction: { level_distribution: { normal: 0, attention: 0, warning: 0, danger: 0, critical: 0 }, total_events: 0 },
        water_supply: { supply_ratio: 1.0, shortfall: 0 },
        competitive: { pollutants: [] },
        optimizer: { wells_count: 0, has_solution: false },
        isolation: { level: 'monitoring', actions_count: 0, valves_closed: 0, barriers_active: 0 }
      }
    });
  }
});

// ---------- 功能1：污染扩散预测预警 ----------
app.post('/api/prediction/predict', async (req, res) => {
  try {
    const resp = await axios.post(`${PYTHON_API_BASE}/api/prediction/predict`, req.body, { timeout: 15000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
    if (resp.data?.warnings?.latest_events?.length) {
      const ev = resp.data.warnings.latest_events[resp.data.warnings.latest_events.length - 1];
      io.emit('prediction:warning', ev);
      kafkaProducer.send({
        topic: TOPICS.MONITORING_ALERTS,
        messages: [{ key: ev.event_id, value: { ...ev, fromPrediction: true } }]
      }).catch(() => {});
    }
  } catch (err) {
    res.status(502).json({ success: false, error: '计算层不可用', details: err.message });
  }
});

app.post('/api/prediction/batch', async (req, res) => {
  try {
    const resp = await axios.post(`${PYTHON_API_BASE}/api/prediction/batch`, req.body, { timeout: 20000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

app.get('/api/prediction/warnings', async (req, res) => {
  try {
    const resp = await axios.get(`${PYTHON_API_BASE}/api/prediction/warnings`, { timeout: 5000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.json({ success: true, data: { total_events: appState.alerts.length, level_distribution: {
      normal: 0, attention: 0, warning: 0, danger: 0, critical: 0
    } } });
  }
});

// ---------- 功能2：城市供水动态切换 ----------
app.get('/api/water-supply/status', async (req, res) => {
  try {
    const resp = await axios.get(`${PYTHON_API_BASE}/api/water-supply/status`, { timeout: 5000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.json({ success: true, data: { total_capacity_m3_per_day: 255000, total_demand_m3_per_day: 180000, supply_ratio: 1.0 } });
  }
});

app.post('/api/water-supply/optimize', async (req, res) => {
  try {
    const resp = await axios.post(`${PYTHON_API_BASE}/api/water-supply/optimize`, req.body, { timeout: 12000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
    if (resp.data?.data?.switch_recommendations?.length) {
      io.emit('water-supply:switch', resp.data.data.switch_recommendations);
      kafkaProducer.send({
        topic: TOPICS.SIMULATION_EVENTS,
        messages: [{ key: 'switch', value: { type: 'WATER_SUPPLY_SWITCH', timestamp: Date.now(), count: resp.data.data.switch_recommendations.length } }]
      }).catch(() => {});
    }
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

app.post('/api/water-supply/reset', async (req, res) => {
  try {
    const resp = await axios.post(`${PYTHON_API_BASE}/api/water-supply/reset`, req.body, { timeout: 5000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.json({ success: true, message: '供水配置已重置（本地模式）' });
  }
});

// ---------- 功能3：多污染源竞争扩散 ----------
app.post('/api/competitive/initialize', async (req, res) => {
  try {
    const resp = await axios.post(`${PYTHON_API_BASE}/api/competitive/initialize`, req.body, { timeout: 8000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

app.post('/api/competitive/simulate', async (req, res) => {
  try {
    const resp = await axios.post(`${PYTHON_API_BASE}/api/competitive/simulate`, req.body, { timeout: 60000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
    if (resp.data?.summary) {
      io.emit('competitive:result', resp.data.summary);
    }
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

app.get('/api/competitive/slice', async (req, res) => {
  try {
    const resp = await axios.get(`${PYTHON_API_BASE}/api/competitive/slice`, { params: req.query, timeout: 10000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

// ---------- 功能4：地下水资源优化调度 ----------
app.get('/api/optimizer/config', async (req, res) => {
  try {
    const resp = await axios.get(`${PYTHON_API_BASE}/api/optimizer/config`, { timeout: 5000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.json({ success: true, data: { wells: [], constraints: { min_head: 47, max_drawdown: 3.5 } } });
  }
});

app.post('/api/optimizer/optimize', async (req, res) => {
  try {
    const resp = await axios.post(`${PYTHON_API_BASE}/api/optimizer/optimize`, req.body, { timeout: 20000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
    if (resp.data?.optimization) {
      io.emit('optimizer:result', resp.data.optimization);
    }
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

// ---------- 功能5：灾害自动隔离控制 ----------
app.get('/api/isolation/config', async (req, res) => {
  try {
    const resp = await axios.get(`${PYTHON_API_BASE}/api/isolation/config`, { timeout: 5000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.json({ success: true, data: { valves: { total: 0 }, barriers: { total: 0 }, zones: [] } });
  }
});

app.post('/api/isolation/evaluate', async (req, res) => {
  try {
    const resp = await axios.post(`${PYTHON_API_BASE}/api/isolation/evaluate`, req.body, { timeout: 15000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
    if (resp.data?.evaluation?.actions?.length) {
      io.emit('isolation:action', resp.data.evaluation);
      const criticals = resp.data.evaluation.actions.filter(a => a.severity === 'critical');
      if (criticals.length) {
        kafkaProducer.send({
          topic: TOPICS.MONITORING_ALERTS,
          messages: criticals.map(a => ({ key: a.target, value: { ...a, type: 'ISOLATION_ACTION', fromIsolation: true } }))
        }).catch(() => {});
      }
    }
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

app.get('/api/isolation/history', async (req, res) => {
  try {
    const resp = await axios.get(`${PYTHON_API_BASE}/api/isolation/history`, { params: req.query, timeout: 5000, validateStatus: () => true });
    res.status(resp.status).json(resp.data);
  } catch (err) {
    res.json({ success: true, data: [] });
  }
});

// ============== 优雅关闭 ==============
process.on('SIGINT', async () => {
  console.log('\n[Server] 正在关闭服务...');
  try {
    await kafkaProducer.disconnect();
    await kafkaConsumer.disconnect();
    server.close(() => {
      console.log('[Server] 服务已关闭');
      process.exit(0);
    });
  } catch (err) {
    console.error('[Server] 关闭出错:', err);
    process.exit(1);
  }
});

// 启动服务
startServer();
