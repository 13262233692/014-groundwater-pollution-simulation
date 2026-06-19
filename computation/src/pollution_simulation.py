# -*- coding: utf-8 -*-
"""
污染物扩散模拟模块
整合地质模型、渗流求解器和对流扩散求解器
支持多种污染源类型和时间变化模式
"""
import numpy as np
from typing import Dict, List, Tuple, Optional
import sys
import os

# 添加当前目录到路径
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from geology_model import GeologyModel, create_default_geology_model
from fem_solver import DarcySolver, AdvectionDiffusionSolver


class PollutionSource:
    """
    污染源类，定义污染源的位置、强度和时间变化
    """
    
    def __init__(self, source_id: str, source_type: str = "point",
                 x: int = 20, y: int = 25, z: int = 12,
                 strength: float = 1e-4,  # kg/(m^3·s)
                 start_time: float = 0.0,
                 duration: float = None,  # None表示持续排放
                 time_pattern: str = "constant",
                 description: str = ""):
        """
        初始化污染源
        
        参数:
            source_id: 污染源编号
            source_type: 污染源类型（point点源, area面源, volume体源）
            x: X方向位置（网格索引）
            y: Y方向位置（网格索引）
            z: Z方向位置（网格索引）
            strength: 源强（排放速率）
            start_time: 开始排放时间（秒）
            duration: 排放持续时间（秒），None表示持续
            time_pattern: 时间变化模式（constant恒定, pulse脉冲, linear线性变化, periodic周期）
            description: 污染源描述
        """
        self.source_id = source_id
        self.source_type = source_type
        self.x = x
        self.y = y
        self.z = z
        self.strength = strength
        self.start_time = start_time
        self.duration = duration
        self.time_pattern = time_pattern
        self.description = description
        
        # 面源/体源的范围
        self.x_range: Tuple[int, int] = (x, x + 2)
        self.y_range: Tuple[int, int] = (y, y + 2)
        self.z_range: Tuple[int, int] = (z, z + 2)
        
    def get_current_strength(self, current_time: float) -> float:
        """
        获取当前时刻的源强
        
        参数:
            current_time: 当前模拟时间（秒）
            
        返回:
            当前时刻的源强值
        """
        # 检查是否在排放时段内
        if current_time < self.start_time:
            return 0.0
            
        if self.duration is not None and current_time > self.start_time + self.duration:
            return 0.0
            
        rel_time = current_time - self.start_time
        
        if self.time_pattern == "constant":
            # 恒定排放
            return self.strength
            
        elif self.time_pattern == "pulse":
            # 脉冲排放（高斯型）
            sigma = (self.duration or 86400) / 6
            center = (self.duration or 86400) / 2
            return self.strength * np.exp(-0.5 * ((rel_time - center) / sigma) ** 2)
            
        elif self.time_pattern == "linear":
            # 线性递增然后递减
            total_dur = self.duration or 86400
            if rel_time < total_dur / 2:
                return self.strength * (rel_time / (total_dur / 2))
            else:
                return self.strength * (1 - (rel_time - total_dur/2) / (total_dur/2))
                
        elif self.time_pattern == "periodic":
            # 周期排放（正弦函数，正半周）
            period = 86400 * 7  # 一周周期
            phase = rel_time % period
            if phase < period / 2:
                return self.strength * np.sin(2 * np.pi * phase / period)
            else:
                return 0.0
                
        else:
            return self.strength
            
    def get_source_field(self, nx: int, ny: int, nz: int,
                         dx: float, dy: float, dz: float,
                         current_time: float) -> np.ndarray:
        """
        生成当前时刻的源强场
        
        参数:
            nx, ny, nz: 网格尺寸
            dx, dy, dz: 网格间距
            current_time: 当前模拟时间
            
        返回:
            源强场数组 (nx, ny, nz)
        """
        source_field = np.zeros((nx, ny, nz))
        current_strength = self.get_current_strength(current_time)
        
        if current_strength <= 0:
            return source_field
            
        if self.source_type == "point":
            # 点源：单个网格
            xi = min(max(self.x, 0), nx - 1)
            yi = min(max(self.y, 0), ny - 1)
            zi = min(max(self.z, 0), nz - 1)
            source_field[xi, yi, zi] = current_strength
            
        elif self.source_type == "area":
            # 面源：水平范围内的网格
            x0, x1 = self.x_range
            y0, y1 = self.y_range
            zi = min(max(self.z, 0), nz - 1)
            x0 = min(max(x0, 0), nx - 1)
            x1 = min(max(x1, 0), nx - 1)
            y0 = min(max(y0, 0), ny - 1)
            y1 = min(max(y1, 0), ny - 1)
            source_field[x0:x1+1, y0:y1+1, zi] = current_strength
            
        elif self.source_type == "volume":
            # 体源：三维范围内的网格
            x0, x1 = self.x_range
            y0, y1 = self.y_range
            z0, z1 = self.z_range
            x0 = min(max(x0, 0), nx - 1)
            x1 = min(max(x1, 0), nx - 1)
            y0 = min(max(y0, 0), ny - 1)
            y1 = min(max(y1, 0), ny - 1)
            z0 = min(max(z0, 0), nz - 1)
            z1 = min(max(z1, 0), nz - 1)
            source_field[x0:x1+1, y0:y1+1, z0:z1+1] = current_strength
            
        return source_field
        
    def to_dict(self) -> Dict:
        """
        转换为字典格式
        """
        return {
            "source_id": self.source_id,
            "source_type": self.source_type,
            "position": {"x": self.x, "y": self.y, "z": self.z},
            "strength": self.strength,
            "start_time": self.start_time,
            "duration": self.duration,
            "time_pattern": self.time_pattern,
            "description": self.description
        }


