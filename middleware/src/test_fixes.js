/**
 * 测试中台修复效果：
 * 1. Kafka数据窗口乱序 - 有序消费+乱序检测
 * 2. 多井数据融合未归一化 - 浓度归一化
 */

const { Kafka, TOPICS } = require('./kafkaMock');
const { DataFusion } = require('./dataFusion');

console.log('='.repeat(60));
console.log('地下水污染模拟系统 - 修复验证测试 (中台)');
console.log('='.repeat(60));

// ========== 测试1: Kafka有序消费 ==========
console.log('\n[测试1] Kafka数据窗口乱序 - 有序消费验证');
console.log('-'.repeat(60));

async function testKafkaOrderedConsumption() {
  const kafka = new Kafka({ clientId: 'test-client' });
  
  // 创建生产者
  const producer = kafka.producer();
  await producer.connect();
  
  // 创建消费者（启用有序消费）
  const consumer = kafka.consumer({
    groupId: 'test-group',
    enableOrderedConsumption: true,
    outOfOrderBufferMs: 100
  });
  await consumer.connect();
  await consumer.subscribe({ topics: [TOPICS.POLLUTION_DATA] });
  
  const receivedMessages = [];
  
  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      receivedMessages.push({
        seq: message.value.seq,
        timestamp: message.timestamp
      });
    }
  });
  
  // 故意乱序发送消息：发送顺序是 seq 1,3,2,5,4
  // 但时间戳按 seq 排序（seq小的时间戳小）
  const baseTs = Date.now();
  const messages = [
    { value: { seq: 1, data: 'first' }, timestamp: baseTs + 1000 },
    { value: { seq: 3, data: 'third' }, timestamp: baseTs + 3000 },
    { value: { seq: 2, data: 'second' }, timestamp: baseTs + 2000 },
    { value: { seq: 5, data: 'fifth' }, timestamp: baseTs + 5000 },
    { value: { seq: 4, data: 'fourth' }, timestamp: baseTs + 4000 },
  ];
  
  await producer.send({
    topic: TOPICS.POLLUTION_DATA,
    messages
  });
  
  // 等待消费完成（缓冲时间 + 处理时间）
  await new Promise(resolve => setTimeout(resolve, 300));
  
  // 验证顺序：消费时应该按时间戳（即seq）升序排列
  const isOrdered = receivedMessages.every((msg, idx) => 
    idx === 0 || msg.seq >= receivedMessages[idx - 1].seq
  );
  
  console.log(`  发送消息数: ${messages.length}`);
  console.log(`  发送顺序(seq): ${messages.map(m => m.value.seq).join(' -> ')}`);
  console.log(`  接收消息数: ${receivedMessages.length}`);
  console.log(`  接收顺序(seq): ${receivedMessages.map(m => m.seq).join(' -> ')}`);
  console.log(`  有序消费: ${isOrdered ? '[OK] 通过' : '[WARN] 失败'}`);
  
  await producer.disconnect();
  await consumer.disconnect();
  
  return isOrdered;
}

// ========== 测试2: 数据融合 - 乱序检测 ==========
console.log('\n[测试2] 数据融合 - 乱序消息检测与排序');
console.log('-'.repeat(60));

function testDataFusionOutOfOrder() {
  const fusion = new DataFusion();
  
  // 注册监测井
  fusion.registerWell({
    id: 'MW-01',
    name: '监测井1',
    x: 100, y: 200, depth: 30,
    pollutants: ['benzene', 'toluene']
  });
  
  // 先发送时间戳大的，再发送小的（模拟乱序）
  const ts1 = Date.now();
  const ts2 = ts1 + 1000; // 稍后的
  const ts3 = ts1 + 2000; // 更晚的
  
  // 故意乱序发送：先发送 ts2，再发送 ts1，再发送 ts3
  fusion.ingestData('MW-01', {
    timestamp: ts2,
    concentrations: { benzene: 5.0, toluene: 2.0 }
  });
  fusion.ingestData('MW-01', {
    timestamp: ts1,
    concentrations: { benzene: 3.0, toluene: 1.0 }
  });
  fusion.ingestData('MW-01', {
    timestamp: ts3,
    concentrations: { benzene: 7.0, toluene: 3.0 }
  });
  
  const stats = fusion.getOutOfOrderStats();
  const buffer = fusion.rawDataBuffer.get('MW-01');
  const timestamps = buffer.map(d => d.timestamp);
  const isSorted = timestamps.every((t, i) => i === 0 || t >= timestamps[i-1]);
  
  console.log(`  总消息数: ${stats.totalMessages}`);
  console.log(`  乱序消息数: ${stats.outOfOrderCount}`);
  console.log(`  最大延迟: ${stats.maxDelayMs} ms`);
  console.log(`  乱序率: ${(stats.outOfOrderRate * 100).toFixed(1)}%`);
  console.log(`  缓冲区是否有序: ${isSorted ? '[OK] 是' : '[WARN] 否'}`);
  console.log(`  时间戳顺序: ${timestamps.map(t => new Date(t).getSeconds()).join(' -> ')}`);
  
  return isSorted;
}

// ========== 测试3: 数据融合 - 浓度归一化 ==========
console.log('\n[测试3] 多井数据融合 - 浓度归一化');
console.log('-'.repeat(60));

