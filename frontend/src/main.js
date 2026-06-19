/* ========================================
   地下水污染可视化系统 - 主入口文件
   功能：初始化Three.js场景、相机、灯光、轨道控制器
   ======================================== */

// 全局命名空间
const GroundwaterApp = {};

// 场景初始化配置
GroundwaterApp.config = {
  // 模拟区域尺寸
  areaSize: { width: 100, height: 100, depth: 50 },
  // 初始视角
  initialView: {
    perspective: { x: 120, y: 100, z: 120 },
    top: { x: 0, y: 200, z: 0.01 },
    side: { x: 200, y: 0, z: 0.01 }
  }
};

// 全局对象
GroundwaterApp.scene = null;
GroundwaterApp.camera = null;
GroundwaterApp.renderer = null;
GroundwaterApp.controls = null;
GroundwaterApp.clock = null;

// 模块引用
GroundwaterApp.geologyRenderer = null;
GroundwaterApp.pollutionRenderer = null;
GroundwaterApp.monitoringWells = null;
GroundwaterApp.sourceTracing = null;

// 状态管理
GroundwaterApp.state = {
  currentView: 'perspective',
  currentTime: 0,           // 当前模拟天数
  isPlaying: false,         // 是否正在播放
  playSpeed: 1,             // 播放速度
  pollutionSource: {        // 污染源配置
    x: 50,
    y: 50,
    z: -10,
    intensity: 100
  },
  showGeology: true,
  showPollution: true,
  showWells: true,
  showGrid: true
};

// FPS统计
GroundwaterApp.fps = {
  lastTime: performance.now(),
  frameCount: 0,
  value: 0
};

/* ========================================
   初始化场景
   ======================================== */
GroundwaterApp.initScene = function() {
  const canvas = document.getElementById('three-canvas');
  const container = document.getElementById('scene-container');
  const width = container.clientWidth;
  const height = container.clientHeight;

  // 创建场景
  this.scene = new THREE.Scene();
  this.scene.background = new THREE.Color(0x050810);
  this.scene.fog = new THREE.FogExp2(0x050810, 0.003);

  // 创建透视相机
  this.camera = new THREE.PerspectiveCamera(
    50,
    width / height,
    0.1,
    2000
  );
  // 初始设置相机位置（暂不使用Tween，因为controls还未创建）
  const initView = this.config.initialView.perspective;
  this.camera.position.set(initView.x, initView.y, initView.z);
  this.camera.lookAt(50, -10, 50);

  // 创建WebGL渲染器
  this.renderer = new THREE.WebGLRenderer({
    canvas: canvas,
    antialias: true,
    alpha: true
  });
  this.renderer.setSize(width, height);
  this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  this.renderer.shadowMap.enabled = true;
  this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
  this.renderer.toneMappingExposure = 1.2;

  // 创建轨道控制器
  this.controls = new THREE.OrbitControls(this.camera, this.renderer.domElement);
  this.controls.enableDamping = true;
  this.controls.dampingFactor = 0.08;
  this.controls.screenSpacePanning = false;
  this.controls.minDistance = 20;
  this.controls.maxDistance = 500;
  this.controls.maxPolarAngle = Math.PI * 0.85;
  this.controls.target.set(50, -10, 50);

  // 创建时钟
  this.clock = new THREE.Clock();
};

/* ========================================
   设置相机视角
   @param {string} view - 视角类型：perspective/top/side
   ======================================== */
