/**
 * This file is part of the App project.
 * @author jingshui
 * @name agentWechat
 * @team jingshui
 * @version 1.0.3
 * @description 个人微信适配器（agent-wechat daemon，HTTPS 接口 + 事件流）
 * @adapter true
 * @public true
 * @disable false
 * @priority 10000
 * @classification ["第三方适配器"]
 */

/* 1.0.3：按真实消息修正格式——名片等带“结构化摘要”的消息先按摘要显示（名片实测类型是 42，不是文档里的 49/50）；
 *         链接 / 音乐 / 视频号卡片只认 link 对象（音乐卡片实测是 49/3）；补全接龙、公众号推送、模板通知、群收款等摘要的文字。
 * 1.0.2：群成员昵称按 daemon 的实际返回结构取（资料在 member 字段里）；资料缺失时让 daemon 刷新该群成员列表（限频）。
 * 1.0.1：媒体消息保留 [图片] / [文件] 文件名 作为文字占位（无界核心不把空文字消息交给插件），
 *         同时标上 msgInfo._mediaOnly，转发插件在媒体发出后不再把占位文字当正文发。
 * 1.0.0：通过 agent-wechat（github.com/thisnick/agent-wechat）的 daemon 收发个人微信消息。
 * 收：订阅账号事件流（SSE）；message.committed → 取消息 → 交给插件。
 *     图片/文件/语音/视频/表情先经 daemon 下载成本地文件，挂在 msgInfo._mediaUrl / _mediaType / _mediaTitle 上，
 *     消息转发插件据此把原文件转发到 QQ / 企业微信 / Telegram。
 * 发：文字直接发；图片/视频/文件/语音先上传（POST /uploads）再发。媒体消息不带 caption（转发插件会单独发文字）。
 * 撤回：delMsg。 */

/* daemon 的 HTTPS 证书：daemon 用自签证书时，这里填它的证书内容（公钥证书，不是私钥），bncr 容器才能校验连接 */
const DEFAULT_CA_CERT = `-----BEGIN CERTIFICATE-----
MIIBtTCCAVygAwIBAgIUFkqX5ZuZZgZ6XXj6AnYuMJaDo7UwCgYIKoZIzj0EAwIw
FzEVMBMGA1UEAwwMYWdlbnQtd2VjaGF0MB4XDTI2MTIyNzExMzA1MVoXDTM2MTIy
NDExMzA1MVowFzEVMBMGA1UEAwwMYWdlbnQtd2VjaGF0MFkwEwYHKoZIzj0CAQYI
KoZIzj0DAQcDQgAEOXlOjmuAL0F5aSfoukRzEEc8/6QU99m81nBosu40WlTVLXVK
x0IfwRMft3ktQlWCzEfOnSsG7nnTJbM/OYQMCaOBhTCBgjAdBgNVHQ4EFgQUCvt/
RgWjKaLKJqU7To91uqlW9AowHwYDVR0jBBgwFoAUCvt/RgWjKaLKJqU7To91uqlW
9AowDAYDVR0TBAUwAwEB/zAyBgNVHREEKzAphwTAqABkggxhZ2VudC13ZWNoYXSC
E2FnZW50LXdlY2hhdC1uYXRpdmUwCgYIKoZIzj0EAwIDRwAwRAIgTlfQaRENP6jv
AqB4DGxUqo+agp5QbGI5Dnd46fC/SEkCIC+BXvQTt6ILRQlzGHWaBBFvXNjGa1t0
tMHeWedb98PU
-----END CERTIFICATE-----`;

const STATE_FILE = '/bncr/BncrData/agentWechat.state.json';
const TEMP_DIR = '/bncr/BncrData/temp_images';
// 适配器配置里没填 API 令牌时，从这个文件读（内容 = daemon 的 secrets/api-token）
const TOKEN_FILE = '/bncr/BncrData/agent-wechat.token';
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const NAME_TTL_MS = 10 * 60 * 1000;
const UNKNOWN_NAME_TTL_MS = Number(process.env.AGENT_WECHAT_UNKNOWN_NAME_TTL_MS) || 30 * 1000;
const MEMBER_REFRESH_MS = 10 * 60 * 1000;
const RECENT_LIMIT = 3000;
const CHAT_HISTORY_LIMIT = 3000;
const STREAM_IDLE_MS = 120 * 1000;
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'];
const VOICE_EXTS = ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'webm', 'caf', 'amr'];
const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', '3gp': 'video/3gpp', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
  amr: 'audio/amr', pdf: 'application/pdf', zip: 'application/zip', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', txt: 'text/plain'
};

/* 配置构造器 */
const jsonSchema = BncrCreateSchema.object({
  enable: BncrCreateSchema.boolean().setTitle('是否开启适配器').setDescription(`设置为关则不加载该适配器`).setDefault(true),
  baseUrl: BncrCreateSchema.string()
    .setTitle('daemon 地址')
    .setDescription(`agent-wechat 的 HTTPS 地址，例如 https://192.168.0.100:6175`)
    .setDefault('https://192.168.0.100:6175'),
  account: BncrCreateSchema.string()
    .setTitle('账号')
    .setDescription(`daemon 里的账号 ID 或别名（wx accounts list 里的 Alias / ID）`)
    .setDefault('me'),
  apiToken: BncrCreateSchema.string()
    .setTitle('API 令牌')
    .setDescription([
      `daemon 的 API 令牌：部署目录下 secrets/api-token 文件的内容（去掉末尾换行）。`,
      `留空则读取无界数据目录下的 agent-wechat.token 文件（把 secrets/api-token 复制成 /volume1/docker/bncr/agent-wechat.token 即可）。`
    ].join('\n'))
    .setDefault(''),
  caCert: BncrCreateSchema.string()
    .setTitle('HTTPS 证书（PEM）')
    .setDescription(`daemon 用自签证书时填它的证书内容（BEGIN CERTIFICATE 那一段，不是私钥）；换成浏览器信任的证书后留空`)
    .setDefault(DEFAULT_CA_CERT),
  reportSelf: BncrCreateSchema.boolean()
    .setTitle('上报自己发的消息')
    .setDescription([
      `开启后，自己在手机 / 电脑微信上发的消息也交给插件（适合把微信会话完整同步到别的平台）。`,
      `由本适配器发出的消息一律不上报，不会来回转发。`
    ].join('\n'))
    .setDefault(true),
  showSenderName: BncrCreateSchema.boolean()
    .setTitle('文字前带发送者名字')
    .setDescription(`群聊和私聊的文字前加上发送者的昵称 / 备注，如【张三】内容`)
    .setDefault(true),
  downloadMedia: BncrCreateSchema.boolean()
    .setTitle('自动下载媒体')
    .setDescription(`收到图片 / 文件 / 语音 / 视频 / 表情时先下载成本地文件再交给插件（单个不超过 25MB）；关闭后只给文字提示`)
    .setDefault(true),
  syncMemberNames: BncrCreateSchema.boolean()
    .setTitle('自动同步群成员昵称')
    .setDescription(`daemon 里还没有某个群成员的资料时，让它向微信刷新一次这个群的成员列表（每个群最多 10 分钟一次）`)
    .setDefault(true)
});

