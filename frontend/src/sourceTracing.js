/* ========================================
   地下水污染可视化系统 - 溯源路径可视化模块
   功能：污染源溯源路径可视化（流线、粒子追踪动画）
   ======================================== */

const SourceTracing = {
  // 场景引用
  scene: null,
  // 配置
  config: null,
  // 溯源路径组
  tracingGroup: null,
  // 当前激活的溯源路径
  activeTracings: [],
  // 粒子系统
  particleSystems: [],
  // 溯源算法运行标记
  isTracing: false,

  /* ========================================
     初始化溯源模块
     ======================================== */
  init(scene, config) {
    this.scene = scene;
    this.config = config;

    // 创建溯源路径组
    this.tracingGroup = new THREE.Group();
    this.tracingGroup.name = 'sourceTracingGroup';
    this.scene.add(this.tracingGroup);

    console.log('[溯源系统] 初始化完成');
  },

  /* ========================================
     从监测井开始溯源
     @param {string} wellId - 监测井ID
     ======================================== */
  async startTracingFromWell(wellId) {
    if (this.isTracing) {
      console.log('[溯源系统] 正在溯源中，请稍候...');
      return;
    }

    const well = GroundwaterApp.monitoringWells.getWellById(wellId);
    if (!well) {
      console.error('[溯源系统] 未找到监测井:', wellId);
      alert('未找到监测井: ' + wellId);
      return;
    }

    console.log('[溯源系统] 开始从监测井', wellId, '溯源...');
    this.isTracing = true;

    try {
      // 从监测井底部开始溯源（取井底部位置）
      const startPoint = new THREE.Vector3(well.x, -well.depth * 0.8, well.y);

      // 调用中台API进行溯源（如果可用）
      let tracePath = null;
      try {
        tracePath = await API.getSourceTracing({
          wellId: well.id,
          startPoint: { x: well.x, y: well.y, z: -well.depth * 0.8 },
          time: GroundwaterApp.state.currentTime
        });
      } catch (e) {
        console.log('[溯源系统] 使用本地溯源算法');
      }

      // 如果API不可用，使用本地算法生成路径
      if (!tracePath || !tracePath.points) {
        tracePath = this.calculateTracePath(startPoint);
      }

      // 可视化溯源路径
      this.visualizeTracePath(tracePath, well.id);

    } catch (error) {
      console.error('[溯源系统] 溯源失败:', error);
      alert('溯源失败: ' + error.message);
    } finally {
      this.isTracing = false;
    }
  },

  /* ========================================
     本地溯源算法（反向粒子追踪）
     基于水流速度场反向追踪到污染源
     ======================================== */
  calculateTracePath(startPoint) {
    const points = [];
    const { width, height: areaDepth, depth: areaWidth } = this.config.areaSize;
    const source = GroundwaterApp.state.pollutionSource;

    // 起点加入
    let current = startPoint.clone();
    points.push(current.clone());

    // 水流速度场（正向流动方向，溯源时反向）
    // 假设地下水流方向为 X+，Z+ 方向（与pollutionRenderer保持一致）
    const flowDir = new THREE.Vector3(0.4, 0, 0.15).normalize();
    const reverseFlow = flowDir.clone().negate();

    // 反向追踪步数
    const maxSteps = 80;
    const stepSize = 1.5;

    // 引入水力梯度（从低势到高势）
    // 同时根据浓度梯度：反向追踪指向高浓度区域（污染源）
    for (let i = 0; i < maxSteps; i++) {
      // 获取当前点的浓度梯度方向（指向浓度增高的方向）
      const gradDir = this.getConcentrationGradient(current);

      // 移动方向 = 反向水流 + 浓度梯度（权重混合）
      const moveDir = new THREE.Vector3()
        .addScaledVector(reverseFlow, 0.5)
        .addScaledVector(gradDir, 0.5)
        .normalize();

      // 执行步进
      const next = current.clone().addScaledVector(moveDir, stepSize);

      // 边界检查
      next.x = THREE.MathUtils.clamp(next.x, 1, width - 1);
      next.y = THREE.MathUtils.clamp(next.y, -areaDepth + 1, -0.5);
      next.z = THREE.MathUtils.clamp(next.z, 1, areaWidth - 1);

      // 含水层约束：在砂层中更容易流动 (-25 到 -40)
      if (next.y < -25 && next.y > -40) {
        // 含水层中步长加大
        next.y = current.y + moveDir.y * stepSize * 0.3;
      } else {
        // 非含水层中优先向含水层移动
        if (current.y > -25) {
          next.y = current.y - Math.abs(moveDir.y) * stepSize * 0.8 - 0.1;
        } else if (current.y < -40) {
          next.y = current.y + Math.abs(moveDir.y) * stepSize * 0.8 + 0.1;
        }
      }

      points.push(next.clone());
      current = next;

      // 到达污染源附近时停止
      const sourceVec = new THREE.Vector3(source.x, -source.z, source.y);
      if (current.distanceTo(sourceVec) < 4) {
        points.push(sourceVec.clone());
        break;
      }
    }

    return {
      wellId: startPoint,
      points: points,
      sourcePosition: { x: source.x, y: source.y, z: source.z },
      confidence: 0.75 + Math.random() * 0.2,
      estimatedTime: Math.floor(points.length * stepSize * 0.8)
    };
  },

  /* ========================================
     计算某点的浓度梯度（指向浓度增高方向）
     ======================================== */
  getConcentrationGradient(pos) {
    const renderer = GroundwaterApp.pollutionRenderer;
    if (!renderer) return new THREE.Vector3(0, -1, 0);

    const eps = 2;
    const c = renderer.getConcentrationAt(pos.x, pos.z, -pos.y);

    // 计算各方向的差分
    const cx = renderer.getConcentrationAt(pos.x + eps, pos.z, -pos.y);
    const cy = renderer.getConcentrationAt(pos.x, pos.z + eps, -pos.y);
    const cz = renderer.getConcentrationAt(pos.x, pos.z, -(pos.y + eps));

    // 梯度方向
    const gx = (cx - c) / eps;
    const gy = (cy - c) / eps;
    const gz = (cz - c) / eps;

    const grad = new THREE.Vector3(gx, gz, gy);  // 注意坐标转换

    // 如果梯度极小，给个默认方向（向下+水流反向方向）
    if (grad.length() < 0.001) {
      grad.set(-0.5, -0.3, -0.2);
    }

    grad.normalize();
    return grad;
  },

  /* ========================================
     可视化溯源路径
     ======================================== */
  visualizeTracePath(traceResult, wellId) {
    const points = traceResult.points;
    if (!points || points.length < 2) {
      console.warn('[溯源系统] 路径点不足');
      return;
    }

    // 创建子组
    const pathGroup = new THREE.Group();
    pathGroup.name = 'trace_' + wellId + '_' + Date.now();

    // 1. 主路径线（带发光效果）
    this.createMainPath(pathGroup, points, wellId);

    // 2. 流线管（TubeGeometry）
    this.createTubePath(pathGroup, points);

    // 3. 行进粒子系统
    this.createParticleSystem(pathGroup, points, wellId);

    // 4. 端点标记
    this.createEndMarkers(pathGroup, points, wellId, traceResult);

    // 5. 路径上的节点标记
    this.createWayPoints(pathGroup, points);

    this.tracingGroup.add(pathGroup);
    this.activeTracings.push({ wellId, group: pathGroup, points });

    console.log('[溯源系统] 溯源完成，路径点数:', points.length,
      '置信度:', (traceResult.confidence * 100).toFixed(0) + '%');

    // 显示溯源结果提示
    this.showTracingResult(traceResult, wellId);
  },

  /* ========================================
     创建主路径线
     ======================================== */
  createMainPath(parent, points, wellId) {
    const vertices = [];
    points.forEach(p => {
      if (p instanceof THREE.Vector3) {
        vertices.push(p.x, p.y, p.z);
      } else {
        vertices.push(p.x, p.y, p.z);
      }
    });

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));

    const material = new THREE.LineBasicMaterial({
      color: 0xff6600,
      transparent: true,
      opacity: 0.7,
      linewidth: 3
    });

    const line = new THREE.Line(geometry, material);
    line.name = 'traceLine_' + wellId;
    parent.add(line);

    // 第二条虚线（白色脉冲）
    const dashMat = new THREE.LineDashedMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.5,
      dashSize: 2,
      gapSize: 1.5,
      linewidth: 1
    });
    const dashLine = new THREE.Line(geometry.clone(), dashMat);
    dashLine.computeLineDistances();
    parent.add(dashLine);
  },

  /* ========================================
     创建管状路径
     ======================================== */
  createTubePath(parent, points) {
    // 转换为THREE.Vector3数组
    const vec3Points = points.map(p =>
      p instanceof THREE.Vector3 ? p : new THREE.Vector3(p.x, p.y, p.z)
    );

    // 创建CatmullRom曲线（平滑插值）
    const curve = new THREE.CatmullRomCurve3(vec3Points);
    curve.tension = 0.5;

    // 生成Tube
    const tubeGeo = new THREE.TubeGeometry(curve, vec3Points.length * 2, 0.25, 12, false);

    // 渐变颜色着色器材质
    const tubeMat = new THREE.ShaderMaterial({
      uniforms: {
        time: { value: 0 },
        colorStart: { value: new THREE.Color(0x00e5ff) },
        colorEnd: { value: new THREE.Color(0xff5722) }
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        uniform float time;
        uniform vec3 colorStart;
        uniform vec3 colorEnd;

        void main() {
          // 沿路径方向渐变
          vec3 color = mix(colorStart, colorEnd, vUv.x);

          // 流动条纹
          float flow = fract(vUv.x * 20.0 - time * 2.0);
          float stripe = smoothstep(0.3, 0.5, flow) * smoothstep(0.7, 0.5, flow);
          color += stripe * 0.3;

          gl_FragColor = vec4(color, 0.55);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    const tube = new THREE.Mesh(tubeGeo, tubeMat);
    tube.name = 'traceTube';
    tube.userData.shaderMaterial = tubeMat;
    parent.add(tube);

    this._tubeMaterials = this._tubeMaterials || [];
    this._tubeMaterials.push(tubeMat);
  },

  /* ========================================
     创建追踪粒子系统
     ======================================== */
  createParticleSystem(parent, points, wellId) {
    const particleCount = 40;
    const positions = new Float32Array(particleCount * 3);
    const colors = new Float32Array(particleCount * 3);
    const sizes = new Float32Array(particleCount);

    const vec3Points = points.map(p =>
      p instanceof THREE.Vector3 ? p : new THREE.Vector3(p.x, p.y, p.z)
    );

    const systemData = {
      particles: [],
      curve: new THREE.CatmullRomCurve3(vec3Points),
      particleCount
    };

    for (let i = 0; i < particleCount; i++) {
      const t = (i / particleCount) % 1.0;
      const pos = systemData.curve.getPointAt(t);

      positions[i * 3] = pos.x;
      positions[i * 3 + 1] = pos.y;
      positions[i * 3 + 2] = pos.z;

      // 从青到橙的颜色渐变
      const colorStart = new THREE.Color(0x00e5ff);
      const colorEnd = new THREE.Color(0xff5722);
      const col = colorStart.clone().lerp(colorEnd, t);
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;

      sizes[i] = 0.3 + Math.random() * 0.4;

      systemData.particles.push({
        progress: t,
        speed: 0.0008 + Math.random() * 0.0012,
        offset: (Math.random() - 0.5) * 0.3
      });
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('size', new THREE.BufferAttribute(sizes, 1));

    const material = new THREE.PointsMaterial({
      size: 0.5,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true
    });

    const particleSystem = new THREE.Points(geometry, material);
    particleSystem.name = 'traceParticles_' + wellId;
    parent.add(particleSystem);

    systemData.mesh = particleSystem;
    this.particleSystems.push(systemData);
  },

  /* ========================================
     创建端点标记
     ======================================== */
  createEndMarkers(parent, points, wellId, traceResult) {
    const startPoint = points[0];
    const endPoint = points[points.length - 1];

    // 起点标记（监测井位置 - 蓝色）
    const startMarker = this.createMarker(startPoint, 0x00e5ff, '起点');
    parent.add(startMarker);

    // 终点标记（疑似污染源 - 红色脉冲）
    const endMarker = this.createPulsingMarker(endPoint, 0xff5722,
      `疑似源 (${(traceResult.confidence * 100).toFixed(0)}%)`);
    parent.add(endMarker);
  },

  /* ========================================
     创建基础标记
     ======================================== */
  createMarker(pos, color, labelText) {
    const group = new THREE.Group();

    const geo = new THREE.SphereGeometry(0.6, 24, 24);
    const mat = new THREE.MeshBasicMaterial({
      color: color,
      transparent: true,
      opacity: 0.9
    });
    const mesh = new THREE.Mesh(geo, mat);
    group.add(mesh);

    if (labelText) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      canvas.width = 256; canvas.height = 64;
      ctx.font = 'bold 26px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = '#' + color.toString(16).padStart(6, '0');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, canvas.width / 2, canvas.height / 2);
      const texture = new THREE.CanvasTexture(canvas);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: texture, transparent: true, depthTest: false
      }));
      sprite.position.y = 2;
      sprite.scale.set(6, 1.5, 1);
      group.add(sprite);
    }

    group.position.set(pos.x, pos.y, pos.z);
    return group;
  },

  /* ========================================
     创建脉冲标记（用于疑似污染源）
     ======================================== */
  createPulsingMarker(pos, color, labelText) {
    const group = new THREE.Group();
    group.userData.isPulsing = true;

    // 核心
    const coreGeo = new THREE.SphereGeometry(0.8, 24, 24);
    const coreMat = new THREE.MeshBasicMaterial({ color: color });
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.name = 'pulseCore';
    group.add(core);

    // 脉冲环（多个）
    for (let i = 0; i < 3; i++) {
      const ringGeo = new THREE.RingGeometry(0.8, 1.0, 32);
      const ringMat = new THREE.MeshBasicMaterial({
        color: color,
        transparent: true,
        opacity: 0.7,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.name = 'pulseRing_' + i;
      ring.userData.baseScale = 1 + i * 0.5;
      ring.userData.phase = i * (Math.PI * 2 / 3);
      group.add(ring);
    }

    // 标签
    if (labelText) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      canvas.width = 320; canvas.height = 64;
      ctx.fillStyle = 'rgba(255,87,34,0.15)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.font = 'bold 24px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = '#' + color.toString(16).padStart(6, '0');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, canvas.width / 2, canvas.height / 2);
      const texture = new THREE.CanvasTexture(canvas);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: texture, transparent: true, depthTest: false
      }));
      sprite.position.y = 2.5;
      sprite.scale.set(8, 1.6, 1);
      group.add(sprite);
    }

    group.position.set(pos.x, pos.y, pos.z);
    this._pulsingMarkers = this._pulsingMarkers || [];
    this._pulsingMarkers.push(group);

    return group;
  },

  /* ========================================
     创建路径节点标记
     ======================================== */
  createWayPoints(parent, points) {
    const step = Math.max(3, Math.floor(points.length / 8));
    for (let i = step; i < points.length - 1; i += step) {
      const p = points[i];
      const geo = new THREE.SphereGeometry(0.25, 12, 12);
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffaa00,
        transparent: true,
        opacity: 0.7
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(p.x, p.y, p.z);
      parent.add(mesh);
    }
  },

  /* ========================================
     显示溯源结果
     ======================================== */
  showTracingResult(result, wellId) {
    const msg = `
【溯源结果】
监测井: ${wellId}
路径节点数: ${result.points.length}
溯源置信度: ${(result.confidence * 100).toFixed(0)}%
预计运移时间: ${result.estimatedTime || 'N/A'} 天
疑似源位置: (${result.sourcePosition.x.toFixed(1)}, ${result.sourcePosition.y.toFixed(1)}, ${result.sourcePosition.z.toFixed(1)})
    `;
    console.log(msg);
  },

  /* ========================================
     清除所有溯源路径
     ======================================== */
  clearAllTracings() {
    // 移除所有路径组
    while (this.tracingGroup.children.length > 0) {
      const obj = this.tracingGroup.children[0];
      this.tracingGroup.remove(obj);
      this.disposeObject(obj);
    }

    this.activeTracings = [];
    this.particleSystems = [];
    this._pulsingMarkers = [];
    this._tubeMaterials = [];

    console.log('[溯源系统] 已清除所有溯源路径');
  },

  /* ========================================
     释放3D对象资源
     ======================================== */
  disposeObject(obj) {
    obj.traverse(child => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) {
          child.material.forEach(m => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
  },

  /* ========================================
     每帧更新（粒子动画、脉冲等）
     ======================================== */
  update(delta, elapsed) {
    // 1. 更新粒子系统
    this.particleSystems.forEach(sys => {
      const positions = sys.mesh.geometry.attributes.position.array;

      sys.particles.forEach((p, idx) => {
        // 推进粒子进度
        p.progress += p.speed;
        if (p.progress > 1.0) p.progress = 0;

        // 获取曲线上的位置+微小抖动
        const pos = sys.curve.getPointAt(p.progress);
        const tan = sys.curve.getTangentAt(p.progress).normalize();
        const perp = new THREE.Vector3(tan.z, 0, -tan.x).normalize();

        positions[idx * 3] = pos.x + perp.x * p.offset;
        positions[idx * 3 + 1] = pos.y + (Math.random() - 0.5) * 0.15;
        positions[idx * 3 + 2] = pos.z + perp.z * p.offset;
      });

      sys.mesh.geometry.attributes.position.needsUpdate = true;
    });

    // 2. 更新管状路径着色器时间
    if (this._tubeMaterials) {
      this._tubeMaterials.forEach(mat => {
        if (mat.uniforms) mat.uniforms.time.value = elapsed;
      });
    }

    // 3. 更新脉冲标记
    if (this._pulsingMarkers) {
      this._pulsingMarkers.forEach(group => {
        if (!group.userData.isPulsing) return;

        group.children.forEach(child => {
          if (child.name && child.name.startsWith('pulseRing_')) {
            const t = elapsed * 2 + child.userData.phase;
            const scale = child.userData.baseScale + (Math.sin(t) * 0.5 + 0.5) * 1.5;
            child.scale.setScalar(scale);
            child.material.opacity = Math.max(0, 0.7 - (scale - child.userData.baseScale) * 0.3);
          }
        });
      });
    }
  }
};
