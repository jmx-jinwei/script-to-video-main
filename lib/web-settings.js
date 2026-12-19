/**
 * User settings — custom AI model providers (OpenAI-compatible endpoints).
 *
 * Stored in web-workspace/config/settings.json. This is the user's own
 * machine, so keys live here at the same trust level as the project .env.
 *
 * A custom provider entry:
 *   { id, label, baseUrl, model, apiKey, supportsVision }
 * and can be used anywhere a built-in provider id is accepted (generation,
 * one-click auto mode) — see resolveProviderForGen in web-projects.js.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { getWorkspaceRoot } = require('./web-jobs');

function settingsPath() {
  return path.join(getWorkspaceRoot(), 'config', 'settings.json');
}

function loadSettings() {
  try {
    const data = JSON.parse(fs.readFileSync(settingsPath(), 'utf-8'));
    return {
      customProviders: Array.isArray(data.customProviders) ? data.customProviders : [],
      builtinKeys: data.builtinKeys && typeof data.builtinKeys === 'object' ? data.builtinKeys : {},
    };
  } catch {
    return { customProviders: [], builtinKeys: {} };
  }
}

function saveSettings(settings) {
  const file = settingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

function listCustomProviders() {
  return loadSettings().customProviders;
}

function getCustomProvider(id) {
  return loadSettings().customProviders.find(p => p.id === id) || null;
}

function publicProvider({ id, label, baseUrl, model, supportsVision, apiKey }) {
  return { id, label, baseUrl, model, supportsVision, envConfigured: !!apiKey };
}

/**
 * 新增或更新自定义模型。body.id 存在则更新，否则分配新 id。
 * 返回保存后的完整记录（不含校验通过与否——由调用方先行校验）。
 */
function upsertCustomProvider(body) {
  const settings = loadSettings();
  const entry = {
    id: body.id || `custom-${crypto.randomBytes(4).toString('hex')}`,
    label: String(body.label || '').trim(),
    baseUrl: String(body.baseUrl || '').trim().replace(/\/+$/, ''),
    model: String(body.model || '').trim(),
    apiKey: String(body.apiKey || '').trim(),
    supportsVision: !!body.supportsVision,
  };

  const idx = settings.customProviders.findIndex(p => p.id === entry.id);
  if (idx >= 0) {
    // Changing the endpoint must not silently forward a saved key to another server.
    if (settings.customProviders[idx].baseUrl !== entry.baseUrl && !entry.apiKey && settings.customProviders[idx].apiKey) {
      throw new Error('修改接口地址时请重新输入 API Key');
    }
    if (!entry.apiKey) entry.apiKey = settings.customProviders[idx].apiKey || '';
    settings.customProviders[idx] = entry;
  } else {
    if (body.id) throw new Error('待编辑的模型不存在');
    settings.customProviders.push(entry);
  }

  saveSettings(settings);
  return entry;
}

function deleteCustomProvider(id) {
  const settings = loadSettings();
  const before = settings.customProviders.length;
  settings.customProviders = settings.customProviders.filter(p => p.id !== id);
  const removed = settings.customProviders.length < before;
  if (removed) saveSettings(settings);
  return removed;
}

/**
 * 内置模型（xiaomi/deepseek/openai/claude）的 Key 覆盖值，优先级高于 .env。
 * 空值视为未设置。
 */
function getBuiltinKeys() {
  const keys = loadSettings().builtinKeys || {};
  const out = {};
  for (const [k, v] of Object.entries(keys)) {
    if (v && String(v).trim()) out[k] = String(v).trim();
  }
  return out;
}

function saveBuiltinKey(providerId, apiKey) {
  const settings = loadSettings();
  settings.builtinKeys = settings.builtinKeys || {};
  const value = String(apiKey || '').trim();
  if (value) {
    settings.builtinKeys[providerId] = value;
  } else {
    delete settings.builtinKeys[providerId];
  }
  saveSettings(settings);
  return !!value;
}

/**
 * 校验自定义模型字段，返回错误消息或 null。
 */
function validateCustomProvider(body) {
  const label = String(body.label || '').trim();
  const baseUrl = String(body.baseUrl || '').trim();
  const model = String(body.model || '').trim();
  if (!label) return '请填写模型显示名称';
  if (!/^https?:\/\//i.test(baseUrl)) return 'Base URL 必须以 http(s):// 开头';
  try {
    const url = new URL(baseUrl);
    if (url.username || url.password || url.search || url.hash) return 'Base URL 请仅填写服务地址和路径，密钥请单独填写';
  } catch { return 'Base URL 地址无效'; }
  if (!model) return '请填写模型名称';
  return null;
}

module.exports = {
  listCustomProviders,
  getCustomProvider,
  publicProvider,
  upsertCustomProvider,
  deleteCustomProvider,
  validateCustomProvider,
  getBuiltinKeys,
  saveBuiltinKey,
};
