# -*- coding: utf-8 -*-
"""
Flask REST API 服务
提供地下水污染模拟和溯源的RESTful接口
"""
from flask import Flask, request, jsonify
from flask_cors import CORS
import numpy as np
import sys
import os
import threading
import time
import json
from typing import Optional, Tuple, Dict, Any, List

# 添加当前目录到路径
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from geology_model import GeologyModel, create_default_geology_model
from fem_solver import DarcySolver, AdvectionDiffusionSolver
from pollution_simulation import PollutionSource, PollutionSimulation
from source_tracing import SourceTracing

# 导入高级功能扩展
try:
    from advanced_modules import (
        PredictionWarningSystem, WarningLevel,
        WaterSupplySwitchSystem, WaterSource, WaterDemand,
        WaterSourceType, SwitchRecommendation,
        CompetitiveDiffusionModel, CompetitiveSource, PollutantInteraction,
        GroundwaterOptimizer, PumpingWell,
        AutoIsolationSystem, PipelineValve, HydraulicBarrier,
        IsolationAction, ContainmentZoneLevel,
        create_default_prediction_system,
        create_default_water_supply_system,
        create_default_competitive_model,
        create_default_optimizer,
        create_default_isolation_system
    )
    ADVANCED_MODULES_AVAILABLE = True
except Exception as _imp_err:
    print(f"[警告] 高级功能模块加载失败：{_imp_err}")
    ADVANCED_MODULES_AVAILABLE = False

# 创建Flask应用
app = Flask(__name__)
CORS(app)  # 允许跨域请求


def convert_numpy_types(obj):
    """递归将numpy类型转换为Python原生类型"""
    if isinstance(obj, dict):
        return {k: convert_numpy_types(v) for k, v in obj.items()}
    elif isinstance(obj, list):
        return [convert_numpy_types(item) for item in obj]
    elif isinstance(obj, tuple):
        return [convert_numpy_types(item) for item in obj]
    elif isinstance(obj, np.ndarray):
        return obj.tolist()
    elif isinstance(obj, (np.integer, np.int_, np.int32, np.int64)):
        return int(obj)
    elif isinstance(obj, (np.floating, np.float_, np.float32, np.float64)):
        return float(obj)
    elif isinstance(obj, np.bool_):
        return bool(obj)
    else:
        return obj


def safe_jsonify(data):
    """安全地jsonify数据，先转换numpy类型"""
    return jsonify(convert_numpy_types(data))


# 全局状态
simulation_instance: PollutionSimulation = None
trace_instance: SourceTracing = None
simulation_lock = threading.Lock()
simulation_status = {
    "running": False,
    "progress": 0,
    "message": "空闲",
    "start_time": None,
    "end_time": None,
    "error": None
}

# 高级功能全局状态
prediction_system: Optional[PredictionWarningSystem] = None
water_supply_system: Optional[WaterSupplySwitchSystem] = None
competitive_model: Optional[CompetitiveDiffusionModel] = None
optimizer: Optional[GroundwaterOptimizer] = None
isolation_system: Optional[AutoIsolationSystem] = None


def init_advanced_systems():
    """初始化所有高级功能系统"""
    global prediction_system, water_supply_system, competitive_model
    global optimizer, isolation_system
    if not ADVANCED_MODULES_AVAILABLE:
        print("[警告] 高级功能系统未初始化（模块不可用）")
        return
    try:
        prediction_system = create_default_prediction_system()
        water_supply_system = create_default_water_supply_system()
        competitive_model = create_default_competitive_model()
        optimizer = create_default_optimizer()
        isolation_system = create_default_isolation_system()
        print("[高级功能] 5大新增功能系统初始化完成")
    except Exception as err:
        print(f"[错误] 高级功能初始化失败：{err}")
        import traceback
        traceback.print_exc()


# 初始化
init_advanced_systems()


@app.route('/api/health', methods=['GET'])
def health_check():
    """
    健康检查接口
    """
    return jsonify({
        "status": "ok",
        "service": "地下水污染模拟计算服务",
        "version": "1.0.0",
        "simulation_status": simulation_status["message"],
        "is_running": simulation_status["running"]
    })


