# -*- coding: utf-8 -*-
"""
多层地质结构建模模块
用于构建3-5层不同土层的地质模型，包括砂层、黏土层、砾石层等
每层具有不同的渗透率、孔隙度等物理参数
"""
import numpy as np
from typing import Dict, List, Tuple, Optional


class SoilLayer:
    """
    土层类，定义单一土层的物理属性
    """
    
    def __init__(self, layer_id: int, name: str, thickness: float,
                 permeability: float, porosity: float,
                 color: str = "#8B7355", description: str = ""):
        """
        初始化土层参数
        
        参数:
            layer_id: 土层编号
            name: 土层名称（如砂层、黏土层、砾石层等）
            thickness: 土层厚度（单位：米）
            permeability: 渗透系数（单位：m/s）
            porosity: 孔隙度（无量纲，0-1之间）
            color: 土层可视化颜色
            description: 土层描述
        """
        self.layer_id = layer_id
        self.name = name
        self.thickness = thickness
        self.permeability = permeability
        self.porosity = porosity
        self.color = color
        self.description = description
        
        # 衍生参数：纵向弥散度（假设为厚度的1/10）
        self.longitudinal_dispersivity = thickness * 0.1
        # 横向弥散度（假设为纵向的1/10）
        self.transverse_dispersivity = self.longitudinal_dispersivity * 0.1
        # 有效孔隙度
        self.effective_porosity = porosity * 0.85
        
    def to_dict(self) -> Dict:
        """
        将土层信息转换为字典格式
        
        返回:
            土层参数字典
        """
        return {
            "layer_id": self.layer_id,
            "name": self.name,
            "thickness": self.thickness,
            "permeability": self.permeability,
            "porosity": self.porosity,
            "effective_porosity": self.effective_porosity,
            "longitudinal_dispersivity": self.longitudinal_dispersivity,
            "transverse_dispersivity": self.transverse_dispersivity,
            "color": self.color,
            "description": self.description
        }


