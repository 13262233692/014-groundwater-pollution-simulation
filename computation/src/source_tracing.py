# -*- coding: utf-8 -*-
"""
污染源溯源反演算法模块
基于监测井浓度数据反推污染源的位置、强度和排放时间
主要方法：
1. 反向粒子追踪法（基于渗流速度场）
2. 概率密度估计法（结合多个监测井数据）
3. 最小二乘优化法（网格搜索+正演模拟）
"""
import numpy as np
from typing import Dict, List, Tuple, Optional
from scipy.optimize import minimize
from scipy.stats import multivariate_normal
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from geology_model import GeologyModel, create_default_geology_model
from fem_solver import DarcySolver, AdvectionDiffusionSolver
from pollution_simulation import PollutionSource, PollutionSimulation


class BackwardParticle:
    """
    反向追踪粒子类
    从监测井位置出发，逆着渗流方向追踪，寻找可能的污染源位置
    """
    
    def __init__(self, start_x: int, start_y: int, start_z: int,
                 particle_id: int = 0):
        """
        初始化粒子
        
        参数:
            start_x, start_y, start_z: 起始位置（网格索引）
            particle_id: 粒子编号
        """
        self.particle_id = particle_id
        # 当前位置（连续坐标，不是网格索引）
        self.x = float(start_x)
        self.y = float(start_y)
        self.z = float(start_z)
        # 起始位置
        self.start_x = start_x
        self.start_y = start_y
        self.start_z = start_z
        # 路径历史
        self.path: List[Tuple[float, float, float]] = [(self.x, self.y, self.z)]
        # 是否已终止
        self.terminated = False
        # 追踪时间
        self.tracked_time = 0.0
        # 权重（基于监测浓度）
        self.weight = 1.0
        
    def step_backward(self, vx_field: np.ndarray, vy_field: np.ndarray,
                      vz_field: np.ndarray, nx: int, ny: int, nz: int,
                      dt: float = 3600.0, diffusivity: float = 1e-6) -> bool:
        """
        反向步进一个时间步（逆着流速方向）
        
        参数:
            vx_field, vy_field, vz_field: 速度场数组
            nx, ny, nz: 网格尺寸
            dt: 时间步长（秒）
            diffusivity: 随机扩散系数（考虑分子扩散和数值扩散）
            
        返回:
            粒子是否还在计算域内
        """
        if self.terminated:
            return False
            
        # 获取粒子所在网格的速度（三线性插值简化为最近网格）
        xi = int(min(max(round(self.x), 0), nx - 1))
        yi = int(min(max(round(self.y), 0), ny - 1))
        zi = int(min(max(round(self.z), 0), nz - 1))
        
        # 反向速度 = -v（逆流而上）
        vx = -vx_field[xi, yi, zi]
        vy = -vy_field[xi, yi, zi]
        vz = -vz_field[xi, yi, zi]
        
        # 对流位移
        dx_move = vx * dt
        dy_move = vy * dt
        dz_move = vz * dt
        
        # 随机扩散（布朗运动）
        # 随机位移的方差 = 2*D*dt，所以标准差 = sqrt(2*D*dt)
        random_dx = np.random.normal(0, np.sqrt(2 * diffusivity * dt))
        random_dy = np.random.normal(0, np.sqrt(2 * diffusivity * dt))
        random_dz = np.random.normal(0, np.sqrt(2 * diffusivity * dt))
        
        # 更新位置
        self.x += dx_move + random_dx
        self.y += dy_move + random_dy
        self.z += dz_move + random_dz
        
        # 检查边界
        if self.x < 0 or self.x >= nx - 1 or \
           self.y < 0 or self.y >= ny - 1 or \
           self.z < 0 or self.z >= nz - 1:
            self.terminated = True
            self.path.append((self.x, self.y, self.z))
            return False
            
        # 记录路径
        self.path.append((self.x, self.y, self.z))
        self.tracked_time += dt
        
        return True