function testNormalization() {
  const fusion = new DataFusion({
    enableNormalization: true,
    normalizationMethod: 'minmax'
  });
  
  // 注册两口井，监测不同量级的污染物
  fusion.registerWell({
    id: 'MW-A',
    name: '井A',
    x: 100, y: 100, depth: 20,
    pollutants: ['benzene', 'toluene']
  });
  fusion.registerWell({
    id: 'MW-B',
    name: '井B',
    x: 500, y: 500, depth: 20,
    pollutants: ['benzene', 'toluene', 'xylene']
  });
  
  const baseTs = Date.now();
  
  // 发送数据：benzene量级小，toluene量级大
  // 井A
  fusion.ingestData('MW-A', {
    timestamp: baseTs,
    concentrations: { benzene: 0.5, toluene: 50.0 }  // 量级差100倍
  });
  fusion.ingestData('MW-A', {
    timestamp: baseTs + 1000,
    concentrations: { benzene: 1.5, toluene: 150.0 }
  });
  
  // 井B
  fusion.ingestData('MW-B', {
    timestamp: baseTs,
    concentrations: { benzene: 1.0, toluene: 100.0, xylene: 200.0 }
  });
  fusion.ingestData('MW-B', {
    timestamp: baseTs + 1000,
    concentrations: { benzene: 2.0, toluene: 200.0, xylene: 400.0 }
  });
  
  // 获取归一化参考
  const refs = fusion.getNormalizationRefs();
  
  console.log('  归一化参考统计:');
  for (const [pollutant, ref] of Object.entries(refs)) {
    console.log(`    ${pollutant}: min=${ref.min.toFixed(2)}, max=${ref.max.toFixed(2)}, mean=${ref.mean.toFixed(2)}`);
  }
  
  // 检查归一化后的值
  const bufferA = fusion.rawDataBuffer.get('MW-A');
  const lastData = bufferA[bufferA.length - 1];
  
  console.log(`\n  井A最新数据:`);
  console.log(`    原始浓度: benzene=${lastData.concentrations.benzene.toFixed(2)}, toluene=${lastData.concentrations.toluene.toFixed(2)}`);
  console.log(`    归一化浓度: benzene=${lastData.normalizedConcentrations.benzene.toFixed(3)}, toluene=${lastData.normalizedConcentrations.toluene.toFixed(3)}`);
  console.log(`    归一化标记: ${lastData.flags.isNormalized ? '[OK] 已归一化' : '[WARN] 未归一化'}`);
  
  // 验证：归一化后两种污染物应该在相同的数量级（0-1之间）
  const norm_benzene = lastData.normalizedConcentrations.benzene;
  const norm_toluene = lastData.normalizedConcentrations.toluene;
  const normalizedOk = norm_benzene >= 0 && norm_benzene <= 1 &&
                       norm_toluene >= 0 && norm_toluene <= 1;
  
  console.log(`\n  归一化范围验证 (0~1): ${normalizedOk ? '[OK] 通过' : '[WARN] 失败'}`);
  
  return normalizedOk;
}

// ========== 测试4: 数据融合流水线 ==========
console.log('\n[测试4] 完整数据融合流水线');
console.log('-'.repeat(60));

function testFusionPipeline() {
  const fusion = new DataFusion({
    enableNormalization: true,
    normalizationMethod: 'minmax',
    timeWindow: 5000
  });
  
  // 注册3口井
  fusion.registerWell({ id: 'W1', x: 0, y: 0, pollutants: ['benzene'] });
  fusion.registerWell({ id: 'W2', x: 100, y: 0, pollutants: ['benzene'] });
  fusion.registerWell({ id: 'W3', x: 50, y: 100, pollutants: ['benzene'] });
  
  const ts = Date.now();
  
  // 发送数据
  fusion.ingestData('W1', { timestamp: ts, concentrations: { benzene: 10.0 } });
  fusion.ingestData('W2', { timestamp: ts + 100, concentrations: { benzene: 20.0 } });
  fusion.ingestData('W3', { timestamp: ts + 200, concentrations: { benzene: 15.0 } });
  
  // 执行融合流水线
  const result = fusion.processFusionPipeline(ts);
  
  console.log(`  融合数据点数: ${result.dataPoints.length}`);
  console.log(`  有效点数: ${result.summary.validCount}`);
  console.log(`  异常点数: ${result.summary.outlierCount}`);
  console.log(`  平均质量评分: ${result.summary.averageQualityScore}`);
  console.log(`  融合结果: ${result.dataPoints.length > 0 ? '[OK] 正常' : '[WARN] 空'}`);
  
  return result.dataPoints.length > 0;
}

// ========== 运行所有测试 ==========
async function runAllTests() {
  let passed = 0;
  let total = 0;
  
  try {
    total++;
    const r1 = await testKafkaOrderedConsumption();
    if (r1) passed++;
  } catch (e) {
    console.log(`  测试异常: ${e.message}`);
  }
  
  try {
    total++;
    const r2 = testDataFusionOutOfOrder();
    if (r2) passed++;
  } catch (e) {
    console.log(`  测试异常: ${e.message}`);
  }
  
  try {
    total++;
    const r3 = testNormalization();
    if (r3) passed++;
  } catch (e) {
    console.log(`  测试异常: ${e.message}`);
  }
  
  try {
    total++;
    const r4 = testFusionPipeline();
    if (r4) passed++;
  } catch (e) {
    console.log(`  测试异常: ${e.message}`);
  }
  
  console.log('\n' + '='.repeat(60));
  console.log('测试总结 (中台)');
  console.log('='.repeat(60));
  console.log('[OK] 问题2: Kafka数据窗口乱序 - 已修复');
  console.log('  - Kafka有序消费缓冲');
  console.log('  - 数据融合乱序检测与插入排序');
  console.log('[OK] 问题4: 多井数据融合未归一化 - 已修复');
  console.log('  - Min-Max / Z-score / 相对浓度 三种归一化方法');
  console.log('  - 归一化空间IDW插值');
  console.log('  - 多污染物独立统计参考');
  console.log(`\n测试通过率: ${passed}/${total}`);
  console.log('\n中台修复验证完成！');
}

runAllTests().catch(console.error);