@app.route('/api/geology', methods=['GET'])
def get_geology():
    """
    获取地质结构信息
    包括网格信息、土层参数、监测井位置等
    """
    global simulation_instance
    
    try:
        # 如果已有模拟实例，使用其地质模型
        if simulation_instance is not None:
            geology = simulation_instance.geology
        else:
            geology = create_default_geology_model()
            
        geology_data = geology.to_dict()
        
        # 添加各层的渗透率切片数据（用于可视化）
        mid_z = geology.nz // 2
        
        # 构建简化的属性场（返回2D切片）
        perm_slice = geology.permeability_field[:, :, mid_z]
        poro_slice = geology.porosity_field[:, :, mid_z]
        layer_slice = geology.layer_id_field[:, :, mid_z]
        
        geology_data["fields"] = {
            "permeability_mid_slice": {
                "shape": list(perm_slice.shape),
                "data": perm_slice.tolist(),
                "min": float(np.min(perm_slice)),
                "max": float(np.max(perm_slice))
            },
            "porosity_mid_slice": {
                "shape": list(poro_slice.shape),
                "data": poro_slice.tolist(),
                "min": float(np.min(poro_slice)),
                "max": float(np.max(poro_slice))
            },
            "layer_id_mid_slice": {
                "shape": list(layer_slice.shape),
                "data": layer_slice.tolist()
            }
        }
        
        return jsonify({
            "success": True,
            "data": geology_data
        })
        
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/simulate', methods=['POST'])
def start_simulation():
    """
    触发污染物扩散模拟
    支持自定义参数配置
    
    请求体参数:
        total_days: 模拟总天数（默认60天）
        time_step_hours: 时间步长（小时，默认4小时）
        head_left: 左边界水头（默认52m）
        head_right: 右边界水头（默认48m）
        decay_rate: 衰减系数（默认1e-8 /s）
        sources: 自定义污染源列表
        save_interval_days: 保存间隔（天，默认1天）
    """
    global simulation_instance, simulation_status
    
    # 检查是否正在运行
    if simulation_status["running"]:
        return jsonify({
            "success": False,
            "error": "模拟正在运行中，请稍后再试"
        }), 400
        
    # 获取请求参数
    params = request.get_json() or {}
    total_days = float(params.get("total_days", 60.0))
    time_step_hours = float(params.get("time_step_hours", 4.0))
    head_left = float(params.get("head_left", 52.0))
    head_right = float(params.get("head_right", 48.0))
    decay_rate = float(params.get("decay_rate", 1e-8))
    save_interval_days = float(params.get("save_interval_days", 1.0))
    custom_sources = params.get("sources", None)
    
    # 启动后台线程运行模拟
    def run_simulation_thread():
        global simulation_instance, simulation_status
        
        try:
            with simulation_lock:
                simulation_status["running"] = True
                simulation_status["progress"] = 0
                simulation_status["message"] = "初始化模拟系统..."
                simulation_status["start_time"] = time.time()
                simulation_status["end_time"] = None
                simulation_status["error"] = None
                
                # 创建模拟实例
                sim = PollutionSimulation()
                
                # 配置渗流场
                simulation_status["message"] = "求解渗流场..."
                simulation_status["progress"] = 5
                sim.configure_flow(head_left=head_left, head_right=head_right)
                
                # 添加自定义污染源或默认污染源
                if custom_sources:
                    simulation_status["message"] = "配置污染源..."
                    simulation_status["progress"] = 10
                    for src_data in custom_sources:
                        source = PollutionSource(
                            source_id=src_data.get("source_id", f"SRC-{len(sim.sources)+1:03d}"),
                            source_type=src_data.get("source_type", "point"),
                            x=int(src_data.get("x", 20)),
                            y=int(src_data.get("y", 25)),
                            z=int(src_data.get("z", 12)),
                            strength=float(src_data.get("strength", 1e-4)),
                            start_time=float(src_data.get("start_time_days", 0.0)) * 86400,
                            duration=float(src_data.get("duration_days", 30.0)) * 86400 if src_data.get("duration_days") else None,
                            time_pattern=src_data.get("time_pattern", "constant"),
                            description=src_data.get("description", "")
                        )
                        sim.add_source(source)
                        
                    # 配置面源和体源的范围
                    for i, src_data in enumerate(custom_sources):
                        if i < len(sim.sources):
                            src = sim.sources[i]
                            if "x_range" in src_data:
                                src.x_range = tuple(src_data["x_range"])
                            if "y_range" in src_data:
                                src.y_range = tuple(src_data["y_range"])
                            if "z_range" in src_data:
                                src.z_range = tuple(src_data["z_range"])
                
                # 初始化模拟
                simulation_status["message"] = "初始化计算..."
                simulation_status["progress"] = 15
                sim.initialize_simulation(
                    initial_concentration=0.0,
                    decay_rate=decay_rate,
                    time_step=time_step_hours * 3600.0
                )
                
                # 保存实例
                simulation_instance = sim
                
                # 执行模拟（分步以便更新进度）
                total_time = total_days * 86400
                dt = time_step_hours * 3600
                total_steps = int(np.ceil(total_time / dt))
                save_interval = int(save_interval_days * 86400 / dt)
                wells = sim.geology.get_monitoring_wells()
                
                simulation_status["message"] = "正在进行污染物扩散模拟..."
                progress_start = 20
                progress_end = 95
                
                for step in range(total_steps):
                    # 更新源强
                    sim._update_source_term()
                    
                    # 推进时间步
                    sim.advection_diffusion.step_forward_euler()
                    sim.current_time = sim.advection_diffusion.current_time
                    
                    # 保存监测井数据
                    if step % save_interval == 0 or step == total_steps - 1:
                        well_data = {
                            "time": sim.current_time / 86400,
                            "time_seconds": sim.current_time,
                            "wells": [sim.advection_diffusion.get_concentration_at_well(w) for w in wells]
                        }
                        sim.monitoring_well_data.append(well_data)
                        
                    # 更新进度（每5%更新一次）
                    current_progress = progress_start + int((step / total_steps) * (progress_end - progress_start))
                    if current_progress > simulation_status["progress"]:
                        simulation_status["progress"] = current_progress
                        max_conc = float(np.max(sim.advection_diffusion.concentration))
                        simulation_status["message"] = f"模拟中 - 时间: {sim.current_time/86400:.1f}/{total_days} 天, 最大浓度: {max_conc:.6f}"
                        
                sim.simulation_completed = True
                simulation_instance = sim
                
                # 完成
                simulation_status["progress"] = 100
                simulation_status["message"] = "模拟完成"
                simulation_status["running"] = False
                simulation_status["end_time"] = time.time()
                
        except Exception as e:
            simulation_status["running"] = False
            simulation_status["error"] = str(e)
            simulation_status["message"] = f"错误: {str(e)}"
            simulation_status["end_time"] = time.time()
            print(f"[模拟错误] {str(e)}")
            import traceback
            traceback.print_exc()
    
    # 启动线程
    thread = threading.Thread(target=run_simulation_thread, daemon=True)
    thread.start()
    
    return jsonify({
        "success": True,
        "message": "模拟已启动",
        "params": {
            "total_days": total_days,
            "time_step_hours": time_step_hours,
            "head_left": head_left,
            "head_right": head_right,
            "decay_rate": decay_rate
        }
    })


