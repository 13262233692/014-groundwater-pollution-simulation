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

# 添加当前目录到路径
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from geology_model import GeologyModel, create_default_geology_model
from fem_solver import DarcySolver, AdvectionDiffusionSolver
from pollution_simulation import PollutionSource, PollutionSimulation
from source_tracing import SourceTracing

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