GroundwaterApp.setCameraView = function(view) {
  const viewConfig = this.config.initialView[view];
  if (!viewConfig) return;

  this.state.currentView = view;

  // 使用Tween.js平滑过渡
  const target = new THREE.Vector3(viewConfig.x, viewConfig.y, viewConfig.z);
  const lookAtTarget = new THREE.Vector3(50, -10, 50);

  if (view === 'top') {
    lookAtTarget.set(50, -25, 50);
  } else if (view === 'side') {
    lookAtTarget.set(50, -10, 50);
  }

  new TWEEN.Tween(this.camera.position)
    .to({ x: target.x, y: target.y, z: target.z }, 1500)
    .easing(TWEEN.Easing.Cubic.InOut)
    .start();

  new TWEEN.Tween(this.controls.target)
    .to({ x: lookAtTarget.x, y: lookAtTarget.y, z: lookAtTarget.z }, 1500)
    .easing(TWEEN.Easing.Cubic.InOut)
    .start();

  // 更新按钮状态
  document.querySelectorAll('.view-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
};

/* ========================================
   初始化灯光系统
   ======================================== */
GroundwaterApp.initLights = function() {
  // 环境光 - 提供基础照明
  const ambientLight = new THREE.AmbientLight(0x405060, 0.6);
  this.scene.add(ambientLight);

  // 主方向光 - 模拟太阳光
  const directionalLight = new THREE.DirectionalLight(0xffffff, 0.9);
  directionalLight.position.set(80, 120, 60);
  directionalLight.castShadow = true;
  directionalLight.shadow.mapSize.width = 2048;
  directionalLight.shadow.mapSize.height = 2048;
  directionalLight.shadow.camera.near = 0.5;
  directionalLight.shadow.camera.far = 500;
  directionalLight.shadow.camera.left = -150;
  directionalLight.shadow.camera.right = 150;
  directionalLight.shadow.camera.top = 150;
  directionalLight.shadow.camera.bottom = -150;
  this.scene.add(directionalLight);

  // 补充光1 - 蓝色调补光
  const fillLight1 = new THREE.DirectionalLight(0x4fc3f7, 0.3);
  fillLight1.position.set(-60, 40, -40);
  this.scene.add(fillLight1);

  // 补充光2 - 暖调补光
  const fillLight2 = new THREE.PointLight(0xffa726, 0.4, 200);
  fillLight2.position.set(0, 60, 100);
  this.scene.add(fillLight2);

  // 半球光 - 天空和地面反射光
  const hemisphereLight = new THREE.HemisphereLight(0x4488ff, 0x004422, 0.3);
  this.scene.add(hemisphereLight);
};

/* ========================================
   初始化辅助元素（坐标轴、网格等）
   ======================================== */
GroundwaterApp.initHelpers = function() {
  // 地面网格
  const gridHelper = new THREE.GridHelper(120, 40, 0x2a3548, 0x1a2332);
  gridHelper.position.y = -0.01;
  gridHelper.name = 'gridHelper';
  this.scene.add(gridHelper);

  // 区域边界框
  const boxGeometry = new THREE.BoxGeometry(100, 50, 100);
  const boxEdges = new THREE.EdgesGeometry(boxGeometry);
  const boxLine = new THREE.LineSegments(
    boxEdges,
    new THREE.LineBasicMaterial({ color: 0x4fc3f7, transparent: true, opacity: 0.3 })
  );
  boxLine.position.set(50, -25, 50);
  boxLine.name = 'boundingBox';
  this.scene.add(boxLine);

  // 坐标标注（地面四角）
  const cornerLabels = [
    { x: 0, z: 0, text: '(0, 0)' },
    { x: 100, z: 0, text: '(100, 0)' },
    { x: 0, z: 100, text: '(0, 100)' },
    { x: 100, z: 100, text: '(100, 100)' }
  ];

  cornerLabels.forEach(label => {
    const sprite = this.createTextSprite(label.text, 0x78909c, 32);
    sprite.position.set(label.x, 0.2, label.z);
    this.scene.add(sprite);
  });
};

/* ========================================
   创建文字精灵（用于标注）
   @param {string} text - 文字内容
   @param {number} color - 颜色
   @param {number} fontSize - 字号
   ======================================== */
GroundwaterApp.createTextSprite = function(text, color = 0xffffff, fontSize = 48) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  canvas.width = 512;
  canvas.height = 128;

  context.fillStyle = 'transparent';
  context.fillRect(0, 0, canvas.width, canvas.height);

  context.font = `bold ${fontSize}px "Microsoft YaHei", sans-serif`;
  context.fillStyle = '#' + color.toString(16).padStart(6, '0');
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, canvas.width / 2, canvas.height / 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;

  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false
  });

  const sprite = new THREE.Sprite(material);
  sprite.scale.set(8, 2, 1);
  return sprite;
};

/* ========================================
   初始化所有子模块
   ======================================== */
GroundwaterApp.initModules = function() {
  // 初始化地质结构渲染器
  this.geologyRenderer = Object.create(GeologyRenderer);
  this.geologyRenderer.init(this.scene, this.config);

  // 初始化污染物热力图渲染器
  this.pollutionRenderer = Object.create(PollutionRenderer);
  this.pollutionRenderer.init(this.scene, this.config, this.state.pollutionSource);

  // 初始化监测井系统
  this.monitoringWells = Object.create(MonitoringWells);
  this.monitoringWells.init(this.scene, this.config, this.camera, this.renderer);

  // 初始化溯源路径系统
  this.sourceTracing = Object.create(SourceTracing);
  this.sourceTracing.init(this.scene, this.config);

  // 初始化WebSocket连接
  WebSocketManager.init(this);

  // 初始化控制面板
  ControlsManager.init(this);
};