@app.route('/api/simulation/status', methods=['GET'])
def get_simulation_status():
    """
    获取模拟运行状态
    """
    result = dict(simulation_status)
    
    # 添加耗时
    if result["start_time"]:
        if result["end_time"]:
            result["elapsed_seconds"] = result["end_time"] - result["start_time"]
        else:
            result["elapsed_seconds"] = time.time() - result["start_time"]
            
    # 如果有模拟结果，添加摘要
    if simulation_instance is not None and simulation_instance.simulation_completed:
        try:
            result["summary"] = simulation_instance.get_simulation_summary()
        except:
            pass
            
    return jsonify({
        "success": True,
        "data": result
    })


@app.route('/api/concentration', methods=['GET'])
def get_concentration():
    """
    获取浓度场数据
    
    查询参数:
        type: full（完整3D）/ slice（切片），默认slice
        axis: x/y/z，切片轴向（type=slice时）
        index: 切片索引（type=slice时）
    """
    global simulation_instance
    
    if simulation_instance is None:
        return jsonify({
            "success": False,
            "error": "请先运行模拟"
        }), 400
        
    if simulation_instance.advection_diffusion.concentration is None:
        return jsonify({
            "success": False,
            "error": "浓度数据尚未生成"
        }), 400
        
    req_type = request.args.get("type", "slice")
    axis = request.args.get("axis", "z")
    index = int(request.args.get("index", 12))
    
    try:
        if req_type == "full":
            # 返回完整浓度场（注意：数据量可能很大）
            data = simulation_instance.get_full_concentration()
        else:
            # 返回切片
            data = simulation_instance.get_concentration_slice(axis=axis, index=index)
            
        # 添加渗流场切片
        flow_data = {
            "hydraulic_head_slice": None,
            "velocity_x_slice": None,
            "velocity_y_slice": None,
            "velocity_magnitude": None
        }
        
        try:
            darcy = simulation_instance.darcy_solver
            if req_type == "slice" and darcy.hydraulic_head is not None:
                h = darcy.hydraulic_head
                vx = darcy.velocity_x
                vy = darcy.velocity_y
                vz = darcy.velocity_z
                v_mag = np.sqrt(vx**2 + vy**2 + vz**2)
                
                if axis == "x":
                    h_slice = h[index, :, :]
                    vx_slice = vx[index, :, :]
                    vy_slice = vy[index, :, :]
                    vm_slice = v_mag[index, :, :]
                elif axis == "y":
                    h_slice = h[:, index, :]
                    vx_slice = vx[:, index, :]
                    vy_slice = vy[:, index, :]
                    vm_slice = v_mag[:, index, :]
                else:
                    h_slice = h[:, :, index]
                    vx_slice = vx[:, :, index]
                    vy_slice = vy[:, :, index]
                    vm_slice = v_mag[:, :, index]
                    
                flow_data = {
                    "hydraulic_head_slice": {
                        "data": h_slice.tolist(),
                        "min": float(np.min(h_slice)),
                        "max": float(np.max(h_slice))
                    },
                    "velocity_x_slice": {
                        "data": vx_slice.tolist(),
                        "min": float(np.min(vx_slice)),
                        "max": float(np.max(vx_slice))
                    },
                    "velocity_y_slice": {
                        "data": vy_slice.tolist(),
                        "min": float(np.min(vy_slice)),
                        "max": float(np.max(vy_slice))
                    },
                    "velocity_magnitude": {
                        "data": vm_slice.tolist(),
                        "min": float(np.min(vm_slice)),
                        "max": float(np.max(vm_slice))
                    }
                }
        except Exception as e:
            print(f"[流场数据获取警告] {e}")
            
        return jsonify({
            "success": True,
            "data": data,
            "flow_data": flow_data
        })
        
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/monitoring', methods=['GET'])
def get_monitoring_data():
    """
    获取监测井数据
    包括各监测井的时间序列数据和深度剖面
    """
    global simulation_instance
    
    if simulation_instance is None:
        return jsonify({
            "success": False,
            "error": "请先运行模拟"
        }), 400
        
    try:
        data = simulation_instance.get_monitoring_data()
        
        # 添加模拟摘要
        if simulation_instance.simulation_completed:
            data["summary"] = simulation_instance.get_simulation_summary()
            
        # 添加监测井位置可视化
        wells = simulation_instance.geology.get_monitoring_wells()
        data["wells_info"] = wells
        
        # 添加污染源位置
        data["sources"] = [s.to_dict() for s in simulation_instance.sources]
        
        return jsonify({
            "success": True,
            "data": data
        })
        
    except Exception as e:
        return jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/trace', methods=['POST'])