class GeologyModel:
    """
    地质模型类，构建多层地质结构并生成3D属性场
    """
    
    def __init__(self, nx: int = 50, ny: int = 50, nz: int = 20,
                 dx: float = 1.0, dy: float = 1.0, dz: float = 1.0):
        """
        初始化地质模型网格
        
        参数:
            nx: X方向网格数
            ny: Y方向网格数
            nz: Z方向网格数（垂向）
            dx: X方向网格间距（米）
            dy: Y方向网格间距（米）
            dz: Z方向网格间距（米）
        """
        self.nx = nx
        self.ny = ny
        self.nz = nz
        self.dx = dx
        self.dy = dy
        self.dz = dz
        
        # 土层列表
        self.layers: List[SoilLayer] = []
        
        # 3D属性场
        self.permeability_field: Optional[np.ndarray] = None
        self.porosity_field: Optional[np.ndarray] = None
        self.layer_id_field: Optional[np.ndarray] = None
        self.longitudinal_disp_field: Optional[np.ndarray] = None
        self.transverse_disp_field: Optional[np.ndarray] = None
        self.effective_porosity_field: Optional[np.ndarray] = None
        
    def add_layer(self, layer: SoilLayer):
        """
        添加土层到模型
        
        参数:
            layer: 土层对象
        """
        self.layers.append(layer)
        
    def create_default_layers(self):
        """
        创建默认的5层地质结构：
        顶层：表层填土/耕作层
        第二层：粉砂层
        第三层：黏土层（相对隔水层）
        第四层：砂层（主要含水层）
        第五层：砾石层（强透水层）
        """
        self.layers = []
        
        # 第1层：表层填土，厚度2m
        self.add_layer(SoilLayer(
            layer_id=1,
            name="表层填土",
            thickness=2.0,
            permeability=1e-6,
            porosity=0.45,
            color="#8B4513",
            description="地表杂填土，渗透性中等，孔隙度较高"
        ))
        
        # 第2层：粉砂层，厚度4m
        self.add_layer(SoilLayer(
            layer_id=2,
            name="粉砂层",
            thickness=4.0,
            permeability=5e-6,
            porosity=0.40,
            color="#F4A460",
            description="粉砂与细砂互层，渗透性较好"
        ))
        
        # 第3层：黏土层，厚度6m（相对隔水层）
        self.add_layer(SoilLayer(
            layer_id=3,
            name="黏土层",
            thickness=6.0,
            permeability=1e-8,
            porosity=0.50,
            color="#708090",
            description="黏土层，渗透性极低，起相对隔水作用"
        ))
        
        # 第4层：砂层，厚度5m（主要含水层）
        self.add_layer(SoilLayer(
            layer_id=4,
            name="砂层",
            thickness=5.0,
            permeability=1e-4,
            porosity=0.38,
            color="#DEB887",
            description="中粗砂层，渗透性强，为主要含水层"
        ))
        
        # 第5层：砾石层，厚度3m（强透水层）
        self.add_layer(SoilLayer(
            layer_id=5,
            name="砾石层",
            thickness=3.0,
            permeability=1e-3,
            porosity=0.30,
            color="#696969",
            description="砾石层，渗透性极强，为强透水层"
        ))
        
    def build_3d_fields(self):
        """
        根据土层信息构建3D属性场
        """
        total_thickness = sum(layer.thickness for layer in self.layers)
        model_thickness = self.nz * self.dz
        
        # 初始化3D场
        self.permeability_field = np.ones((self.nx, self.ny, self.nz))
        self.porosity_field = np.ones((self.nx, self.ny, self.nz))
        self.layer_id_field = np.zeros((self.nx, self.ny, self.nz), dtype=int)
        self.longitudinal_disp_field = np.ones((self.nx, self.ny, self.nz))
        self.transverse_disp_field = np.ones((self.nx, self.ny, self.nz))
        self.effective_porosity_field = np.ones((self.nx, self.ny, self.nz))
        
        # 计算各层的Z方向索引范围
        current_z = 0
        for layer in self.layers:
            # 计算该层在Z方向上占据的网格数
            layer_ratio = layer.thickness / total_thickness
            layer_nz = int(round(layer_ratio * self.nz))
            
            # 确保最后一层填充剩余网格
            if layer.layer_id == len(self.layers):
                layer_nz = self.nz - current_z
            
            z_start = current_z
            z_end = current_z + layer_nz
            
            # 为该层范围内的网格赋值
            self.permeability_field[:, :, z_start:z_end] = layer.permeability
            self.porosity_field[:, :, z_start:z_end] = layer.porosity
            self.layer_id_field[:, :, z_start:z_end] = layer.layer_id
            self.longitudinal_disp_field[:, :, z_start:z_end] = layer.longitudinal_dispersivity
            self.transverse_disp_field[:, :, z_start:z_end] = layer.transverse_dispersivity
            self.effective_porosity_field[:, :, z_start:z_end] = layer.effective_porosity
            
            current_z = z_end
        
        # 添加随机非均质性（层内小幅度变化±10%）
        np.random.seed(42)
        heterogeneity = 1.0 + 0.1 * (np.random.rand(self.nx, self.ny, self.nz) - 0.5) * 2
        
        self.permeability_field *= heterogeneity
        self.porosity_field *= (1.0 + 0.02 * (np.random.rand(self.nx, self.ny, self.nz) - 0.5) * 2)
        
        # 确保孔隙度在合理范围
        self.porosity_field = np.clip(self.porosity_field, 0.05, 0.6)
        self.effective_porosity_field = np.clip(self.porosity_field * 0.85, 0.04, 0.5)
        
    def get_layer_at(self, z: int) -> Optional[SoilLayer]:
        """
        获取指定Z层索引对应的土层信息
        
        参数:
            z: Z方向网格索引
            
        返回:
            对应的土层对象
        """
        if self.layer_id_field is None:
            return None
        layer_id = self.layer_id_field[0, 0, z]
        for layer in self.layers:
            if layer.layer_id == layer_id:
                return layer
        return None
        
    def get_monitoring_wells(self) -> List[Dict]:
        """
        获取默认的3个监测井位置
        
        返回:
            监测井列表，每个井包含位置信息和深度范围
        """
        # 监测井1：上游位置
        well1 = {
            "well_id": "MW-01",
            "name": "上游监测井",
            "x": 10,
            "y": 25,
            "z_top": 0,
            "z_bottom": self.nz - 1,
            "description": "位于研究区上游，用于观测背景水质"
        }
        
        # 监测井2：中部位置
        well2 = {
            "well_id": "MW-02",
            "name": "中部监测井",
            "x": 25,
            "y": 25,
            "z_top": 0,
            "z_bottom": self.nz - 1,
            "description": "位于研究区中部，用于观测污染物扩散前缘"
        }
        
        # 监测井3：下游位置
        well3 = {
            "well_id": "MW-03",
            "name": "下游监测井",
            "x": 40,
            "y": 25,
            "z_top": 0,
            "z_bottom": self.nz - 1,
            "description": "位于研究区下游，用于观测污染物到达情况"
        }
        
        return [well1, well2, well3]
        
    def to_dict(self) -> Dict:
        """
        将地质模型转换为字典格式
        
        返回:
            地质模型参数字典
        """
        return {
            "grid": {
                "nx": self.nx,
                "ny": self.ny,
                "nz": self.nz,
                "dx": self.dx,
                "dy": self.dy,
                "dz": self.dz
            },
            "layers": [layer.to_dict() for layer in self.layers],
            "total_thickness": sum(layer.thickness for layer in self.layers),
            "monitoring_wells": self.get_monitoring_wells()
        }


def create_default_geology_model() -> GeologyModel:
    """
    创建默认的50x50x20地质模型
    
    返回:
        已构建完成的地质模型
    """
    model = GeologyModel(nx=50, ny=50, nz=20, dx=1.0, dy=1.0, dz=1.0)
    model.create_default_layers()
    model.build_3d_fields()
    return model
