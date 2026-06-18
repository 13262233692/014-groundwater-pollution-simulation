/* ========================================
   地下水污染可视化系统 - WebSocket通信模块
   功能：连接中台WebSocket(ws://localhost:3001/ws)接收实时数据
   ======================================== */

const WebSocketManager = {
  // WebSocket连接实例
  socket: null,
  // 应用实例引用
  app: null,
  // 重连配置
  reconnectAttempts: 0,
  maxReconnectAttempts: 10,
  reconnectInterval: 3000,
  // 连接状态
  isConnected: false,
  // 中台WebSocket地址
  wsUrl: 'ws://localhost:3001/ws',
  // 消息处理器
  messageHandlers: {},

  /* ========================================
     初始化WebSocket连接
     ======================================== */
  init(app) {
    this.app = app;

    // 注册默认消息处理器
    this.registerDefaultHandlers();

    // 尝试连接
    this.connect();

    console.log('[WebSocket] 模块初始化, 目标地址:', this.wsUrl);
  },

  /* ========================================
     建立WebSocket连接
     ======================================== */
  connect() {
    try {
      this.updateStatus('connecting', '连接中...');

      // 使用io连接（socket.io-client）
      // 注意：由于实际环境可能没有3001端口的中台服务，这里会优雅降级
      this.socket = io(this.wsUrl, {
        transports: ['websocket', 'polling'],
        reconnection: false,  // 手动控制重连
        timeout: 5000,
        path: '/ws'
      });

      // 连接成功
      this.socket.on('connect', () => {
        this.onConnect();
      });

      // 连接错误
      this.socket.on('connect_error', (error) => {
        this.onConnectError(error);
      });

      // 断开连接
      this.socket.on('disconnect', (reason) => {
        this.onDisconnect(reason);
      });

      // 接收数据
      this.socket.on('data', (data) => {
        this.onMessage('data', data);
      });

      // 接收监测井数据
      this.socket.on('well_data', (data) => {
        this.onMessage('well_data', data);
      });

      // 接收污染数据
      this.socket.on('pollution_data', (data) => {
        this.onMessage('pollution_data', data);
      });

      // 接收溯源数据
      this.socket.on('tracing_result', (data) => {
        this.onMessage('tracing_result', data);
      });

      // 通用消息
      this.socket.on('message', (data) => {
        this.onMessage('message', data);
      });

      // 兼容原生WebSocket（如果使用原生ws而不是socket.io）
      this.setupFallbackWebSocket();

    } catch (error) {
      console.error('[WebSocket] 连接异常:', error);
      this.onConnectError(error);
    }
  },

  /* ========================================
     设置原生WebSocket降级方案
     ======================================== */
  setupFallbackWebSocket() {
    try {
      // 如果socket.io不可用或立即失败，尝试原生WebSocket
      setTimeout(() => {
        if (!this.isConnected) {
          this.tryNativeWebSocket();
        }
      }, 6000);
    } catch (e) {
      // 静默失败
    }
  },

  tryNativeWebSocket() {
    try {
      if (typeof WebSocket === 'undefined') return;

      console.log('[WebSocket] 尝试原生WebSocket连接...');
      const nativeWs = new WebSocket(this.wsUrl);

      nativeWs.onopen = () => {
        this.isConnected = true;
        this.socket = {
          emit: (event, data) => {
            try {
              nativeWs.send(JSON.stringify({ event, data }));
            } catch (e) {}
          },
          on: () => {},
          disconnect: () => nativeWs.close()
        };
        this.onConnect();
      };

      nativeWs.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          this.onMessage(msg.event || 'data', msg.data || msg);
        } catch (e) {
          this.onMessage('data', event.data);
        }
      };

      nativeWs.onerror = () => {
        this.scheduleReconnect();
      };

      nativeWs.onclose = () => {
        if (this.isConnected) {
          this.isConnected = false;
          this.scheduleReconnect();
        }
      };

    } catch (error) {
      console.log('[WebSocket] 原生WebSocket也不可用，启用模拟模式');
      this.startMockDataMode();
    }
  },

  /* ========================================
     连接成功处理
     ======================================== */
  onConnect() {
    this.isConnected = true;
    this.reconnectAttempts = 0;
    this.updateStatus('connected', '已连接');

    // 发送订阅消息
    this.sendSubscribe();

    console.log('[WebSocket] 连接成功 ✓');
  },

  /* ========================================
     连接错误处理
     ======================================== */
  onConnectError(error) {
    console.warn('[WebSocket] 连接失败:', error?.message || error);
    this.updateStatus('error', '连接失败');

    // 启用模拟数据模式（中台服务不可用时）
    this.startMockDataMode();

    // 尝试重连
    this.scheduleReconnect();
  },

  /* ========================================
     断开连接处理
     ======================================== */
  onDisconnect(reason) {
    this.isConnected = false;
    this.updateStatus('error', '已断开');
    console.warn('[WebSocket] 连接断开:', reason);

    this.scheduleReconnect();
  },

  /* ========================================
     调度重连
     ======================================== */
  scheduleReconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.warn('[WebSocket] 已达最大重连次数，停止重连');
      return;
    }

    this.reconnectAttempts++;
    const delay = this.reconnectInterval * Math.pow(1.5, this.reconnectAttempts - 1);

    console.log(`[WebSocket] ${(delay / 1000).toFixed(1)}秒后进行第${this.reconnectAttempts}次重连...`);

    setTimeout(() => {
      if (!this.isConnected) {
        this.connect();
      }
    }, delay);
  },

  /* ========================================
     发送订阅请求
     ======================================== */
  sendSubscribe() {
    if (!this.socket || !this.socket.emit) return;

    try {
      this.socket.emit('subscribe', {
        channels: ['well_data', 'pollution_data', 'alerts'],
        clientId: 'visualization_' + Date.now()
      });
    } catch (e) {
      console.warn('[WebSocket] 订阅失败:', e);
    }
  },

  /* ========================================
     发送消息
     ======================================== */
  send(event, data) {
    if (!this.socket || !this.socket.emit) {
      console.warn('[WebSocket] 未连接，消息未发送');
      return false;
    }

    try {
      this.socket.emit(event, data);
      return true;
    } catch (e) {
      console.error('[WebSocket] 发送失败:', e);
      return false;
    }
  },

  /* ========================================
     接收消息处理
     ======================================== */
  onMessage(event, data) {
    // 调用对应事件的处理器
    const handler = this.messageHandlers[event];
    if (handler) {
      try {
        handler(data, event);
      } catch (e) {
        console.error(`[WebSocket] 处理消息事件${event}时出错:`, e);
      }
    } else {
      console.log(`[WebSocket] 收到未处理的消息 [${event}]:`, data);
    }
  },

  /* ========================================
     注册消息处理器
     ======================================== */
  on(event, handler) {
    this.messageHandlers[event] = handler;
  },

  /* ========================================
     注册默认消息处理器
     ======================================== */
  registerDefaultHandlers() {
    // 监测井数据
    this.on('well_data', (data) => {
      console.log('[WebSocket] 收到监测井数据:', data);
      if (this.app && this.app.monitoringWells) {
        if (Array.isArray(data)) {
          data.forEach(d => this.app.monitoringWells.receiveRealtimeData(d));
        } else {
          this.app.monitoringWells.receiveRealtimeData(data);
        }
      }
    });

    // 污染数据
    this.on('pollution_data', (data) => {
      console.log('[WebSocket] 收到污染数据:', data);
      if (this.app && this.app.pollutionRenderer && data.currentTime !== undefined) {
        this.app.state.currentTime = data.currentTime;
        this.app.pollutionRenderer.updateTime(data.currentTime);
        if (ControlsManager) ControlsManager.updateTimelineUI();
      }
    });

    // 溯源结果
    this.on('tracing_result', (data) => {
      console.log('[WebSocket] 收到溯源结果:', data);
      if (this.app && this.app.sourceTracing && data.points) {
        this.app.sourceTracing.visualizeTracePath(data, data.wellId || 'remote');
      }
    });

    // 告警
    this.on('alert', (data) => {
      console.warn('[WebSocket] 收到告警:', data);
      // 可以在这里添加告警弹窗
    });
  },

  /* ========================================
     更新连接状态UI
     ======================================== */
  updateStatus(state, text) {
    const statusEl = document.getElementById('connection-status');
    if (!statusEl) return;

    const dot = statusEl.querySelector('.status-dot');
    const textEl = statusEl.querySelector('.status-text');

    if (dot) {
      dot.className = 'status-dot';
      if (state === 'connected') dot.classList.add('connected');
      if (state === 'error') dot.classList.add('error');
    }

    if (textEl) {
      textEl.textContent = text;
    }
  },

  /* ========================================
     模拟数据模式（中台不可用时使用）
     ======================================== */
  startMockDataMode() {
    if (this._mockModeStarted) return;
    this._mockModeStarted = true;

    console.log('[WebSocket] 进入模拟数据模式（中台服务不可用）');
    this.updateStatus('connected', '模拟模式');

    // 模拟每隔一段时间推送监测井数据
    setInterval(() => {
      if (!this.app || !this.app.monitoringWells) return;

      const wellIds = this.app.monitoringWells.getWellIds();
      if (!wellIds || wellIds.length === 0) return;

      // 随机选一口井模拟数据波动
      const randomWellId = wellIds[Math.floor(Math.random() * wellIds.length)];
      const mockData = {
        wellId: randomWellId,
        concentration: Math.random() * 80,
        ph: 6.5 + Math.random() * 1.5,
        temperature: 13 + Math.random() * 4
      };

      this.onMessage('well_data', mockData);
    }, 5000);
  },

  /* ========================================
     手动关闭连接
     ======================================== */
  disconnect() {
    if (this.socket && this.socket.disconnect) {
      this.socket.disconnect();
    }
    this.isConnected = false;
    this.updateStatus('error', '已关闭');
    console.log('[WebSocket] 连接已手动关闭');
  }
};