def start_trace():
    """
    执行污染源溯源分析
    
    请求体参数:
        particles_per_well: 每井粒子数（默认150）
        max_days_back: 最大回溯天数（默认150天）
        dt_hours: 时间步长小时（默认12小时）
        observations: 自定义观测数据列表，默认使用模拟结果
    """
    global simulation_instance, trace_instance
    
    # 获取请求参数
    params = request.get_json() or {}
    particles_per_well = int(params.get("particles_per_well", 150))
    max_days_back = float(params.get("max_days_back", 150.0))
    dt_hours = float(params.get("dt_hours", 12.0))
    custom_observations = params.get("observations", None)
    
    # 检查是否有模拟数据或自定义观测
    if simulation_instance is None and custom_observations is None:
        return jsonify({
            "success": False,
            "error": "请先运行模拟，或提供自定义观测数据"
        }), 400
    
    # 启动后台线程运行溯源
    def run_trace_thread():
        global trace_instance, simulation_status
        
        try:
            with simulation_lock:
                simulation_status["progress"] = 0
                simulation_status["message"] = "初始化溯源分析..."
                simulation_status["running"] = True
                simulation_status["start_time"] = time.time()
                simulation_status["error"] = None
                
                # 使用模拟的地质和流场，或创建新的
                if simulation_instance is not None:
                    geology = simulation_instance.geology
                    darcy = simulation_instance.darcy_solver
                else:
                    geology = create_default_geology_model()
                    darcy = DarcySolver(geology)
                    darcy.set_boundary_conditions()
                    darcy.solve_steady_state()
                    
                # 创建溯源实例
                tracer = SourceTracing(geology, darcy)
                
                # 添加观测数据
                if custom_observations:
                    simulation_status["message"] = "加载观测数据..."
                    simulation_status["progress"] = 10
                    for obs in custom_observations:
                        tracer.add_observation(
                            well_id=obs.get("well_id", "CUSTOM"),
                            x=int(obs.get("x", 25)),
                            y=int(obs.get("y", 25)),
                            z=int(obs.get("z", 10)),
                            concentration=float(obs.get("concentration", 0.001)),
                            time_days=float(obs.get("time_days", 30.0))
                        )
                elif simulation_instance is not None:
                    simulation_status["message"] = "从模拟结果提取观测数据..."
                    simulation_status["progress"] = 10
                    tracer.add_observations_from_simulation(simulation_instance)
                    
                # 执行反向粒子追踪
                simulation_status["message"] = "执行反向粒子追踪..."
                simulation_status["progress"] = 30
                tracer.backward_particle_tracing(
                    particles_per_well=particles_per_well,
                    max_days_back=max_days_back,
                    dt_hours=dt_hours
                )
                
                simulation_status["progress"] = 80
                simulation_status["message"] = "分析溯源结果..."
                
                # 估算源强（如果有模拟实例）
                if simulation_instance is not None and tracer.trace_result and simulation_instance.sources:
                    try:
                        obs_max = max(obs["concentration"] for obs in tracer.observations if obs["detected"])
                        est_pos = tracer.trace_result["most_likely_position"]
                        est_S = tracer.estimate_source_strength(
                            simulation_instance, est_pos, obs_max
                        )
                        tracer.trace_result["estimated_source_strength"] = est_S
                        
                        # 与真实源比较（如果有）
                        if simulation_instance.sources:
                            true_source = simulation_instance.sources[0]
                            dist = np.sqrt(
                                (est_pos["x"] - true_source.x)**2 +
                                (est_pos["y"] - true_source.y)**2 +
                                (est_pos["z"] - true_source.z)**2
                            )
                            tracer.trace_result["comparison"] = {
                                "true_source_position": {
                                    "x": true_source.x,
                                    "y": true_source.y,
                                    "z": true_source.z
                                },
                                "true_source_strength": true_source.strength,
                                "localization_error_grids": float(dist),
                                "localization_error_meters": float(dist * geology.dx),
                                "strength_error_percent": float(
                                    abs(est_S - true_source.strength) / true_source.strength * 100
                                ) if true_source.strength > 0 else None
                            }
                    except Exception as e:
                        print(f"[源强估算警告] {e}")
                        
                trace_instance = tracer
                
                simulation_status["progress"] = 100
                simulation_status["message"] = "溯源分析完成"
                simulation_status["running"] = False
                simulation_status["end_time"] = time.time()
                
        except Exception as e:
            simulation_status["running"] = False
            simulation_status["error"] = str(e)
            simulation_status["message"] = f"溯源错误: {str(e)}"
            simulation_status["end_time"] = time.time()
            print(f"[溯源错误] {str(e)}")
            import traceback
            traceback.print_exc()
    
    # 启动线程
    thread = threading.Thread(target=run_trace_thread, daemon=True)
    thread.start()
    
    return jsonify({
        "success": True,
        "message": "溯源分析已启动",
        "params": {
            "particles_per_well": particles_per_well,
            "max_days_back": max_days_back,
            "dt_hours": dt_hours
        }
    })