/* 配置管理器 */
const ConfigDB = new BncrPluginConfig(jsonSchema);

/* 首次加载时配置库里还没有这项配置：按下表建立并保存，之后在配置界面里修改即可（与上面的默认值保持一致） */
const DEFAULT_CONFIG = {
  enable: true,
  baseUrl: 'https://192.168.0.100:6175',
  account: 'me',
  apiToken: '',
  caCert: DEFAULT_CA_CERT,
  reportSelf: true,
  showSenderName: true,
  downloadMedia: true,
  syncMemberNames: true
};

/* ---------- 通用工具 ---------- */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const clipText = (value, max) => {
  const text = String(value ?? '');
  return text.length > max ? text.slice(0, max) + '…' : text;
};
const safeName = name => String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '').trim().slice(0, 120);
const extOf = name => ((String(name || '').match(/\.([a-z0-9]{1,8})$/i) || [])[1] || '').toLowerCase();
const mimeOf = name => MIME_BY_EXT[extOf(name)] || 'application/octet-stream';
const formatBytes = n => {
  const size = Number(n) || 0;
  if (size < 1024) return `${size}B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)}KB`;
  return `${(size / 1024 / 1024).toFixed(1)}MB`;
};

class ApiError extends Error {
  constructor(status, code, message) {
    super(message || `HTTP ${status}${code ? ` ${code}` : ''}`);
    this.status = status;
    this.code = code || '';
  }
}

/* daemon 的 HTTP 客户端：HTTPS 时只信任配置里给的证书 */
class Client {
  constructor({ baseUrl, token, ca }) {
    const url = new URL(String(baseUrl || '').trim());
    this.protocol = url.protocol === 'http:' ? 'http:' : 'https:';
    this.host = url.hostname;
    this.port = url.port || (this.protocol === 'http:' ? '80' : '443');
    this.token = String(token || '').trim();
    this.lib = this.protocol === 'http:' ? http : https;
    const agentOptions = { keepAlive: true, maxSockets: 8 };
    const caText = String(ca || '').trim();
    if (this.protocol === 'https:' && caText) agentOptions.ca = caText;
    this.agent = new this.lib.Agent(agentOptions);
    this.account = 'me';
  }

  setAccount(account) {
    this.account = encodeURIComponent(String(account || 'me').trim() || 'me');
  }

  /* 账号下的接口路径 */
  path(suffix) {
    return `/v1/accounts/${this.account}${suffix}`;
  }

  headers(extra) {
    const headers = { Accept: 'application/json', ...extra };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  /* 发请求并读完整个响应 */
  request({ method = 'GET', pathname, body, headers = {}, idempotencyKey, timeout = 15000 }) {
    return new Promise((resolve, reject) => {
      const payload = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
      const allHeaders = this.headers(headers);
      if (payload && !Buffer.isBuffer(body)) allHeaders['Content-Type'] = 'application/json';
      if (payload) allHeaders['Content-Length'] = payload.length;
      if (idempotencyKey) allHeaders['Idempotency-Key'] = idempotencyKey;
      const req = this.lib.request({
        protocol: this.protocol, host: this.host, port: this.port, method, path: pathname, headers: allHeaders, agent: this.agent, timeout
      }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (e) {
            json = null;
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, text, json });
        });
      });
      req.on('timeout', () => req.destroy(new Error('请求超时')));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  /* 发 JSON 请求，非 2xx 抛 ApiError */
  async json(method, pathname, body, options = {}) {
    const res = await this.request({ method, pathname, body, ...options });
    if (res.status < 200 || res.status >= 300) {
      const error = res.json?.error;
      const message = typeof error === 'string' ? error : (error?.message || error?.code);
      throw new ApiError(res.status, String(error?.code || ''), message ? String(message) : '');
    }
    return res.json;
  }