class PollutionSimulation:
    """
    污染物扩散模拟主类
    整合所有模块，提供完整的模拟流程
    """
    
    def __init__(self, geology_model: Optional[GeologyModel] = None):
        """
        初始化模拟系统
        
        参数:
            geology_model: 地质模型，None则创建默认模型
        """
        # 创建或使用给定的地质模型
        self.geology = geology_model or create_default_geology_model()
        
        # 初始化求解器
        self.darcy_solver = DarcySolver(self.geology)
        self.advection_diffusion = AdvectionDiffusionSolver(self.geology, self.darcy_solver)
        
        # 污染源列表
        self.sources: List[PollutionSource] = []
        
        # 模拟状态
        self.is_initialized = False
        self.simulation_completed = False
        self.current_time = 0.0
        self.total_simulation_time = 0.0
        
        # 监测井数据
        self.monitoring_well_data: List[Dict] = []
        
    def configure_flow(self, head_left: float = 52.0, head_right: float = 48.0,
                       head_top: Optional[float] = None, 
                       head_bottom: Optional[float] = None):
        """
        配置渗流场边界条件并求解
        
        参数:
            head_left: 左边界水头（x=0）
            head_right: 右边界水头（x=nx-1）
            head_top: 顶部水头（z=0）
            head_bottom: 底部水头（z=nz-1）
        """
        print("[模拟] 正在求解渗流场...")
        self.darcy_solver.set_boundary_conditions(
            head_left=head_left,
            head_right=head_right,
            head_top=head_top,
            head_bottom=head_bottom
        )
        self.darcy_solver.solve_steady_state()
        print(f"[模拟] 渗流场求解完成，水头范围: "
              f"{np.min(self.darcy_solver.hydraulic_head):.2f} ~ "
              f"{np.max(self.darcy_solver.hydraulic_head):.2f} m")
        
        # 计算水力梯度
        grad = (head_left - head_right) / (self.geology.nx * self.geology.dx)
        print(f"[模拟] 平均水力梯度: {grad:.4f}")
        
    def add_source(self, source: PollutionSource):
        """
        添加污染源
        
        参数:
            source: 污染源对象
        """
        self.sources.append(source)
        
    def add_default_sources(self):
        """
        添加默认的污染源（一个位于第4层砂层中的点源）
        """
        default_source = PollutionSource(
            source_id="SRC-001",
            source_type="point",
            x=20,
            y=25,
            z=12,  # 位于第4层砂层中
            strength=5e-5,  # kg/(m^3·s)
            start_time=0.0,
            duration=86400 * 30,  # 排放30天
            time_pattern="constant",
            description="默认污染源：工厂泄漏点源，位于砂层中部，持续排放30天"
        )
        self.add_source(default_source)
        
        # 添加第二个源（可选）
        source2 = PollutionSource(
            source_id="SRC-002",
            source_type="area",
            x=5,
            y=10,
            z=8,  # 位于第3层黏土层上方
            strength=1e-5,
            start_time=86400 * 10,  # 第10天开始排放
            duration=86400 * 20,
            time_pattern="linear",
            description="辅助污染源：面源污染，线性递增递减模式"
        )
        self.add_source(source2)
        
        print(f"[模拟] 已添加 {len(self.sources)} 个污染源")
        
    def initialize_simulation(self, initial_concentration: float = 0.0,
                              decay_rate: float = 0.0,
                              time_step: float = 3600.0,
                              use_adaptive_dt: bool = True,
                              cfl_number: float = 0.5):
        """
        初始化污染物模拟
        
        参数:
            initial_concentration: 初始浓度
            decay_rate: 污染物衰减系数
            time_step: 目标时间步长（秒）
            use_adaptive_dt: 是否使用自适应时间步长
            cfl_number: CFL数（稳定性安全系数）
        """
        # 确保渗流场已求解
        if self.darcy_solver.hydraulic_head is None:
            self.configure_flow()
            
        # 如果没有污染源，添加默认源
        if len(self.sources) == 0:
            self.add_default_sources()
            
        # 设置对流扩散求解器
        self.advection_diffusion.set_initial_condition(initial_concentration)
        self.advection_diffusion.set_decay_rate(decay_rate)
        self.advection_diffusion.set_time_step_control(
            target_dt=time_step,
            cfl_number=cfl_number,
            use_adaptive=use_adaptive_dt
        )
        
        self.current_time = 0.0
        self.is_initialized = True
        self.monitoring_well_data = []
        
        print(f"[模拟] 模拟初始化完成，目标dt: {time_step/3600:.1f} 小时, "
              f"CFL={cfl_number}, 自适应={'开' if use_adaptive_dt else '关'}")
        
    def _update_source_term(self):
        """
        根据当前时间更新所有污染源的源强场
        """
        nx, ny, nz = self.geology.nx, self.geology.ny, self.geology.nz
        dx, dy, dz = self.geology.dx, self.geology.dy, self.geology.dz
        
        total_source = np.zeros((nx, ny, nz))
        for source in self.sources:
            total_source += source.get_source_field(nx, ny, nz, dx, dy, dz, self.current_time)
            
        self.advection_diffusion.set_source_term(total_source)
        
        return np.sum(total_source > 0)
        
    def run_simulation(self, total_days: float = 100.0,
                       save_interval_days: float = 1.0) -> Dict:
        """
        运行完整的模拟
        
        参数:
            total_days: 总模拟时间（天）
            save_interval_days: 保存监测数据的间隔（天）
            
        返回:
            模拟结果摘要
        """
        if not self.is_initialized:
            self.initialize_simulation()
            
        total_time = total_days * 86400  # 转换为秒
        save_interval = save_interval_days * 86400
        self.total_simulation_time = total_time
        
        # 获取监测井
        wells = self.geology.get_monitoring_wells()
        
        # 初始化：保存初始状态
        initial_well_data = {
            "time": 0.0,
            "time_seconds": 0.0,
            "wells": [self.advection_diffusion.get_concentration_at_well(w) for w in wells]
        }
        self.monitoring_well_data.append(initial_well_data)
        
        next_save_time = save_interval
        step_count = 0
        max_concentration = 0.0
        
        print(f"[模拟] 开始模拟，总时间: {total_days} 天，保存间隔: {save_interval_days} 天")
        print(f"[模拟] 自适应时间步长={'开' if self.advection_diffusion.use_adaptive_dt else '关'}, "
              f"目标dt={self.advection_diffusion.target_dt/3600:.1f}h")
        
        target_time = total_time
        
        while self.current_time < target_time:
            # 更新源强
            active_sources = self._update_source_term()
            
            # 推进一个时间步
            actual_dt = self.advection_diffusion.step_forward_euler()
            self.current_time = self.advection_diffusion.current_time
            step_count += 1
            
            # 定期保存监测井数据（按固定时间间隔）
            while self.current_time >= next_save_time and next_save_time <= total_time:
                time_days = next_save_time / 86400
                well_data = {
                    "time": time_days,
                    "time_seconds": next_save_time,
                    "wells": [self.advection_diffusion.get_concentration_at_well(w) for w in wells]
                }
                self.monitoring_well_data.append(well_data)
                next_save_time += save_interval
                
                # 定期打印进度
                max_conc = np.max(self.advection_diffusion.concentration)
                max_concentration = max(max_concentration, max_conc)
                progress = min(100.0, self.current_time / total_time * 100)
                active_count = "有" if active_sources > 0 else "无"
                print(f"[模拟进度] {progress:5.1f}% | "
                      f"时间: {time_days:6.1f} 天 | "
                      f"步长: {actual_dt/3600:.2f}h | "
                      f"最大浓度: {max_conc:.6f} kg/m³ | "
                      f"源: {active_count}活动")
        
        # 保存最后一个时间点
        if self.current_time >= total_time and self.monitoring_well_data[-1]["time_seconds"] < total_time:
            time_days = total_time / 86400
            well_data = {
                "time": time_days,
                "time_seconds": total_time,
                "wells": [self.advection_diffusion.get_concentration_at_well(w) for w in wells]
            }
            self.monitoring_well_data.append(well_data)
                
        self.simulation_completed = True
        final_max = np.max(self.advection_diffusion.concentration)
        print(f"[模拟] 模拟完成！共 {step_count} 步, 总时间: {self.current_time/86400:.1f} 天, "
              f"最大浓度: {max(final_max, max_concentration):.6f} kg/m³")
        print(f"[模拟] 自适应调整次数: {self.advection_diffusion.adaptive_dt_changes}")
        
        return self.get_simulation_summary()
        
    def get_concentration_slice(self, axis: str = "z", index: int = 12) -> Dict:
        """
        获取浓度场的某一剖面切片
        
        参数:
            axis: 切片轴向 ("x", "y", "z")
            index: 切片索引位置
            
        返回:
            切片浓度数据
        """
        if self.advection_diffusion.concentration is None:
            return {"error": "未运行模拟"}
            
        conc = self.advection_diffusion.concentration
        
        if axis == "x":
            idx = min(max(index, 0), self.geology.nx - 1)
            slice_data = conc[idx, :, :]
        elif axis == "y":
            idx = min(max(index, 0), self.geology.ny - 1)
            slice_data = conc[:, idx, :]
        else:  # z
            idx = min(max(index, 0), self.geology.nz - 1)
            slice_data = conc[:, :, idx]
            
        return {
            "axis": axis,
            "index": index,
            "shape": list(slice_data.shape),
            "data": slice_data.tolist(),
            "min": float(np.min(slice_data)),
            "max": float(np.max(slice_data)),
            "mean": float(np.mean(slice_data))
        }
        
    def get_full_concentration(self) -> Dict:
        """
        获取完整的浓度场数据（下采样以减小数据量）
        """
        if self.advection_diffusion.concentration is None:
            return {"error": "未运行模拟"}
            
        conc = self.advection_diffusion.concentration
        
        # 对大数据进行适度下采样
        nx, ny, nz = conc.shape
        
        return {
            "shape": [nx, ny, nz],
            "data": conc.tolist(),
            "min": float(np.min(conc)),
            "max": float(np.max(conc)),
            "mean": float(np.mean(conc)),
            "std": float(np.std(conc)),
            "time_days": self.current_time / 86400
        }
        
    def get_monitoring_data(self) -> Dict:
        """
        获取监测井的时间序列数据
        
        返回:
            各监测井的浓度时间序列
        """
        wells = self.geology.get_monitoring_wells()
        
        result = {
            "times_days": [d["time"] for d in self.monitoring_well_data],
            "times_seconds": [d["time_seconds"] for d in self.monitoring_well_data],
            "wells": {}
        }
        
        for i, well in enumerate(wells):
            well_id = well["well_id"]
            avg_conc = [d["wells"][i]["average_concentration"] for d in self.monitoring_well_data]
            max_conc = [d["wells"][i]["max_concentration"] for d in self.monitoring_well_data]
            profile = self.monitoring_well_data[-1]["wells"][i] if self.monitoring_well_data else None
            
            result["wells"][well_id] = {
                "name": well["name"],
                "average_concentrations": avg_conc,
                "max_concentrations": max_conc,
                "final_profile": profile,
                "well_info": well
            }
            
        return result
        
    def get_simulation_summary(self) -> Dict:
        """
        获取模拟结果摘要
        
        返回:
            模拟摘要信息
        """
        conc = self.advection_diffusion.concentration
        head = self.darcy_solver.hydraulic_head
        vx = self.darcy_solver.velocity_x
        vy = self.darcy_solver.velocity_y
        vz = self.darcy_solver.velocity_z
        
        v_mag = np.sqrt(vx**2 + vy**2 + vz**2)
        
        # 统计超标区域（假设标准值为0.001 kg/m³）
        threshold = 0.001
        exceed_count = np.sum(conc > threshold)
        exceed_volume = exceed_count * self.geology.dx * self.geology.dy * self.geology.dz
        
        return {
            "completed": self.simulation_completed,
            "simulation_time_days": self.current_time / 86400,
            "total_simulation_days": self.total_simulation_time / 86400,
            "grid": {
                "nx": self.geology.nx,
                "ny": self.geology.ny,
                "nz": self.geology.nz
            },
            "hydraulic_head": {
                "min": float(np.min(head)),
                "max": float(np.max(head)),
                "mean": float(np.mean(head))
            },
            "velocity": {
                "max_magnitude": float(np.max(v_mag)),
                "mean_magnitude": float(np.mean(v_mag)),
                "mean_x": float(np.mean(vx)),
                "mean_y": float(np.mean(vy)),
                "mean_z": float(np.mean(vz))
            },
            "concentration": {
                "min": float(np.min(conc)),
                "max": float(np.max(conc)),
                "mean": float(np.mean(conc)),
                "std": float(np.std(conc))
            },
            "exceedance": {
                "threshold_kg_m3": threshold,
                "exceed_volume_m3": float(exceed_volume),
                "exceed_cells": int(exceed_count),
                "total_cells": int(conc.size),
                "exceed_percent": float(exceed_count / conc.size * 100)
            },
            "sources": [s.to_dict() for s in self.sources],
            "monitoring_wells_data_count": len(self.monitoring_well_data)
        }