@app.route('/api/trace/result', methods=['GET'])
def get_trace_result():
    """
    获取溯源结果
    查询参数:
        type: full/slice
        axis: x/y/z (slice时)
        index: 切片索引 (slice时)
    """
    global trace_instance
    
    if trace_instance is None:
        return jsonify({
            "success": False,
            "error": "请先执行溯源分析"
        }), 400
        
    req_type = request.args.get("type", "full")
    axis = request.args.get("axis", "z")
    index = int(request.args.get("index", 12))
    
    try:
        result = trace_instance.trace_result or {}
        result = convert_numpy_types(result)
        
        if req_type == "slice" and trace_instance.probability_field is not None:
            slice_data = trace_instance.get_trace_slice(axis=axis, index=index)
            result["probability_slice"] = convert_numpy_types(slice_data)
            
        if req_type == "full" and trace_instance.probability_field is not None:
            prob = trace_instance.probability_field
            result["probability_field_summary"] = convert_numpy_types({
                "shape": list(prob.shape),
                "min": float(np.min(prob)),
                "max": float(np.max(prob)),
                "mean": float(np.mean(prob))
            })
            
        return safe_jsonify({
            "success": True,
            "data": result
        })
        
    except Exception as e:
        import traceback
        traceback.print_exc()
        return safe_jsonify({
            "success": False,
            "error": str(e)
        }), 500


@app.route('/api/simulation/reset', methods=['POST'])
def reset_simulation():
    """
    重置模拟状态，清空数据
    """
    global simulation_instance, trace_instance
    
    simulation_instance = None
    trace_instance = None
    
    simulation_status.update({
        "running": False,
        "progress": 0,
        "message": "空闲（已重置）",
        "start_time": None,
        "end_time": None,
        "error": None
    })
    
    return jsonify({
        "success": True,
        "message": "模拟状态已重置"
    })


@app.route('/api/summary', methods=['GET'])
def get_full_summary():
    """
    获取完整的系统状态摘要
    """
    global simulation_instance, trace_instance
    
    result = {
        "status": simulation_status,
        "has_simulation": simulation_instance is not None,
        "has_trace": trace_instance is not None,
        "simulation_summary": None,
        "trace_summary": None
    }
    
    if simulation_instance is not None and simulation_instance.simulation_completed:
        try:
            result["simulation_summary"] = simulation_instance.get_simulation_summary()
        except:
            pass
            
    if trace_instance is not None and trace_instance.trace_result is not None:
        try:
            tr = trace_instance.trace_result
            result["trace_summary"] = {
                "most_likely_position": tr.get("most_likely_position"),
                "confidence_intervals": tr.get("confidence_intervals"),
                "high_probability_volume_m3": tr.get("high_probability_volume_m3")
            }
            if "comparison" in tr:
                result["trace_summary"]["comparison"] = tr["comparison"]
            if "estimated_source_strength" in tr:
                result["trace_summary"]["estimated_source_strength"] = tr["estimated_source_strength"]
        except:
            pass
            
    return jsonify({
        "success": True,
        "data": result
    })


# ============================================================
# 高级功能API：1. 污染扩散预测预警系统
# ============================================================

@app.route('/api/advanced/available', methods=['GET'])
def check_advanced_available():
    return jsonify({
        "success": True,
        "available": ADVANCED_MODULES_AVAILABLE,
        "modules": [
            "prediction_warning",
            "water_supply_switch",
            "competitive_diffusion",
            "groundwater_optimization",
            "auto_isolation"
        ] if ADVANCED_MODULES_AVAILABLE else []
    })


