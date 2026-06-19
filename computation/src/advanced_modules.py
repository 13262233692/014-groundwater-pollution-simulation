# -*- coding: utf-8 -*-
"""
高级功能扩展包 - 统一入口
将所有新增功能聚合，提供与server.py对接的API
"""

import numpy as np
from typing import Optional, Tuple

from advanced_modules_part1 import (
    PredictionWarningSystem, WarningLevel, PredictionResult,
    WaterSupplySwitchSystem, WaterSource, WaterDemand,
    WaterSourceType, SwitchRecommendation
)
from advanced_modules_part2 import (
    CompetitiveDiffusionModel, CompetitiveSource, PollutantInteraction,
    GroundwaterOptimizer, PumpingWell,
    AutoIsolationSystem, PipelineValve, HydraulicBarrier,
    IsolationAction, ContainmentZoneLevel, IsolationActionEvent
)

__all__ = [
    # 模块1
    "PredictionWarningSystem", "WarningLevel", "PredictionResult",
    # 模块2
    "WaterSupplySwitchSystem", "WaterSource", "WaterDemand",
    "WaterSourceType", "SwitchRecommendation",
    # 模块3
    "CompetitiveDiffusionModel", "CompetitiveSource", "PollutantInteraction",
    # 模块4
    "GroundwaterOptimizer", "PumpingWell",
    # 模块5
    "AutoIsolationSystem", "PipelineValve", "HydraulicBarrier",
    "IsolationAction", "ContainmentZoneLevel", "IsolationActionEvent",
]


def create_default_prediction_system() -> PredictionWarningSystem:
    """创建默认的预测预警系统"""
    return PredictionWarningSystem(min_history_points=6)


def create_default_water_supply_system() -> WaterSupplySwitchSystem:
    """创建默认供水系统（5种水源 + 4个区域需求）"""
    ws = WaterSupplySwitchSystem()

    ws.register_source(WaterSource(
        source_id="GW-MAIN", name="城市主水厂地下水",
        source_type=WaterSourceType.GROUNDWATER,
        capacity_m3_per_day=80000, current_pump_rate=0,
        unit_cost=1.2, water_quality_score=92, reliability=0.98,
        coordinates=(250, 250), serving_regions=["市中心", "商业区"],
        max_sustained_days=1800
    ))
    ws.register_source(WaterSource(
        source_id="GW-NORTH", name="北郊地下水",
        source_type=WaterSourceType.GROUNDWATER,
        capacity_m3_per_day=40000, current_pump_rate=0,
        unit_cost=1.0, water_quality_score=88, reliability=0.95,
        coordinates=(250, 50), serving_regions=["北郊工业区"],
        max_sustained_days=1200
    ))
    ws.register_source(WaterSource(
        source_id="SW-RIVER", name="东河地表水",
        source_type=WaterSourceType.SURFACE_WATER,
        capacity_m3_per_day=60000, current_pump_rate=0,
        unit_cost=1.5, water_quality_score=80, reliability=0.85,
        coordinates=(450, 450), serving_regions=["东郊农业区", "市中心"]
    ))
    ws.register_source(WaterSource(
        source_id="RSV-RES", name="西山水库",
        source_type=WaterSourceType.RESERVOIR,
        capacity_m3_per_day=50000, current_pump_rate=0,
        unit_cost=1.8, water_quality_score=90, reliability=0.90,
        coordinates=(50, 400), serving_regions=["西郊居住区", "商业区"]
    ))
    ws.register_source(WaterSource(
        source_id="REC-WTP", name="再生水回用厂",
        source_type=WaterSourceType.RECLAIMED,
        capacity_m3_per_day=25000, current_pump_rate=0,
        unit_cost=0.8, water_quality_score=70, reliability=0.92,
        coordinates=(400, 100), serving_regions=["北郊工业区", "东郊农业区"]
    ))

    ws.register_demand(WaterDemand(
        region="市中心", population=800000,
        demand_m3_per_day=50000, priority_level=1,
        min_quality_score=85.0
    ))
    ws.register_demand(WaterDemand(
        region="商业区", population=300000,
        demand_m3_per_day=25000, priority_level=2,
        min_quality_score=80.0
    ))
    ws.register_demand(WaterDemand(
        region="西郊居住区", population=500000,
        demand_m3_per_day=40000, priority_level=2,
        min_quality_score=82.0
    ))
    ws.register_demand(WaterDemand(
        region="北郊工业区", population=50000,
        demand_m3_per_day=35000, priority_level=5,
        min_quality_score=65.0
    ))
    ws.register_demand(WaterDemand(
        region="东郊农业区", population=100000,
        demand_m3_per_day=30000, priority_level=7,
        min_quality_score=55.0
    ))

    return ws


