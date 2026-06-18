// 地下水污染可视化系统 - Express静态文件服务器
const express = require('express');
const path = require('path');

// 创建Express应用
const app = express();
const PORT = 3000;

// 设置静态文件目录
app.use(express.static(path.join(__dirname, 'public')));
// 暴露node_modules目录供前端引用
app.use('/node_modules', express.static(path.join(__dirname, 'node_modules')));
// 暴露src目录供前端引用
app.use('/src', express.static(path.join(__dirname, 'src')));

// 根路由返回首页
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 启动服务器
app.listen(PORT, () => {
  console.log(`========================================`);
  console.log(`  地下水污染可视化系统已启动`);
  console.log(`  访问地址: http://localhost:${PORT}`);
  console.log(`========================================`);
});