  /* 把响应写进文件；超过 maxBytes 就中止并删掉文件 */
  async toFile(pathname, filePath, maxBytes, options = {}) {
    await new Promise((resolve, reject) => {
      const req = this.lib.request({
        protocol: this.protocol, host: this.host, port: this.port, method: 'GET', path: pathname,
        headers: this.headers({ Accept: '*/*', ...options.headers }), agent: this.agent, timeout: options.timeout || 60000
      }, res => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new ApiError(res.statusCode || 0, '', `HTTP ${res.statusCode}`));
        }
        const out = fs.createWriteStream(filePath);
        let bytes = 0;
        res.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > maxBytes) {
            out.destroy();
            req.destroy(new ApiError(0, 'too_large', `文件超过 ${formatBytes(maxBytes)}`));
            return;
          }
          out.write(chunk);
        });
        res.on('error', reject);
        res.on('end', () => out.end(() => resolve(bytes)));
        out.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('请求超时')));
      req.on('error', err => {
        try {
          fs.unlinkSync(filePath);
        } catch (e) {
          // 文件可能还没创建
        }
        reject(err);
      });
      req.end();
    });
  }

  /* multipart/form-data 上传一个文件，字段名 file */
  upload(pathname, filePath, fileName) {
    return new Promise((resolve, reject) => {
      const boundary = `----bncrAgentWechat${crypto.randomBytes(8).toString('hex')}`;
      const name = safeName(fileName) || path.basename(filePath);
      const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${mimeOf(name)}\r\n\r\n`);
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
      const size = fs.statSync(filePath).size;
      const req = this.lib.request({
        protocol: this.protocol, host: this.host, port: this.port, method: 'POST', path: pathname, agent: this.agent, timeout: 600000,
        headers: this.headers({
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': head.length + size + tail.length
        })
      }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (e) {
            json = null;
          }
          resolve({ status: res.statusCode || 0, text, json });
        });
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('上传超时')));
      req.on('error', reject);
      req.write(head);
      const source = fs.createReadStream(filePath);
      source.on('error', err => req.destroy(err));
      source.on('end', () => req.end(tail));
      source.pipe(req, { end: false });
    });
  }
}

/* ---------- 文字整理 ---------- */
function fileTitleOf(message, body) {
  const summary = message?.summary;
  if (summary?.filename) return String(summary.filename);
  return String(body || '').replace(/^\[文件\]\s*/, '').trim();
}

/* 合并转发的聊天记录（49/19）：逐条展开成文字 */
function formatChatHistory(history, fallback) {
  const items = Array.isArray(history?.items) ? history.items : [];
  if (!items.length) return String(fallback || '').trim() || '[聊天记录]';
  const lines = [`📋 聊天记录${history.title ? `：${clipText(history.title, 60)}` : ''}（共 ${items.length} 条）`];
  for (const item of items) {
    const line = `${item.senderName ? `【${clipText(item.senderName, 40)}】` : ''}${chatItemText(item)}`;
    if (lines.join('\n').length + line.length > CHAT_HISTORY_LIMIT) {
      lines.push(`…（内容较长，共 ${items.length} 条，只显示前 ${lines.length - 1} 条）`);
      break;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

function chatItemText(item) {
  const kind = String(item?.kind || '');
  if (kind === 'chat_history') {
    const inner = Array.isArray(item.items) ? item.items : [];
    const title = item.title || item.text || '聊天记录';
    if (!inner.length) return `📋 ${title}`;
    return [`📋 ${title}（共 ${inner.length} 条）`, ...inner.map(child => `    ${child.senderName ? `【${clipText(child.senderName, 40)}】` : ''}${chatItemText(child)}`)].join('\n');
  }
  if (kind === 'image') return '[图片]';
  if (kind === 'video') return `[视频]${item.durationSeconds ? ` ${item.durationSeconds}秒` : ''}`;
  if (kind === 'voice') return '[语音]';
  if (kind === 'sticker') return '[表情]';
  if (kind === 'file') return `📎 ${item.title || item.text || '文件'}${item.advertisedByteLength ? `（${formatBytes(item.advertisedByteLength)}）` : ''}`;
  if (kind === 'link') return `🔗 ${item.title || ''}${item.url ? `\n${item.url}` : ''}${item.text ? `\n${clipText(item.text, 200)}` : ''}`;
  if (kind === 'location') return `📍 ${item.title || item.text || '位置'}`;
  if (kind === 'contact_card') return `[名片] ${item.title || item.text || ''}`;
  if (kind === 'mini_program') return `🧩 小程序 ${item.title || ''}`;
  if (kind === 'music') return `🎵 ${item.title || ''}`;
  return item.text || item.title || `[${kind || '消息'}]`;
}

/* 结构化摘要（名片、小程序、转账、红包、接龙、公众号推送、模板通知等）转成文字。实测名片这类消息的类型号不固定（是 42），所以有摘要就先按摘要显示 */
function summaryText(summary, body) {
  const kind = String(summary?.kind || '');
  const text = String(body || '').trim();
  const join = (...parts) => parts.filter(Boolean).join(' ');
  switch (kind) {
    case 'contact_card':
      return `[名片] ${summary.nickname || summary.username || text.replace(/^\[Shared contact\]\s*/i, '')}`.trim();
    case 'mini_program':
      return `🧩 小程序 ${join(summary.title, summary.description) || text}`.trim();
    case 'file_upload':
      return `[文件] ${summary.filename || ''}（对方正在上传）`.trim();
    case 'transfer':
      return `[转账] ${join(summary.amountText, summary.memo)}`.trim();
    case 'red_packet':
      return `[红包] ${summary.greeting || summary.description || ''}`.trim();
    case 'split_bill':
      return `[群收款] ${join(summary.title, summary.amountText)}`.trim();
    case 'location_sharing':
      return `[位置共享] ${summary.title || ''}`.trim();
    case 'group_announcement':
      return `[群公告] ${summary.text || ''}`.trim();
    case 'group_note': {
      const entries = Array.isArray(summary.entries) ? summary.entries : [];
      const lines = entries.slice(0, 50).map(entry => (typeof entry === 'string' ? entry : String(entry?.text || '')).trim()).filter(Boolean);
      return [`📋 接龙 ${summary.title || ''}`.trim(), ...lines, summary.extra || ''].filter(Boolean).join('\n');
    }
    case 'pat':
      return text || '拍一拍';
    case 'call':
      return `[通话] ${summary.displayText || text}`.trim();
    case 'note':
      return [`📝 笔记 ${summary.title || ''}`.trim(), summary.excerpt || ''].filter(Boolean).join('\n');
    case 'official_account_articles': {
      const titles = (Array.isArray(summary.items) ? summary.items : []).map(item => item?.title).filter(Boolean).slice(0, 8);
      return [`📰 ${summary.accountName || '公众号'}`, ...titles].join('\n');
    }
    case 'template_notification': {
      const fields = (Array.isArray(summary.fields) ? summary.fields : []).map(field => (typeof field === 'string' ? field : join(field?.label, field?.value)).trim()).filter(Boolean);
      return [`📋 ${summary.title || ''}`.trim(), summary.subtitle, ...fields, summary.url].filter(Boolean).join('\n');
    }
    case 'channels_live':
      return `📺 视频号直播 ${summary.title || ''}`.trim();
    default:
      return text || `[微信${kind || '消息'}]`;
  }
}

/* 一条微信消息的可读文字 */
function messageText(message) {
  const type = Number(message?.type) || 0;
  const sub = Number(message?.appMessageType) || 0;
  const body = String(message?.body ?? '').trim();
  if (message?.recall) return '[撤回了一条消息]';
  // 带结构化摘要的（名片、转账、红包、接龙、公众号推送、通话记录…）按摘要显示，不看类型号
  if (message?.summary?.kind) return summaryText(message.summary, body);
  switch (type) {
    case 1:
      return body;
    case 3:
      return '[图片]';
    case 34:
      return message?.transcript?.text ? `🎙️ 语音转文字：\n${message.transcript.text}` : '[语音]';
    case 43:
      return '[视频]';
    case 47:
      return '[表情]';
    case 48: {
      const location = message?.location || {};
      return ['[位置]', location.name, location.address].filter(Boolean).join(' ');
    }
    case 49:
      return appMessageText(message, sub, body);
    case 50:
      return body || '[通话]';
    case 10000:
    case 10002:
      return `[系统提示] ${body}`;
    default:
      return body || `[微信消息 type=${type}]`;
  }
}

function appMessageText(message, sub, body) {
  const link = message?.link;
  // 链接 / 文章 / 音乐 / 视频号卡片都带 link 对象，子类型号不固定（实测音乐卡片是 49/3），所以只认 link
  if (link) {
    const music = Boolean(link.music) || sub === 3 || sub === 76;
    return [
      `${music ? '🎵' : '🔗'} ${link.title || ''}`,
      link.description,
      link.url,
      link.durationSeconds ? `（视频 ${link.durationSeconds} 秒）` : '',
      link.sourceName && !music ? `来源：${link.sourceName}` : ''
    ].filter(Boolean).join('\n');
  }
  if (sub === 6) return `[文件] ${fileTitleOf(message, body)}`;
  if (sub === 19 || sub === 40 || message?.chatHistory) return formatChatHistory(message?.chatHistory, body);
  if (sub === 57 && message?.quote) {
    const quote = message.quote;
    const quoted = [quote.senderName, clipText(quote.embeddedText, 200)].filter(Boolean).join('：');
    return quoted ? `↩️ 回复 ${quoted}\n${body}` : body;
  }
  return body || '[微信消息]';
}

/* 这条消息带不带可下载的附件 */
function mediaKindOf(message) {
  const type = Number(message?.type) || 0;
  const sub = Number(message?.appMessageType) || 0;
  if (type === 3) return 'image';
  if (type === 34) return 'voice';
  if (type === 43) return 'video';
  if (type === 47) return 'sticker';
  if (type === 49 && sub === 6 && message?.summary?.kind !== 'file_upload') return 'file';
  return '';
}

/* 解析一段 SSE 帧：data 多行合并，event / id 另存 */
function parseSseBlock(block) {
  const data = [];
  let event = '';
  let id = '';
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const index = line.indexOf(':');
    const field = index < 0 ? line : line.slice(0, index);
    const value = (index < 0 ? '' : line.slice(index + 1)).replace(/^ /, '');
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
    else if (field === 'id') id = value;
  }
  if (!data.length) return null;
  try {
    const parsed = JSON.parse(data.join('\n'));
    if (!parsed || typeof parsed !== 'object') return null;
    parsed._event = event;
    parsed._id = id || String(parsed.cursor || '');
    return parsed;
  } catch (e) {
    return null;
  }
}

/* ---------- 运行上下文 ---------- */
function createContext(options) {
  const ctx = {
    config: options.config,
    log: options.log || ((...args) => console.log('agentWechat:', ...args)),
    stopped: false,
    chain: Promise.resolve(),
    recent: [],           // 最近处理过的消息 ID，message.updated 不重复上报
    sent: new Map(),      // 发送返回的 ID → 消息 ID / serverId，撤回时用
    threadNames: new Map(),
    memberNames: new Map(),
    memberRefresh: new Map(),
    pendingCursor: '',
    cursorTimer: null,
    abortStream: null
  };
  const config = options.config() || {};
  // 游标文件和临时目录默认在无界数据目录下；测试时可用环境变量改到别处
  ctx.stateFile = options.stateFile || process.env.AGENT_WECHAT_STATE_FILE || STATE_FILE;
  ctx.tempDir = options.tempDir || process.env.AGENT_WECHAT_TEMP_DIR || TEMP_DIR;
  ctx.client = new Client({ baseUrl: config.baseUrl, token: options.token || config.apiToken, ca: config.caCert });
  ctx.client.setAccount(config.account);
  return ctx;
}

/* API 令牌：适配器配置里填了就用配置的，否则读令牌文件；都没有返回空串 */
function resolveToken(config) {
  const fromConfig = String(config?.apiToken || '').trim();
  if (fromConfig) return fromConfig;
  const file = process.env.AGENT_WECHAT_TOKEN_FILE || TOKEN_FILE;
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch (e) {
    return '';
  }
}

function readCursor(ctx) {
  try {
    return String(JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8')).cursor || '');
  } catch (e) {
    return '';
  }
}

function writeCursor(ctx, cursor) {
  try {
    const tmp = `${ctx.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ cursor, savedAt: new Date().toISOString() }));
    fs.renameSync(tmp, ctx.stateFile);
  } catch (e) {
    ctx.log(`保存事件游标失败：${e.message}`);
  }
}