@app.route('/api/prediction/predict', methods=['POST'])
def api_predict_pollution():
    """
    预测指定井指定污染物的未来扩散趋势
    POST body: {
        well_id: str, pollutant: str, forecast_days: int,
        history: [float] (可选，不提供则使用内置缓冲)
    }
    """
    if not ADVANCED_MODULES_AVAILABLE or prediction_system is None:
        return jsonify({"success": False, "error": "预测模块不可用"}), 503
    try:
        params = request.get_json() or {}
        well_id = params.get("well_id", "MW-01")
        pollutant = params.get("pollutant", "benzene")
        forecast_days = int(params.get("forecast_days", 30))
        history = params.get("history")

        # 如果没有提供历史，用模拟结果生成
        if history is None and simulation_instance is not None:
            hist_series = []
            for snap in simulation_instance.monitoring_well_data:
                for w in snap["wells"]:
                    if w.get("well_id") == well_id or (well_id.endswith("01") and "MW-01" in str(w.get("well_id", ""))):
                        vals = [c for k, c in w.items() if "concentration" in k.lower() and isinstance(c, (int, float))]
                        if vals:
                            hist_series.append(max(vals))
                        break
            if len(hist_series) < 6:
                hist_series = [0.0005 * (1 + 0.2 * i + 0.05 * i * i) for i in range(20)]
            history = hist_series
        if history is None:
            history = [0.0005 * (1 + 0.15 * i) for i in range(20)]

        # 添加到历史缓冲
        for i, val in enumerate(history):
            prediction_system.add_history_point(well_id, pollutant, float(val),
                                                time.time() - (len(history) - i) * 3600)

        result = prediction_system.predict_ensemble(well_id, pollutant, forecast_days, history)
        warning_summary = prediction_system.get_warning_summary()

        return safe_jsonify({
            "success": True,
            "data": {
                "well_id": result.well_id,
                "pollutant": result.pollutant,
                "method": result.prediction_method,
                "forecast_days": result.forecast_days,
                "history": result.time_series,
                "forecast": result.forecast_series,
                "upper_bound": result.upper_bound,
                "lower_bound": result.lower_bound,
                "confidence": result.confidence,
                "exceedance_probability": result.exceedance_probability,
                "threshold_exceed_day": result.threshold_exceed_day,
                "current_level": result.current_level.value,
                "peak_level": result.predicted_peak_level.value,
                "threshold": prediction_system._get_threshold(pollutant)
            },
            "warnings": warning_summary
        })
    except Exception as e:
        import traceback; traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/prediction/batch', methods=['POST'])