/* ========================================
   动画循环
   ======================================== */
GroundwaterApp.animate = function() {
  requestAnimationFrame(() => this.animate());

  const delta = this.clock.getDelta();
  const elapsed = this.clock.getElapsedTime();

  // 更新Tween动画
  TWEEN.update();

  // 更新控制器阻尼
  this.controls.update();

  // 播放时间轴
  if (this.state.isPlaying) {
    this.state.currentTime += delta * this.state.playSpeed * 5;
    if (this.state.currentTime >= 365) {
      this.state.currentTime = 365;
      this.state.isPlaying = false;
      document.getElementById('play-btn').textContent = '▶ 播放';
    }
    ControlsManager.updateTimelineUI();
    // 更新污染物浓度
    this.pollutionRenderer.updateTime(this.state.currentTime);
  }

  // 更新监测井（如果有动画）
  if (this.monitoringWells && this.monitoringWells.update) {
    this.monitoringWells.update(delta, elapsed);
  }

  // 更新溯源粒子动画
  if (this.sourceTracing && this.sourceTracing.update) {
    this.sourceTracing.update(delta, elapsed);
  }

  // 更新FPS
  this.updateFPS();

  // 渲染场景
  this.renderer.render(this.scene, this.camera);
};

/* ========================================
   更新FPS显示
   ======================================== */
GroundwaterApp.updateFPS = function() {
  this.fps.frameCount++;
  const now = performance.now();
  const elapsed = now - this.fps.lastTime;

  if (elapsed >= 1000) {
    this.fps.value = Math.round((this.fps.frameCount * 1000) / elapsed);
    document.getElementById('fps-value').textContent = this.fps.value + ' FPS';
    this.fps.lastTime = now;
    this.fps.frameCount = 0;
  }
};

/* ========================================
   窗口大小变化处理
   ======================================== */
GroundwaterApp.onWindowResize = function() {
  const container = document.getElementById('scene-container');
  const width = container.clientWidth;
  const height = container.clientHeight;

  this.camera.aspect = width / height;
  this.camera.updateProjectionMatrix();

  this.renderer.setSize(width, height);
};

/* ========================================
   设置显示层可见性
   @param {string} layer - 层名称
   @param {boolean} visible - 是否可见
   ======================================== */
GroundwaterApp.setLayerVisible = function(layer, visible) {
  switch (layer) {
    case 'geology':
      this.state.showGeology = visible;
      this.geologyRenderer.setVisible(visible);
      break;
    case 'pollution':
      this.state.showPollution = visible;
      this.pollutionRenderer.setVisible(visible);
      break;
    case 'wells':
      this.state.showWells = visible;
      this.monitoringWells.setVisible(visible);
      break;
    case 'grid':
      this.state.showGrid = visible;
      const grid = this.scene.getObjectByName('gridHelper');
      const box = this.scene.getObjectByName('boundingBox');
      if (grid) grid.visible = visible;
      if (box) box.visible = visible;
      break;
  }
};

/* ========================================
   应用污染源设置
   ======================================== */
GroundwaterApp.applyPollutionSource = function() {
  this.pollutionRenderer.updateSource(this.state.pollutionSource);
  console.log('[主程序] 污染源已更新:', this.state.pollutionSource);
};

/* ========================================
   Toast提示工具
   ======================================== */
GroundwaterApp.showToast = function(message, type = 'info', duration = 3500) {
  if (!document.querySelector('.toast-container')) {
    const c = document.createElement('div');
    c.className = 'toast-container';
    document.body.appendChild(c);
  }
  const container = document.querySelector('.toast-container');
  const toast = document.createElement('div');
  toast.className = 'toast ' + type;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.transition = 'all 0.3s';
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(50px)';
    setTimeout(() => toast.remove(), 300);
  }, duration);
};

/* ========================================
   应用程序启动入口
   ======================================== */
window.addEventListener('DOMContentLoaded', () => {
  console.log('========================================');
  console.log('  地下水污染三维可视化系统启动中...');
  console.log('========================================');

  try {
    // 初始化各组件
    GroundwaterApp.initScene();
    GroundwaterApp.initLights();
    GroundwaterApp.initHelpers();
    GroundwaterApp.initModules();

    // 注册窗口大小变化事件
    window.addEventListener('resize', () => GroundwaterApp.onWindowResize());

    // 启动渲染循环
    GroundwaterApp.animate();

    console.log('[主程序] 系统初始化成功！');
  } catch (error) {
    console.error('[主程序] 初始化失败:', error);
    alert('系统初始化失败: ' + error.message);
  }
});