def create_default_competitive_model(nx=50, ny=50, nz=20,
                                     dx=10, dy=10, dz=2,
                                     vx=None, vy=None, vz=None
                                     ) -> CompetitiveDiffusionModel:
    """创建默认竞争扩散模型（3种典型污染物）"""
    cdm = CompetitiveDiffusionModel(nx, ny, nz, dx, dy, dz)
    cdm.register_pollutant("benzene", D=2e-9)
    cdm.register_pollutant("toluene", D=1.8e-9)
    cdm.register_pollutant("xylene", D=1.5e-9)

    cdm.set_interaction("benzene", "toluene",
                        PollutantInteraction.COMPETITIVE_INHIBITION.value)
    cdm.set_interaction("benzene", "xylene",
                        PollutantInteraction.COMETABOLISM.value)
    cdm.set_interaction("toluene", "xylene",
                        PollutantInteraction.SEQUENTIAL.value)

    src1 = CompetitiveSource(
        source_id="SRC-OIL", pollutant_name="benzene",
        x=20, y=25, z=10, strength=1.2e-4,
        start_time_seconds=0, duration_seconds=30 * 86400,
        half_saturation=1.5e-3,
        inhibition_coefficients={"toluene": 2.0, "xylene": 0.5},
        yield_coefficient=0.35
    )
    src2 = CompetitiveSource(
        source_id="SRC-CHEM", pollutant_name="toluene",
        x=30, y=20, z=8, strength=8e-5,
        start_time_seconds=0, duration_seconds=25 * 86400,
        half_saturation=2e-3,
        inhibition_coefficients={"benzene": 1.5},
        yield_coefficient=0.30
    )
    src3 = CompetitiveSource(
        source_id="SRC-PAINT", pollutant_name="xylene",
        x=15, y=35, z=12, strength=6e-5,
        start_time_seconds=5 * 86400, duration_seconds=20 * 86400,
        half_saturation=3e-3,
        yield_coefficient=0.25
    )
    cdm.add_source(src1)
    cdm.add_source(src2)
    cdm.add_source(src3)

    if vx is None:
        vx = np.full((nx, ny, nz), 2e-6, dtype=np.float64)
    if vy is None:
        vy = np.full((nx, ny, nz), 1e-7, dtype=np.float64)
    if vz is None:
        vz = np.full((nx, ny, nz), -1e-8, dtype=np.float64)
    cdm.set_velocity_field(vx, vy, vz)

    return cdm


