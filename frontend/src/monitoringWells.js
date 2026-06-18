/* ========================================
   地下水污染可视化系统 - 监测井模块
   功能：监测井3D标注与实时数据显示，点击查看详情
   ======================================== */

const MonitoringWells = {
  // 场景引用
  scene: null,
  // 配置
  config: null,
  // 相机
  camera: null,
  // 渲染器
  renderer: null,
  // 监测井组
  wellGroup: null,
  // 所有监测井数据
  wells: [],
  // 射线拾取器
  raycaster: null,
  // 鼠标坐标
  mouse: null,
  // 当前选中的井
  selectedWell: null,
  // 井的点击对象列表（供拾取）
  pickableObjects: [],

  /* ========================================
     初始化监测井模块
     ======================================== */
  init(scene, config, camera, renderer) {
    this.scene = scene;
    this.config = config;
    this.camera = camera;
    this.renderer = renderer;

    // 创建监测井组
    this.wellGroup = new THREE.Group();
    this.wellGroup.name = 'monitoringWells';
    this.scene.add(this.wellGroup);

    // 初始化射线拾取器
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();

    // 创建模拟监测井数据
    this.generateMockWells();

    // 渲染所有监测井
    this.renderWells();

    // 注册点击事件
    this.registerEvents();

    // 更新UI数据
    this.updateWellSelectUI();
    document.getElementById('well-count').textContent = this.wells.length;

    console.log('[监测井] 初始化完成, 共', this.wells.length, '口监测井');
  },

  /* ========================================
     生成模拟监测井数据（8口井分布在区域内）
     ======================================== */
  generateMockWells() {
    const { width, depth } = this.config.areaSize;

    // 8口监测井的位置（均匀分布）
    const wellPositions = [
      { id: 'MW-01', x: 15, y: 15, depth: 45 },
      { id: 'MW-02', x: 50, y: 10, depth: 40 },
      { id: 'MW-03', x: 85, y: 15, depth: 35 },
      { id: 'MW-04', x: 20, y: 50, depth: 48 },
      { id: 'MW-05', x: 50, y: 50, depth: 50 },
      { id: 'MW-06', x: 80, y: 50, depth: 42 },
      { id: 'MW-07', x: 25, y: 85, depth: 38 },
      { id: 'MW-08', x: 70, y: 85, depth: 46 }
    ];

    wellPositions.forEach(wp => {
      this.wells.push({
        id: wp.id,
        x: wp.x,                // X坐标 (米)
        y: wp.y,                // Y坐标 (米)
        z: 0,                   // 地面高度
        depth: wp.depth,        // 井深 (米)
        // 实时监测数据
        data: {
          concentration: 0,     // 污染物浓度 (mg/L)
          ph: 7.0 + Math.random() * 0.6 - 0.3,  // pH值
          temperature: 14 + Math.random() * 3,   // 温度 (℃)
          waterLevel: wp.depth - 3 - Math.random() * 5,  // 水位
          updateTime: new Date()
        },
        // 3D对象引用
        objects: null
      });
    });

    // 初始计算各井的浓度（基于到污染源的距离）
    this.updateWellConcentrations();
  },

  /* ========================================
     渲染所有监测井
     ======================================== */
  renderWells() {
    this.wells.forEach(well => {
      well.objects = this.createWellMesh(well);
      this.wellGroup.add(well.objects.root);
      this.pickableObjects.push(well.objects.collider);
    });
  },

  /* ========================================
     创建单个监测井的3D模型
     ======================================== */
  createWellMesh(well) {
    const root = new THREE.Group();
    root.name = 'well_' + well.id;
    root.position.set(well.x, 0, well.y);

    // 1. 井管（从地面到井底的圆柱）
    const pipeHeight = well.depth;
    const pipeGeo = new THREE.CylinderGeometry(0.3, 0.3, pipeHeight, 16);
    // 半透明井管
    const pipeMat = new THREE.MeshPhongMaterial({
      color: 0x607d8b,
      transparent: true,
      opacity: 0.6,
      shininess: 80
    });
    const pipe = new THREE.Mesh(pipeGeo, pipeMat);
    pipe.position.y = -pipeHeight / 2;
    root.add(pipe);

    // 2. 井内水位指示（动态高度）
    const waterHeight = Math.max(0.1, well.depth - Math.abs(well.data.waterLevel));
    const waterGeo = new THREE.CylinderGeometry(0.22, 0.22, waterHeight, 16);
    const waterMat = new THREE.MeshPhongMaterial({
      color: 0x00bcd4,
      transparent: true,
      opacity: 0.7,
      shininess: 100
    });
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.y = -waterHeight / 2;
    water.name = 'wellWater_' + well.id;
    root.add(water);

    // 3. 井口保护装置
    const capGeo = new THREE.CylinderGeometry(0.8, 1.0, 0.6, 16);
    const capMat = new THREE.MeshPhongMaterial({
      color: 0x37474f,
      shininess: 60
    });
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.y = 0.3;
    cap.castShadow = true;
    root.add(cap);

    // 4. 井盖（红色警示）
    const lidGeo = new THREE.CylinderGeometry(0.6, 0.6, 0.15, 16);
    const lidMat = new THREE.MeshPhongMaterial({
      color: 0xd32f2f,
      shininess: 80
    });
    const lid = new THREE.Mesh(lidGeo, lidMat);
    lid.position.y = 0.65;
    root.add(lid);

    // 5. 浓度指示球（根据浓度变色）
    const indicatorGeo = new THREE.SphereGeometry(0.5, 24, 24);
    const indicatorMat = new THREE.MeshBasicMaterial({
      color: this.getConcentrationColor(well.data.concentration),
      transparent: true,
      opacity: 0.85
    });
    const indicator = new THREE.Mesh(indicatorGeo, indicatorMat);
    indicator.position.y = 2.5;
    indicator.name = 'wellIndicator_' + well.id;
    root.add(indicator);

    // 6. 发光环
    const ringGeo = new THREE.TorusGeometry(0.7, 0.08, 16, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: this.getConcentrationColor(well.data.concentration),
      transparent: true,
      opacity: 0.6
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 2.5;
    ring.name = 'wellRing_' + well.id;
    root.add(ring);

    // 7. 井号标签
    const label = this.createWellLabel(well.id, well.data.concentration);
    label.position.y = 4.5;
    label.name = 'wellLabel_' + well.id;
    root.add(label);

    // 8. 碰撞检测用球体（比可视区域大，方便点击）
    const colliderGeo = new THREE.SphereGeometry(2, 16, 16);
    const colliderMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      visible: false,
      transparent: true,
      opacity: 0
    });
    const collider = new THREE.Mesh(colliderGeo, colliderMat);
    collider.position.y = 2;
    collider.userData = { wellId: well.id, isCollider: true };
    root.add(collider);

    return {
      root,
      pipe,
      water,
      indicator,
      ring,
      label,
      collider
    };
  },

  /* ========================================
     创建监测井标签（井号+浓度）
     ======================================== */
  createWellLabel(wellId, concentration) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = 384;
    canvas.height = 128;

    // 半透明背景
    ctx.fillStyle = 'rgba(17, 24, 39, 0.85)';
    this.roundRect(ctx, 0, 0, canvas.width, canvas.height, 16);
    ctx.fill();

    // 井号
    ctx.font = 'bold 36px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(wellId, canvas.width / 2, 36);

    // 浓度颜色
    const color = this.getConcentrationColorHex(concentration);
    ctx.font = '28px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = color;
    ctx.fillText(`${concentration.toFixed(1)} mg/L`, canvas.width / 2, 88);

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;

    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false
    });

    const sprite = new THREE.Sprite(material);
    sprite.scale.set(8, 2.7, 1);
    return sprite;
  },

  /* ========================================
     圆角矩形辅助函数
     ======================================== */
  roundRect(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  },

  /* ========================================
     根据浓度获取颜色（Three.js Color）
     ======================================== */
  getConcentrationColor(concentration) {
    if (concentration < 10) {
      return 0x2196f3;  // 蓝色 - 正常
    } else if (concentration < 30) {
      return 0x4caf50;  // 绿色 - 轻度
    } else if (concentration < 60) {
      return 0xffeb3b;  // 黄色 - 中度
    } else if (concentration < 80) {
      return 0xff9800;  // 橙色 - 较高
    } else {
      return 0xf44336;  // 红色 - 严重
    }
  },

  /* ========================================
     根据浓度获取颜色（CSS Hex）
     ======================================== */
  getConcentrationColorHex(concentration) {
    if (concentration < 10) {
      return '#2196f3';
    } else if (concentration < 30) {
      return '#4caf50';
    } else if (concentration < 60) {
      return '#ffeb3b';
    } else if (concentration < 80) {
      return '#ff9800';
    } else {
      return '#f44336';
    }
  },

  /* ========================================
     注册点击事件
     ======================================== */
  registerEvents() {
    const canvas = this.renderer.domElement;

    // 鼠标点击事件
    canvas.addEventListener('click', (event) => this.onClick(event));

    // 鼠标悬停（改变光标样式）
    canvas.addEventListener('pointermove', (event) => this.onPointerMove(event));
  },

  /* ========================================
     点击事件处理
     ======================================== */
  onClick(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.mouse, this.camera);
    const intersects = this.raycaster.intersectObjects(this.pickableObjects, false);

    if (intersects.length > 0) {
      const hit = intersects[0].object;
      const wellId = hit.userData.wellId;
      if (wellId) {
        this.showWellDetail(wellId);
      }
    }
  },

  /* ========================================
     悬停事件处理
     ======================================== */
  onPointerMove(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.mouse, this.camera);
    const intersects = this.raycaster.intersectObjects(this.pickableObjects, false);

    const canvas = this.renderer.domElement;
    canvas.style.cursor = intersects.length > 0 ? 'pointer' : 'grab';
  },

  /* ========================================
     显示监测井详情弹窗
     ======================================== */
  showWellDetail(wellId) {
    const well = this.wells.find(w => w.id === wellId);
    if (!well) return;

    this.selectedWell = well;

    // 更新弹窗内容
    document.getElementById('popup-title').textContent = `监测井 ${well.id} 详情`;
    document.getElementById('well-id').textContent = well.id;
    document.getElementById('well-position').textContent = `(${well.x.toFixed(0)}, ${well.y.toFixed(0)})`;
    document.getElementById('well-depth').textContent = `${well.depth.toFixed(1)} 米`;

    // 浓度带颜色
    const concSpan = document.getElementById('well-concentration');
    concSpan.textContent = `${well.data.concentration.toFixed(2)} mg/L`;
    concSpan.style.color = this.getConcentrationColorHex(well.data.concentration);

    document.getElementById('well-ph').textContent = well.data.ph.toFixed(2);
    document.getElementById('well-temperature').textContent = `${well.data.temperature.toFixed(1)} ℃`;
    document.getElementById('well-updatetime').textContent = well.data.updateTime.toLocaleString('zh-CN');

    // 显示弹窗
    const popup = document.getElementById('well-popup');
    popup.classList.remove('hidden');

    console.log('[监测井] 查看详情:', well.id, well.data);
  },

  /* ========================================
     更新井浓度数据（基于污染源距离动态计算）
     ======================================== */
  updateWellConcentrations() {
    if (!GroundwaterApp.pollutionRenderer) return;

    this.wells.forEach(well => {
      // 用井底部附近的浓度值（取中间深度）
      const sampleDepth = -well.depth * 0.6;
      const conc = GroundwaterApp.pollutionRenderer.getConcentrationAt(
        well.x,
        well.y,
        sampleDepth
      );

      // 加入随机波动模拟真实传感器
      const noise = (Math.random() - 0.5) * 2;
      well.data.concentration = Math.max(0, conc + noise) * 15;

      // pH值随浓度变化（酸化）
      well.data.ph = Math.max(5.5, 7.2 - well.data.concentration * 0.012);
      // 温度微小变化
      well.data.temperature = 15 + Math.sin(Date.now() / 50000) * 0.8 + Math.random() * 0.2;
      // 更新时间
      well.data.updateTime = new Date();
    });
  },

  /* ========================================
     更新监测井视觉效果（指示器颜色、标签等）
     ======================================== */
  updateWellVisuals() {
    this.wells.forEach(well => {
      if (!well.objects) return;

      const color = this.getConcentrationColor(well.data.concentration);

      // 更新指示球颜色
      if (well.objects.indicator) {
        well.objects.indicator.material.color.setHex(color);
        // 高浓度时闪烁（通过透明度过渡实现）
        if (well.data.concentration > 60) {
          well.objects.indicator.material.opacity = 0.6 + Math.sin(Date.now() / 200) * 0.3;
        } else {
          well.objects.indicator.material.opacity = 0.85;
        }
      }

      // 更新光环颜色和缩放
      if (well.objects.ring) {
        well.objects.ring.material.color.setHex(color);
        const scale = 1 + Math.sin(Date.now() / 400) * 0.15 + (well.data.concentration / 100) * 0.3;
        well.objects.ring.scale.setScalar(scale);
      }

      // 更新标签（每20帧更新一次避免性能问题）
      if (Math.random() < 0.05) {
        well.objects.root.remove(well.objects.label);
        well.objects.label = this.createWellLabel(well.id, well.data.concentration);
        well.objects.label.position.y = 4.5;
        well.objects.label.name = 'wellLabel_' + well.id;
        well.objects.root.add(well.objects.label);
      }
    });
  },

  /* ========================================
     每帧更新
     ======================================== */
  update(delta, elapsed) {
    // 每0.5秒更新一次数据
    if (Math.floor(elapsed * 2) !== this._lastUpdateTick) {
      this._lastUpdateTick = Math.floor(elapsed * 2);
      this.updateWellConcentrations();
    }

    // 每帧更新视觉
    this.updateWellVisuals();
  },

  /* ========================================
     根据井号获取井对象
     ======================================== */
  getWellById(wellId) {
    return this.wells.find(w => w.id === wellId);
  },

  /* ========================================
     获取所有井ID列表
     ======================================== */
  getWellIds() {
    return this.wells.map(w => w.id);
  },

  /* ========================================
     更新下拉选择框
     ======================================== */
  updateWellSelectUI() {
    const select = document.getElementById('well-select');
    this.wells.forEach(well => {
      const option = document.createElement('option');
      option.value = well.id;
      option.textContent = `${well.id} - (${well.x}, ${well.y})`;
      select.appendChild(option);
    });
  },

  /* ========================================
     设置可见性
     ======================================== */
  setVisible(visible) {
    if (this.wellGroup) {
      this.wellGroup.visible = visible;
    }
  },

  /* ========================================
     接收WebSocket实时数据
     ======================================== */
  receiveRealtimeData(data) {
    if (!data.wellId) return;
    const well = this.getWellById(data.wellId);
    if (!well) return;

    if (data.concentration !== undefined) well.data.concentration = data.concentration;
    if (data.ph !== undefined) well.data.ph = data.ph;
    if (data.temperature !== undefined) well.data.temperature = data.temperature;
    well.data.updateTime = new Date();

    console.log('[监测井] 实时数据更新:', data.wellId, data);
  }
};