def run_default_simulation() -> PollutionSimulation:
    """
    运行默认的模拟配置
    
    返回:
        完成的模拟对象
    """
    print("=" * 60)
    print("地下水污染扩散模拟系统 - 默认模拟")
    print("=" * 60)
    
    sim = PollutionSimulation()
    
    # 配置渗流场
    sim.configure_flow(head_left=52.0, head_right=48.0)
    
    # 初始化模拟
    sim.initialize_simulation(
        initial_concentration=0.0,
        decay_rate=1e-8,  # 轻微衰减
        time_step=3600.0  # 1小时步长
    )
    
    # 运行模拟100天
    sim.run_simulation(total_days=100.0, save_interval_days=1.0)
    
    # 打印摘要
    summary = sim.get_simulation_summary()
    print("\n" + "=" * 60)
    print("模拟摘要")
    print("=" * 60)
    print(f"最大浓度: {summary['concentration']['max']:.6f} kg/m³")
    print(f"平均速度: {summary['velocity']['mean_magnitude']:.6f} m/s")
    print(f"超标体积: {summary['exceedance']['exceed_volume_m3']:.2f} m³")
    print(f"超标比例: {summary['exceedance']['exceed_percent']:.2f}%")
    
    return sim


if __name__ == "__main__":
    run_default_simulation()