class SourceTracing:
    """
    污染源溯源反演主类
    """
    
    def __init__(self, geology_model: Optional[GeologyModel] = None,
                 darcy_solver: Optional[DarcySolver] = None):
        """
        初始化溯源系统
        
        参数:
            geology_model: 地质模型
            darcy_solver: Darcy渗流求解器（已求解完成）
        """
        self.geology = geology_model or create_default_geology_model()
        
        if darcy_solver is None:
            self.darcy_solver = DarcySolver(self.geology)
            self.darcy_solver.set_boundary_conditions()
            self.darcy_solver.solve_steady_state()
        else:
            self.darcy_solver = darcy_solver
            
        self.nx = self.geology.nx
        self.ny = self.geology.ny
        self.nz = self.geology.nz
        
        # 监测井观测数据
        self.observations: List[Dict] = []
        
        # 溯源结果
        self.particle_results: List[BackwardParticle] = []
        self.probability_field: Optional[np.ndarray] = None
        self.trace_result: Optional[Dict] = None
        
    def add_observation(self, well_id: str, x: int, y: int, z: int,
                        concentration: float, time_days: float,
                        detection_threshold: float = 1e-6):
        """
        添加监测井观测数据
        
        参数:
            well_id: 监测井编号
            x, y, z: 监测位置
            concentration: 观测浓度（kg/m³）
            time_days: 观测时间（天）
            detection_threshold: 检出限
        """
        self.observations.append({
            "well_id": well_id,
            "x": x,
            "y": y,
            "z": z,
            "concentration": concentration,
            "time_days": time_days,
            "time_seconds": time_days * 86400,
            "detected": concentration > detection_threshold
        })
        
    def add_observations_from_simulation(self, sim: PollutionSimulation,
                                         time_index: int = -1):
        """
        从模拟结果中提取观测数据
        
        参数:
            sim: 已完成的模拟对象
            time_index: 使用哪个时间点的数据（-1表示最后一个）
        """
        if not sim.monitoring_well_data:
            return
            
        data = sim.monitoring_well_data[time_index]
        time_days = data["time"]
        
        wells = self.geology.get_monitoring_wells()
        for i, well in enumerate(wells):
            well_data = data["wells"][i]
            # 使用最大浓度对应的深度
            max_idx = np.argmax(well_data["concentrations"])
            z_idx = max_idx  # 深度索引
            
            self.add_observation(
                well_id=well["well_id"],
                x=well["x"],
                y=well["y"],
                z=z_idx,
                concentration=well_data["max_concentration"],
                time_days=time_days
            )
            
        print(f"[溯源] 已加载 {len(self.observations)} 个监测井观测数据")
        
    def backward_particle_tracing(self, particles_per_well: int = 200,
                                  max_days_back: float = 200.0,
                                  dt_hours: float = 6.0) -> np.ndarray:
        """
        执行反向粒子追踪
        
        参数:
            particles_per_well: 每个监测井释放的粒子数
            max_days_back: 最大回溯时间（天）
            dt_hours: 时间步长（小时）
            
        返回:
            粒子位置概率密度场
        """
        print("[溯源] 开始反向粒子追踪...")
        
        # 只处理检测到污染物的监测井
        detected_obs = [obs for obs in self.observations if obs["detected"]]
        
        if len(detected_obs) == 0:
            print("[溯源] 警告：没有检测到污染物的监测井，使用所有监测井")
            detected_obs = self.observations
            
        vx = self.darcy_solver.velocity_x
        vy = self.darcy_solver.velocity_y
        vz = self.darcy_solver.velocity_z
        
        dt = dt_hours * 3600
        max_steps = int(max_days_back * 86400 / dt)
        
        self.particle_results = []
        particle_id = 0
        
        # 计算总浓度用于权重
        total_conc = sum(obs["concentration"] for obs in detected_obs) + 1e-20
        
        for obs in detected_obs:
            weight = obs["concentration"] / total_conc
            
            for _ in range(particles_per_well):
                # 在监测井周围添加小的随机扰动
                jitter_x = np.random.uniform(-1, 1)
                jitter_y = np.random.uniform(-1, 1)
                jitter_z = np.random.uniform(-1, 1)
                
                start_x = obs["x"] + jitter_x
                start_y = obs["y"] + jitter_y
                start_z = obs["z"] + jitter_z
                
                # 确保在边界内
                start_x = min(max(start_x, 1), self.nx - 2)
                start_y = min(max(start_y, 1), self.ny - 2)
                start_z = min(max(start_z, 1), self.nz - 2)
                
                particle = BackwardParticle(
                    start_x=start_x,
                    start_y=start_y,
                    start_z=start_z,
                    particle_id=particle_id
                )
                particle.weight = weight
                
                # 反向追踪
                for _ in range(max_steps):
                    alive = particle.step_backward(
                        vx, vy, vz,
                        self.nx, self.ny, self.nz,
                        dt=dt,
                        diffusivity=1e-5  # 略大的扩散以考虑不确定性
                    )
                    if not alive:
                        break
                        
                self.particle_results.append(particle)
                particle_id += 1
                
        print(f"[溯源] 追踪完成，共释放 {len(self.particle_results)} 个粒子")
        
        # 构建概率密度场
        self.probability_field = self._build_probability_field()
        
        # 找到最可能的源位置
        self.trace_result = self._analyze_trace_result()
        
        return self.probability_field
        
    def _build_probability_field(self, sigma: float = 2.0) -> np.ndarray:
        """
        根据粒子路径构建污染源概率密度场
        
        参数:
            sigma: 高斯核的标准差（网格单位）
            
        返回:
            3D概率密度场
        """
        prob_field = np.zeros((self.nx, self.ny, self.nz))
        
        # 收集所有粒子经过的位置
        all_positions = []
        all_weights = []
        
        for particle in self.particle_results:
            # 对路径上的每个位置加权（越靠前的位置权重越大，因为更接近源）
            n_points = len(particle.path)
            for i, (x, y, z) in enumerate(particle.path):
                # 位置权重：时间越早（路径后端）权重越高
                pos_weight = (i / max(n_points - 1, 1)) ** 2
                all_positions.append((x, y, z))
                all_weights.append(particle.weight * pos_weight)
                
        if not all_positions:
            return prob_field
            
        all_positions = np.array(all_positions)
        all_weights = np.array(all_weights)
        
        # 高斯核密度估计（使用快速网格累加）
        print(f"[溯源] 正在计算概率密度场，样本数: {len(all_positions)}...")
        
        # 创建坐标网格
        x_grid, y_grid, z_grid = np.meshgrid(
            np.arange(self.nx),
            np.arange(self.ny),
            np.arange(self.nz),
            indexing='ij'
        )
        
        # 使用简化方法：对每个位置附近的网格累加
        sigma2 = sigma ** 2
        
        # 分块处理以节省内存
        chunk_size = 1000
        for i in range(0, len(all_positions), chunk_size):
            chunk_pos = all_positions[i:i+chunk_size]
            chunk_w = all_weights[i:i+chunk_size]
            
            for pos, w in zip(chunk_pos, chunk_w):
                px, py, pz = pos
                
                # 只处理位置附近3-sigma范围内的网格
                x_min = max(0, int(px - 3 * sigma))
                x_max = min(self.nx, int(px + 3 * sigma) + 1)
                y_min = max(0, int(py - 3 * sigma))
                y_max = min(self.ny, int(py + 3 * sigma) + 1)
                z_min = max(0, int(pz - 3 * sigma))
                z_max = min(self.nz, int(pz + 3 * sigma) + 1)
                
                if x_min >= x_max or y_min >= y_max or z_min >= z_max:
                    continue
                    
                # 计算高斯权重
                dx = x_grid[x_min:x_max, y_min:y_max, z_min:z_max] - px
                dy = y_grid[x_min:x_max, y_min:y_max, z_min:z_max] - py
                dz = z_grid[x_min:x_max, y_min:y_max, z_min:z_max] - pz
                
                dist2 = dx**2 + dy**2 + dz**2
                gauss = np.exp(-dist2 / (2 * sigma2))
                
                prob_field[x_min:x_max, y_min:y_max, z_min:z_max] += w * gauss
                
        # 归一化
        max_val = np.max(prob_field)
        if max_val > 0:
            prob_field /= max_val
            
        print(f"[溯源] 概率密度场构建完成，最大值位置: {np.unravel_index(np.argmax(prob_field), prob_field.shape)}")
        
        return prob_field
        
    def _analyze_trace_result(self) -> Dict:
        """
        分析溯源结果，提取最可能的污染源位置
        
        返回:
            溯源结果字典
        """
        if self.probability_field is None:
            return {"error": "未执行溯源计算"}
            
        # 找到最大概率位置
        max_idx = np.unravel_index(np.argmax(self.probability_field), self.probability_field.shape)
        max_x, max_y, max_z = max_idx
        max_prob = float(self.probability_field[max_idx])
        
        # 找到概率大于阈值的区域
        threshold = 0.5
        high_prob_cells = np.where(self.probability_field > threshold)
        high_prob_volume = len(high_prob_cells[0]) * \
                           self.geology.dx * self.geology.dy * self.geology.dz
        
        # 计算高概率区域的中心
        if len(high_prob_cells[0]) > 0:
            center_x = float(np.mean(high_prob_cells[0]))
            center_y = float(np.mean(high_prob_cells[1]))
            center_z = float(np.mean(high_prob_cells[2]))
        else:
            center_x, center_y, center_z = float(max_x), float(max_y), float(max_z)
            
        # 计算各方向的概率分布（边际分布）
        prob_x = np.sum(self.probability_field, axis=(1, 2))
        prob_y = np.sum(self.probability_field, axis=(0, 2))
        prob_z = np.sum(self.probability_field, axis=(0, 1))
        
        # 归一化边际分布
        if np.sum(prob_x) > 0:
            prob_x = prob_x / np.sum(prob_x)
            prob_y = prob_y / np.sum(prob_y)
            prob_z = prob_z / np.sum(prob_z)
            
        # 计算置信区间（68%和95%）
        def confidence_interval(marginal: np.ndarray, confidence: float = 0.68) -> Tuple[int, int]:
            total = 0.0
            idx_sorted = np.argsort(-marginal)
            cum_prob = np.cumsum(marginal[idx_sorted])
            included = idx_sorted[cum_prob <= confidence]
            if len(included) == 0:
                included = [idx_sorted[0]]
            return (int(np.min(included)), int(np.max(included)))
            
        x_68 = confidence_interval(prob_x, 0.68)
        y_68 = confidence_interval(prob_y, 0.68)
        z_68 = confidence_interval(prob_z, 0.68)
        x_95 = confidence_interval(prob_x, 0.95)
        y_95 = confidence_interval(prob_y, 0.95)
        z_95 = confidence_interval(prob_z, 0.95)
        
        # 分析监测井数据
        used_wells = [obs for obs in self.observations if obs["detected"]]
        if not used_wells:
            used_wells = self.observations
            
        return {
            "most_likely_position": {
                "x": int(max_x),
                "y": int(max_y),
                "z": int(max_z),
                "probability": max_prob
            },
            "high_probability_center": {
                "x": center_x,
                "y": center_y,
                "z": center_z
            },
            "confidence_intervals": {
                "68%": {"x": list(x_68), "y": list(y_68), "z": list(z_68)},
                "95%": {"x": list(x_95), "y": list(y_95), "z": list(z_95)}
            },
            "high_probability_volume_m3": float(high_prob_volume),
            "high_probability_threshold": threshold,
            "marginal_distributions": {
                "x": prob_x.tolist(),
                "y": prob_y.tolist(),
                "z": prob_z.tolist()
            },
            "probability_field_stats": {
                "max": float(np.max(self.probability_field)),
                "mean": float(np.mean(self.probability_field)),
                "std": float(np.std(self.probability_field))
            },
            "particle_count": len(self.particle_results),
            "used_observations_count": len(used_wells),
            "observations": used_wells,
            "method": "反向粒子追踪 + 高斯核密度估计"
        }
        
    def estimate_source_strength(self, sim: PollutionSimulation,
                                 estimated_position: Dict,
                                 target_concentration: float) -> float:
        """
        估算污染源强度（简化方法）
        
        参数:
            sim: 模拟对象（用于获取流速等参数）
            estimated_position: 估计的源位置 {'x':, 'y':, 'z':}
            target_concentration: 观测到的最大浓度
            
        返回:
            估计的源强（kg/(m^3·s)）
        """
        # 简化的一维对流扩散方程解来估算源强
        # C_max ≈ (S * dx * dy * dz) / (n_e * 2 * sqrt(pi * D_L * t))  * exp(-...)
        # 这里使用更简单的比例关系估算
        
        x = estimated_position["x"]
        y = estimated_position["y"]
        z = estimated_position["z"]
        
        # 获取该位置的参数
        ne = self.geology.effective_porosity_field[x, y, z]
        
        # 平均流速
        vx = self.darcy_solver.velocity_x[x, y, z]
        vy = self.darcy_solver.velocity_y[x, y, z]
        v_mag = np.sqrt(vx**2 + vy**2) + 1e-10
        
        # 计算到最近监测井的距离
        min_dist = float('inf')
        for obs in self.observations:
            if obs["detected"]:
                dist = np.sqrt((obs["x"] - x)**2 + (obs["y"] - y)**2)
                min_dist = min(min_dist, dist)
                
        min_dist = max(min_dist, 1.0) * self.geology.dx
        
        # 纵向弥散系数
        alpha_L = self.geology.longitudinal_disp_field[x, y, z]
        D_L = alpha_L * v_mag + 1e-9
        
        # 估算传播时间
        travel_time = min_dist / v_mag
        
        # 使用高斯羽流中心浓度公式反推源强
        # C(x, y=0, z=0) = (S) / (n_e * v * 2 * pi * sigma_y * sigma_z) * exp(...)
        # 其中 sigma_y = sqrt(2*alpha_T*x), sigma_z = sqrt(2*alpha_Tv*x)
        alpha_T = self.geology.transverse_disp_field[x, y, z]
        sigma_y = np.sqrt(2 * alpha_T * min_dist)
        sigma_z = np.sqrt(2 * alpha_T * min_dist * 0.3)  # 垂直弥散更小
        
        # 网格体积
        cell_volume = self.geology.dx * self.geology.dy * self.geology.dz
        
        # 反推源强（考虑网格和时间的转换）
        # S [kg/(m^3·s)] * cell_volume [m^3] = 质量排放率 [kg/s]
        # C [kg/m^3] * ne * v * 2*pi*sigma_y*sigma_z [m^3/s] = 质量通量 [kg/s]
        
        estimated_S = (target_concentration * ne * v_mag * 2 * np.pi * sigma_y * sigma_z) / cell_volume
        
        # 乘以安全系数（简化假设往往低估）
        estimated_S *= 2.0
        
        print(f"[溯源] 源强估算: {estimated_S:.2e} kg/(m^3·s)")
        print(f"[溯源]   流速: {v_mag:.2e} m/s, 距离: {min_dist:.1f} m, 时间: {travel_time/86400:.1f} 天")
        
        return float(estimated_S)
        
    def get_trace_slice(self, axis: str = "z", index: int = 12) -> Dict:
        """
        获取溯源概率场的切片
        
        参数:
            axis: 切片轴向
            index: 切片索引
            
        返回:
            切片数据
        """
        if self.probability_field is None:
            return {"error": "未执行溯源计算"}
            
        prob = self.probability_field
        
        if axis == "x":
            idx = min(max(index, 0), self.nx - 1)
            slice_data = prob[idx, :, :]
        elif axis == "y":
            idx = min(max(index, 0), self.ny - 1)
            slice_data = prob[:, idx, :]
        else:
            idx = min(max(index, 0), self.nz - 1)
            slice_data = prob[:, :, idx]
            
        return {
            "axis": axis,
            "index": index,
            "shape": list(slice_data.shape),
            "data": slice_data.tolist(),
            "min": float(np.min(slice_data)),
            "max": float(np.max(slice_data))
        }
        
    def get_full_trace_result(self) -> Dict:
        """
        获取完整的溯源结果
        """
        result = {
            "trace_result": self.trace_result,
            "probability_field": None
        }
        
        if self.probability_field is not None:
            # 只返回统计信息和下采样数据
            result["probability_field"] = {
                "shape": list(self.probability_field.shape),
                "data": self.probability_field.tolist(),
                "min": float(np.min(self.probability_field)),
                "max": float(np.max(self.probability_field)),
                "mean": float(np.mean(self.probability_field))
            }
            
        return result


