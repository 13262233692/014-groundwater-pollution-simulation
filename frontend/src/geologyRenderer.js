/* ========================================
   地下水污染可视化系统 - 地质结构渲染模块
   功能：渲染多层透明地质结构（3-5层不同颜色透明度的土层）
   ======================================== */

const GeologyRenderer = {
  // 父场景引用
  scene: null,
  // 配置
  config: null,
  // 地质层组
  layerGroup: null,
  // 所有地质层数据
  layers: [],

  /* ========================================
     初始化地质渲染器
     ======================================== */
  init(scene, config) {
    this.scene = scene;
    this.config = config;

    // 创建地质层组
    this.layerGroup = new THREE.Group();
    this.layerGroup.name = 'geologyLayers';
    this.scene.add(this.layerGroup);

    // 创建地质层配置
    this.createLayerDefinitions();

    // 渲染地质层
    this.renderLayers();

    console.log('[地质渲染器] 初始化完成, 共', this.layers.length, '层');
  },

  /* ========================================
     创建地质层定义（5层不同类型的土层）
     ======================================== */
  createLayerDefinitions() {
    const areaW = this.config.areaSize.width;
    const areaH = this.config.areaSize.height;
    const areaD = this.config.areaSize.depth;

    // 每层的配置：名称、厚度、颜色、透明度、类型
    this.layers = [
      {
        name: '表层填土',
        top: 0,
        bottom: -5,
        thickness: 5,
        color: 0x8B7355,
        opacity: 0.35,
        type: 'fill',
        description: '人工填土层'
      },
      {
        name: '粉质粘土',
        top: -5,
        bottom: -15,
        thickness: 10,
        color: 0xCD853F,
        opacity: 0.30,
        type: 'clay',
        description: '粉质粘土层'
      },
      {
        name: '粉土',
        top: -15,
        bottom: -25,
        thickness: 10,
        color: 0xD2B48C,
        opacity: 0.30,
        type: 'silt',
        description: '粉土层'
      },
      {
        name: '砂层（含水层）',
        top: -25,
        bottom: -40,
        thickness: 15,
        color: 0xF4A460,
        opacity: 0.25,
        type: 'sand',
        description: '主要含水层-砂层'
      },
      {
        name: '粉质粘土（隔水层）',
        top: -40,
        bottom: -50,
        thickness: 10,
        color: 0x8B4513,
        opacity: 0.35,
        type: 'aquiclude',
        description: '隔水层-粉质粘土'
      }
    ];
  },

  /* ========================================
     渲染所有地质层
     ======================================== */
  renderLayers() {
    const areaW = this.config.areaSize.width;
    const areaD = this.config.areaSize.height;

    this.layers.forEach((layer, index) => {
      // 计算层的中心Y坐标（Three.js中Y向上）
      const centerY = (layer.top + layer.bottom) / 2;
      const height = Math.abs(layer.thickness);

      // 创建长方体几何体
      const geometry = new THREE.BoxGeometry(areaW, height, areaD);

      // 创建半透明材质
      const material = new THREE.MeshPhongMaterial({
        color: layer.color,
        transparent: true,
        opacity: layer.opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        shininess: 5,
        flatShading: false
      });

      // 创建网格
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(areaW / 2, centerY, areaD / 2);
      mesh.name = 'layer_' + index;
      mesh.userData = {
        type: 'geologyLayer',
        layerName: layer.name,
        layerData: layer,
        layerIndex: index
      };

      // 添加边缘线框，增强层次感
      const edgesGeometry = new THREE.EdgesGeometry(geometry);
      const edgesMaterial = new THREE.LineBasicMaterial({
        color: layer.color,
        transparent: true,
        opacity: layer.opacity * 2,
        linewidth: 1
      });
      const edges = new THREE.LineSegments(edgesGeometry, edgesMaterial);
      edges.position.copy(mesh.position);
      edges.name = 'layerEdge_' + index;

      // 添加到组
      this.layerGroup.add(mesh);
      this.layerGroup.add(edges);

      // 在每层顶面添加层名称标注（可选，非每层都加避免杂乱）
      if (index % 2 === 0) {
        const label = this.createLayerLabel(layer, areaW, areaD);
        this.layerGroup.add(label);
      }
    });

    // 添加岩层底部
    this.addBottomLayer(areaW, areaD);
  },

  /* ========================================
     添加模拟地下基岩底部
     ======================================== */
  addBottomLayer(width, depth) {
    const geometry = new THREE.BoxGeometry(width, 2, depth);
    const material = new THREE.MeshPhongMaterial({
      color: 0x4a4a4a,
      transparent: true,
      opacity: 0.6,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(width / 2, -51, depth / 2);
    mesh.name = 'bedrock';
    mesh.receiveShadow = true;
    this.layerGroup.add(mesh);
  },

  /* ========================================
     创建地质层名称标签
     ======================================== */
  createLayerLabel(layer, areaW, areaD) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = 512;
    canvas.height = 64;

    // 背景
    ctx.fillStyle = 'rgba(17, 24, 39, 0.8)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // 文字
    ctx.font = 'bold 24px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#' + layer.color.toString(16).padStart(6, '0');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${layer.name} (${layer.thickness}m)`, canvas.width / 2, canvas.height / 2);

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;

    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false
    });

    const sprite = new THREE.Sprite(material);
    sprite.position.set(10, (layer.top + layer.bottom) / 2, areaD - 5);
    sprite.scale.set(15, 2, 1);
    sprite.name = 'layerLabel';

    return sprite;
  },

  /* ========================================
     设置地质层可见性
     ======================================== */
  setVisible(visible) {
    if (this.layerGroup) {
      this.layerGroup.visible = visible;
    }
  },

  /* ========================================
     设置某一特定层的透明度（用于交互）
     ======================================== */
  setLayerOpacity(layerIndex, opacity) {
    const layer = this.layerGroup.getObjectByName('layer_' + layerIndex);
    const edge = this.layerGroup.getObjectByName('layerEdge_' + layerIndex);
    if (layer && layer.material) {
      layer.material.opacity = opacity;
    }
    if (edge && edge.material) {
      edge.material.opacity = opacity * 2;
    }
  },

  /* ========================================
     获取层高度信息（供其他模块使用）
     ======================================== */
  getLayerHeights() {
    return this.layers.map(l => ({
      top: l.top,
      bottom: l.bottom,
      name: l.name,
      type: l.type
    }));
  }
};
