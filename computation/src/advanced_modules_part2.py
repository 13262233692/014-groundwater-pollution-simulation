# -*- coding: utf-8 -*-
"""
高级功能扩展模块（下半部分）
包含：
3. 多污染源竞争扩散建模 (CompetitiveDiffusionModel)
4. 地下水资源优化调度 (GroundwaterOptimizer)
5. 灾害自动隔离控制系统 (AutoIsolationSystem)
"""

import numpy as np
from typing import Dict, List, Tuple, Optional, Callable
from dataclasses import dataclass, field
from enum import Enum
import random
import time


# ============================================================
# 3. 多污染源竞争扩散建模
# ============================================================

class PollutantInteraction(Enum):
    COMETABOLISM = "cometabolism"
    COMPETITIVE_INHIBITION = "competitive_inhibition"
    SYNERGISTIC = "synergistic"
    SEQUENTIAL = "sequential"
    INDEPENDENT = "independent"


@dataclass
class CompetitiveSource:
    source_id: str
    pollutant_name: str
    x: int
    y: int
    z: int
    strength: float
    start_time_seconds: float
    duration_seconds: Optional[float] = None
    decay_rate: float = 1e-8
    half_saturation: float = 1e-3
    inhibition_coefficients: Dict[str, float] = field(default_factory=dict)
    yield_coefficient: float = 0.3