/* 游标延迟落盘：事件密集时不必每条都写文件 */
function scheduleCursorWrite(ctx, cursor) {
  ctx.pendingCursor = cursor;
  if (ctx.cursorTimer) return;
  ctx.cursorTimer = setTimeout(() => {
    ctx.cursorTimer = null;
    if (ctx.pendingCursor) writeCursor(ctx, ctx.pendingCursor);
  }, 1000);
  if (typeof ctx.cursorTimer.unref === 'function') ctx.cursorTimer.unref();
}

function remember(ctx, messageId) {
  ctx.recent.push(messageId);
  if (ctx.recent.length > RECENT_LIMIT) ctx.recent.splice(0, ctx.recent.length - RECENT_LIMIT);
}

/* 会话名称：群名 / 联系人备注或昵称 */
async function threadInfo(ctx, threadId) {
  const cached = ctx.threadNames.get(threadId);
  if (cached && Date.now() - cached.at < NAME_TTL_MS) return cached.info;
  const info = await ctx.client.json('GET', ctx.client.path(`/threads/${encodeURIComponent(threadId)}`));
  ctx.threadNames.set(threadId, { at: Date.now(), info });
  return info;
}

/* 群成员在本群里的显示名 */
async function memberName(ctx, roomId, username) {
  const key = `${roomId}/${username}`;
  const cached = ctx.memberNames.get(key);
  if (cached && Date.now() - cached.at < NAME_TTL_MS) return cached.name;
  const data = await ctx.client.json('GET', ctx.client.path(`/groups/${encodeURIComponent(roomId)}/members/${encodeURIComponent(username)}`));
  // 单个成员的接口把资料包在 member 字段里（state 为 present）；兼容直接返回成员对象的情况
  const member = data?.member && typeof data.member === 'object' ? data.member : (data || {});
  const name = String(member.displayName || member.roomDisplayName || member.nickname || username);
  // 还没有这个成员的资料：只缓存很短时间，等 daemon 刷新成员列表后再取
  const known = name !== username;
  ctx.memberNames.set(key, { at: Date.now() - (known ? 0 : NAME_TTL_MS - UNKNOWN_NAME_TTL_MS), name });
  if (!known) requestMemberRefresh(ctx, roomId);
  return name;
}