def create_default_optimizer(nx=50, ny=50, nz=20,
                             initial_head=None) -> GroundwaterOptimizer:
    """创建默认水资源优化调度模型（8口井）"""
    import numpy as np
    opt = GroundwaterOptimizer(nx, ny, nz, transmissivity=12.0)

    wells = [
        PumpingWell("P-01", 10, 10, 10, 5000, priority=1, cost_per_m3=1.0),
        PumpingWell("P-02", 40, 10, 10, 6000, priority=2, cost_per_m3=1.1),
        PumpingWell("P-03", 10, 40, 12, 5500, priority=3, cost_per_m3=1.2),
        PumpingWell("P-04", 40, 40, 12, 4500, priority=2, cost_per_m3=1.05),
        PumpingWell("P-05", 25, 25, 8, 8000, priority=1, cost_per_m3=0.9),
        PumpingWell("P-06", 15, 30, 10, 4000, priority=4, cost_per_m3=1.3),
        PumpingWell("R-01", 25, 10, 15, 3000, priority=3,
                    cost_per_m3=0.6, is_recharge=True),
        PumpingWell("R-02", 25, 40, 15, 2500, priority=3,
                    cost_per_m3=0.55, is_recharge=True),
    ]
    for w in wells:
        opt.register_well(w)

    if initial_head is None:
        xs = np.arange(nx) * opt.dx
        ys = np.arange(ny) * opt.dy
        X, Y = np.meshgrid(xs, ys, indexing="ij")
        h_2d = 52 - 0.008 * X - 0.004 * Y  # 52 -> 48 东西梯度
        h_3d = np.zeros((nx, ny, nz))
        for k in range(nz):
            h_3d[:, :, k] = h_2d - k * 0.05
        opt.set_initial_head(h_3d)
    else:
        opt.set_initial_head(initial_head)

    opt.set_constraints(min_head=47.0, max_drawdown=3.5,
                        max_pumping=None, min_recharge=2000.0)
    return opt


def create_default_isolation_system(nx=50, ny=50, nz=20) -> AutoIsolationSystem:
    """创建默认灾害隔离系统"""
    ais = AutoIsolationSystem(nx, ny, nz)

    # 注册阀门（供水管网）
    valves = [
        PipelineValve("V-UP-01", 5, 25, "UPSTREAM-EAST"),
        PipelineValve("V-UP-02", 5, 20, "UPSTREAM-EAST"),
        PipelineValve("V-UP-03", 25, 5, "UPSTREAM-NORTH"),
        PipelineValve("V-MAIN-01", 20, 25, "MAIN-CENTER"),
        PipelineValve("V-MAIN-02", 30, 25, "MAIN-CENTER"),
        PipelineValve("V-MAIN-03", 25, 20, "MAIN-CENTER"),
        PipelineValve("V-MAIN-04", 25, 30, "MAIN-CENTER"),
        PipelineValve("V-DOWN-01", 45, 25, "DOWNSTREAM-WEST"),
        PipelineValve("V-DOWN-02", 25, 45, "DOWNSTREAM-SOUTH"),
    ]
    for v in valves:
        ais.register_valve(v)

    # 注册水力屏障
    ais.register_barrier(HydraulicBarrier(
        barrier_id="BAR-UPSTREAM", type="pumping",
        wells=[(18, 15 + i) for i in range(0, 20, 3)],
        target_rate_m3_per_day_per_well=600.0
    ))
    ais.register_barrier(HydraulicBarrier(
        barrier_id="BAR-DOWNSTREAM", type="recharge",
        wells=[(32, 15 + i) for i in range(0, 20, 3)],
        target_rate_m3_per_day_per_well=400.0
    ))

    # 定义控制区域
    ais.define_zone("ZONE-DOWNTOWN", (20, 30), (20, 30), (8, 15),
                    population=500000, critical_infrastructure=True)
    ais.define_zone("ZONE-NORTH", (15, 35), (5, 20), (6, 14),
                    population=200000)
    ais.define_zone("ZONE-SOUTH", (15, 35), (30, 45), (8, 16),
                    population=250000)
    ais.define_zone("ZONE-WATERPLANT", (5, 15), (22, 28), (5, 12),
                    population=5000, critical_infrastructure=True)

    # 应急水源
    ais.register_emergency_source("EM-RES", "应急西山水库", 30000, (5, 5))
    ais.register_emergency_source("EM-DEEP", "深层备用井群", 20000, (45, 25))
    return ais