def run_demo_tracing():
    """
    运行溯源演示
    """
    print("=" * 60)
    print("地下水污染溯源反演系统 - 演示")
    print("=" * 60)
    
    # 第一步：运行正演模拟生成观测数据
    print("\n[第一步] 运行正演模拟...")
    sim = PollutionSimulation()
    sim.configure_flow()
    sim.initialize_simulation(decay_rate=1e-8)
    sim.run_simulation(total_days=60.0, save_interval_days=2.0)
    
    # 第二步：执行溯源反演
    print("\n[第二步] 执行污染源溯源...")
    tracer = SourceTracing(sim.geology, sim.darcy_solver)
    tracer.add_observations_from_simulation(sim)
    
    # 运行反向粒子追踪
    tracer.backward_particle_tracing(
        particles_per_well=150,
        max_days_back=150.0,
        dt_hours=12.0
    )
    
    # 输出结果
    result = tracer.trace_result
    
    print("\n" + "=" * 60)
    print("溯源结果")
    print("=" * 60)
    
    print(f"\n最可能的污染源位置:")
    pos = result["most_likely_position"]
    print(f"  X={pos['x']}, Y={pos['y']}, Z={pos['z']}, 概率={pos['probability']:.3f}")
    
    # 与真实源位置比较
    print(f"\n真实污染源位置:")
    for source in sim.sources:
        print(f"  {source.source_id}: X={source.x}, Y={source.y}, Z={source.z}")
        
        # 计算误差
        dist = np.sqrt((pos['x'] - source.x)**2 + 
                       (pos['y'] - source.y)**2 +
                       (pos['z'] - source.z)**2)
        print(f"  定位误差: {dist:.1f} 个网格 ({dist * sim.geology.dx:.1f} m)")
    
    print(f"\n68%置信区间: {result['confidence_intervals']['68%']}")
    print(f"95%置信区间: {result['confidence_intervals']['95%']}")
    print(f"\n高概率区域体积: {result['high_probability_volume_m3']:.1f} m³")
    
    # 估算源强
    print("\n[第三步] 估算污染源强度...")
    if result and sim.sources:
        obs_max = max(obs["concentration"] for obs in tracer.observations if obs["detected"])
        estimated_S = tracer.estimate_source_strength(
            sim, result["most_likely_position"], obs_max
        )
        true_S = sim.sources[0].strength
        print(f"\n真实源强: {true_S:.2e} kg/(m^3·s)")
        print(f"估计源强: {estimated_S:.2e} kg/(m^3·s)")
        print(f"源强误差: {abs(estimated_S - true_S) / true_S * 100:.1f}%")
    
    return tracer


if __name__ == "__main__":
    run_demo_tracing()
