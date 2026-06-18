/* ========================================
   地下水污染可视化系统 - 污染物热力图渲染模块
   功能：渲染污染物浓度热力图（体渲染+多层切片等值面，颜色从蓝->绿->黄->红）
   ======================================== */

const PollutionRenderer = {
  // 场景引用
  scene: null,
  // 配置
  config: null,
  // 污染物组
  pollutionGroup: null,
  // 污染源配置
  source: null,
  // 当前模拟时间
  currentTime: 0,
  // 污染物三维浓度数据 [x][y][z]
  concentrationData: null,
  // 数据网格分辨率
  gridSize: { x: 50, y: 25, z: 50 },
  // 最大浓度（用于归一化颜色映射）
  maxConcentration: 100,
  // 可视化切片层
  slicerLayers: [],
  // 污染源标记
  sourceMarker: null,

  /* ========================================
     初始化污染渲染器
     ======================================== */
  init(scene, config, source) {
    this.scene = scene;
    this.config = config;
    this.source = { ...source };
    this.currentTime = 0;

    // 创建污染物组
    this.pollutionGroup = new THREE.Group();
    this.pollutionGroup.name = 'pollutionGroup';
    this.scene.add(this.pollutionGroup);

    // 初始化浓度数据
    this.initConcentrationData();

    // 创建可视化切片
    this.createVisualizationLayers();

    // 创建污染源标记
    this.createSourceMarker();

    console.log('[污染渲染器] 初始化完成');
  },

  /* ========================================
     初始化浓度数据数组
     ======================================== */
  initConcentrationData() {
    const { x: nx, y: ny, z: nz } = this.gridSize;
    this.concentrationData = new Float32Array(nx * ny * nz);
    this.updateConcentrationField();
  },

  /* ========================================
     计算当前浓度场（基于高斯扩散模型）
     实现对流扩散方程的简化模型
     ======================================== */
  updateConcentrationField() {
    const { x: nx, y: ny, z: nz } = this.gridSize;
    const { width, depth, height: areaDepth } = this.config.areaSize;

    // 污染源位置转换到网格坐标
    const sx = (this.source.x / width) * nx;
    const sy = ((-this.source.z) / areaDepth) * ny;  // 注意深度为负值
    const sz = (this.source.y / depth) * nz;

    // 扩散系数（时间越大，扩散越广）
    const timeFactor = Math.max(this.currentTime, 1);
    const sigmaX = 5 + Math.sqrt(timeFactor) * 2.5;
    const sigmaY = 3 + Math.sqrt(timeFactor) * 1.8;
    const sigmaZ = 5 + Math.sqrt(timeFactor) * 2.5;

    // 对流速度（模拟地下水流动）
    const flowX = 0.3 * timeFactor * 0.1;  // 沿X正方向
    const flowZ = 0.1 * timeFactor * 0.1;  // 沿Z正方向

    const sourceStrength = this.source.intensity;
    const decayFactor = 0.001;  // 衰减系数
    const timeDecay = Math.exp(-decayFactor * this.currentTime);

    let idx = 0;
    for (let zi = 0; zi < nz; zi++) {
      for (let yi = 0; yi < ny; yi++) {
        for (let xi = 0; xi < nx; xi++) {
          // 随时间变化的对流偏移
          const effSx = sx + flowX;
          const effSz = sz + flowZ;

          // 三维高斯分布
          const dx = xi - effSx;
          const dy = yi - sy;
          const dz = zi - effSz;

          // 分层渗透性加权（含水层更易扩散）
          let permeability = 1.0;
          const realY = -(yi / ny) * areaDepth;
          if (realY < -25 && realY > -40) {
            permeability = 2.5;  // 砂层高渗透
          } else if (realY < -40) {
            permeability = 0.2;  // 隔水层低渗透
          }

          // 高斯扩散公式
          const gauss = (1 / ((2 * Math.PI) * sigmaX * sigmaY * sigmaZ))
            * Math.exp(
              -(dx * dx) / (2 * sigmaX * sigmaX)
              - (dy * dy) / (2 * sigmaY * sigmaY * permeability)
              - (dz * dz) / (2 * sigmaZ * sigmaZ)
            );

          // 衰减与源强
          let concentration = sourceStrength * gauss * 1000 * timeDecay;

          // 加入一些随机扰动，使效果更自然
          if (concentration > 1) {
            concentration *= (0.85 + Math.random() * 0.3);
          }

          // 截断极小值
          this.concentrationData[idx] = Math.max(0, Math.min(concentration, this.maxConcentration));
          idx++;
        }
      }
    }
  },

  /* ========================================
     创建可视化切片（多层水平切片+点云渲染）
     ======================================== */
  createVisualizationLayers() {
    const { width, depth, height: areaDepth } = this.config.areaSize;

    // 水平切片（不同深度）
    const sliceDepths = [-5, -12, -20, -30, -40, -45];
    this.slicerLayers = [];

    sliceDepths.forEach((d, idx) => {
      const slice = this.createHorizontalSlice(d, idx);
      this.pollutionGroup.add(slice);
      this.slicerLayers.push(slice);
    });

    // 纵向剖面切片（X-Z 平面）
    const verticalSliceX = this.createVerticalSliceX(width / 2);
    this.pollutionGroup.add(verticalSliceX);
    this.slicerLayers.push(verticalSliceX);

    const verticalSliceZ = this.createVerticalSliceZ(depth / 2);
    this.pollutionGroup.add(verticalSliceZ);
    this.slicerLayers.push(verticalSliceZ);

    // 粒子点云（高浓度区域）
    this.createPointCloud();
  },

  /* ========================================
     创建水平切片
     ======================================== */
  createHorizontalSlice(yPos, layerIdx) {
    const { width, depth } = this.config.areaSize;
    const resolution = 60;

    // 创建平面几何体
    const geometry = new THREE.PlaneGeometry(width, depth, resolution, resolution);

    // 将平面旋转至水平（X-Z平面）
    geometry.rotateX(-Math.PI / 2);

    // 自定义着色器材质
    const material = new THREE.ShaderMaterial({
      uniforms: {
        time: { value: this.currentTime },
        yLevel: { value: yPos },
        maxConc: { value: this.maxConcentration },
        sourcePos: { value: new THREE.Vector3(this.source.x, this.source.y, -this.source.z) }
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        varying vec3 vWorldPos;
        uniform float yLevel;
        uniform float maxConc;
        uniform vec3 sourcePos;
        uniform float time;

        // 颜色映射：蓝 -> 绿 -> 黄 -> 红
        vec3 concentrationToColor(float conc) {
          conc = clamp(conc, 0.0, 1.0);
          vec3 blue = vec3(0.13, 0.59, 0.95);   // #2196F3
          vec3 green = vec3(0.30, 0.69, 0.31);  // #4CAF50
          vec3 yellow = vec3(1.00, 0.92, 0.23); // #FFEB3B
          vec3 red = vec3(0.96, 0.26, 0.21);    // #F44336

          if (conc < 0.33) {
            float t = conc / 0.33;
            return mix(blue, green, t);
          } else if (conc < 0.66) {
            float t = (conc - 0.33) / 0.33;
            return mix(green, yellow, t);
          } else {
            float t = (conc - 0.66) / 0.34;
            return mix(yellow, red, t);
          }
        }

        // 3D噪声函数
        float hash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float noise(vec3 x) {
          vec3 p = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          float n = mix(mix(mix(hash(p + vec3(0,0,0)), hash(p + vec3(1,0,0)), f.x),
                            mix(hash(p + vec3(0,1,0)), hash(p + vec3(1,1,0)), f.x), f.y),
                        mix(mix(hash(p + vec3(0,0,1)), hash(p + vec3(1,0,1)), f.x),
                            mix(hash(p + vec3(0,1,1)), hash(p + vec3(1,1,1)), f.x), f.y), f.z);
          return n;
        }

        void main() {
          // 计算到源的距离
          float dx = vWorldPos.x - sourcePos.x;
          float dy = vWorldPos.y - sourcePos.y;
          float dz = vWorldPos.z - sourcePos.z;

          // 含水层渗透性调整
          float permeability = 1.0;
          float worldY = vWorldPos.y;
          if (worldY > -40.0 && worldY < -25.0) {
            permeability = 2.5;
          } else if (worldY < -40.0) {
            permeability = 0.3;
          }

          // 时间相关的扩散
          float t = max(time, 1.0);
          float sigmaX = 6.0 + sqrt(t) * 3.0;
          float sigmaY = 4.0 + sqrt(t) * 2.0;
          float sigmaZ = 6.0 + sqrt(t) * 3.0;

          // 对流偏移
          float flowX = 0.4 * t * 0.1;
          float flowZ = 0.15 * t * 0.1;

          // 3D高斯浓度
          float gauss = exp(
            -(dx - flowX) * (dx - flowX) / (2.0 * sigmaX * sigmaX)
            -(dy) * (dy) / (2.0 * sigmaY * sigmaY * permeability)
            -(dz - flowZ) * (dz - flowZ) / (2.0 * sigmaZ * sigmaZ)
          );

          // 添加湍流噪声扰动
          float turbulence = noise(vWorldPos * 0.15 + vec3(0.0, 0.0, time * 0.05)) * 0.3;
          gauss *= (0.85 + turbulence);

          // 归一化浓度
          float concentration = gauss * 4.0;

          // 衰减
          float decay = exp(-0.001 * t);
          concentration *= decay;

          concentration = clamp(concentration, 0.0, 1.0);

          // 低浓度区域透明
          float alpha = smoothstep(0.02, 0.15, concentration) * 0.75;

          if (alpha < 0.02) discard;

          vec3 color = concentrationToColor(concentration);

          // 高亮度区域发光效果
          if (concentration > 0.7) {
            color += vec3(0.2, 0.1, 0.0);
          }

          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(width / 2, yPos, depth / 2);
    mesh.name = 'pollutionSlice_H_' + layerIdx;
    mesh.userData = { type: 'pollutionSlice', sliceType: 'horizontal', yLevel: yPos };

    return mesh;
  },

  /* ========================================
     创建纵向切片（X方向）
     ======================================== */
  createVerticalSliceX(xPos) {
    const { depth, height: areaDepth } = this.config.areaSize;

    const geometry = new THREE.PlaneGeometry(depth, areaDepth, 60, 30);
    geometry.rotateY(Math.PI / 2);

    const material = this.createVerticalShaderMaterial(xPos, 'x');

    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(xPos, -areaDepth / 2, depth / 2);
    mesh.name = 'pollutionSlice_V_X';
    mesh.userData = { type: 'pollutionSlice', sliceType: 'vertical', direction: 'x', xLevel: xPos };

    return mesh;
  },

  /* ========================================
     创建纵向切片（Z方向）
     ======================================== */
  createVerticalSliceZ(zPos) {
    const { width, height: areaDepth } = this.config.areaSize;

    const geometry = new THREE.PlaneGeometry(width, areaDepth, 60, 30);

    const material = this.createVerticalShaderMaterial(zPos, 'z');

    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(width / 2, -areaDepth / 2, zPos);
    mesh.name = 'pollutionSlice_V_Z';
    mesh.userData = { type: 'pollutionSlice', sliceType: 'vertical', direction: 'z', zLevel: zPos };

    return mesh;
  },

  /* ========================================
     创建纵向切片着色器
     ======================================== */
  createVerticalShaderMaterial(fixedPos, direction) {
    return new THREE.ShaderMaterial({
      uniforms: {
        time: { value: this.currentTime },
        maxConc: { value: this.maxConcentration },
        sourcePos: { value: new THREE.Vector3(this.source.x, this.source.y, -this.source.z) },
        fixedVal: { value: fixedPos },
        axisType: { value: direction === 'x' ? 0 : 1 }
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        varying vec3 vWorldPos;
        uniform float maxConc;
        uniform vec3 sourcePos;
        uniform float time;
        uniform int axisType;

        vec3 concentrationToColor(float conc) {
          conc = clamp(conc, 0.0, 1.0);
          vec3 blue = vec3(0.13, 0.59, 0.95);
          vec3 green = vec3(0.30, 0.69, 0.31);
          vec3 yellow = vec3(1.00, 0.92, 0.23);
          vec3 red = vec3(0.96, 0.26, 0.21);
          if (conc < 0.33) return mix(blue, green, conc / 0.33);
          else if (conc < 0.66) return mix(green, yellow, (conc - 0.33) / 0.33);
          else return mix(yellow, red, (conc - 0.66) / 0.34);
        }

        float hash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float noise(vec3 x) {
          vec3 p = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          float n = mix(mix(mix(hash(p + vec3(0,0,0)), hash(p + vec3(1,0,0)), f.x),
                            mix(hash(p + vec3(0,1,0)), hash(p + vec3(1,1,0)), f.x), f.y),
                        mix(mix(hash(p + vec3(0,0,1)), hash(p + vec3(1,0,1)), f.x),
                            mix(hash(p + vec3(0,1,1)), hash(p + vec3(1,1,1)), f.x), f.y), f.z);
          return n;
        }

        void main() {
          float dx = vWorldPos.x - sourcePos.x;
          float dy = vWorldPos.y - sourcePos.y;
          float dz = vWorldPos.z - sourcePos.z;

          float permeability = 1.0;
          float worldY = vWorldPos.y;
          if (worldY > -40.0 && worldY < -25.0) permeability = 2.5;
          else if (worldY < -40.0) permeability = 0.3;

          float t = max(time, 1.0);
          float sigmaX = 6.0 + sqrt(t) * 3.0;
          float sigmaY = 4.0 + sqrt(t) * 2.0;
          float sigmaZ = 6.0 + sqrt(t) * 3.0;

          float flowX = 0.4 * t * 0.1;
          float flowZ = 0.15 * t * 0.1;

          float gauss = exp(
            -(dx - flowX) * (dx - flowX) / (2.0 * sigmaX * sigmaX)
            -(dy) * (dy) / (2.0 * sigmaY * sigmaY * permeability)
            -(dz - flowZ) * (dz - flowZ) / (2.0 * sigmaZ * sigmaZ)
          );

          float turbulence = noise(vWorldPos * 0.15 + vec3(time * 0.05)) * 0.3;
          gauss *= (0.85 + turbulence);

          float concentration = gauss * 4.0;
          float decay = exp(-0.001 * t);
          concentration *= decay;
          concentration = clamp(concentration, 0.0, 1.0);

          float alpha = smoothstep(0.02, 0.15, concentration) * 0.8;
          if (alpha < 0.02) discard;

          vec3 color = concentrationToColor(concentration);
          if (concentration > 0.7) color += vec3(0.2, 0.1, 0.0);

          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false
    });
  },

  /* ========================================
     创建高浓度区域点云
     ======================================== */
  createPointCloud() {
    const particleCount = 3000;
    const positions = new Float32Array(particleCount * 3);
    const colors = new Float32Array(particleCount * 3);
    const { width, depth, height: areaDepth } = this.config.areaSize;

    // 初始化粒子（在污染源周围随机分布）
    for (let i = 0; i < particleCount; i++) {
      positions[i * 3] = this.source.x + (Math.random() - 0.5) * 20;
      positions[i * 3 + 1] = -this.source.z + (Math.random() - 0.5) * 10;
      positions[i * 3 + 2] = this.source.y + (Math.random() - 0.5) * 20;

      colors[i * 3] = 1.0;
      colors[i * 3 + 1] = 0.8;
      colors[i * 3 + 2] = 0.2;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const material = new THREE.PointsMaterial({
      size: 0.8,
      vertexColors: true,
      transparent: true,
      opacity: 0.6,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const pointCloud = new THREE.Points(geometry, material);
    pointCloud.name = 'pollutionPointCloud';
    this.pollutionGroup.add(pointCloud);
    this.pointCloud = pointCloud;
    this.particleCount = particleCount;
  },

  /* ========================================
     更新点云粒子位置（随时间扩散）
     ======================================== */
  updatePointCloud() {
    if (!this.pointCloud) return;

    const positions = this.pointCloud.geometry.attributes.position.array;
    const colors = this.pointCloud.geometry.attributes.color.array;
    const { width, depth, height: areaDepth } = this.config.areaSize;

    const t = Math.max(this.currentTime, 1);
    const flowX = 0.04;
    const flowZ = 0.015;
    const diff = 0.01 + Math.sqrt(t) * 0.005;

    for (let i = 0; i < this.particleCount; i++) {
      const idx = i * 3;

      // 布朗运动+对流
      positions[idx] += (Math.random() - 0.5) * diff + flowX;
      positions[idx + 1] += (Math.random() - 0.5) * diff * 0.6;
      positions[idx + 2] += (Math.random() - 0.5) * diff + flowZ;

      // 计算距离源的距离并根据距离更新颜色
      const dx = positions[idx] - this.source.x;
      const dy = positions[idx + 1] - (-this.source.z);
      const dz = positions[idx + 2] - this.source.y;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      // 根据距离映射颜色
      const normDist = Math.min(dist / (10 + t * 0.1), 1.0);
      const conc = Math.max(0, 1.0 - normDist);

      if (conc < 0.25) {
        colors[idx] = 0.13; colors[idx + 1] = 0.59; colors[idx + 2] = 0.95;
      } else if (conc < 0.5) {
        colors[idx] = 0.30; colors[idx + 1] = 0.69; colors[idx + 2] = 0.31;
      } else if (conc < 0.75) {
        colors[idx] = 1.00; colors[idx + 1] = 0.92; colors[idx + 2] = 0.23;
      } else {
        colors[idx] = 0.96; colors[idx + 1] = 0.26; colors[idx + 2] = 0.21;
      }

      // 超出边界则重置回源附近
      if (positions[idx] < 0 || positions[idx] > width ||
          positions[idx + 1] > 0 || positions[idx + 1] < -areaDepth ||
          positions[idx + 2] < 0 || positions[idx + 2] > depth) {
        positions[idx] = this.source.x + (Math.random() - 0.5) * 5;
        positions[idx + 1] = -this.source.z + (Math.random() - 0.5) * 3;
        positions[idx + 2] = this.source.y + (Math.random() - 0.5) * 5;
      }
    }

    this.pointCloud.geometry.attributes.position.needsUpdate = true;
    this.pointCloud.geometry.attributes.color.needsUpdate = true;
  },

  /* ========================================
     创建污染源标记（3D球+发光效果）
     ======================================== */
  createSourceMarker() {
    const group = new THREE.Group();
    group.name = 'sourceMarker';

    const { width, depth } = this.config.areaSize;

    // 主球体
    const sphereGeo = new THREE.SphereGeometry(2, 32, 32);
    const sphereMat = new THREE.MeshBasicMaterial({
      color: 0xff3333,
      transparent: true,
      opacity: 0.9
    });
    const sphere = new THREE.Mesh(sphereGeo, sphereMat);
    group.add(sphere);

    // 外层发光光晕
    const glowGeo = new THREE.SphereGeometry(4, 32, 32);
    const glowMat = new THREE.ShaderMaterial({
      uniforms: {
        glowColor: { value: new THREE.Color(0xff6600) },
        viewVector: { value: new THREE.Vector3(0, 0, 1) }
      },
      vertexShader: `
        uniform vec3 viewVector;
        varying float intensity;
        void main() {
          vec3 vNormal = normalize(normalMatrix * normal);
          vec3 vNormel = normalize(normalMatrix * viewVector);
          intensity = pow(0.7 - dot(vNormal, vNormel), 2.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 glowColor;
        varying float intensity;
        void main() {
          vec3 glow = glowColor * intensity;
          gl_FragColor = vec4(glow, intensity * 0.8);
        }
      `,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true
    });
    const glow = new THREE.Mesh(glowGeo, glowMat);
    group.add(glow);

    // 向下的圆柱管道
    const pipeGeo = new THREE.CylinderGeometry(0.3, 0.3, 50, 16);
    const pipeMat = new THREE.MeshPhongMaterial({
      color: 0x555555,
      transparent: true,
      opacity: 0.6
    });
    const pipe = new THREE.Mesh(pipeGeo, pipeMat);
    pipe.position.y = -25;
    group.add(pipe);

    // 标注文字
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = 256; canvas.height = 64;
    ctx.font = 'bold 28px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#ff5555';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚠ 污染源', canvas.width / 2, canvas.height / 2);
    const texture = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const label = new THREE.Sprite(spriteMat);
    label.position.y = 5;
    label.scale.set(12, 3, 1);
    group.add(label);

    group.position.set(this.source.x, -this.source.z, this.source.y);
    this.sourceMarker = group;
    this.pollutionGroup.add(group);
  },

  /* ========================================
     更新时间
     ======================================== */
  updateTime(time) {
    this.currentTime = time;

    // 更新所有切片的uniform
    this.slicerLayers.forEach(slice => {
      if (slice.material && slice.material.uniforms) {
        slice.material.uniforms.time.value = time;
      }
    });

    // 每隔一段时间更新点云
    if (Math.floor(time) % 2 === 0) {
      this.updatePointCloud();
    }
  },

  /* ========================================
     更新污染源
     ======================================== */
  updateSource(newSource) {
    this.source = { ...newSource };

    // 更新污染源标记位置
    if (this.sourceMarker) {
      this.sourceMarker.position.set(
        this.source.x,
        -this.source.z,
        this.source.y
      );
    }

    // 更新切片中的源位置
    this.slicerLayers.forEach(slice => {
      if (slice.material && slice.material.uniforms && slice.material.uniforms.sourcePos) {
        slice.material.uniforms.sourcePos.value.set(
          this.source.x,
          -this.source.z,
          this.source.y
        );
      }
    });

    // 重新计算浓度数据
    this.updateConcentrationField();
  },

  /* ========================================
     计算指定位置的浓度值
     ======================================== */
  getConcentrationAt(x, y, z) {
    const { width, depth, height: areaDepth } = this.config.areaSize;
    const { x: nx, y: ny, z: nz } = this.gridSize;

    const xi = Math.floor((x / width) * nx);
    const yi = Math.floor(((-z) / areaDepth) * ny);
    const zi = Math.floor((y / depth) * nz);

    if (xi < 0 || xi >= nx || yi < 0 || yi >= ny || zi < 0 || zi >= nz) {
      return 0;
    }

    const idx = zi * ny * nx + yi * nx + xi;
    return this.concentrationData[idx] || 0;
  },

  /* ========================================
     设置可见性
     ======================================== */
  setVisible(visible) {
    if (this.pollutionGroup) {
      this.pollutionGroup.visible = visible;
    }
  }
};
