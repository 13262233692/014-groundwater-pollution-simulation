/* ========================================
   地下水污染可视化系统 - 控制面板模块
   功能：UI控制面板交互：污染源位置设置、时间轴播放、视角切换、溯源按钮
   ======================================== */

const ControlsManager = {
  // 应用引用
  app: null,

  /* ========================================
     初始化控制面板
     ======================================== */
  init(app) {
    this.app = app;

    // 绑定所有控件事件
    this.bindViewControls();       // 视角切换
    this.bindSourceControls();     // 污染源设置
    this.bindTimelineControls();   // 时间轴控制
    this.bindTracingControls();    // 溯源控制
    this.bindDisplayOptions();     // 显示选项
    this.bindPopupControls();      // 弹窗控制

    console.log('[控制面板] 初始化完成');
  },

  /* ========================================
     绑定视角切换按钮
     ======================================== */
  bindViewControls() {
    const buttons = document.querySelectorAll('.view-btn');
    buttons.forEach(btn => {
      btn.addEventListener('click', () => {
        const view = btn.dataset.view;
        this.app.setCameraView(view);
      });
    });

    // 默认选中透视图
    const defaultBtn = document.querySelector('.view-btn[data-view="perspective"]');
    if (defaultBtn) defaultBtn.classList.add('active');
  },

  /* ========================================
     绑定污染源设置控件
     ======================================== */
  bindSourceControls() {
    // X坐标滑块
    const sliderX = document.getElementById('source-x');
    const valueX = document.getElementById('source-x-value');
    sliderX.addEventListener('input', (e) => {
      const val = parseInt(e.target.value);
      valueX.textContent = val;
      this.app.state.pollutionSource.x = val;
    });

    // Y坐标滑块
    const sliderY = document.getElementById('source-y');
    const valueY = document.getElementById('source-y-value');
    sliderY.addEventListener('input', (e) => {
      const val = parseInt(e.target.value);
      valueY.textContent = val;
      this.app.state.pollutionSource.y = val;
    });

    // 深度滑块
    const sliderZ = document.getElementById('source-z');
    const valueZ = document.getElementById('source-z-value');
    sliderZ.addEventListener('input', (e) => {
      const val = parseInt(e.target.value);
      valueZ.textContent = val;
      this.app.state.pollutionSource.z = val;
    });

    // 污染强度滑块
    const sliderInt = document.getElementById('source-intensity');
    const valueInt = document.getElementById('source-intensity-value');
    sliderInt.addEventListener('input', (e) => {
      const val = parseInt(e.target.value);
      valueInt.textContent = val;
      this.app.state.pollutionSource.intensity = val;
    });

    // 应用污染源按钮
    const applyBtn = document.getElementById('apply-source-btn');
    applyBtn.addEventListener('click', () => {
      this.applyPollutionSource();
    });
  },

  /* ========================================
     应用污染源设置（调用API+更新3D场景）
     ======================================== */
  async applyPollutionSource() {
    const source = this.app.state.pollutionSource;
    console.log('[控制面板] 应用污染源:', source);

    // 更新3D场景
    this.app.applyPollutionSource();

    // 同时调用中台API（如果可用）
    try {
      await API.updatePollutionSource({
        x: source.x,
        y: source.y,
        z: source.z,
        intensity: source.intensity
      });
    } catch (e) {
      // 静默失败
    }

    // 按钮反馈
    const btn = document.getElementById('apply-source-btn');
    const originalText = btn.textContent;
    btn.textContent = '✓ 已应用';
    btn.style.background = 'linear-gradient(135deg, #388e3c 0%, #1b5e20 100%)';
    setTimeout(() => {
      btn.textContent = originalText;
      btn.style.background = '';
    }, 1500);
  },

  /* ========================================
     绑定时间轴控制
     ======================================== */
  bindTimelineControls() {
    // 时间轴滑块
    const timeline = document.getElementById('timeline');
    timeline.addEventListener('input', (e) => {
      const day = parseInt(e.target.value);
      this.app.state.currentTime = day;
      this.updateTimelineUI();
      this.app.pollutionRenderer.updateTime(day);
    });

    // 播放按钮
    const playBtn = document.getElementById('play-btn');
    playBtn.addEventListener('click', () => {
      if (!this.app.state.isPlaying) {
        this.app.state.isPlaying = true;
        playBtn.textContent = '⏸ 暂停中...';
        playBtn.style.background = 'linear-gradient(135deg, #f57c00 0%, #e65100 100%)';
      } else {
        this.app.state.isPlaying = false;
        playBtn.textContent = '▶ 播放';
        playBtn.style.background = '';
      }
    });

    // 暂停按钮
    const pauseBtn = document.getElementById('pause-btn');
    pauseBtn.addEventListener('click', () => {
      this.app.state.isPlaying = false;
      playBtn.textContent = '▶ 播放';
      playBtn.style.background = '';
    });

    // 重置按钮
    const resetBtn = document.getElementById('reset-btn');
    resetBtn.addEventListener('click', () => {
      this.app.state.currentTime = 0;
      this.app.state.isPlaying = false;
      playBtn.textContent = '▶ 播放';
      playBtn.style.background = '';
      timeline.value = 0;
      this.updateTimelineUI();
      this.app.pollutionRenderer.updateTime(0);
    });

    // 播放速度滑块
    const speedControl = document.getElementById('speed-control');
    const speedValue = document.getElementById('speed-value');
    speedControl.addEventListener('input', (e) => {
      const speed = parseInt(e.target.value);
      this.app.state.playSpeed = speed;
      speedValue.textContent = speed + 'x';
    });
  },

  /* ========================================
     更新时间轴UI
     ======================================== */
  updateTimelineUI() {
    const time = Math.floor(this.app.state.currentTime);
    document.getElementById('current-time').textContent = `第 ${time} 天`;
    const timeline = document.getElementById('timeline');
    if (timeline && document.activeElement !== timeline) {
      timeline.value = Math.min(time, 365);
    }
  },

  /* ========================================
     绑定溯源控制
     ======================================== */
  bindTracingControls() {
    // 开始溯源按钮
    const tracingBtn = document.getElementById('start-tracing-btn');
    tracingBtn.addEventListener('click', async () => {
      const select = document.getElementById('well-select');
      const wellId = select.value;

      if (!wellId) {
        alert('请先选择一口监测井');
        return;
      }

      // 按钮动画
      const originalText = tracingBtn.textContent;
      tracingBtn.textContent = '🔍 溯源中...';
      tracingBtn.disabled = true;
      tracingBtn.style.opacity = '0.7';

      try {
        await this.app.sourceTracing.startTracingFromWell(wellId);
      } finally {
        setTimeout(() => {
          tracingBtn.textContent = originalText;
          tracingBtn.disabled = false;
          tracingBtn.style.opacity = '1';
        }, 800);
      }
    });

    // 清除溯源路径按钮
    const clearBtn = document.getElementById('clear-tracing-btn');
    clearBtn.addEventListener('click', () => {
      this.app.sourceTracing.clearAllTracings();
    });
  },

  /* ========================================
     绑定显示选项
     ======================================== */
  bindDisplayOptions() {
    // 显示地质结构
    const geologyCheck = document.getElementById('show-geology');
    geologyCheck.addEventListener('change', (e) => {
      this.app.setLayerVisible('geology', e.target.checked);
    });

    // 显示污染物热力图
    const pollutionCheck = document.getElementById('show-pollution');
    pollutionCheck.addEventListener('change', (e) => {
      this.app.setLayerVisible('pollution', e.target.checked);
    });

    // 显示监测井
    const wellsCheck = document.getElementById('show-wells');
    wellsCheck.addEventListener('change', (e) => {
      this.app.setLayerVisible('wells', e.target.checked);
    });

    // 显示网格
    const gridCheck = document.getElementById('show-grid');
    gridCheck.addEventListener('change', (e) => {
      this.app.setLayerVisible('grid', e.target.checked);
    });
  },

  /* ========================================
     绑定弹窗控制
     ======================================== */
  bindPopupControls() {
    // 关闭按钮
    const closeBtn = document.getElementById('popup-close');
    closeBtn.addEventListener('click', () => {
      this.hideWellPopup();
    });

    // 点击场景外关闭（可选，默认点击关闭按钮）
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.hideWellPopup();
      }
    });
  },

  /* ========================================
     隐藏监测井弹窗
     ======================================== */
  hideWellPopup() {
    const popup = document.getElementById('well-popup');
    if (popup) popup.classList.add('hidden');
  },

  /* ========================================
     快捷方式：通过代码设置污染源
     ======================================== */
  setSourceUI(source) {
    document.getElementById('source-x').value = source.x;
    document.getElementById('source-x-value').textContent = source.x;
    document.getElementById('source-y').value = source.y;
    document.getElementById('source-y-value').textContent = source.y;
    document.getElementById('source-z').value = source.z;
    document.getElementById('source-z-value').textContent = source.z;
    document.getElementById('source-intensity').value = source.intensity;
    document.getElementById('source-intensity-value').textContent = source.intensity;
  },

  /* ========================================
     快捷方式：选中某个监测井（溯源下拉框）
     ======================================== */
  selectWell(wellId) {
    const select = document.getElementById('well-select');
    select.value = wellId;
  }
};