/* daemon 里还没有某个群成员的资料时，让它向微信刷新一次这个群的成员列表（等同在客户端里打开群）；每个群限频 */
function requestMemberRefresh(ctx, roomId) {
  if (ctx.config()?.syncMemberNames === false) return;
  const last = ctx.memberRefresh.get(roomId) || 0;
  if (Date.now() - last < MEMBER_REFRESH_MS) return;
  ctx.memberRefresh.set(roomId, Date.now());
  ctx.client.json('POST', ctx.client.path(`/groups/${encodeURIComponent(roomId)}/members/refresh`), {}, { idempotencyKey: crypto.randomUUID() })
    .then(() => ctx.log(`已让 daemon 刷新群 ${roomId} 的成员列表，用来取群成员昵称`))
    .catch(error => ctx.log(`刷新群 ${roomId} 成员列表失败：${error.message}`));
}

/* 经 daemon 的“下载包”接口把一条消息的附件存成本地文件：POST /downloads → 等就绪 → /content → DELETE */
async function downloadMessage(ctx, messageId) {
  const client = ctx.client;
  const base = client.path('/downloads');
  const bundle = await client.json('POST', base, { messageIds: [messageId] });
  const bundlePath = `${base}/${encodeURIComponent(bundle.id)}`;
  let state = bundle;
  const deadline = Date.now() + 90000;
  while (state && state.state === 'preparing' && Date.now() < deadline) {
    await sleep(700);
    state = await client.json('GET', bundlePath);
  }
  try {
    if (!state || state.state !== 'ready') {
      const item = state?.items?.[0];
      ctx.log(`附件没有下载成功：${item?.reason || state?.reason || state?.state || 'unknown'}`);
      return null;
    }
    if (Number(state.contentBytes || 0) > MAX_DOWNLOAD_BYTES) {
      ctx.log(`附件太大，不下载：${formatBytes(state.contentBytes)}`);
      return null;
    }
    const name = safeName(state.suggestedFilename) || `wx-${Date.now()}.bin`;
    fs.mkdirSync(ctx.tempDir, { recursive: true });
    const filePath = path.join(ctx.tempDir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${name}`);
    await client.toFile(`${bundlePath}/content`, filePath, MAX_DOWNLOAD_BYTES);
    const kind = String(state.items?.[0]?.kind || '');
    return { path: filePath, name, kind };
  } finally {
    await client.request({ method: 'DELETE', pathname: bundlePath }).catch(() => null);
  }
}

/* 把一条微信消息整理成无界的消息对象 */
async function buildInbound(ctx, message) {
  const threadId = String(message.threadId || '');
  const isGroup = /@chatroom$/i.test(threadId);
  const senderId = String(message.senderId || '');
  const userId = isGroup ? senderId : threadId;
  let thread = null;
  let userName = '';
  if (isGroup) {
    if (senderId) userName = await memberName(ctx, threadId, senderId).catch(() => '');
  }
  thread = await threadInfo(ctx, threadId).catch(() => null);
  // 私聊里自己发的消息不加前缀（对面的人不是发送者）
  if (!isGroup && message.direction !== 'outgoing') userName = String(thread?.displayName || userId);
  const info = {
    userId,
    userName,
    groupId: isGroup ? threadId : '0',
    groupName: isGroup ? String(thread?.displayName || threadId) : '',
    msg: '',
    msgId: String(message.id)
  };
  let text = messageText(message);
  const kind = mediaKindOf(message);
  // 占位文字：没有可读内容的媒体消息用 [图片] / [语音] 这类标签代替正文。媒体转发成功后插件不再把它当正文发（_mediaOnly）
  let placeholder = !String(message?.transcript?.text || '').trim() && !String(message?.body ?? '').trim() ? text : '';
  if (kind && ctx.config()?.downloadMedia !== false) {
    const file = await downloadMessage(ctx, message.id).catch(error => {
      ctx.log(`下载附件失败：${error.message}`);
      return null;
    });
    // 表情只有是常见图片格式时才当图片转发
    const mediaType = kind === 'sticker' ? (IMAGE_EXTS.includes(extOf(file?.name)) ? 'image' : '') : kind;
    if (file && mediaType) {
      info._mediaType = mediaType;
      info._mediaUrl = file.path;
      if (mediaType === 'file') {
        info._mediaTitle = fileTitleOf(message, message.body) || file.name;
        text = `[文件] ${info._mediaTitle}`;
        placeholder = text;
      } else if (mediaType !== 'voice') {
        text = kind === 'sticker' ? '[表情]' : (mediaType === 'video' ? '[视频]' : '[图片]');
        placeholder = text;
      }
      // msg 不能为空：无界核心不把空文字消息交给插件，所以占位文字留着，由插件按 _mediaOnly 决定发不发
      if (placeholder) info._mediaOnly = true;
    }
  }
  const prefix = ctx.config()?.showSenderName === false || !text ? '' : (userName ? `【${userName}】` : '');
  info.msg = `${prefix}${text}`;
  return info;
}

/* 处理一条事件：只关心消息事件，取回消息后交给插件 */
async function handleEvent(ctx, event) {
  const kind = String(event?.kind || '');
  const data = event?.data || {};
  if (kind === 'account.connection') {
    ctx.log(`微信连接状态变化：${data.state || ''}${data.authentication ? `（${data.authentication}）` : ''}`);
    return;
  }
  if (kind !== 'message.committed' && kind !== 'message.updated') return;
  const messageId = String(data.messageId || '');
  if (!messageId || ctx.recent.includes(messageId)) return;
  const message = await ctx.client.json('GET', ctx.client.path(`/messages/${encodeURIComponent(messageId)}`));
  if (!message || message.id !== messageId) return;
  // 文件先以“上传通知”的形式出现：等文件到了（message.updated / file_upload_completed）再转发，所以这里不记为已处理
  if (message.summary?.kind === 'file_upload') return;
  const outgoing = data.direction === 'outgoing' || message.direction === 'outgoing';
  // 本适配器发出的消息一律不上报（避免来回转发）；自己在手机 / 电脑上发的按配置决定
  if (data.origin === 'local_send' || (outgoing && ctx.config()?.reportSelf !== true)) return remember(ctx, messageId);
  remember(ctx, messageId);
  const info = await buildInbound(ctx, message);
  ctx.log(`收到 ${info.groupId !== '0' ? `群 ${info.groupName || info.groupId}` : `私聊 ${info.userName || info.userId}`}：${clipText(info.msg || info._mediaType || '', 80)}`);
  ctx.adapter.receive(info);
}

function enqueue(ctx, event) {
  if (String(event.cursor || event._id || '')) scheduleCursorWrite(ctx, String(event.cursor || event._id));
  ctx.chain = ctx.chain
    .then(() => (ctx.stopped ? null : handleEvent(ctx, event)))
    .catch(error => ctx.log(`处理事件出错：${error.message}`));
}

/* 打开事件流；断开时 resolve（带 HTTP 状态码），由 runStream 决定重连 */
function openStream(ctx, query, onEvent) {
  return new Promise(resolve => {
    const client = ctx.client;
    let settled = false;
    let idleTimer = null;
    const finish = (reason, status = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(idleTimer);
      resolve({ reason, status });
    };
    const req = client.lib.request({
      protocol: client.protocol, host: client.host, port: client.port, method: 'GET',
      path: `${client.path('/events/stream')}?${query}`,
      headers: client.headers({ Accept: 'text/event-stream', 'Cache-Control': 'no-cache' }),
      agent: client.agent
    }, res => {
      const status = res.statusCode || 0;
      if (status !== 200) {
        res.resume();
        return finish(`HTTP ${status}`, status);
      }
      ctx.log(`事件流已连接（${query}）`);
      const armIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => req.destroy(new Error('长时间没有数据')), STREAM_IDLE_MS);
      };
      armIdle();
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        armIdle();
        buffer += chunk;
        let index;
        while ((index = buffer.search(/\r?\n\r?\n/)) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index).replace(/^\r?\n\r?\n/, '');
          const event = parseSseBlock(block);
          if (event) onEvent(event);
        }
      });
      res.on('end', () => finish('连接结束', status));
      res.on('close', () => finish('连接关闭', status));
      res.on('error', error => finish(`连接错误：${error.message}`, status));
    });
    req.on('error', error => finish(`请求错误：${error.message}`));
    ctx.abortStream = () => req.destroy(new Error('适配器停止'));
    req.end();
  });
}

/* 连事件流用的参数：有游标就从游标之后续传（补上断线期间的事件），否则只收之后的新事件 */
function streamQuery(ctx) {
  const cursor = readCursor(ctx);
  return cursor ? `after=${encodeURIComponent(cursor)}` : 'newest=true';
}

/* 事件流主循环：断开就重连；游标过期（daemon 只保留最近约 1 万条事件）就从最新开始 */
async function runStream(ctx) {
  let failures = 0;
  while (!ctx.stopped) {
    const openedAt = Date.now();
    let result;
    try {
      result = await openStream(ctx, streamQuery(ctx), event => enqueue(ctx, event));
    } catch (error) {
      result = { reason: error.message, status: 0 };
    }
    if (ctx.stopped) break;
    if (result.status === 410) {
      ctx.log('事件游标已过期，改为只接收之后的新事件');
      writeCursor(ctx, '');
    }
    if (Date.now() - openedAt > 60000) failures = 0;
    failures += 1;
    const backoff = Math.min(30000, 1000 * failures);
    ctx.log(`事件流断开（${result.reason}），${Math.round(backoff / 1000)} 秒后重连`);
    await sleep(/HTTP 401|HTTP 403/.test(result.reason) ? Math.max(backoff, 60000) : backoff);
  }
}

/* ---------- 发送 ---------- */
function threadIdOf(replyInfo) {
  const groupId = String(replyInfo?.groupId || '').trim();
  if (groupId && groupId !== '0') return groupId;
  return String(replyInfo?.userId || '').trim();
}

async function pollUntil(read, isDone, { interval = 500, timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await read();
    if (!last || isDone(last)) break;
    await sleep(interval);
  }
  return last;
}

const SEND_PENDING = ['queued', 'submitting'];

function sendOutcome(ctx, send) {
  if (!send) return '';
  if (send.state === 'failed' || send.state === 'cancelled') {
    const detail = [send.errorCode, send.reason, send.serviceCode != null ? `code=${send.serviceCode}` : '', send.result?.serviceCode != null ? `serviceCode=${send.result.serviceCode}` : ''].filter(Boolean).join(' ');
    ctx.log(`微信拒收：${detail || send.state}`);
    return '';
  }
  if (send.state === 'needs_review') ctx.log('发送结果不确定（needs_review），请到微信里确认，不要重复发送');
  const messageId = String(send.localMessageId || send.result?.localMessageId || send.result?.messageId || '');
  const serverId = String(send.serverId || send.serverMessageId || send.result?.serverId || '');
  const key = String(messageId || send.id);
  ctx.sent.set(key, { messageId, serverId });
  if (ctx.sent.size > 500) ctx.sent.delete(ctx.sent.keys().next().value);
  return key;
}

async function sendText(ctx, threadId, text) {
  // daemon 单条文字上限 64 KiB，这里留出余量直接截断
  const content = String(text).slice(0, 60000);
  const send = await ctx.client.json('POST', ctx.client.path('/sends'), { threadId, text: content }, { idempotencyKey: crypto.randomUUID() });
  const done = await pollUntil(() => ctx.client.json('GET', ctx.client.path(`/sends/${encodeURIComponent(send.id)}`)), s => !SEND_PENDING.includes(s?.state));
  return sendOutcome(ctx, done || send);
}

/* 把 replyInfo 里的媒体落到本地文件：path 直接用；url / http 地址先下载；base64 解码 */
async function materialize(ctx, replyInfo) {
  const title = String(replyInfo.title || '').trim();
  const local = String(replyInfo.path || '').trim();
  if (local && fs.existsSync(local)) return { path: local, name: title || path.basename(local) };
  let source = String(replyInfo.url || '').trim();
  if (!/^https?:\/\//i.test(source)) source = '';
  if (!source && /^https?:\/\//i.test(String(replyInfo.msg || '').trim())) source = String(replyInfo.msg).trim();
  fs.mkdirSync(ctx.tempDir, { recursive: true });
  if (source) {
    const name = safeName(title) || safeName(decodeURIComponent((source.match(/\/([^/?#]+)(?:[?#]|$)/) || [])[1] || '')) || `file-${Date.now()}`;
    const filePath = path.join(ctx.tempDir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${name}`);
    await downloadUrl(ctx, source, filePath);
    return { path: filePath, name };
  }
  const inline = /^base64:\/\/([a-z0-9+/=\s]+)$/i.exec(String(replyInfo.msg || '').trim());
  if (inline) {
    const data = Buffer.from(inline[1].replace(/\s+/g, ''), 'base64');
    const ext = extOf(title) || sniffExt(data) || 'bin';
    const name = safeName(title) || `file-${Date.now()}.${ext}`;
    const filePath = path.join(ctx.tempDir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${name}`);
    fs.writeFileSync(filePath, data);
    return { path: filePath, name };
  }
  return null;
}

function sniffExt(buffer) {
  const head = buffer.subarray(0, 12);
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8) return 'jpg';
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (head.length >= 6 && /^GIF8[79]a/.test(head.subarray(0, 6).toString('latin1'))) return 'gif';
  if (head.length >= 12 && /^RIFF/.test(head.subarray(0, 4).toString('latin1')) && /^WEBP/.test(head.subarray(8, 12).toString('latin1'))) return 'webp';
  return '';
}

/* 下载一个 http(s) 地址到本地（媒体地址用系统信任，不走 daemon 的证书） */
function downloadUrl(ctx, url, filePath) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const lib = target.protocol === 'http:' ? http : https;
    const req = lib.get(target, { timeout: 30000, headers: { 'User-Agent': 'Mozilla/5.0', Accept: '*/*' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return downloadUrl(ctx, new URL(res.headers.location, url).toString(), filePath).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`下载失败 HTTP ${res.statusCode}`));
      }
      const out = fs.createWriteStream(filePath);
      res.pipe(out);
      out.on('finish', () => resolve(filePath));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

async function sendMedia(ctx, threadId, kind, file) {
  const client = ctx.client;
  const uploaded = await client.upload(client.path('/uploads'), file.path, file.name);
  if (uploaded.status < 200 || uploaded.status >= 300 || !uploaded.json?.id) {
    ctx.log(`上传失败：HTTP ${uploaded.status} ${clipText(uploaded.text, 200)}`);
    return '';
  }
  const send = await client.json('POST', client.path('/sends'), { threadId, kind, sourceId: uploaded.json.id }, { idempotencyKey: crypto.randomUUID() });
  const isJob = String(send.id || '').startsWith('job_');
  const read = () => client.json('GET', client.path(`/${isJob ? 'media-jobs' : 'sends'}/${encodeURIComponent(send.id)}`));
  const done = await pollUntil(read, s => !SEND_PENDING.includes(s?.state) && s?.state !== 'running', { interval: 700, timeout: 120000 });
  return sendOutcome(ctx, done || send);
}

async function sendTo(ctx, replyInfo) {
  const threadId = threadIdOf(replyInfo);
  if (!threadId) {
    ctx.log('发送失败：没有目标会话（userId / groupId 为空）');
    return '';
  }
  const type = String(replyInfo.type || 'text').trim().toLowerCase();
  if (!type || type === 'text') {
    const text = String(replyInfo.msg ?? '').trim();
    if (!text) return '';
    return await sendText(ctx, threadId, text);
  }
  const kindMap = { image: 'image', photo: 'image', video: 'video', file: 'file', voice: 'voice', audio: 'voice', record: 'voice' };
  let kind = kindMap[type];
  if (!kind) {
    ctx.log(`不支持的消息类型：${type}`);
    return '';
  }
  const file = await materialize(ctx, replyInfo);
  if (!file) {
    ctx.log(`发送失败：找不到媒体文件（path=${replyInfo.path || ''} url=${replyInfo.url || ''}）`);
    return '';
  }
  // 微信语音只认常见音频格式：QQ 的 silk 等格式改用文件形式发出，内容不丢
  if (kind === 'voice' && !VOICE_EXTS.includes(extOf(file.name))) {
    ctx.log(`语音格式 ${extOf(file.name) || '未知'} 微信发不了语音，改用文件发送`);
    kind = 'file';
  }
  return await sendMedia(ctx, threadId, kind, file);
}

/* ---------- 无界适配器对象 ---------- */
function attach(adapter, ctx) {
  ctx.adapter = adapter;
  // 插件等外部代码需要直接查 daemon 时可用（Bridge.client.json(method, client.path('/threads?limit=50'))）
  adapter.Bridge = { client: ctx.client, config: () => ctx.config() };

  /* 发送消息方法 */
  adapter.reply = async function (replyInfo) {
    try {
      return await sendTo(ctx, replyInfo);
    } catch (error) {
      // 失败一律返回空字符串：返回 undefined 会被调用方当成发送成功
      ctx.log(`发送消息失败：${error.message}`);
      return '';
    }
  };

  /* 推送消息 */
  adapter.push = async function (replyInfo) {
    return await this.reply(replyInfo);
  };

  /* 注入删除消息方法：撤回本适配器发出去的消息 */
  adapter.delMsg = async function (argsArr) {
    let ok = false;
    for (const id of (Array.isArray(argsArr) ? argsArr : [argsArr])) {
      const record = ctx.sent.get(String(id));
      if (!record?.messageId || !record?.serverId) continue;
      try {
        await ctx.client.json('POST', ctx.client.path(`/messages/${encodeURIComponent(record.messageId)}/recall`), { serverId: record.serverId }, { idempotencyKey: crypto.randomUUID() });
        ok = true;
      } catch (error) {
        ctx.log(`撤回失败：${error.message}`);
      }
    }
    return ok;
  };

  return adapter;
}

/* 启动：先核对令牌与账号状态，再进入事件流循环 */
async function start(ctx) {
  try {
    const accounts = await ctx.client.json('GET', '/v1/accounts', undefined, { timeout: 10000 });
    const items = Array.isArray(accounts?.items) ? accounts.items : [];
    const account = String(ctx.config()?.account || 'me').trim();
    const self = items.find(item => item.id === account || item.alias === account) || items[0];
    if (!self) ctx.log('daemon 里还没有微信账号：请先在 daemon 上执行登录');
    else if (self.connection !== 'online') ctx.log(`微信账号 ${self.alias || self.id} 未在线（connection=${self.connection || '未知'}），收到消息前请先登录`);
    else ctx.log(`已连上 agent-wechat：账号 ${self.alias || self.id}（${self.ownUsername || ''}）在线`);
  } catch (error) {
    ctx.log(`连不上 agent-wechat（${ctx.config()?.baseUrl || ''}）：${error.message}；后台会持续重试`);
  }
  runStream(ctx).catch(error => ctx.log(`事件流异常退出：${error.message}`));
}

module.exports = async () => {
  await ConfigDB.get();
  /* 首次加载：配置库里还没有这项配置，用默认值建立并保存；建立不了就退出，等用户在配置界面里保存一次 */
  if (!Object.keys(ConfigDB.userConfig).length) {
    Object.assign(ConfigDB.userConfig, DEFAULT_CONFIG);
    try {
      const saved = typeof ConfigDB.set === 'function' ? ConfigDB.set() : null;
      if (saved && typeof saved.then === 'function') await saved;
      console.log('agentWechat:首次加载，已按默认值建立适配器配置（可在配置界面里修改）');
    } catch (error) {
      return sysMethod.startOutLogs(`agentWechat适配器还没有配置，建立默认配置失败：${error.message}。请在配置界面里打开一次并保存。`);
    }
  }
  /* 如果用户未配置,userConfig则为空对象{} */
  if (!Object.keys(ConfigDB.userConfig).length) {
    sysMethod.startOutLogs('未配置agentWechat适配器,退出.');
    return;
  }
  if (!ConfigDB?.userConfig?.enable) return sysMethod.startOutLogs('未启用agentWechat 退出.');
  const apiToken = resolveToken(ConfigDB.userConfig);
  if (!apiToken) {
    return sysMethod.startOutLogs('未配置agentWechat的API令牌（适配器配置里没填，数据目录下也没有 agent-wechat.token 文件），退出.');
  }

  let agentWechat = new Adapter('agentWechat');
  const ctx = createContext({ config: () => ConfigDB.userConfig, token: apiToken });
  attach(agentWechat, ctx);
  await start(ctx);
  return agentWechat;
};

/* 供测试和其它插件使用 */
module.exports._internals = {
  Client, ApiError, createContext, attach, start, runStream, openStream, streamQuery, parseSseBlock, enqueue, handleEvent, buildInbound,
  messageText, appMessageText, summaryText, chatItemText, formatChatHistory, mediaKindOf, fileTitleOf, sendTo, sendText, sendMedia, materialize,
  downloadMessage, readCursor, writeCursor, safeName, extOf, resolveToken, DEFAULT_CA_CERT, STATE_FILE, TEMP_DIR, TOKEN_FILE
};
