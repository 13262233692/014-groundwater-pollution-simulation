# -*- coding: utf-8 -*-
"""
高级功能扩展模块（上半部分）
包含：
1. 污染扩散预测预警系统 (PredictionWarningSystem)
2. 城市供水动态切换机制 (WaterSupplySwitchSystem)
3. 多污染源竞争扩散建模 (CompetitiveDiffusionModel)
"""

import numpy as np
from typing import Dict, List, Tuple, Optional, Callable
from dataclasses import dataclass, field
from enum import Enum
import copy
from collections import deque
import time


# ============================================================
# 1. 污染扩散预测预警系统
# ============================================================

class WarningLevel(Enum):
    NORMAL = "normal"
    ATTENTION = "attention"
    WARNING = "warning"
    DANGER = "danger"
    CRITICAL = "critical"


@dataclass
class PredictionResult:
    well_id: str
    pollutant: str
    prediction_method: str
    forecast_days: int
    time_series: List[float]
    forecast_series: List[float]
    upper_bound: List[float]
    lower_bound: List[float]
    confidence: float
    exceedance_probability: float
    threshold_exceed_day: Optional[int]
    current_level: WarningLevel
    predicted_peak_level: WarningLevel


class PredictionWarningSystem:
    POLLUTANT_THRESHOLDS = {
        "benzene": 0.01, "toluene": 0.7, "xylene": 0.5,
        "ethylbenzene": 0.3, "phenol": 0.002, "cyanide": 0.05,
        "chromium": 0.05, "lead": 0.01, "mercury": 0.0001
    }

    def __init__(self, min_history_points: int = 8):
        self.min_history_points = min_history_points
        self.warning_events: List[Dict] = []
        self.history_buffer: Dict[str, deque] = {}

    def add_history_point(self, well_id: str, pollutant: str, value: float,
                          timestamp: Optional[float] = None):
        key = f"{well_id}:{pollutant}"
        if key not in self.history_buffer:
            self.history_buffer[key] = deque(maxlen=500)
        ts = timestamp if timestamp is not None else time.time()
        self.history_buffer[key].append((ts, value))

    def _get_threshold(self, pollutant: str) -> float:
        return self.POLLUTANT_THRESHOLDS.get(pollutant, 0.01)

    def _classify_level(self, value: float, threshold: float) -> WarningLevel:
        ratio = value / max(threshold, 1e-12)
        if ratio >= 5.0: return WarningLevel.CRITICAL
        elif ratio >= 2.0: return WarningLevel.DANGER
        elif ratio >= 1.0: return WarningLevel.WARNING
        elif ratio >= 0.5: return WarningLevel.ATTENTION
        else: return WarningLevel.NORMAL

    def _make_constant_prediction(self, history: List[float], forecast_days: int,
                                  value: float, well_id: str = "",
                                  pollutant: str = "") -> PredictionResult:
        threshold = self._get_threshold(pollutant)
        level = self._classify_level(value, threshold)
        margin = max(value * 0.3, 0.001)
        fc = [max(value, 0)] * forecast_days
        return PredictionResult(
            well_id=well_id, pollutant=pollutant,
            prediction_method="constant_fallback",
            forecast_days=forecast_days,
            time_series=list(history), forecast_series=fc,
            upper_bound=[v + margin for v in fc],
            lower_bound=[max(v - margin, 0) for v in fc],
            confidence=0.5,
            exceedance_probability=1.0 if value > threshold else 0.0,
            threshold_exceed_day=1 if value > threshold else None,
            current_level=level, predicted_peak_level=level
        )

    def predict_linear_trend(self, history: List[float],
                             forecast_days: int) -> PredictionResult:
        n = len(history)
        if n < self.min_history_points:
            mean_val = float(np.mean(history)) if history else 0.0
            return self._make_constant_prediction(history, forecast_days, mean_val)

        t = np.arange(n, dtype=np.float64)
        y = np.array(history, dtype=np.float64)
        A = np.vstack([t, np.ones(n)]).T
        a, b = np.linalg.lstsq(A, y, rcond=None)[0]
        y_pred = a * t + b
        std_res = float(np.std(y - y_pred))
        t_fut = np.arange(n, n + forecast_days)
        forecast = a * t_fut + b
        margin = 1.96 * std_res * np.sqrt(1 + (t_fut - n) / max(n, 1))
        upper = forecast + margin
        lower = np.maximum(forecast - margin, 0)

        res = PredictionResult(
            well_id="", pollutant="", prediction_method="linear_trend",
            forecast_days=forecast_days, time_series=list(history),
            forecast_series=list(forecast),
            upper_bound=list(upper), lower_bound=list(lower),
            confidence=0.95, exceedance_probability=0.0,
            threshold_exceed_day=None,
            current_level=WarningLevel.NORMAL,
            predicted_peak_level=WarningLevel.NORMAL
        )
        return res

    def predict_holt(self, history: List[float], forecast_days: int,
                     alpha: float = 0.3, beta: float = 0.1) -> PredictionResult:
        n = len(history)
        if n < self.min_history_points:
            return self._make_constant_prediction(history, forecast_days,
                                                  float(np.mean(history)) if history else 0.0)

        y = np.array(history, dtype=np.float64)
        L = np.zeros(n)
        T = np.zeros(n)
        L[0] = y[0]
        T[0] = (y[min(1, n - 1)] - y[0]) * 0.5
        for t in range(1, n):
            L[t] = alpha * y[t] + (1 - alpha) * (L[t - 1] + T[t - 1])
            T[t] = beta * (L[t] - L[t - 1]) + (1 - beta) * T[t - 1]

        last_L, last_T = float(L[-1]), float(T[-1])
        h = np.arange(1, forecast_days + 1)
        forecast = last_L + h * last_T
        forecast = np.maximum(forecast, 0)

        residuals = y[1:] - (L[:-1] + T[:-1])
        std_res = float(np.std(residuals)) if len(residuals) > 1 else float(np.std(y)) * 0.1
        margin = 1.96 * std_res * np.sqrt(h)
        upper = forecast + margin
        lower = np.maximum(forecast - margin, 0)

        res = PredictionResult(
            well_id="", pollutant="", prediction_method="holt",
            forecast_days=forecast_days, time_series=list(history),
            forecast_series=list(forecast),
            upper_bound=list(upper), lower_bound=list(lower),
            confidence=0.9, exceedance_probability=0.0,
            threshold_exceed_day=None,
            current_level=WarningLevel.NORMAL,
            predicted_peak_level=WarningLevel.NORMAL
        )
        return res

    def predict_ar(self, history: List[float], forecast_days: int,
                   order: int = 5) -> PredictionResult:
        n = len(history)
        p = min(order, max(2, n // 3))
        if n < self.min_history_points:
            return self._make_constant_prediction(history, forecast_days,
                                                  float(np.mean(history)) if history else 0.0)

        y = np.array(history, dtype=np.float64)
        X, Y = [], []
        for t in range(p, n):
            X.append(np.concatenate([[1.0], y[t - p:t]]))
            Y.append(y[t])
        X_arr = np.array(X)
        Y_arr = np.array(Y)
        phi = np.linalg.lstsq(X_arr, Y_arr, rcond=None)[0]
        Y_pred = X_arr @ phi
        std_res = float(np.std(Y_arr - Y_pred))

        window = list(y[-p:])
        forecast, upper, lower = [], [], []
        var_acc = 0.0
        for step in range(forecast_days):
            x_new = np.array([1.0] + window[-p:])
            y_new = max(float(x_new @ phi), 0.0)
            forecast.append(y_new)
            window.append(y_new)
            var_acc += std_res ** 2
            m = 1.96 * (var_acc ** 0.5)
            upper.append(y_new + m)
            lower.append(max(y_new - m, 0.0))

        res = PredictionResult(
            well_id="", pollutant="", prediction_method=f"AR({p})",
            forecast_days=forecast_days, time_series=list(history),
            forecast_series=forecast,
            upper_bound=upper, lower_bound=lower,
            confidence=0.88, exceedance_probability=0.0,
            threshold_exceed_day=None,
            current_level=WarningLevel.NORMAL,
            predicted_peak_level=WarningLevel.NORMAL
        )
        return res

    def predict_ensemble(self, well_id: str, pollutant: str,
                         forecast_days: int = 30,
                         history: Optional[List[float]] = None) -> PredictionResult:
        if history is None:
            key = f"{well_id}:{pollutant}"
            buf = self.history_buffer.get(key, deque())
            if len(buf) == 0:
                return self._make_constant_prediction([], forecast_days, 0.0,
                                                      well_id, pollutant)
            history = [v for _, v in buf]

        r_lin = self.predict_linear_trend(history, forecast_days)
        r_holt = self.predict_holt(history, forecast_days)
        r_ar = self.predict_ar(history, forecast_days)

        hist_arr = np.array(history, dtype=np.float64)
        if len(hist_arr) >= 2:
            approx = np.linspace(hist_arr[0], hist_arr[-1], len(hist_arr))
            err = float(np.mean((hist_arr - approx) ** 2))
            w_lin = 1.0 / (err + 1e-12)
            w_holt = 0.8 / (err + 1e-12) + 0.2
            w_ar = 0.6 / (err + 1e-12) + 0.4
        else:
            w_lin = w_holt = w_ar = 1.0 / 3

        w_sum = w_lin + w_holt + w_ar
        w_lin /= w_sum
        w_holt /= w_sum
        w_ar /= w_sum

        fc = (np.array(r_lin.forecast_series) * w_lin +
              np.array(r_holt.forecast_series) * w_holt +
              np.array(r_ar.forecast_series) * w_ar)
        fc = np.maximum(fc, 0)
        ub = np.maximum.reduce([
            np.array(r_lin.upper_bound),
            np.array(r_holt.upper_bound),
            np.array(r_ar.upper_bound)
        ])
        lb = np.minimum.reduce([
            np.array(r_lin.lower_bound),
            np.array(r_holt.lower_bound),
            np.array(r_ar.lower_bound)
        ])
        lb = np.maximum(lb, 0)

        threshold = self._get_threshold(pollutant)
        exceed_days = [i + 1 for i, v in enumerate(fc) if v > threshold]
        overlap = sum(1 for i in range(forecast_days)
                      if lb[i] <= threshold <= ub[i])
        exceed_prob = min(1.0, overlap / max(forecast_days, 1) +
                          (0.5 if fc[-1] > threshold else 0))

        cur = history[-1] if history else 0.0
        cur_level = self._classify_level(cur, threshold)
        peak_val = float(np.max(fc)) if len(fc) > 0 else 0.0
        peak_level = self._classify_level(peak_val, threshold)

        result = PredictionResult(
            well_id=well_id, pollutant=pollutant,
            prediction_method=f"ensemble_lin{w_lin:.2f}_holt{w_holt:.2f}_ar{w_ar:.2f}",
            forecast_days=forecast_days,
            time_series=list(history), forecast_series=list(fc),
            upper_bound=list(ub), lower_bound=list(lb),
            confidence=min(0.95, 0.6 + 0.03 * len(history)),
            exceedance_probability=float(exceed_prob),
            threshold_exceed_day=exceed_days[0] if exceed_days else None,
            current_level=cur_level, predicted_peak_level=peak_level
        )

        self._generate_warning_event(result)
        return result

    def _generate_warning_event(self, result: PredictionResult):
        levels_need_warn = [WarningLevel.ATTENTION, WarningLevel.WARNING,
                            WarningLevel.DANGER, WarningLevel.CRITICAL]
        trigger = None
        for lv in levels_need_warn:
            if result.current_level == lv or result.predicted_peak_level == lv:
                trigger = lv
                break
        if trigger:
            thresh = self._get_threshold(result.pollutant)
            peak = max(result.forecast_series) if result.forecast_series else 0
            msg = (f"井{result.well_id} {result.pollutant}: "
                   f"当前{result.current_level.value}({(result.time_series[-1] if result.time_series else 0):.4f}/"
                   f"{thresh:.4f}mg/L) "
                   f"峰值{peak:.4f}超{peak/thresh:.1f}倍")
            if result.threshold_exceed_day:
                msg += f" 预计第{result.threshold_exceed_day}天超标"
            self.warning_events.append({
                "timestamp": time.time(),
                "event_id": f"WARN-{int(time.time() * 1000)}",
                "well_id": result.well_id,
                "pollutant": result.pollutant,
                "trigger_level": trigger.value,
                "current_level": result.current_level.value,
                "predicted_peak_level": result.predicted_peak_level.value,
                "exceedance_probability": result.exceedance_probability,
                "threshold_exceed_day": result.threshold_exceed_day,
                "message": msg
            })

    def predict_all(self, wells_data: Dict[str, Dict[str, List[float]]],
                    forecast_days: int = 30) -> List[PredictionResult]:
        results = []
        for well_id, pollutants in wells_data.items():
            for pollutant, hist in pollutants.items():
                r = self.predict_ensemble(well_id, pollutant, forecast_days, hist)
                results.append(r)
        return results

    def get_warning_summary(self) -> Dict:
        count = {lv.value: 0 for lv in WarningLevel}
        critical = []
        for e in self.warning_events:
            count[e["trigger_level"]] = count.get(e["trigger_level"], 0) + 1
            if e["trigger_level"] in ("danger", "critical"):
                critical.append(e)
        return {
            "total_events": len(self.warning_events),
            "level_distribution": count,
            "critical_events": critical[-10:],
            "latest_events": self.warning_events[-20:]
        }


# ============================================================
# 2. 城市供水动态切换机制
# ============================================================

class WaterSourceType(Enum):
    GROUNDWATER = "groundwater"
    SURFACE_WATER = "surface_water"
    RESERVOIR = "reservoir"
    DESALINATION = "desalination"
    RECLAIMED = "reclaimed"


@dataclass
class WaterSource:
    source_id: str
    name: str
    source_type: WaterSourceType
    capacity_m3_per_day: float
    current_pump_rate: float
    unit_cost: float
    water_quality_score: float
    reliability: float
    coordinates: Tuple[float, float]
    serving_regions: List[str] = field(default_factory=list)
    pollutants: Dict[str, float] = field(default_factory=dict)
    active: bool = True
    max_sustained_days: Optional[int] = None


@dataclass
class WaterDemand:
    region: str
    population: int
    demand_m3_per_day: float
    priority_level: int = 5
    min_quality_score: float = 60.0


@dataclass
class SwitchRecommendation:
    timestamp: float
    current_sources: Dict[str, float]
    target_sources: Dict[str, float]
    source_to_increase: str
    source_to_decrease: str
    reason: str
    expected_cost_change: float
    expected_quality_change: float
    risk_level: str
    transition_days: int


class WaterSupplySwitchSystem:
    def __init__(self):
        self.sources: Dict[str, WaterSource] = {}
        self.demands: Dict[str, WaterDemand] = {}
        self.current_allocations: Dict[str, Dict[str, float]] = {}
        self.switch_history: List[SwitchRecommendation] = []
        self.weights = {"quality": 0.35, "cost": 0.25,
                        "reliability": 0.20, "sustainability": 0.20}

    def register_source(self, source: WaterSource):
        self.sources[source.source_id] = source

    def register_demand(self, demand: WaterDemand):
        self.demands[demand.region] = demand

    def _score_source(self, src: WaterSource, dem: WaterDemand,
                      pollution_risk: float) -> float:
        if not src.active:
            return 0.0

        eff_quality = src.water_quality_score * (1 - pollution_risk)
        q_score = min(eff_quality, dem.min_quality_score) / 100

        all_costs = [s.unit_cost for s in self.sources.values() if s.active]
        if all_costs and max(all_costs) > min(all_costs):
            cmin, cmax = min(all_costs), max(all_costs)
            c_score = 1 - (src.unit_cost - cmin) / (cmax - cmin)
        else:
            c_score = 1.0

        r_score = src.reliability

        if src.source_type == WaterSourceType.GROUNDWATER and src.max_sustained_days:
            s_score = min(src.max_sustained_days / 365, 1.0)
        else:
            s_score = 0.85 if src.source_type != WaterSourceType.GROUNDWATER else 0.9

        total = (self.weights["quality"] * q_score +
                 self.weights["cost"] * c_score +
                 self.weights["reliability"] * r_score +
                 self.weights["sustainability"] * s_score) * 100

        if dem.region in src.serving_regions:
            total += 5
        return total

    def optimize_allocation(self, regional_risk: Optional[Dict[str, Dict[str, float]]] = None
                            ) -> Dict[str, Dict[str, float]]:
        regional_risk = regional_risk or {}
        allocations = {}
        sorted_dems = sorted(self.demands.values(), key=lambda d: d.priority_level)

        remain_cap = {sid: s.capacity_m3_per_day - s.current_pump_rate
                      for sid, s in self.sources.items() if s.active}

        for dem in sorted_dems:
            region = dem.region
            req = dem.demand_m3_per_day
            risk_map = regional_risk.get(region, {})

            scored = []
            for sid, src in self.sources.items():
                if not src.active or remain_cap.get(sid, 0) <= 0:
                    continue
                risk = risk_map.get(sid, 0.0)
                for pname, pval in src.pollutants.items():
                    thresh = PredictionWarningSystem.POLLUTANT_THRESHOLDS.get(pname, 0.01)
                    if pval > thresh:
                        risk = max(risk, min(1.0, pval / thresh))
                s = self._score_source(src, dem, risk)
                scored.append((sid, s, remain_cap[sid]))
            scored.sort(key=lambda x: x[1], reverse=True)

            allocation = {}
            remain_req = req
            for sid, _s, cap in scored:
                if remain_req <= 0:
                    break
                give = min(cap, remain_req)
                allocation[sid] = allocation.get(sid, 0) + give
                remain_cap[sid] = cap - give
                remain_req -= give

            if remain_req > 0 and sum(allocation.values()) > 0:
                ratio = 1 - remain_req / req
                for sid in list(allocation.keys()):
                    allocation[sid] *= ratio

            allocations[region] = allocation

        self.current_allocations = allocations
        return allocations

    def analyze_pollution_impact(self, events: List[Dict]) -> Dict:
        affected_sources = set()
        affected_regions = set()
        risk_map: Dict[str, Dict[str, float]] = {}

        for e in events:
            sid = e.get("source_id", "")
            region = e.get("region", "")
            conc = e.get("concentration", 0.0)
            pol = e.get("pollutant", "")
            thresh = PredictionWarningSystem.POLLUTANT_THRESHOLDS.get(pol, 0.01)
            ratio = conc / max(thresh, 1e-12)
            risk = min(1.0, ratio / 3.0)

            if region not in risk_map:
                risk_map[region] = {}
            if sid:
                risk_map[region][sid] = max(risk_map[region].get(sid, 0), risk)
                affected_sources.add(sid)
            affected_regions.add(region)

            if sid in self.sources and ratio > 2.0:
                self.sources[sid].active = False
                self.sources[sid].water_quality_score = max(
                    self.sources[sid].water_quality_score * (1 - risk), 5.0
                )

        return {
            "affected_source_count": len(affected_sources),
            "affected_region_count": len(affected_regions),
            "pollution_risk_map": risk_map,
            "disabled_sources": [sid for sid, s in self.sources.items() if not s.active]
        }

    def recommend_switch(self, old_alloc: Dict[str, Dict[str, float]],
                         new_alloc: Dict[str, Dict[str, float]]) -> List[SwitchRecommendation]:
        recs = []
        all_regions = set(old_alloc.keys()) | set(new_alloc.keys())
        for region in all_regions:
            o = old_alloc.get(region, {})
            n = new_alloc.get(region, {})
            changes = []
            for sid in (set(o.keys()) | set(n.keys())):
                diff = n.get(sid, 0) - o.get(sid, 0)
                changes.append((sid, diff))
            changes.sort(key=lambda x: abs(x[1]), reverse=True)
            if len(changes) >= 2 and abs(changes[0][1]) > 0:
                inc = changes[0] if changes[0][1] > 0 else (changes[1] if len(changes) > 1 else ("", 0))
                dec = changes[1] if changes[0][1] > 0 else changes[0]
                if inc[1] > 0 and dec[1] < 0:
                    cost_o = sum(o[s] * self.sources[s].unit_cost
                                 for s in o if s in self.sources)
                    cost_n = sum(n[s] * self.sources[s].unit_cost
                                 for s in n if s in self.sources)
                    tot_o = sum(o.values()) or 1
                    tot_n = sum(n.values()) or 1
                    q_o = sum(o[s] / tot_o * self.sources[s].water_quality_score
                              for s in o if s in self.sources)
                    q_n = sum(n[s] / tot_n * self.sources[s].water_quality_score
                              for s in n if s in self.sources)
                    ratio = abs(inc[1]) / max(tot_n, 1)
                    risk = "low" if ratio < 0.1 else ("medium" if ratio < 0.3 else "high")
                    reason_parts = [f"区域{region}:"]
                    if inc[0] in self.sources:
                        reason_parts.append(f"增{self.sources[inc[0]].name}(+{inc[1]:.0f}m3)")
                    if dec[0] in self.sources:
                        reason_parts.append(f"减{self.sources[dec[0]].name}({dec[1]:.0f}m3)")
                    if cost_n < cost_o:
                        reason_parts.append(f"省{cost_o-cost_n:.0f}元/天")
                    if q_n > q_o:
                        reason_parts.append(f"水质+{(q_n-q_o):.1f}分")
                    rec = SwitchRecommendation(
                        timestamp=time.time(),
                        current_sources=o, target_sources=n,
                        source_to_increase=inc[0], source_to_decrease=dec[0],
                        reason=" ".join(reason_parts),
                        expected_cost_change=cost_n - cost_o,
                        expected_quality_change=q_n - q_o,
                        risk_level=risk,
                        transition_days=max(1, int(ratio * 7))
                    )
                    self.switch_history.append(rec)
                    recs.append(rec)
        return recs

    def get_status(self) -> Dict:
        total_cap = sum(s.capacity_m3_per_day for s in self.sources.values() if s.active)
        total_dem = sum(d.demand_m3_per_day for d in self.demands.values())
        total_alloc = sum(sum(a.values()) for a in self.current_allocations.values())
        return {
            "total_capacity_m3_per_day": total_cap,
            "total_demand_m3_per_day": total_dem,
            "total_allocated": total_alloc,
            "supply_ratio": total_alloc / max(total_dem, 1),
            "shortfall": max(total_dem - total_alloc, 0),
            "active_sources": [sid for sid, s in self.sources.items() if s.active],
            "disabled_sources": [sid for sid, s in self.sources.items() if not s.active],
            "source_details": [
                {
                    "id": s.source_id, "name": s.name,
                    "type": s.source_type.value,
                    "capacity": s.capacity_m3_per_day,
                    "pump_rate": s.current_pump_rate,
                    "remaining": s.capacity_m3_per_day - s.current_pump_rate,
                    "cost": s.unit_cost,
                    "quality": s.water_quality_score,
                    "reliability": s.reliability,
                    "active": s.active
                } for s in self.sources.values()
            ]
        }
