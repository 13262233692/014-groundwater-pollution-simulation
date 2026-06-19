import requests, sys, time
sys.stdout.reconfigure(encoding='utf-8')

base = 'http://127.0.0.1:5000'
print(f'计算层直接测试: {base}')
try:
    r = requests.get(base + '/api/summary', timeout=3)
    print(f'  计算层响应: status={r.status_code}')
except Exception as e:
    print(f'  计算层离线: {e}')
    sys.exit(1)

passed = 0; total = 0
def t(name, method, path, data=None):
    global passed, total
    total += 1
    try:
        t0 = time.time()
        if method == 'GET':
            r = requests.get(base+path, timeout=15)
        else:
            r = requests.post(base+path, json=data, timeout=120)
        dt = (time.time()-t0)*1000
        ok = r.status_code < 500 and (r.status_code != 404)
        try: d = r.json()
        except: d = {}
        mark = '[OK]' if ok else '[FAIL]'
        code_note = ''
        if not ok and r.status_code == 404:
            code_note = ' (404-未实现)'
        elif r.status_code != 200:
            code_note = f' (msg={str(d)[:40]})'
        print(f'  {mark} {name:<32s} {r.status_code:>3d} {dt:>6.0f}ms{code_note}')
        if ok:
            passed += 1
    except Exception as e:
        print(f'  [ERR] {name:<32s} {str(e)[:35]}')

print()
print('='*70)
print('  计算层(5000) 真实 API 端点测试 （第三阶段5大新增功能核心算法）')
print('='*70)
tests = [
    ('[基础] summary', 'GET', '/api/summary'),
    ('[基础] 高级可用性', 'GET', '/api/advanced/available'),
    ('[基础] 状态总览', 'GET', '/api/advanced/status'),

    ('[M1] 单井集成预测', 'POST', '/api/prediction/predict', {
        'well_id': 'MW-01', 'pollutant': 'benzene',
        'predict_days': 30,
        'history_data': [0.0005*(1+0.15*i) for i in range(20)],
        'conf_level': 0.95
    }),
    ('[M1] 批量预测', 'POST', '/api/prediction/batch', {
        'jobs': [
            {'well_id':'MW-01','pollutant':'benzene','predict_days':15,
             'history_data':[0.0005*(1+0.1*i) for i in range(10)]},
            {'well_id':'MW-02','pollutant':'toluene','predict_days':20,
             'history_data':[0.0003*(1+0.08*i) for i in range(12)]}
        ]
    }),
    ('[M1] 预警汇总', 'GET', '/api/prediction/warnings'),

    ('[M2] 供水状态', 'GET', '/api/water-supply/status'),
    ('[M2] 供水优化', 'POST', '/api/water-supply/optimize', {'demand_multiplier':1.0}),
    ('[M2] 重置供水', 'POST', '/api/water-supply/reset'),

    ('[M3] 竞争初始化', 'POST', '/api/competitive/initialize', {'nx':25,'ny':25,'nz':10}),
    ('[M3] 竞争扩散模拟', 'POST', '/api/competitive/simulate', {'total_time':86400,'dt':12*3600}),
    ('[M3] 切片查询', 'GET', '/api/competitive/slice?pollutant=benzene&axis=z&index=8'),

    ('[M4] 调度配置', 'GET', '/api/optimizer/config'),
    ('[M4] SA调度优化', 'POST', '/api/optimizer/optimize', {
        'demand_m3_per_day': 28000, 'iterations': 400, 'initial_temperature': 1000
    }),

    ('[M5] 隔离配置', 'GET', '/api/isolation/config'),
    ('[M5] 评估并隔离', 'POST', '/api/isolation/evaluate', {
        'simulate': True, 'pollution_centers': [{'x':40,'y':50,'z':10}]
    }),
    ('[M5] 隔离历史', 'GET', '/api/isolation/history?limit=5'),
]
for a in tests:
    t(*a)
    sys.stdout.flush()
    time.sleep(0.03)

print()
print('='*70)
pct = passed*100//max(total,1)
line = 'PASS' if pct>=90 else ('OK' if pct>=70 else 'PARTIAL')
print(f'  [ {line} ] 计算层: {passed}/{total} 核心端点有效 ({pct}%)')
print('='*70)
