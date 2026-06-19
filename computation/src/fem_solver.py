# -*- coding: utf-8 -*-
"""
有限差分PDE求解器模块
用于求解：
1. Darcy渗流方程 - 计算水头场和速度场
2. 对流扩散方程 - 计算污染物输运
采用三维有限差分方法（7点差分格式）
"""
import numpy as np
from typing import Dict, List, Tuple, Optional
from scipy.sparse import lil_matrix, csr_matrix
from scipy.sparse.linalg import spsolve


class DarcySolver:
    """
    Darcy渗流方程求解器
    求解稳态渗流方程：div(K * grad(h)) = 0
    其中h为水头，K为渗透系数张量
    """
    
    def __init__(self, geology_model):
        """
        初始化Darcy求解器
        
        参数:
            geology_model: 地质模型对象
        """
        self.geology = geology_model
        self.nx = geology_model.nx
        self.ny = geology_model.ny
        self.nz = geology_model.nz
        self.dx = geology_model.dx
        self.dy = geology_model.dy
        self.dz = geology_model.dz
        
        # 水头场
        self.hydraulic_head: Optional[np.ndarray] = None
        # 速度场
        self.velocity_x: Optional[np.ndarray] = None
        self.velocity_y: Optional[np.ndarray] = None
        self.velocity_z: Optional[np.ndarray] = None
        
    def _index(self, i: int, j: int, k: int) -> int:
        """
        将3D索引转换为1D索引
        
        参数:
            i: X方向索引
            j: Y方向索引
            k: Z方向索引
            
        返回:
            1D线性索引
        """
        return i * self.ny * self.nz + j * self.nz + k
    
    def set_boundary_conditions(self, head_left: float = 52.0, 
                                head_right: float = 48.0,
                                head_top: Optional[float] = None,
                                head_bottom: Optional[float] = None):
        """
        设置边界条件
        默认设置为东西向（X方向）水头差，形成东西向渗流
        
        参数:
            head_left: 左边界水头（x=0）
            head_right: 右边界水头（x=nx-1）
            head_top: 顶部边界水头（z=0，可选）
            head_bottom: 底部边界水头（z=nz-1，可选）
        """
        self.bc_left = head_left
        self.bc_right = head_right
        self.bc_top = head_top
        self.bc_bottom = head_bottom
        
    def solve_steady_state(self) -> np.ndarray:
        """
        求解稳态Darcy渗流方程
        使用有限差分法构建稀疏线性方程组，采用7点差分格式
        
        返回:
            水头场数组 (nx, ny, nz)
        """
        n = self.nx * self.ny * self.nz
        K = self.geology.permeability_field
        
        # 构建稀疏矩阵和右端向量
        A = lil_matrix((n, n))
        b = np.zeros(n)
        
        # 遍历所有内部节点，构建方程
        for i in range(self.nx):
            for j in range(self.ny):
                for k in range(self.nz):
                    idx = self._index(i, j, k)
                    
                    # 处理边界条件
                    if i == 0:
                        # 左边界（定水头）
                        A[idx, idx] = 1.0
                        b[idx] = self.bc_left
                        continue
                        
                    if i == self.nx - 1:
                        # 右边界（定水头）
                        A[idx, idx] = 1.0
                        b[idx] = self.bc_right
                        continue
                        
                    if j == 0:
                        # 前边界（零通量，对称）
                        A[idx, idx] = 1.0
                        neighbor_idx = self._index(i, j + 1, k)
                        A[idx, neighbor_idx] = -1.0
                        b[idx] = 0.0
                        continue
                        
                    if j == self.ny - 1:
                        # 后边界（零通量，对称）
                        A[idx, idx] = 1.0
                        neighbor_idx = self._index(i, j - 1, k)
                        A[idx, neighbor_idx] = -1.0
                        b[idx] = 0.0
                        continue
                        
                    if k == 0 and self.bc_top is not None:
                        # 顶部定水头边界
                        A[idx, idx] = 1.0
                        b[idx] = self.bc_top
                        continue
                        
                    if k == self.nz - 1 and self.bc_bottom is not None:
                        # 底部定水头边界
                        A[idx, idx] = 1.0
                        b[idx] = self.bc_bottom
                        continue
                        
                    if k == 0:
                        # 顶部零通量边界（无入渗/蒸发）
                        A[idx, idx] = 1.0
                        neighbor_idx = self._index(i, j, k + 1)
                        A[idx, neighbor_idx] = -1.0
                        b[idx] = 0.0
                        continue
                        
                    if k == self.nz - 1:
                        # 底部零通量边界（隔水底板）
                        A[idx, idx] = 1.0
                        neighbor_idx = self._index(i, j, k - 1)
                        A[idx, neighbor_idx] = -1.0
                        b[idx] = 0.0
                        continue
                    
                    # 内部节点：7点差分格式
                    # div(K * grad(h)) ≈ 
                    #   [K_{i+1/2}(h_{i+1}-h_i) - K_{i-1/2}(h_i-h_{i-1})] / dx^2
                    # + [K_{j+1/2}(h_{j+1}-h_j) - K_{j-1/2}(h_j-h_{j-1})] / dy^2
                    # + [K_{k+1/2}(h_{k+1}-h_k) - K_{k-1/2}(h_k-h_{k-1})] / dz^2
                    # = 0
                    
                    # 调和平均计算界面渗透系数
                    K_x_e = 2 * K[i, j, k] * K[i+1, j, k] / (K[i, j, k] + K[i+1, j, k] + 1e-20)
                    K_x_w = 2 * K[i, j, k] * K[i-1, j, k] / (K[i, j, k] + K[i-1, j, k] + 1e-20)
                    K_y_n = 2 * K[i, j, k] * K[i, j+1, k] / (K[i, j, k] + K[i, j+1, k] + 1e-20)
                    K_y_s = 2 * K[i, j, k] * K[i, j-1, k] / (K[i, j, k] + K[i, j-1, k] + 1e-20)
                    K_z_u = 2 * K[i, j, k] * K[i, j, k+1] / (K[i, j, k] + K[i, j, k+1] + 1e-20)
                    K_z_d = 2 * K[i, j, k] * K[i, j, k-1] / (K[i, j, k] + K[i, j, k-1] + 1e-20)
                    
                    # 对角线元素
                    diag = (K_x_e + K_x_w) / self.dx**2 + \
                           (K_y_n + K_y_s) / self.dy**2 + \
                           (K_z_u + K_z_d) / self.dz**2
                    A[idx, idx] = diag
                    
                    # 相邻节点系数
                    A[idx, self._index(i+1, j, k)] = -K_x_e / self.dx**2
                    A[idx, self._index(i-1, j, k)] = -K_x_w / self.dx**2
                    A[idx, self._index(i, j+1, k)] = -K_y_n / self.dy**2
                    A[idx, self._index(i, j-1, k)] = -K_y_s / self.dy**2
                    A[idx, self._index(i, j, k+1)] = -K_z_u / self.dz**2
                    A[idx, self._index(i, j, k-1)] = -K_z_d / self.dz**2
                    
                    b[idx] = 0.0
        
        # 转换为CSR格式并求解
        A_csr = A.tocsr()
        h_flat = spsolve(A_csr, b)
        
        # 重塑为3D数组
        self.hydraulic_head = h_flat.reshape((self.nx, self.ny, self.nz))
        
        # 计算速度场
        self._compute_velocity_field()
        
        # 验证收敛性和质量守恒
        self.convergence_info = self._verify_convergence()
        
        return self.hydraulic_head
    
    def _verify_convergence(self) -> Dict:
        """
        验证渗流场的收敛性和质量守恒
        
        检查内容：
        1. 边界条件是否满足（定水头边界值正确）
        2. 内部节点残差是否接近零
        3. 质量守恒（流入量≈流出量）
        
        返回:
            收敛验证结果字典
        """
        h = self.hydraulic_head
        K = self.geology.permeability_field
        
        results = {
            "boundary_error": 0.0,
            "max_residual": 0.0,
            "mass_inflow": 0.0,
            "mass_outflow": 0.0,
            "mass_balance_error": 0.0,
            "mass_balance_error_percent": 0.0,
            "converged": True
        }
        
        # 1. 检查定水头边界误差
        bc_error = 0.0
        bc_count = 0
        
        # 左边界
        for j in range(self.ny):
            for k in range(self.nz):
                if hasattr(self, 'bc_left'):
                    bc_error += abs(h[0, j, k] - self.bc_left)
                    bc_count += 1
        # 右边界
        for j in range(self.ny):
            for k in range(self.nz):
                if hasattr(self, 'bc_right'):
                    bc_error += abs(h[-1, j, k] - self.bc_right)
                    bc_count += 1
        
        results["boundary_error"] = bc_error / max(bc_count, 1)
        
        # 2. 计算内部节点残差（验证div(K*grad(h)) ≈ 0）
        max_residual = 0.0
        for i in range(1, self.nx - 1):
            for j in range(1, self.ny - 1):
                for k in range(1, self.nz - 1):
                    # 7点差分计算残差
                    K_x_e = 2 * K[i, j, k] * K[i+1, j, k] / (K[i, j, k] + K[i+1, j, k] + 1e-20)
                    K_x_w = 2 * K[i, j, k] * K[i-1, j, k] / (K[i, j, k] + K[i-1, j, k] + 1e-20)
                    K_y_n = 2 * K[i, j, k] * K[i, j+1, k] / (K[i, j, k] + K[i, j+1, k] + 1e-20)
                    K_y_s = 2 * K[i, j, k] * K[i, j-1, k] / (K[i, j, k] + K[i, j-1, k] + 1e-20)
                    K_z_u = 2 * K[i, j, k] * K[i, j, k+1] / (K[i, j, k] + K[i, j, k+1] + 1e-20)
                    K_z_d = 2 * K[i, j, k] * K[i, j, k-1] / (K[i, j, k] + K[i, j, k-1] + 1e-20)
                    
                    residual = (
                        (K_x_e * (h[i+1, j, k] - h[i, j, k]) - K_x_w * (h[i, j, k] - h[i-1, j, k])) / self.dx**2 +
                        (K_y_n * (h[i, j+1, k] - h[i, j, k]) - K_y_s * (h[i, j, k] - h[i, j-1, k])) / self.dy**2 +
                        (K_z_u * (h[i, j, k+1] - h[i, j, k]) - K_z_d * (h[i, j, k] - h[i, j, k-1])) / self.dz**2
                    )
                    max_residual = max(max_residual, abs(residual))
        
        results["max_residual"] = float(max_residual)
        
        # 3. 质量守恒检查（通过X方向边界的流量）
        total_inflow = 0.0
        total_outflow = 0.0
        
        # 左边界流入/流出（x=0）
        # qx > 0: 水沿+x方向流动，从左边界进入域 → 流入
        # qx < 0: 水沿-x方向流动，从左边界离开域 → 流出
        for j in range(self.ny):
            for k in range(self.nz):
                K_eff = K[0, j, k]
                qx = -K_eff * (h[1, j, k] - h[0, j, k]) / self.dx
                if qx > 0:  # 流入域
                    total_inflow += qx * self.dy * self.dz
                else:  # 流出域
                    total_outflow += abs(qx) * self.dy * self.dz
        
        # 右边界流入/流出（x=nx-1）
        # qx > 0: 水沿+x方向流动，从右边界离开域 → 流出
        # qx < 0: 水沿-x方向流动，从右边界进入域 → 流入
        for j in range(self.ny):
            for k in range(self.nz):
                K_eff = K[-1, j, k]
                qx = -K_eff * (h[-1, j, k] - h[-2, j, k]) / self.dx
                if qx > 0:  # 流出域
                    total_outflow += qx * self.dy * self.dz
                else:  # 流入域
                    total_inflow += abs(qx) * self.dy * self.dz
        
        results["mass_inflow"] = float(total_inflow)
        results["mass_outflow"] = float(total_outflow)
        
        if total_inflow > 0 or total_outflow > 0:
            balance_error = abs(total_inflow - total_outflow)
            results["mass_balance_error"] = float(balance_error)
            results["mass_balance_error_percent"] = float(
                balance_error / max((total_inflow + total_outflow) / 2, 1e-20) * 100
            )
            # 判断是否收敛（质量平衡误差<5%）
            results["converged"] = results["mass_balance_error_percent"] < 5.0
        
        print(f"[收敛验证] 边界误差: {results['boundary_error']:.6e}, "
              f"最大残差: {results['max_residual']:.6e}, "
              f"质量平衡误差: {results['mass_balance_error_percent']:.2f}%, "
              f"{'收敛' if results['converged'] else '未收敛'}")
        
        return results
    
    def _compute_velocity_field(self):
        """
        根据Darcy定律计算渗流速度场
        v = -K/ne * grad(h)
        其中ne为有效孔隙度
        """
        h = self.hydraulic_head
        K = self.geology.permeability_field
        ne = self.geology.effective_porosity_field
        
        # 初始化速度场
        self.velocity_x = np.zeros((self.nx, self.ny, self.nz))
        self.velocity_y = np.zeros((self.nx, self.ny, self.nz))
        self.velocity_z = np.zeros((self.nx, self.ny, self.nz))
        
        # 中心差分计算速度（内部节点）
        for i in range(1, self.nx - 1):
            for j in range(1, self.ny - 1):
                for k in range(1, self.nz - 1):
                    # 平均渗透系数
                    K_eff = K[i, j, k]
                    ne_eff = ne[i, j, k]
                    
                    # Darcy速度（比流量）
                    qx = -K_eff * (h[i+1, j, k] - h[i-1, j, k]) / (2 * self.dx)
                    qy = -K_eff * (h[i, j+1, k] - h[i, j-1, k]) / (2 * self.dy)
                    qz = -K_eff * (h[i, j, k+1] - h[i, j, k-1]) / (2 * self.dz)
                    
                    # 实际渗流速度（孔隙速度）
                    self.velocity_x[i, j, k] = qx / ne_eff
                    self.velocity_y[i, j, k] = qy / ne_eff
                    self.velocity_z[i, j, k] = qz / ne_eff
        
        # 边界节点使用单侧差分
        self._fill_boundary_velocities()
        
    def _fill_boundary_velocities(self):
        """
        填充边界节点的速度值
        使用线性外推法提高边界精度，而非简单复制内部节点
        """
        h = self.hydraulic_head
        K = self.geology.permeability_field
        ne = self.geology.effective_porosity_field
        
        # X方向边界 (i=0 和 i=nx-1)
        # 使用外推法：v_boundary = 2*v_inner - v_second_inner
        for j in range(self.ny):
            for k in range(self.nz):
                # i=0 左边界
                K_eff = K[0, j, k]
                ne_eff = ne[0, j, k]
                # 单侧差分计算vx（更准确）
                qx = -K_eff * (h[1, j, k] - h[0, j, k]) / self.dx
                self.velocity_x[0, j, k] = qx / ne_eff
                # vy和vz用内部节点值外推
                if j > 0 and j < self.ny - 1 and k > 0 and k < self.nz - 1:
                    # 线性外推: v[0] = 2*v[1] - v[2]
                    self.velocity_y[0, j, k] = 2 * self.velocity_y[1, j, k] - self.velocity_y[2, j, k]
                    self.velocity_z[0, j, k] = 2 * self.velocity_z[1, j, k] - self.velocity_z[2, j, k]
                else:
                    # 角落区域使用复制
                    self.velocity_y[0, j, k] = self.velocity_y[1, j, k] if j > 0 and j < self.ny - 1 else 0
                    self.velocity_z[0, j, k] = self.velocity_z[1, j, k] if k > 0 and k < self.nz - 1 else 0
                
                # i=nx-1 右边界
                K_eff = K[-1, j, k]
                ne_eff = ne[-1, j, k]
                qx = -K_eff * (h[-1, j, k] - h[-2, j, k]) / self.dx
                self.velocity_x[-1, j, k] = qx / ne_eff
                if j > 0 and j < self.ny - 1 and k > 0 and k < self.nz - 1:
                    self.velocity_y[-1, j, k] = 2 * self.velocity_y[-2, j, k] - self.velocity_y[-3, j, k]
                    self.velocity_z[-1, j, k] = 2 * self.velocity_z[-2, j, k] - self.velocity_z[-3, j, k]
                else:
                    self.velocity_y[-1, j, k] = self.velocity_y[-2, j, k] if j > 0 and j < self.ny - 1 else 0
                    self.velocity_z[-1, j, k] = self.velocity_z[-2, j, k] if k > 0 and k < self.nz - 1 else 0
                
        # Y方向边界 (j=0 和 j=ny-1)
        for i in range(self.nx):
            for k in range(self.nz):
                # j=0 前边界
                K_eff = K[i, 0, k]
                ne_eff = ne[i, 0, k]
                qy = -K_eff * (h[i, 1, k] - h[i, 0, k]) / self.dy
                self.velocity_y[i, 0, k] = qy / ne_eff
                if i > 0 and i < self.nx - 1 and k > 0 and k < self.nz - 1:
                    self.velocity_x[i, 0, k] = 2 * self.velocity_x[i, 1, k] - self.velocity_x[i, 2, k]
                    self.velocity_z[i, 0, k] = 2 * self.velocity_z[i, 1, k] - self.velocity_z[i, 2, k]
                
                # j=ny-1 后边界
                K_eff = K[i, -1, k]
                ne_eff = ne[i, -1, k]
                qy = -K_eff * (h[i, -1, k] - h[i, -2, k]) / self.dy
                self.velocity_y[i, -1, k] = qy / ne_eff
                if i > 0 and i < self.nx - 1 and k > 0 and k < self.nz - 1:
                    self.velocity_x[i, -1, k] = 2 * self.velocity_x[i, -2, k] - self.velocity_x[i, -3, k]
                    self.velocity_z[i, -1, k] = 2 * self.velocity_z[i, -2, k] - self.velocity_z[i, -3, k]
                
        # Z方向边界 (k=0 和 k=nz-1)
        for i in range(self.nx):
            for j in range(self.ny):
                # k=0 顶边界
                K_eff = K[i, j, 0]
                ne_eff = ne[i, j, 0]
                qz = -K_eff * (h[i, j, 1] - h[i, j, 0]) / self.dz
                self.velocity_z[i, j, 0] = qz / ne_eff
                if i > 0 and i < self.nx - 1 and j > 0 and j < self.ny - 1:
                    self.velocity_x[i, j, 0] = 2 * self.velocity_x[i, j, 1] - self.velocity_x[i, j, 2]
                    self.velocity_y[i, j, 0] = 2 * self.velocity_y[i, j, 1] - self.velocity_y[i, j, 2]
                
                # k=nz-1 底边界
                K_eff = K[i, j, -1]
                ne_eff = ne[i, j, -1]
                qz = -K_eff * (h[i, j, -1] - h[i, j, -2]) / self.dz
                self.velocity_z[i, j, -1] = qz / ne_eff
                if i > 0 and i < self.nx - 1 and j > 0 and j < self.ny - 1:
                    self.velocity_x[i, j, -1] = 2 * self.velocity_x[i, j, -2] - self.velocity_x[i, j, -3]
                    self.velocity_y[i, j, -1] = 2 * self.velocity_y[i, j, -2] - self.velocity_y[i, j, -3]
    
    def get_flow_data(self) -> Dict:
        """
        获取渗流场数据
        
        返回:
            包含水头和速度场的字典
        """
        return {
            "hydraulic_head": self.hydraulic_head.tolist() if self.hydraulic_head is not None else None,
            "velocity_x": self.velocity_x.tolist() if self.velocity_x is not None else None,
            "velocity_y": self.velocity_y.tolist() if self.velocity_y is not None else None,
            "velocity_z": self.velocity_z.tolist() if self.velocity_z is not None else None,
            "hydraulic_head_min": float(np.min(self.hydraulic_head)) if self.hydraulic_head is not None else 0,
            "hydraulic_head_max": float(np.max(self.hydraulic_head)) if self.hydraulic_head is not None else 0,
            "velocity_magnitude_max": float(np.max(np.sqrt(
                self.velocity_x**2 + self.velocity_y**2 + self.velocity_z**2
            ))) if self.velocity_x is not None else 0
        }