class CompetitiveDiffusionModel:
    def __init__(self, nx: int, ny: int, nz: int,
                 dx: float = 10.0, dy: float = 10.0, dz: float = 2.0,
                 porosity: float = 0.3):
        self.nx, self.ny, self.nz = nx, ny, nz
        self.dx, self.dy, self.dz = dx, dy, dz
        self.ne = porosity
        self.concentrations: Dict[str, np.ndarray] = {}
        self.biomass = np.full((nx, ny, nz), 0.01, dtype=np.float64)
        self.biomass_max = 1.0
        self.biomass_decay = 1e-6
        self.sources: List[CompetitiveSource] = []
        self.vx = np.zeros((nx, ny, nz), dtype=np.float64)
        self.vy = np.zeros((nx, ny, nz), dtype=np.float64)
        self.vz = np.zeros((nx, ny, nz), dtype=np.float64)
        self.diffusion_coefficients: Dict[str, float] = {}
        self.current_time = 0.0
        self.total_steps = 0
        self.interaction_mode: Dict[Tuple[str, str], str] = {}

    def register_pollutant(self, name: str, D: float = 1e-9):
        if name not in self.concentrations:
            self.concentrations[name] = np.zeros(
                (self.nx, self.ny, self.nz), dtype=np.float64
            )
            self.diffusion_coefficients[name] = D

    def set_velocity_field(self, vx, vy, vz):
        self.vx = np.array(vx, copy=True)
        self.vy = np.array(vy, copy=True)
        self.vz = np.array(vz, copy=True)

    def add_source(self, src: CompetitiveSource):
        if src.pollutant_name not in self.concentrations:
            self.register_pollutant(src.pollutant_name)
        src.x = max(0, min(int(src.x), self.nx - 1))
        src.y = max(0, min(int(src.y), self.ny - 1))
        src.z = max(0, min(int(src.z), self.nz - 1))
        self.sources.append(src)

    def set_interaction(self, a: str, b: str, mode: str):
        self.interaction_mode[(a, b)] = mode
        self.interaction_mode[(b, a)] = mode

    def _degradation_rate(self, C: np.ndarray, all_C: Dict[str, np.ndarray],
                          src: CompetitiveSource) -> np.ndarray:
        mu_max = 1e-5
        inhib = np.zeros_like(C)
        for oname, oC in all_C.items():
            if oname == src.pollutant_name:
                continue
            Kij = src.inhibition_coefficients.get(oname, 0.0)
            if Kij > 0:
                inhib += Kij * oC

        mode_factor = np.ones_like(C)
        for oname, oC in all_C.items():
            key = (src.pollutant_name, oname)
            if self.interaction_mode.get(key) == PollutantInteraction.SEQUENTIAL.value:
                thresh = src.half_saturation * 2
                mode_factor *= np.where(oC > thresh, 0.01, 1.0)

        Ks = src.half_saturation
        Cpos = np.maximum(C, 0)
        Y = src.yield_coefficient
        rate = mu_max * Cpos / (Ks + Cpos + inhib + 1e-20)
        specific = rate * self.biomass * mode_factor
        degradation = - specific * Cpos / (Y * (Cpos + 1e-20))
        return degradation

    def _update_sources(self) -> Dict[str, np.ndarray]:
        terms = {n: np.zeros((self.nx, self.ny, self.nz), dtype=np.float64)
                 for n in self.concentrations}
        for src in self.sources:
            active = src.start_time_seconds <= self.current_time
            if src.duration_seconds is not None:
                active = active and (self.current_time < src.start_time_seconds + src.duration_seconds)
            if not active:
                continue
            S = terms[src.pollutant_name]
            S[src.x, src.y, src.z] += src.strength / self.ne
            for dx2 in (-1, 0, 1):
                for dy2 in (-1, 0, 1):
                    for dz2 in (-1, 0, 1):
                        ix, iy, iz = src.x + dx2, src.y + dy2, src.z + dz2
                        if 0 <= ix < self.nx and 0 <= iy < self.ny and 0 <= iz < self.nz:
                            S[ix, iy, iz] += src.strength / self.ne * 0.1
        return terms

    def _adv_diff_step(self, C: np.ndarray, D: float, dt: float) -> np.ndarray:
        C_new = np.array(C, copy=True)
        vx, vy, vz = self.vx, self.vy, self.vz
        dx, dy, dz = self.dx, self.dy, self.dz
        I = slice(1, -1)

        d2x = (C[2:, I, I] - 2 * C[I, I, I] + C[:-2, I, I]) / dx ** 2
        d2y = (C[I, 2:, I] - 2 * C[I, I, I] + C[I, :-2, I]) / dy ** 2
        d2z = (C[I, I, 2:] - 2 * C[I, I, I] + C[I, I, :-2]) / dz ** 2
        diffusion = D * (d2x + d2y + d2z)

        vxp = np.maximum(vx[I, I, I], 0)
        vxn = np.minimum(vx[I, I, I], 0)
        ax = (vxp * (C[I, I, I] - C[:-2, I, I]) / dx +
              vxn * (C[2:, I, I] - C[I, I, I]) / dx)
        vyp = np.maximum(vy[I, I, I], 0)
        vyn = np.minimum(vy[I, I, I], 0)
        ay = (vyp * (C[I, I, I] - C[I, :-2, I]) / dy +
              vyn * (C[I, 2:, I] - C[I, I, I]) / dy)
        vzp = np.maximum(vz[I, I, I], 0)
        vzn = np.minimum(vz[I, I, I], 0)
        az = (vzp * (C[I, I, I] - C[I, I, :-2]) / dz +
              vzn * (C[I, I, 2:] - C[I, I, I]) / dz)
        advection = ax + ay + az

        C_new[I, I, I] = C[I, I, I] + dt * (diffusion - advection)
        C_new = np.maximum(C_new, 0)
        C_new[0, :, :] = C_new[1, :, :]
        C_new[-1, :, :] = C_new[-2, :, :]
        C_new[:, 0, :] = C_new[:, 1, :]
        C_new[:, -1, :] = C_new[:, -2, :]
        C_new[:, :, 0] = C_new[:, :, 1]
        C_new[:, :, -1] = C_new[:, :, -2]
        return C_new

    def step(self, dt: float):
        # 1. 对流扩散
        for name in list(self.concentrations.keys()):
            D = self.diffusion_coefficients.get(name, 1e-9)
            self.concentrations[name] = self._adv_diff_step(
                self.concentrations[name], D, dt
            )

        # 2. 生物降解耦合
        rates = {}
        for src in self.sources:
            n = src.pollutant_name
            if n in self.concentrations:
                rates[n] = self._degradation_rate(
                    self.concentrations[n], self.concentrations, src
                )
        growth = np.zeros_like(self.biomass)
        for src in self.sources:
            n = src.pollutant_name
            if n in rates:
                dC = rates[n]
                self.concentrations[n] += dt * dC
                self.concentrations[n] = np.maximum(self.concentrations[n], 0)
                growth += (-dC) * src.yield_coefficient
        self.biomass += dt * (growth - self.biomass_decay * self.biomass)
        self.biomass = np.clip(self.biomass, 1e-6, self.biomass_max)

        # 3. 源项
        for n, S in self._update_sources().items():
            if n in self.concentrations:
                self.concentrations[n] += dt * S
                self.concentrations[n] = np.maximum(self.concentrations[n], 0)

        self.current_time += dt
        self.total_steps += 1

    def simulate(self, total_seconds: float, dt: float,
                 callback: Optional[Callable] = None) -> Dict:
        n_steps = int(np.ceil(total_seconds / dt))
        cell_vol = self.dx * self.dy * self.dz
        hist = {
            "times": [],
            "maxC": {n: [] for n in self.concentrations},
            "mass": {n: [] for n in self.concentrations},
            "max_bio": []
        }

        for step_i in range(n_steps):
            self.step(dt)
            if (step_i % max(1, n_steps // 100) == 0) or step_i == n_steps - 1:
                t_d = self.current_time / 86400
                hist["times"].append(t_d)
                hist["max_bio"].append(float(np.max(self.biomass)))
                for n, C in self.concentrations.items():
                    hist["maxC"][n].append(float(np.max(C)))
                    hist["mass"][n].append(float(np.sum(C) * cell_vol * self.ne))
                if callback:
                    callback((step_i + 1) / n_steps * 100, t_d)

        return {
            "simulation_days": self.current_time / 86400,
            "total_steps": self.total_steps,
            "pollutants": list(self.concentrations.keys()),
            "sources_count": len(self.sources),
            "final_max_concentrations": {n: float(np.max(C))
                                         for n, C in self.concentrations.items()},
            "final_masses": {n: float(np.sum(C) * cell_vol * self.ne)
                             for n, C in self.concentrations.items()},
            "max_biomass": float(np.max(self.biomass)),
            "history": hist
        }

    def get_slice(self, axis: str = "z", index: Optional[int] = None) -> Dict:
        if index is None:
            index = {"x": self.nx // 2, "y": self.ny // 2,
                     "z": self.nz // 2}[axis]
        slices = {}
        for n, C in self.concentrations.items():
            sl = (C[index, :, :] if axis == "x" else
                  C[:, index, :] if axis == "y" else
                  C[:, :, index])
            slices[n] = {"data": sl.tolist(),
                         "min": float(np.min(sl)), "max": float(np.max(sl)),
                         "mean": float(np.mean(sl)), "shape": list(sl.shape)}
        bsl = (self.biomass[index, :, :] if axis == "x" else
               self.biomass[:, index, :] if axis == "y" else
               self.biomass[:, :, index])
        slices["biomass"] = {"data": bsl.tolist(),
                             "min": float(np.min(bsl)),
                             "max": float(np.max(bsl)),
                             "mean": float(np.mean(bsl)),
                             "shape": list(bsl.shape)}
        return {"axis": axis, "index": index, "slices": slices}

    def analyze(self) -> Dict:
        masses = {n: float(np.sum(C)) for n, C in self.concentrations.items()}
        tot = sum(masses.values()) or 1.0
        analysis = {
            "dominant": max(masses, key=masses.get) if masses else None,
            "relative_loading": {n: m / tot for n, m in masses.items()},
            "interactions": [],
            "biodegradation_efficiency": {}
        }
        seen = set()
        for (a, b), m in self.interaction_mode.items():
            key = tuple(sorted([a, b]))
            if key in seen:
                continue
            seen.add(key)
            analysis["interactions"].append({
                "a": a, "b": b, "mode": m,
                "desc": {
                    "cometabolism": "共代谢",
                    "competitive_inhibition": "竞争性抑制",
                    "synergistic": "协同促进",
                    "sequential": "序列降解",
                    "independent": "独立无作用"
                }.get(m, m)
            })
        for src in self.sources:
            n = src.pollutant_name
            loaded = src.strength * min(self.current_time,
                                        src.duration_seconds or self.current_time)
            existing = masses.get(n, 0)
            analysis["biodegradation_efficiency"][n] = (
                max(0.0, 1 - existing / loaded) if loaded > 0 else 0.0
            )
        return analysis


# ============================================================
# 4. 地下水资源优化调度
# ============================================================

@dataclass
class PumpingWell:
    well_id: str
    x: int
    y: int
    z_layer: int
    max_rate_m3_per_day: float
    current_rate: float = 0.0
    priority: int = 5
    cost_per_m3: float = 1.5
    is_recharge: bool = False


class GroundwaterOptimizer:
    def __init__(self, nx: int, ny: int, nz: int,
                 dx: float = 10.0, dy: float = 10.0, dz: float = 2.0,
                 transmissivity: float = 10.0):
        self.nx, self.ny, self.nz = nx, ny, nz
        self.dx, self.dy, self.dz = dx, dy, dz
        self.T = transmissivity
        self.pumping_wells: Dict[str, PumpingWell] = {}
        self.initial_head = None
        self.min_head = 10.0
        self.max_drawdown = 5.0
        self.max_total_pumping = None
        self.min_recharge = 0.0
        self.optimal_rates = None
        self.history = []

    def register_well(self, well: PumpingWell):
        well.x = max(1, min(int(well.x), self.nx - 2))
        well.y = max(1, min(int(well.y), self.ny - 2))
        well.z_layer = max(0, min(int(well.z_layer), self.nz - 1))
        self.pumping_wells[well.well_id] = well

    def set_initial_head(self, h: np.ndarray):
        self.initial_head = np.array(h, copy=True)

    def set_constraints(self, min_head=None, max_drawdown=None,
                        max_pumping=None, min_recharge=None):
        if min_head is not None:
            self.min_head = min_head
        if max_drawdown is not None:
            self.max_drawdown = max_drawdown
        if max_pumping is not None:
            self.max_total_pumping = max_pumping
        if min_recharge is not None:
            self.min_recharge = min_recharge

    def _compute_drawdown(self, rates: Dict[str, float]) -> np.ndarray:
        drawdown = np.zeros((self.nx, self.ny, self.nz), dtype=np.float64)
        R = 200.0
        for wid, Q in rates.items():
            if Q == 0 or wid not in self.pumping_wells:
                continue
            w = self.pumping_wells[wid]
            sign = -1.0 if w.is_recharge else 1.0
            xw = w.x * self.dx
            yw = w.y * self.dy
            xs = np.arange(self.nx) * self.dx
            ys = np.arange(self.ny) * self.dy
            X, Y = np.meshgrid(xs, ys, indexing="ij")
            r = np.sqrt((X - xw) ** 2 + (Y - yw) ** 2)
            r = np.maximum(r, 0.5 * self.dx)
            s2d = sign * abs(Q) / (2 * np.pi * self.T) * np.log(R / r)
            s2d = np.clip(s2d, -20, 50)
            for k in range(self.nz):
                df = np.exp(-abs(k - w.z_layer) * 0.3)
                drawdown[:, :, k] += s2d * df
        return drawdown

    def _penalty(self, head: np.ndarray, rates: Dict[str, float]) -> Tuple[float, Dict]:
        penalty = 0.0
        details = {}
        mask_h = head < self.min_head
        if np.any(mask_h):
            penalty += np.sum(self.min_head - head[mask_h]) * 1000
            details["low_head_cells"] = int(np.sum(mask_h))
        if self.initial_head is not None:
            dd = self.initial_head - head
            mask_d = dd > self.max_drawdown
            if np.any(mask_d):
                penalty += np.sum(dd[mask_d] - self.max_drawdown) * 500
                details["drawdown_exceed_cells"] = int(np.sum(mask_d))
        for wid, Q in rates.items():
            if wid not in self.pumping_wells:
                continue
            w = self.pumping_wells[wid]
            if not w.is_recharge and Q > w.max_rate_m3_per_day:
                penalty += (Q - w.max_rate_m3_per_day) * 100
                details[f"well_{wid}_over"] = Q - w.max_rate_m3_per_day
            if Q < 0:
                penalty += (-Q) * 200
                details[f"well_{wid}_negative"] = -Q
        total_pump = sum(Q for wid, Q in rates.items()
                         if wid in self.pumping_wells and
                         not self.pumping_wells[wid].is_recharge)
        if self.max_total_pumping and total_pump > self.max_total_pumping:
            penalty += (total_pump - self.max_total_pumping) * 10
            details["total_pump_over"] = total_pump - self.max_total_pumping
        total_rec = sum(Q for wid, Q in rates.items()
                        if wid in self.pumping_wells and
                        self.pumping_wells[wid].is_recharge)
        if total_rec < self.min_recharge:
            penalty += (self.min_recharge - total_rec) * 10
            details["recharge_shortfall"] = self.min_recharge - total_rec
        return penalty, details

    def _objective(self, rates: Dict[str, float]) -> Tuple[float, Dict]:
        total_pump = 0.0
        weighted_pump = 0.0
        total_cost = 0.0
        total_rec = 0.0
        for wid, Q in rates.items():
            if wid not in self.pumping_wells:
                continue
            w = self.pumping_wells[wid]
            if not w.is_recharge:
                wt = (11 - w.priority) / 10.0
                total_pump += Q
                weighted_pump += Q * wt
                total_cost += Q * w.cost_per_m3
            else:
                total_rec += Q
                total_cost += Q * w.cost_per_m3 * 0.8

        drawdown = self._compute_drawdown(rates)
        if self.initial_head is not None:
            head = self.initial_head - drawdown
        else:
            head = 50 - drawdown

        penalty, details = self._penalty(head, rates)
        water_value = 5.0
        obj = total_cost - water_value * weighted_pump + penalty
        return obj, {
            "total_pumping": float(total_pump),
            "total_recharge": float(total_rec),
            "total_cost": float(total_cost),
            "max_drawdown": float(np.max(drawdown)),
            "min_head": float(np.min(head)),
            "details": details,
            "penalty": float(penalty)
        }

    def optimize(self, iterations: int = 3000,
                 demand: float = 10000.0,
                 seed: int = 42) -> Dict:
        rng = random.Random(seed)
        pump_wids = [w for w, well in self.pumping_wells.items()
                     if not well.is_recharge]
        rec_wids = [w for w, well in self.pumping_wells.items()
                    if well.is_recharge]
        pump_sorted = sorted(pump_wids, key=lambda wid:
                             self.pumping_wells[wid].priority)

        def init_solution():
            rates = {}
            total_w = sum(11 - self.pumping_wells[wid].priority
                          for wid in pump_sorted) or 1
            rem = demand
            for wid in pump_sorted:
                w = self.pumping_wells[wid]
                frac = (11 - w.priority) / total_w
                give = min(w.max_rate_m3_per_day, rem * frac * 1.5)
                rates[wid] = max(give, 0)
                rem -= give
            for wid in rec_wids:
                rates[wid] = max(self.min_recharge / max(len(rec_wids), 1), 0.0)
            return rates

        best_rates = init_solution()
        best_obj, best_info = self._objective(best_rates)

        for it in range(iterations):
            trial = dict(best_rates)
            # 随机调整
            if pump_wids and rng.random() < 0.7:
                wid = rng.choice(pump_wids)
                w = self.pumping_wells[wid]
                delta = rng.uniform(-w.max_rate_m3_per_day * 0.15,
                                    w.max_rate_m3_per_day * 0.15)
                trial[wid] = max(0, min(w.max_rate_m3_per_day,
                                        trial.get(wid, 0) + delta))
            if rec_wids and rng.random() < 0.3:
                wid = rng.choice(rec_wids)
                w = self.pumping_wells[wid]
                delta = rng.uniform(-w.max_rate_m3_per_day * 0.2,
                                    w.max_rate_m3_per_day * 0.2)
                trial[wid] = max(0, min(w.max_rate_m3_per_day,
                                        trial.get(wid, 0) + delta))
            # 贪心微调
            if rng.random() < 0.25 and pump_sorted:
                total = sum(trial.get(w, 0) for w in pump_wids)
                diff = demand - total
                if abs(diff) > 100:
                    for wid in pump_sorted:
                        w = self.pumping_wells[wid]
                        give = max(0, min(w.max_rate_m3_per_day - trial.get(wid, 0),
                                          diff / max(len(pump_sorted), 1)))
                        if diff > 0:
                            trial[wid] = trial.get(wid, 0) + give
                            diff -= give
                        else:
                            cut = min(trial.get(wid, 0), -diff / max(len(pump_sorted), 1))
                            trial[wid] = trial.get(wid, 0) - cut
                            diff += cut
                        if abs(diff) < 1:
                            break
            obj, info = self._objective(trial)
            T = max(100, 1000 * (1 - it / iterations))
            if obj < best_obj or rng.random() < np.exp((best_obj - obj) / max(T, 1)):
                if obj < best_obj:
                    best_obj = obj
                    best_rates = trial
                    best_info = info
                    if info.get("penalty", 0) == 0 and info["total_pumping"] >= demand * 0.98:
                        break

        self.optimal_rates = best_rates
        for wid, Q in best_rates.items():
            if wid in self.pumping_wells:
                self.pumping_wells[wid].current_rate = Q

        self.history.append({
            "iteration": len(self.history),
            "timestamp": time.time(),
            "rates": {k: float(v) for k, v in best_rates.items()},
            "objective": float(best_obj),
            **best_info
        })

        final_drawdown = self._compute_drawdown(best_rates)
        if self.initial_head is not None:
            final_head = self.initial_head - final_drawdown
        else:
            final_head = np.zeros_like(final_drawdown)

        return {
            "optimal_rates": {k: float(v) for k, v in best_rates.items()},
            "objective": float(best_obj),
            "total_pumping": float(best_info["total_pumping"]),
            "total_recharge": float(best_info["total_recharge"]),
            "total_cost": float(best_info["total_cost"]),
            "demand_fulfilled_ratio": best_info["total_pumping"] / max(demand, 1),
            "max_drawdown": float(best_info["max_drawdown"]),
            "min_head": float(best_info["min_head"]),
            "feasible": best_info.get("penalty", 0) < 1e-6,
            "constraint_violations": best_info.get("details", {}),
            "drawdown_field_mid_z": final_drawdown[:, :, self.nz // 2].tolist(),
            "head_field_mid_z": final_head[:, :, self.nz // 2].tolist(),
            "well_details": [
                {
                    "well_id": wid,
                    "rate": float(best_rates.get(wid, 0)),
                    "max_rate": w.max_rate_m3_per_day,
                    "priority": w.priority,
                    "cost": w.cost_per_m3,
                    "is_recharge": w.is_recharge
                }
                for wid, w in self.pumping_wells.items()
            ]
        }

    def generate_schedule(self, days: int = 30) -> Dict:
        schedule = []
        rates = self.optimal_rates or {
            wid: w.max_rate_m3_per_day * 0.6
            for wid, w in self.pumping_wells.items()
        }
        for day in range(1, days + 1):
            daily = {}
            factor = 0.95 + 0.1 * np.sin(day * np.pi / 7)  # 周周期波动
            for wid, base in rates.items():
                if wid in self.pumping_wells:
                    w = self.pumping_wells[wid]
                    daily[wid] = float(max(0, min(w.max_rate_m3_per_day,
                                                  base * factor)))
            total = sum(q for wid, q in daily.items()
                        if wid in self.pumping_wells and
                        not self.pumping_wells[wid].is_recharge)
            schedule.append({
                "day": day,
                "rates": daily,
                "total_pumping_m3": float(total)
            })
        return {
            "days": days,
            "schedule": schedule,
            "total_volume_m3": float(sum(s["total_pumping_m3"] for s in schedule)),
            "average_daily_m3": float(np.mean([s["total_pumping_m3"]
                                               for s in schedule]))
        }


# ============================================================
# 5. 灾害自动隔离控制系统
# ============================================================

class IsolationAction(Enum):
    CLOSE_VALVE = "close_valve"
    OPEN_VALVE = "open_valve"
    ACTIVATE_BARRIER = "activate_barrier"
    REDIRECT_FLOW = "redirect_flow"
    PUMP_AND_TREAT = "pump_and_treat"
    SHUTDOWN_SOURCE = "shutdown_source"
    EVACUATE_ZONE = "evacuate_zone"
    ISSUE_ALERT = "issue_alert"


class ContainmentZoneLevel(Enum):
    MONITORING = "monitoring"      # 蓝色：监测
    ADVISORY = "advisory"          # 黄色：预警
    WARNING = "warning"            # 橙色：警告
    EMERGENCY = "emergency"        # 红色：应急


@dataclass
class PipelineValve:
    valve_id: str
    x: int
    y: int
    pipeline_segment: str
    is_open: bool = True
    auto_controlled: bool = True
    flow_rate_m3_per_hour: float = 0.0
    last_state_change: float = 0.0


@dataclass
class HydraulicBarrier:
    barrier_id: str
    type: str  # "pumping" 抽水井列 / "recharge" 回灌井列
    wells: List[str]
    active: bool = False
    target_rate_m3_per_day_per_well: float = 500.0
    activated_at: Optional[float] = None


@dataclass
class IsolationActionEvent:
    timestamp: float
    action: IsolationAction
    target_id: str
    reason: str
    severity: str
    parameters: Dict = field(default_factory=dict)
    completed: bool = False


class AutoIsolationSystem:
    def __init__(self, nx: int = 50, ny: int = 50, nz: int = 20):
        self.nx, self.ny, self.nz = nx, ny, nz
        self.valves: Dict[str, PipelineValve] = {}
        self.barriers: Dict[str, HydraulicBarrier] = {}
        self.action_history: List[IsolationActionEvent] = []
        self.zones: Dict[str, Dict] = {}  # 控制区域
        self.isolation_status = {
            "active_actions": [],
            "containment_level": ContainmentZoneLevel.MONITORING.value,
            "affected_population_estimate": 0,
            "containment_effectiveness": 1.0,
            "isolation_energy_cost": 0.0
        }
        self.emergency_sources: Dict[str, Dict] = {}  # 应急水源

    def register_valve(self, valve: PipelineValve):
        self.valves[valve.valve_id] = valve

    def register_barrier(self, barrier: HydraulicBarrier):
        self.barriers[barrier.barrier_id] = barrier

    def define_zone(self, zone_id: str, x_range: Tuple[int, int],
                    y_range: Tuple[int, int], z_range: Tuple[int, int],
                    population: int = 0, critical_infrastructure: bool = False):
        self.zones[zone_id] = {
            "x_range": x_range, "y_range": y_range, "z_range": z_range,
            "population": population, "critical": critical_infrastructure,
            "current_level": ContainmentZoneLevel.MONITORING.value,
            "contaminated": False
        }

    def register_emergency_source(self, source_id: str, name: str,
                                  capacity_m3_per_day: float,
                                  coordinates: Tuple[int, int]):
        self.emergency_sources[source_id] = {
            "name": name,
            "capacity": capacity_m3_per_day,
            "coordinates": coordinates,
            "deployed": False
        }

    def _classify_zone_level(self, max_concentration: float,
                             threshold: float) -> str:
        ratio = max_concentration / max(threshold, 1e-12)
        if ratio >= 5:
            return ContainmentZoneLevel.EMERGENCY.value
        elif ratio >= 2:
            return ContainmentZoneLevel.WARNING.value
        elif ratio >= 0.5:
            return ContainmentZoneLevel.ADVISORY.value
        else:
            return ContainmentZoneLevel.MONITORING.value

    def _log_action(self, action: IsolationAction, target_id: str,
                    reason: str, severity: str, params: Dict = None):
        event = IsolationActionEvent(
            timestamp=time.time(),
            action=action, target_id=target_id,
            reason=reason, severity=severity,
            parameters=params or {}
        )
        self.action_history.append(event)
        return event

    def evaluate_and_isolate(self, concentration_field: np.ndarray,
                             thresholds: Dict[str, float],
                             velocity_field: Tuple[np.ndarray, np.ndarray, np.ndarray] = None,
                             source_positions: List[Tuple[int, int, int]] = None
                             ) -> Dict:
        threshold_list = list(thresholds.values())
        if not threshold_list:
            threshold_list = [0.01]
        overall_threshold = min(threshold_list)

        max_C = float(np.max(concentration_field))
        overall_level = self._classify_zone_level(max_C, overall_threshold)
        self.isolation_status["containment_level"] = overall_level

        # 评估每个区域
        zone_updates = []
        for zid, zone in self.zones.items():
            x1, x2 = zone["x_range"]
            y1, y2 = zone["y_range"]
            z1, z2 = zone["z_range"]
            sub = concentration_field[x1:x2 + 1, y1:y2 + 1, z1:z2 + 1]
            zone_max = float(np.max(sub)) if sub.size > 0 else 0.0
            new_level = self._classify_zone_level(zone_max, overall_threshold)
            if new_level != zone["current_level"]:
                zone["current_level"] = new_level
                if zone_max > overall_threshold:
                    zone["contaminated"] = True
                zone_updates.append({
                    "zone_id": zid,
                    "new_level": new_level,
                    "max_concentration": zone_max,
                    "population": zone["population"]
                })
                if zone["population"] > 0 and new_level in (
                        ContainmentZoneLevel.WARNING.value,
                        ContainmentZoneLevel.EMERGENCY.value):
                    self.isolation_status["affected_population_estimate"] += zone[
                        "population"]

        # 决策引擎：自动触发隔离措施
        actions_taken = []

        # 1. 应急级别：关上游供水阀门
        if overall_level == ContainmentZoneLevel.EMERGENCY.value:
            for vid, valve in self.valves.items():
                if valve.auto_controlled and valve.is_open:
                    if valve.pipeline_segment.startswith("UPSTREAM") or valve.pipeline_segment.startswith("MAIN"):
                        valve.is_open = False
                        valve.last_state_change = time.time()
                        ev = self._log_action(
                            IsolationAction.CLOSE_VALVE, vid,
                            f"应急响应：{overall_level}，关闭上游供水管网阀门",
                            "critical",
                            {"segment": valve.pipeline_segment}
                        )
                        actions_taken.append(ev)

        # 2. 警告级别：激活水力截获屏障
        if overall_level in (ContainmentZoneLevel.WARNING.value,
                             ContainmentZoneLevel.EMERGENCY.value):
            for bid, barrier in self.barriers.items():
                if not barrier.active:
                    barrier.active = True
                    barrier.activated_at = time.time()
                    ev = self._log_action(
                        IsolationAction.ACTIVATE_BARRIER, bid,
                        f"污染物超标（{max_C:.4f}），激活{barrier.type}水力屏障",
                        "high",
                        {"wells_count": len(barrier.wells),
                         "rate_per_well": barrier.target_rate_m3_per_day_per_well}
                    )
                    actions_taken.append(ev)

        # 3. 预警级别：启动应急水源
        if overall_level in (ContainmentZoneLevel.ADVISORY.value,
                             ContainmentZoneLevel.WARNING.value,
                             ContainmentZoneLevel.EMERGENCY.value):
            for sid, src in self.emergency_sources.items():
                if not src["deployed"]:
                    src["deployed"] = True
                    ev = self._log_action(
                        IsolationAction.REDIRECT_FLOW, sid,
                        f"启用应急备用水源：{src['name']}，切换供水",
                        "medium",
                        {"capacity_m3_per_day": src["capacity"]}
                    )
                    actions_taken.append(ev)

        # 4. 如果已知污染源位置：关闭附近污染源
        if source_positions:
            for (sx, sy, sz) in source_positions:
                ev = self._log_action(
                    IsolationAction.SHUTDOWN_SOURCE,
                    f"SOURCE_at_{sx}_{sy}_{sz}",
                    f"切断污染源位置({sx},{sy},{sz})",
                    "high",
                    {"x": sx, "y": sy, "z": sz}
                )
                actions_taken.append(ev)

        # 5. 人口受影响：发布疏散建议
        affected_zones = [z for z in zone_updates
                          if z["new_level"] == ContainmentZoneLevel.EMERGENCY.value]
        for z in affected_zones:
            if z["population"] > 100:
                ev = self._log_action(
                    IsolationAction.EVACUATE_ZONE, z["zone_id"],
                    f"区域{z['zone_id']}应急级别，人口{z['population']}，建议疏散",
                    "critical",
                    {"population": z["population"]}
                )
                actions_taken.append(ev)

        # 6. 所有级别：发告警
        if overall_level != ContainmentZoneLevel.MONITORING.value:
            ev = self._log_action(
                IsolationAction.ISSUE_ALERT, "SYSTEM",
                f"整体污染级别升至{overall_level}，最大浓度{max_C:.6f}",
                overall_level,
                {"level": overall_level, "max_concentration": max_C}
            )
            actions_taken.append(ev)

        # 计算围堵效率（简化）
        if overall_level == ContainmentZoneLevel.MONITORING.value:
            effectiveness = 1.0
        elif overall_level == ContainmentZoneLevel.ADVISORY.value:
            effectiveness = 0.85
        elif overall_level == ContainmentZoneLevel.WARNING.value:
            effectiveness = 0.6
        else:
            effectiveness = 0.35
        if any(a.action == IsolationAction.ACTIVATE_BARRIER for a in actions_taken):
            effectiveness += 0.15
        if any(a.action == IsolationAction.SHUTDOWN_SOURCE for a in actions_taken):
            effectiveness += 0.2
        self.isolation_status["containment_effectiveness"] = min(1.0, effectiveness)

        # 计算能源成本（关泵、屏障抽水）
        cost = 0.0
        for b in self.barriers.values():
            if b.active:
                cost += len(b.wells) * b.target_rate_m3_per_day_per_well * 0.3
        for v in self.valves.values():
            if not v.is_open:
                cost += 10  # 阀门关闭损失
        self.isolation_status["isolation_energy_cost"] = cost

        self.isolation_status["active_actions"] = actions_taken

        return {
            "overall_containment_level": overall_level,
            "max_concentration": max_C,
            "threshold": overall_threshold,
            "exceedance_ratio": max_C / overall_threshold,
            "zone_updates": zone_updates,
            "actions_count": len(actions_taken),
            "actions": [
                {
                    "timestamp": a.timestamp,
                    "action": a.action.value,
                    "target": a.target_id,
                    "reason": a.reason,
                    "severity": a.severity,
                    "params": a.parameters
                } for a in actions_taken
            ],
            "affected_population": self.isolation_status["affected_population_estimate"],
            "containment_effectiveness": self.isolation_status["containment_effectiveness"],
            "response_cost_per_day": self.isolation_status["isolation_energy_cost"]
        }

    def get_valve_status(self) -> Dict:
        return {
            "total": len(self.valves),
            "open": len([v for v in self.valves.values() if v.is_open]),
            "closed": len([v for v in self.valves.values() if not v.is_open]),
            "auto_controlled": len([v for v in self.valves.values() if v.auto_controlled]),
            "details": [
                {
                    "id": v.valve_id,
                    "segment": v.pipeline_segment,
                    "is_open": v.is_open,
                    "flow": v.flow_rate_m3_per_hour,
                    "x": v.x, "y": v.y
                } for v in self.valves.values()
            ]
        }

    def get_barrier_status(self) -> Dict:
        return {
            "total": len(self.barriers),
            "active": len([b for b in self.barriers.values() if b.active]),
            "inactive": len([b for b in self.barriers.values() if not b.active]),
            "details": [
                {
                    "id": b.barrier_id,
                    "type": b.type,
                    "active": b.active,
                    "wells": b.wells,
                    "rate_per_well": b.target_rate_m3_per_day_per_well,
                    "activated_at": b.activated_at
                } for b in self.barriers.values()
            ]
        }

    def get_action_history(self, limit: int = 100) -> List[Dict]:
        history = list(self.action_history[-limit:])
        history.reverse()
        return [
            {
                "timestamp": a.timestamp,
                "action": a.action.value,
                "target": a.target_id,
                "reason": a.reason,
                "severity": a.severity,
                "params": a.parameters
            } for a in history
        ]

    def generate_isolation_map(self, axis: str = "z",
                               index: Optional[int] = None) -> Dict:
        if index is None:
            index = self.nz // 2

        # 区域分级图
        level_map = np.zeros((self.nx, self.ny), dtype=np.int32)
        level_values = {
            "monitoring": 0, "advisory": 1,
            "warning": 2, "emergency": 3
        }
        for zid, z in self.zones.items():
            x1, x2 = z["x_range"]
            y1, y2 = z["y_range"]
            level_map[x1:x2 + 1, y1:y2 + 1] = level_values.get(z["current_level"], 0)

        # 阀门位置图
        valve_map = np.zeros((self.nx, self.ny), dtype=np.int32)
        for v in self.valves.values():
            if 0 <= v.x < self.nx and 0 <= v.y < self.ny:
                valve_map[v.x, v.y] = 1 if v.is_open else -1

        # 屏障位置图
        barrier_map = np.zeros((self.nx, self.ny), dtype=np.int32)
        for b in self.barriers.values():
            val = 2 if b.active else 1
            for wid in b.wells:
                if isinstance(wid, tuple) and len(wid) >= 2:
                    wx, wy = wid[0], wid[1]
                    if 0 <= wx < self.nx and 0 <= wy < self.ny:
                        barrier_map[wx, wy] = val

        return {
            "axis": axis, "index": index,
            "containment_level_map": level_map.tolist(),
            "valve_location_map": valve_map.tolist(),
            "barrier_location_map": barrier_map.tolist(),
            "legend": {
                "levels": level_values,
                "valve": {"1": "open", "-1": "closed"},
                "barrier": {"0": "none", "1": "inactive", "2": "active"}
            }
        }
