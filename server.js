#!/usr/bin/env node
/**
 * 独立后端服务入口
 *
 * 前端 (web/) 通过 HTTP API 提交素材 → 后端转换 → 返回 MP4
 *
 * 启动: node server.js
 * 默认: http://localhost:3765
 */

// Load .env before web-jobs restores the workspace or the port is chosen.
require('./lib/deps').loadEnv();
const { startWeb } = require('./lib/web');

const port = Number(process.env.PORT || process.env.WEB_PORT || '3765');

startWeb({ port }).catch(err => {
  console.error('后端启动失败:', err.message);
  process.exit(1);
});