class AdvectionDiffusionSolver:
    """
    对流扩散方程求解器
    求解污染物输运方程：
    n_e * dC/dt = div(D * grad(C)) - div(v * C) - n_e * lambda * C + S
    其中：
    - C: 污染物浓度
    - D: 弥散系数张量
    - v: 渗流速度
    - lambda: 衰减系数
    - S: 源汇项
    
    时间步长管理：
    - 支持自适应CFL条件时间步长
    - 统一的时间步长控制器
    - 保证数值稳定性
    """
    
    def __init__(self, geology_model, darcy_solver: DarcySolver):
        """
        初始化对流扩散求解器
        
        参数:
            geology_model: 地质模型对象
            darcy_solver: Darcy求解器（提供速度场）
        """
        self.geology = geology_model
        self.darcy = darcy_solver
        self.nx = geology_model.nx
        self.ny = geology_model.ny
        self.nz = geology_model.nz
        self.dx = geology_model.dx
        self.dy = geology_model.dy
        self.dz = geology_model.dz
        
        # 浓度场（当前时间步）
        self.concentration: Optional[np.ndarray] = None
        # 浓度场历史（按固定时间间隔保存）
        self.concentration_history: List[np.ndarray] = []
        self.history_times: List[float] = []
        # 当前模拟时间
        self.current_time: float = 0.0
        # 目标时间步长（用户设定的期望步长）
        self.target_dt: float = 3600.0  # 默认1小时（秒）
        # 实际使用的时间步长（可能因CFL条件而调整）
        self.dt: float = 3600.0
        
        # 时间步长控制参数
        self.cfl_number: float = 0.5  # CFL数（库朗数），显式格式应<1
        self.use_adaptive_dt: bool = True  # 是否使用自适应时间步长
        self.min_dt: float = 1.0  # 最小时间步长（秒）
        self.max_dt: float = 86400.0  # 最大时间步长（秒）
        self.last_dt_ratio: float = 1.0  # 上一次步长调整比例
        
        # 污染物衰减系数（1/秒，默认零衰减）
        self.decay_rate: float = 0.0
        # 源汇项
        self.source_term: Optional[np.ndarray] = None
        
        # 时间步统计
        self.total_steps: int = 0
        self.adaptive_dt_changes: int = 0
        
    def set_time_step_control(self, target_dt: float = 3600.0,
                               cfl_number: float = 0.5,
                               use_adaptive: bool = True,
                               min_dt: float = 1.0,
                               max_dt: float = 86400.0):
        """
        设置时间步长控制参数
        
        参数:
            target_dt: 目标时间步长（秒）
            cfl_number: CFL数（0-1之间，显式格式建议≤0.5）
            use_adaptive: 是否启用自适应时间步长
            min_dt: 最小允许时间步长（秒）
            max_dt: 最大允许时间步长（秒）
        """
        self.target_dt = target_dt
        self.dt = target_dt
        self.cfl_number = min(max(cfl_number, 0.01), 1.0)
        self.use_adaptive_dt = use_adaptive
        self.min_dt = min_dt
        self.max_dt = max_dt
        print(f"[时间步长控制] 目标dt={target_dt/3600:.2f}h, CFL={cfl_number}, "
              f"自适应={'开' if use_adaptive else '关'}, 范围[{min_dt}, {max_dt}]s")
        
    def set_initial_condition(self, initial_concentration: float = 0.0):
        """
        设置初始浓度条件
        
        参数:
            initial_concentration: 初始浓度（默认0，即清洁含水层）
        """
        self.concentration = np.ones((self.nx, self.ny, self.nz)) * initial_concentration
        self.concentration_history = [self.concentration.copy()]
        
    def set_decay_rate(self, decay_rate: float):
        """
        设置污染物衰减系数
        
        参数:
            decay_rate: 一阶衰减系数（1/秒）
        """
        self.decay_rate = decay_rate
        
    def set_source_term(self, source: np.ndarray):
        """
        设置污染源项
        
        参数:
            source: 污染源强度场，形状 (nx, ny, nz)，单位 kg/(m^3·s)
        """
        self.source_term = source
        
    def _compute_dispersion_tensor(self):
        """
        计算弥散系数张量D
        D_ij = alpha_T * |v| * delta_ij + (alpha_L - alpha_T) * v_i * v_j / |v|
        """
        vx = self.darcy.velocity_x
        vy = self.darcy.velocity_y
        vz = self.darcy.velocity_z
        
        # 速度大小
        v_mag = np.sqrt(vx**2 + vy**2 + vz**2) + 1e-20
        
        # 分子扩散系数（默认1e-9 m^2/s，可忽略）
        D_mol = 1e-9
        
        # 纵向和横向弥散度
        alpha_L = self.geology.longitudinal_disp_field
        alpha_T = self.geology.transverse_disp_field
        
        # 计算各向异性弥散系数
        self.D_xx = alpha_L * (vx * vx) / v_mag + alpha_T * (vy**2 + vz**2) / v_mag + D_mol
        self.D_yy = alpha_L * (vy * vy) / v_mag + alpha_T * (vx**2 + vz**2) / v_mag + D_mol
        self.D_zz = alpha_L * (vz * vz) / v_mag + alpha_T * (vx**2 + vy**2) / v_mag + D_mol
        
        # 交叉项（简化处理，忽略）
        self.D_xy = (alpha_L - alpha_T) * vx * vy / v_mag
        self.D_xz = (alpha_L - alpha_T) * vx * vz / v_mag
        self.D_yz = (alpha_L - alpha_T) * vy * vz / v_mag
        
    def compute_cfl_dt(self) -> float:
        """
        根据CFL条件计算最大允许时间步长
        对于对流扩散方程，需要同时考虑对流和弥散的限制：
        - 对流限制: dt_adv = min(dx/|vx|, dy/|vy|, dz/|vz|)
        - 弥散限制: dt_diff = 1 / (D_x/dx² + D_y/dy² + D_z/dz²) / 2 （三维显式格式）
        最终取: dt_max = min(dt_adv, dt_diff) * CFL数
        
        返回:
            满足CFL条件的最大时间步长（秒）
        """
        vx = self.darcy.velocity_x
        vy = self.darcy.velocity_y
        vz = self.darcy.velocity_z
        
        # 对流限制（各方向分别计算，取最小值）
        dt_adv_x = self.dx / (np.max(np.abs(vx)) + 1e-20)
        dt_adv_y = self.dy / (np.max(np.abs(vy)) + 1e-20)
        dt_adv_z = self.dz / (np.max(np.abs(vz)) + 1e-20)
        dt_advection = min(dt_adv_x, dt_adv_y, dt_adv_z)
        
        # 弥散限制（三维7点显式格式稳定性条件）
        # Dx/dx² + Dy/dy² + Dz/dz² <= 1/(2*dt)
        # 即 dt <= 1 / (2*(Dx/dx² + Dy/dy² + Dz/dz²))
        if hasattr(self, 'D_xx') and self.D_xx is not None:
            D_max_x = np.max(np.abs(self.D_xx))
            D_max_y = np.max(np.abs(self.D_yy))
            D_max_z = np.max(np.abs(self.D_zz))
            
            diff_coeff = D_max_x / self.dx**2 + D_max_y / self.dy**2 + D_max_z / self.dz**2
            dt_diffusion = 1.0 / (2.0 * diff_coeff + 1e-20)
        else:
            dt_diffusion = float('inf')
        
        # 取两者的较小值，乘以CFL安全系数
        dt_max = min(dt_advection, dt_diffusion) * self.cfl_number
        
        # 限制在最小和最大步长范围内
        dt_max = max(self.min_dt, min(dt_max, self.max_dt))
        
        return dt_max
    
    def _update_adaptive_dt(self):
        """
        更新自适应时间步长
        根据当前流场和弥散场计算最大允许步长，并平滑调整
        """
        if not self.use_adaptive_dt:
            self.dt = self.target_dt
            return self.dt
        
        dt_cfl = self.compute_cfl_dt()
        
        # 平滑调整：每次调整不超过±20%，避免振荡
        max_increase = self.dt * 1.2
        max_decrease = self.dt * 0.5
        
        if dt_cfl > self.dt:
            # 可以增大步长
            new_dt = min(dt_cfl, max_increase, self.target_dt)
        else:
            # 需要减小步长
            new_dt = max(dt_cfl, max_decrease, self.min_dt)
        
        # 记录变化
        if abs(new_dt - self.dt) > 1e-6:
            self.adaptive_dt_changes += 1
            self.last_dt_ratio = new_dt / self.dt
        
        self.dt = new_dt
        return self.dt
        
    def step_forward_euler(self, dt: Optional[float] = None):
        """
        使用显式欧拉法推进一个时间步
        求解：dC/dt = (1/n_e) * [div(D*grad(C)) - div(v*C) - n_e*lambda*C + S]
        
        参数:
            dt: 时间步长（秒），None则使用自适应步长
            
        返回:
            实际使用的时间步长（秒）
        """
        if self.concentration is None:
            self.set_initial_condition()
            
        self._compute_dispersion_tensor()
        
        # 更新自适应时间步长
        if dt is not None:
            self.dt = dt
        else:
            self._update_adaptive_dt()
        
        actual_dt = self.dt
        
        C = self.concentration.copy()
        C_new = C.copy()
        vx = self.darcy.velocity_x
        vy = self.darcy.velocity_y
        vz = self.darcy.velocity_z
        ne = self.geology.effective_porosity_field
        
        # 遍历内部节点（使用7点差分格式）
        for i in range(1, self.nx - 1):
            for j in range(1, self.ny - 1):
                for k in range(1, self.nz - 1):
                    # ===== 弥散项（中心差分）=====
                    # div(D * grad(C))
                    # X方向
                    D_xx_e = 0.5 * (self.D_xx[i, j, k] + self.D_xx[i+1, j, k])
                    D_xx_w = 0.5 * (self.D_xx[i, j, k] + self.D_xx[i-1, j, k])
                    diff_x = (D_xx_e * (C[i+1, j, k] - C[i, j, k]) - 
                              D_xx_w * (C[i, j, k] - C[i-1, j, k])) / self.dx**2
                    
                    # Y方向
                    D_yy_n = 0.5 * (self.D_yy[i, j, k] + self.D_yy[i, j+1, k])
                    D_yy_s = 0.5 * (self.D_yy[i, j, k] + self.D_yy[i, j-1, k])
                    diff_y = (D_yy_n * (C[i, j+1, k] - C[i, j, k]) - 
                              D_yy_s * (C[i, j, k] - C[i, j-1, k])) / self.dy**2
                    
                    # Z方向
                    D_zz_u = 0.5 * (self.D_zz[i, j, k] + self.D_zz[i, j, k+1])
                    D_zz_d = 0.5 * (self.D_zz[i, j, k] + self.D_zz[i, j, k-1])
                    diff_z = (D_zz_u * (C[i, j, k+1] - C[i, j, k]) - 
                              D_zz_d * (C[i, j, k] - C[i, j, k-1])) / self.dz**2
                    
                    diffusion = diff_x + diff_y + diff_z
                    
                    # ===== 对流项（上风差分/迎风格式）=====
                    # X方向
                    if vx[i, j, k] >= 0:
                        adv_x = vx[i, j, k] * (C[i, j, k] - C[i-1, j, k]) / self.dx
                    else:
                        adv_x = vx[i, j, k] * (C[i+1, j, k] - C[i, j, k]) / self.dx
                        
                    # Y方向
                    if vy[i, j, k] >= 0:
                        adv_y = vy[i, j, k] * (C[i, j, k] - C[i, j-1, k]) / self.dy
                    else:
                        adv_y = vy[i, j, k] * (C[i, j+1, k] - C[i, j, k]) / self.dy
                        
                    # Z方向
                    if vz[i, j, k] >= 0:
                        adv_z = vz[i, j, k] * (C[i, j, k] - C[i, j, k-1]) / self.dz
                    else:
                        adv_z = vz[i, j, k] * (C[i, j, k+1] - C[i, j, k]) / self.dz
                        
                    advection = adv_x + adv_y + adv_z
                    
                    # ===== 衰减项 =====
                    decay = self.decay_rate * ne[i, j, k] * C[i, j, k]
                    
                    # ===== 源汇项 =====
                    source = 0.0
                    if self.source_term is not None:
                        source = self.source_term[i, j, k]
                    
                    # ===== 更新浓度 =====
                    # 控制方程（水中浓度形式）：
                    # ∂C/∂t = ∇·(D∇C) - ∇·(vC) - λC + S/n_e
                    # 其中 C 是水中浓度，v 是孔隙水流速，D 是水中弥散系数
                    # 只有源项需要除以有效孔隙度 n_e
                    rhs = diffusion - advection - self.decay_rate * C[i, j, k]
                    if self.source_term is not None:
                        rhs += source / ne[i, j, k]
                    C_new[i, j, k] = C[i, j, k] + actual_dt * rhs
        
        # 处理边界条件（零浓度梯度/零通量边界）
        # 复制相邻内部节点值
        # X边界
        C_new[0, :, :] = C_new[1, :, :]
        C_new[-1, :, :] = C_new[-2, :, :]
        # Y边界
        C_new[:, 0, :] = C_new[:, 1, :]
        C_new[:, -1, :] = C_new[:, -2, :]
        # Z边界
        C_new[:, :, 0] = C_new[:, :, 1]
        C_new[:, :, -1] = C_new[:, :, -2]
        
        # 确保浓度非负
        C_new = np.maximum(C_new, 0.0)
        
        # 更新状态
        self.concentration = C_new
        self.concentration_history.append(C_new.copy())
        self.history_times.append(self.current_time + actual_dt)
        self.current_time += actual_dt
        self.total_steps += 1
        
        return actual_dt
    
    def simulate(self, total_time: float, save_interval_steps: int = 10):
        """
        运行完整的模拟过程
        
        参数:
            total_time: 总模拟时间（秒）
            save_interval_steps: 保存浓度场的间隔（步数）
            
        返回:
            最终浓度场
        """
        target_time = self.current_time + total_time
        step_count = 0
        
        while self.current_time < target_time:
            # 调整最后一步，确保不超过目标时间
            remaining = target_time - self.current_time
            if self.dt > remaining:
                actual_dt = self.step_forward_euler(dt=remaining)
            else:
                actual_dt = self.step_forward_euler()
            
            step_count += 1
            
            if step_count % save_interval_steps == 0:
                print(f"[模拟进度] 时间步 {step_count}, "
                      f"当前时间: {self.current_time/86400:.2f} 天, "
                      f"dt: {actual_dt/3600:.2f} 小时, "
                      f"最大浓度: {np.max(self.concentration):.6f} kg/m³")
                
        print(f"[模拟完成] 共 {step_count} 步, 总时间: {self.current_time/86400:.2f} 天, "
              f"自适应调整次数: {self.adaptive_dt_changes}")
        return self.concentration
    
    def get_concentration_at_well(self, well: Dict) -> Dict:
        """
        获取指定监测井处的浓度数据
        
        参数:
            well: 监测井信息字典
            
        返回:
            各深度的浓度数据
        """
        x = well["x"]
        y = well["y"]
        z_top = well["z_top"]
        z_bottom = well["z_bottom"]
        
        x_idx = min(max(x, 0), self.nx - 1)
        y_idx = min(max(y, 0), self.ny - 1)
        z_start = min(max(z_top, 0), self.nz - 1)
        z_end = min(max(z_bottom, 0), self.nz - 1)
        
        depths = []
        concentrations = []
        
        for z in range(z_start, z_end + 1):
            depths.append(z * self.dz + self.dz / 2)
            concentrations.append(float(self.concentration[x_idx, y_idx, z]))
            
        return {
            "well_id": well["well_id"],
            "name": well["name"],
            "depths": depths,
            "concentrations": concentrations,
            "average_concentration": float(np.mean(concentrations)) if concentrations else 0.0,
            "max_concentration": float(np.max(concentrations)) if concentrations else 0.0
        }