def api_prediction_batch():
    """批量预测所有井"""
    if not ADVANCED_MODULES_AVAILABLE or prediction_system is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    try:
        params = request.get_json() or {}
        forecast_days = int(params.get("forecast_days", 30))
        wells_data = params.get("wells_data")
        if wells_data is None:
            wells_data = {f"MW-{i:02d}": {"benzene": [0.0005 * (1 + 0.15 * j) for j in range(20)]}
                          for i in range(1, 6)}
        results = prediction_system.predict_all(wells_data, forecast_days)
        return safe_jsonify({
            "success": True,
            "count": len(results),
            "data": [
                {
                    "well_id": r.well_id, "pollutant": r.pollutant,
                    "forecast": r.forecast_series,
                    "current_level": r.current_level.value,
                    "peak_level": r.predicted_peak_level.value,
                    "exceed_prob": r.exceedance_probability,
                    "exceed_day": r.threshold_exceed_day
                } for r in results
            ],
            "summary": prediction_system.get_warning_summary()
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/prediction/warnings', methods=['GET'])
def api_get_warnings():
    if not ADVANCED_MODULES_AVAILABLE or prediction_system is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    return safe_jsonify({
        "success": True,
        "data": prediction_system.get_warning_summary()
    })


# ============================================================
# 高级功能API：2. 城市供水动态切换机制
# ============================================================

@app.route('/api/water-supply/status', methods=['GET'])
def api_water_supply_status():
    if not ADVANCED_MODULES_AVAILABLE or water_supply_system is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    return safe_jsonify({"success": True, "data": water_supply_system.get_status()})


@app.route('/api/water-supply/optimize', methods=['POST'])
def api_water_supply_optimize():
    if not ADVANCED_MODULES_AVAILABLE or water_supply_system is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    try:
        params = request.get_json() or {}
        pollution_events = params.get("pollution_events", [])
        old_alloc = dict(water_supply_system.current_allocations)
        impact = water_supply_system.analyze_pollution_impact(pollution_events)
        new_alloc = water_supply_system.optimize_allocation(impact["pollution_risk_map"])
        recommendations = water_supply_system.recommend_switch(old_alloc, new_alloc)
        return safe_jsonify({
            "success": True,
            "data": {
                "pollution_impact": impact,
                "current_allocations": old_alloc,
                "optimized_allocations": new_alloc,
                "switch_recommendations": [
                    {
                        "time": r.timestamp,
                        "increase": r.source_to_increase,
                        "decrease": r.source_to_decrease,
                        "reason": r.reason,
                        "cost_change": r.expected_cost_change,
                        "quality_change": r.expected_quality_change,
                        "risk": r.risk_level,
                        "transition_days": r.transition_days
                    } for r in recommendations
                ],
                "status": water_supply_system.get_status()
            }
        })
    except Exception as e:
        import traceback; traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/water-supply/reset', methods=['POST'])
def api_reset_water_supply():
    global water_supply_system
    if not ADVANCED_MODULES_AVAILABLE:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    water_supply_system = create_default_water_supply_system()
    return jsonify({"success": True, "message": "供水系统已重置为默认配置"})


# ============================================================
# 高级功能API：3. 多污染源竞争扩散建模
# ============================================================

@app.route('/api/competitive/initialize', methods=['POST'])
def api_competitive_initialize():
    global competitive_model
    if not ADVANCED_MODULES_AVAILABLE:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    try:
        params = request.get_json() or {}
        nx = int(params.get("nx", 50))
        ny = int(params.get("ny", 50))
        nz = int(params.get("nz", 20))
        competitive_model = create_default_competitive_model(nx, ny, nz)
        return jsonify({
            "success": True,
            "data": {
                "pollutants": list(competitive_model.concentrations.keys()),
                "sources_count": len(competitive_model.sources),
                "grid": {"nx": nx, "ny": ny, "nz": nz},
                "interactions": [
                    {"pair": list(k), "mode": v}
                    for k, v in competitive_model.interaction_mode.items()
                ]
            }
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/competitive/simulate', methods=['POST'])
def api_competitive_simulate():
    global competitive_model
    if not ADVANCED_MODULES_AVAILABLE or competitive_model is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    try:
        params = request.get_json() or {}
        total_days = float(params.get("total_days", 20))
        dt_hours = float(params.get("dt_hours", 12))
        total_seconds = total_days * 86400
        dt = dt_hours * 3600
        progress_list = []

        def cb(progress, t):
            progress_list.append({"progress": float(progress), "time_days": float(t)})

        summary = competitive_model.simulate(total_seconds, dt,
                                              callback=cb if False else None)
        analysis = competitive_model.analyze()
        slice_data = competitive_model.get_slice(axis="z")
        return safe_jsonify({
            "success": True,
            "summary": summary,
            "analysis": analysis,
            "slice_z_mid": slice_data
        })
    except Exception as e:
        import traceback; traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/competitive/slice', methods=['GET'])
def api_competitive_slice():
    if not ADVANCED_MODULES_AVAILABLE or competitive_model is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    axis = request.args.get("axis", "z")
    index = int(request.args.get("index", 10)) if request.args.get("index") else None
    return safe_jsonify({
        "success": True,
        "data": competitive_model.get_slice(axis, index)
    })


# ============================================================
# 高级功能API：4. 地下水资源优化调度
# ============================================================

@app.route('/api/optimizer/config', methods=['GET'])
def api_optimizer_config():
    if not ADVANCED_MODULES_AVAILABLE or optimizer is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    return safe_jsonify({
        "success": True,
        "data": {
            "wells": [
                {"id": w.well_id, "x": w.x, "y": w.y, "z": w.z_layer,
                 "max_rate": w.max_rate_m3_per_day, "priority": w.priority,
                 "cost": w.cost_per_m3, "recharge": w.is_recharge}
                for w in optimizer.pumping_wells.values()
            ],
            "constraints": {
                "min_head": optimizer.min_head,
                "max_drawdown": optimizer.max_drawdown,
                "max_total_pumping": optimizer.max_total_pumping,
                "min_recharge": optimizer.min_recharge
            }
        }
    })


@app.route('/api/optimizer/optimize', methods=['POST'])
def api_optimizer_run():
    if not ADVANCED_MODULES_AVAILABLE or optimizer is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    try:
        params = request.get_json() or {}
        demand = float(params.get("demand_m3_per_day", 28000))
        iterations = int(params.get("iterations", 2000))
        seed = int(params.get("seed", 42))
        # 可选更新约束
        if "constraints" in params:
            c = params["constraints"]
            optimizer.set_constraints(
                min_head=c.get("min_head"),
                max_drawdown=c.get("max_drawdown"),
                max_pumping=c.get("max_total_pumping"),
                min_recharge=c.get("min_recharge")
            )
        result = optimizer.optimize(iterations=iterations, demand=demand, seed=seed)
        schedule = optimizer.generate_schedule(days=30)
        return safe_jsonify({
            "success": True,
            "optimization": result,
            "30_day_schedule": schedule
        })
    except Exception as e:
        import traceback; traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


# ============================================================
# 高级功能API：5. 灾害自动隔离控制系统
# ============================================================

@app.route('/api/isolation/config', methods=['GET'])
def api_isolation_config():
    if not ADVANCED_MODULES_AVAILABLE or isolation_system is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    return safe_jsonify({
        "success": True,
        "data": {
            "valves": isolation_system.get_valve_status(),
            "barriers": isolation_system.get_barrier_status(),
            "zones": [
                {"id": zid, **{k: v for k, v in z.items() if k != "x_range" and k != "y_range" and k != "z_range"},
                 "x_range": list(z["x_range"]), "y_range": list(z["y_range"]),
                 "z_range": list(z["z_range"])}
                for zid, z in isolation_system.zones.items()
            ],
            "emergency_sources": list(isolation_system.emergency_sources.values())
        }
    })


@app.route('/api/isolation/evaluate', methods=['POST'])
def api_isolation_evaluate():
    if not ADVANCED_MODULES_AVAILABLE or isolation_system is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    try:
        params = request.get_json() or {}

        # 1) 获取浓度场：优先使用body里的，否则从模拟实例
        concentration = params.get("concentration_field_2d")
        nx, ny, nz = 50, 50, 20
        if concentration is None:
            if simulation_instance is not None and simulation_instance.advection_diffusion.concentration is not None:
                c3d = np.array(simulation_instance.advection_diffusion.concentration)
                concentration = c3d[:, :, nz // 2]
                nx, ny, nz = c3d.shape
            else:
                # 模拟一个扩散场景：以(20,25,10)为中心
                X, Y = np.meshgrid(np.arange(nx), np.arange(ny), indexing="ij")
                cx, cy = 20, 25
                dist2 = (X - cx) ** 2 + (Y - cy) ** 2
                concentration = 0.05 * np.exp(-dist2 / 100)
        c_3d = np.zeros((nx, ny, nz), dtype=np.float64)
        for k in range(nz):
            c_3d[:, :, k] = np.array(concentration, dtype=np.float64) * np.exp(-abs(k - nz // 2) * 0.2)

        thresholds = params.get("thresholds", prediction_system.POLLUTANT_THRESHOLDS
                                if prediction_system else {"benzene": 0.01})
        source_positions = params.get("source_positions")

        result = isolation_system.evaluate_and_isolate(
            c_3d, thresholds,
            source_positions=source_positions
        )
        iso_map = isolation_system.generate_isolation_map()
        history = isolation_system.get_action_history(limit=50)

        return safe_jsonify({
            "success": True,
            "evaluation": result,
            "valves": isolation_system.get_valve_status(),
            "barriers": isolation_system.get_barrier_status(),
            "isolation_map": iso_map,
            "recent_actions": history
        })
    except Exception as e:
        import traceback; traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/isolation/history', methods=['GET'])
def api_isolation_history():
    if not ADVANCED_MODULES_AVAILABLE or isolation_system is None:
        return jsonify({"success": False, "error": "模块不可用"}), 503
    limit = int(request.args.get("limit", 50))
    return safe_jsonify({
        "success": True,
        "data": isolation_system.get_action_history(limit)
    })


@app.route('/api/advanced/status', methods=['GET'])
def api_all_advanced_status():
    """获取所有高级功能的运行状态摘要"""
    status = {
        "modules_available": ADVANCED_MODULES_AVAILABLE,
        "prediction": None, "water_supply": None,
        "competitive": None, "optimizer": None, "isolation": None
    }
    try:
        if prediction_system:
            status["prediction"] = prediction_system.get_warning_summary()
        if water_supply_system:
            s = water_supply_system.get_status()
            status["water_supply"] = {
                "active_sources": len(s["active_sources"]),
                "disabled_sources": len(s["disabled_sources"]),
                "supply_ratio": s["supply_ratio"],
                "shortfall": s["shortfall"]
            }
        if competitive_model:
            status["competitive"] = {
                "pollutants": list(competitive_model.concentrations.keys()),
                "simulation_days": competitive_model.current_time / 86400,
                "final_max": {n: float(np.max(C))
                              for n, C in competitive_model.concentrations.items()}
            }
        if optimizer:
            status["optimizer"] = {
                "wells_count": len(optimizer.pumping_wells),
                "has_solution": optimizer.optimal_rates is not None
            }
        if isolation_system:
            status["isolation"] = {
                "level": isolation_system.isolation_status["containment_level"],
                "actions_count": len(isolation_system.action_history),
                "valves_closed": sum(1 for v in isolation_system.valves.values() if not v.is_open),
                "barriers_active": sum(1 for b in isolation_system.barriers.values() if b.active)
            }
    except Exception:
        pass
    return safe_jsonify({"success": True, "data": status})


def print_banner():
    """
    打印启动横幅
    """
    banner = """
╔══════════════════════════════════════════════════════════════╗
║                                                              ║
║        地下水污染模拟计算服务 - REST API 服务                ║
║                                                              ║
║  多孔介质渗流模拟系统 v1.0                                    ║
║  - 多层地质结构建模 (50×50×20 网格)                           ║
║  - Darcy渗流方程求解 (7点有限差分)                             ║
║  - 对流扩散方程求解 (迎风格式+显式欧拉)                        ║
║  - 污染源溯源反演 (反向粒子追踪)                               ║
║                                                              ║
╚══════════════════════════════════════════════════════════════╝

服务端口: 5000
API文档:
  GET  /api/health           - 健康检查
  GET  /api/geology          - 获取地质结构
  POST /api/simulate         - 启动污染扩散模拟
  GET  /api/simulation/status - 获取模拟状态
  GET  /api/concentration    - 获取浓度场数据
  GET  /api/monitoring       - 获取监测井数据
  POST /api/trace            - 启动污染源溯源
  GET  /api/trace/result     - 获取溯源结果
  POST /api/simulation/reset - 重置模拟
  GET  /api/summary          - 获取完整摘要

按 Ctrl+C 停止服务
"""
    print(banner)


if __name__ == "__main__":
    print_banner()
    
    # 启动Flask服务
    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False,
        threaded=True
    )
