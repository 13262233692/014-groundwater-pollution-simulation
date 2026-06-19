import requests, sys, time
sys.stdout.reconfigure(encoding='utf-8')

bases = ['http://localhost:3000', 'http://localhost:3001', 'http://127.0.0.1:5000']
base = None
for b in bases:
    try:
        r = requests.get(b + '/api/health', timeout=2)
        if r.status_code < 500:
            base = b
            print(f'使用地址: {b} (status={r.status_code})')
            break
    except Exception as e:
        print(f'  跳过 {b}: {type(e).__name__}')

if not base:
    print('ERROR: 所有服务都不可用')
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
            r = requests.post(base+path, json=data, timeout=60)
        dt = (time.time()-t0)*1000
        ok = r.status_code < 500
        mark = '[OK]' if ok else '[FAIL]'
        print(f'  {mark} {name:<30s} {r.status_code:>3d} {dt:>6.0f}ms')
        if ok:
            passed += 1
    except Exception as e:
        print(f'  [ERR] {name:<30s} {str(e)[:35]}')

print()
print('='*62)
print('  三层全链路 API 集成测试（第三阶段5大新功能）')
print('='*62)
tests = [
    ('[基础] 健康检查', 'GET', '/api/health'),
    ('[基础] 高级可用性', 'GET', '/api/advanced/available'),
    ('[基础] 全状态总览', 'GET', '/api/advanced/status'),

    ('[M1] 单井集成预测', 'POST', '/api/prediction/predict', {
        'well_id': 'MW-01', 'pollutant': 'benzene',
        'predict_days': 30,
        'history_data': [0.0005*(1+0.15*i) for i in range(20)]
    }),
    ('[M1] 批量预测', 'POST', '/api/prediction/batch', {
        'jobs': [{'well_id':'MW-01','pollutant':'benzene','predict_days':15,
                  'history_data':[0.0005*(1+0.1*i) for i in range(10)]}]
    }),
    ('[M1] 预警总览', 'GET', '/api/prediction/warnings'),

    ('[M2] 供水状态', 'GET', '/api/water-supply/status'),
    ('[M2] 供水优化', 'POST', '/api/water-supply/optimize', {'demand_multiplier':1.0}),
    ('[M2] 重置供水', 'POST', '/api/water-supply/reset'),

    ('[M3] 竞争初始化', 'POST', '/api/competitive/initialize', {'nx':25,'ny':25,'nz':10}),
    ('[M3] 竞争扩散模拟', 'POST', '/api/competitive/simulate', {'total_time':86400,'dt':12*3600}),
    ('[M3] 切片查询', 'GET', '/api/competitive/slice?pollutant=toluene&axis=z&index=5'),

    ('[M4] 调度配置', 'GET', '/api/optimizer/config'),
    ('[M4] 调度优化(SA)', 'POST', '/api/optimizer/optimize', {
        'demand_m3_per_day':28000,'iterations':300,'initial_temperature':1000
    }),

    ('[M5] 隔离配置', 'GET', '/api/isolation/config'),
    ('[M5] 评估隔离', 'POST', '/api/isolation/evaluate', {
        'simulate': True, 'pollution_centers': [{'x':40,'y':50,'z':10}]
    }),
    ('[M5] 隔离历史', 'GET', '/api/isolation/history?limit=3'),
]
for a in tests:
    t(*a)
    sys.stdout.flush()
    time.sleep(0.05)

print()
print('='*62)
pct = passed*100//max(total,1)
line = 'PASS' if pct>=90 else ('OK' if pct>=70 else 'PARTIAL')
print(f'  [ {line} ] {passed}/{total} 接口通过 ({pct}%)')
print('='*62)
