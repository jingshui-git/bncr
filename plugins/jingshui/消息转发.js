/**
* @description 多规则独立配置的多平台消息转发：自动识别并转发图片、视频、语音、文件消息，合并转发的聊天记录展开成文字
* @team jingshui
* @author seven（优化图片消息处理和格式）
* @platform tgBot qq ssh HumanTG wxQianxun wxXyo wechaty wxQianxunPro wecomapp wxWorkApp agentWechat
 * @version 5.6.3-stable
* @name 消息转发
* @rule [\s\S]*
* @priority 100000
* @admin false
* @disable false
* @public true
* @classification ["功能插件"]
*/

// 配置界面里的平台下拉：显示中文名，保存的仍是适配器名（与各处逻辑判断用的值一致）
const PLATFORMS = [
  ['qq', 'QQ'], ['wxWorkApp', '企业微信应用'], ['wecomapp', '企业微信'], ['HumanTG', 'Telegram（HumanTG）'], ['tgBot', 'Telegram Bot'],
  ['wxQianxunPro', '微信（千寻Pro）'], ['wxQianxun', '微信（千寻）'], ['wechaty', '微信（Wechaty）'], ['wxXyo', '微信（小妖）'],
  ['agentWechat', '微信（agent-wechat）'], ['wxWorkKF', '企业微信客服'], ['wxMP', '微信公众号'], ['ssh', 'SSH']
];
const platformField = (title, description) => BncrCreateSchema.string()
  .setTitle(title)
  .setDescription(description)
  .setEnum(PLATFORMS.map(([value]) => value))
  .setEnumNames(PLATFORMS.map(([, name]) => name))
  .setDefault('qq');
// 目标类型的下拉：个人 / 群 / 标签（标签只有企业微信应用支持，发到 totag）
const targetTypes = [ 'userId', 'groupId', 'tagId' ];
const targetTypeNames = ['个人', '群', '标签（仅企业微信应用）'];

const jsonSchema = BncrCreateSchema.object({
  configs: BncrCreateSchema.array(
    BncrCreateSchema.object({
      enable: BncrCreateSchema.boolean().setTitle('启用').setDescription('关闭后这条规则不生效').setDefault(true),
      showSource: BncrCreateSchema.boolean().setTitle('显示来源').setDescription('在转发内容里附加一行来源，如 [来自QQ群:123456]').setDefault(true),
      showTime: BncrCreateSchema.boolean().setTitle('显示时间').setDescription('在转发内容里附加转发时间').setDefault(true),
      
      // 消息类型过滤：各开关分别控制对应内容
      messageFilter: BncrCreateSchema.object({
        enableText: BncrCreateSchema.boolean().setTitle('转发文字消息').setDescription('关闭后不转发消息里的文字；图片等媒体不受影响').setDefault(true),
        enableImage: BncrCreateSchema.boolean().setTitle('转发图片消息').setDefault(true),
        enableFile: BncrCreateSchema.boolean().setTitle('转发文件消息').setDefault(true),
        enableVoice: BncrCreateSchema.boolean().setTitle('转发语音消息').setDescription('企业微信只接受 AMR 格式、2MB 以内的语音，其它格式会退回文字提示').setDefault(false),
        enableVideo: BncrCreateSchema.boolean().setTitle('转发视频消息').setDefault(false)
      }).setTitle('转发哪些内容')
        .setDescription('各开关各管各的：关闭某一类媒体只是不转发该媒体本身，同一条消息里的文字和其它媒体照常转发')
        .setDefault({}),

      listen: BncrCreateSchema.array(
        BncrCreateSchema.object({
          from: platformField('监听平台', '消息来自哪个适配器'),
          type: BncrCreateSchema.string()
            .setTitle('会话类型')
            .setDescription('个人 = 私聊；群 = 群聊')
            .setEnum(["userId","groupId"])
            .setEnumNames(["个人","群"])
            .setDefault("groupId"),
          id: BncrCreateSchema.array(BncrCreateSchema.string())
            .setTitle('会话ID列表')
            .setDescription('每项一个ID：QQ 填群号或QQ号，企业微信填成员账号；填 * 或 全部 表示该平台的所有会话')
            .setDefault([])
        })
      ).setTitle('监听来源')
        .setDescription('消息来自这些平台和会话时才处理，多个为“或”的关系')
        .setDefault([]),

      rule: BncrCreateSchema.array(BncrCreateSchema.string())
        .setTitle('触发关键词')
        .setDescription('消息包含任意一个关键词才转发；填 任意 / * / 全部 表示全部转发')
        .setDefault(['任意']),

      toSender: BncrCreateSchema.array(
        BncrCreateSchema.object({
          id: BncrCreateSchema.string()
            .setTitle('目标ID')
            .setDescription('QQ：QQ号或群号；企业微信应用：成员账号、部门ID或标签ID，@all 表示应用可见范围内所有人')
            .setDefault(""),
          type: BncrCreateSchema.string()
            .setTitle('目标类型')
            .setDescription('个人发到私聊；群对 QQ 是群号，对企业微信应用是部门ID；标签仅企业微信应用可用')
            .setEnum(targetTypes)
            .setEnumNames(targetTypeNames)
            .setDefault("groupId"),
          from: platformField('目标平台', '转发到哪个适配器')
        })
      ).setTitle('转发目标')
        .setDescription('同时转发到这些平台和会话')
        .setDefault([]),

      replace: BncrCreateSchema.array(
        BncrCreateSchema.object({
          old: BncrCreateSchema.string().setTitle('查找（正则表达式）').setDefault(""),
          new: BncrCreateSchema.string().setTitle('替换为').setDefault("")
        })
      ).setTitle('内容替换')
        .setDescription('转发前对文字内容做正则替换，留空“替换为”表示删除')
        .setDefault([]),

      addText: BncrCreateSchema.string()
        .setTitle('自定义尾巴')
        .setDescription('尾部追加信息，"\\n"换行')
        .setDefault(''),
      
      // 高级设置
      advanced: BncrCreateSchema.object({
        enableDebug: BncrCreateSchema.boolean().setTitle('调试日志').setDescription('打印来源匹配、下载、推送结果等详细过程').setDefault(false),
        retryOnFail: BncrCreateSchema.boolean().setTitle('失败自动重试').setDescription('发送抛出异常时自动重试；接口明确返回失败的（如图片地址过期）不重试').setDefault(true),
        maxRetries: BncrCreateSchema.number().setTitle('最大重试次数').setDefault(3),
        cacheEnabled: BncrCreateSchema.boolean().setTitle('消息去重').setDescription('短时间内重复收到的同一条消息只转发一次').setDefault(true),
        simpleLogs: BncrCreateSchema.boolean().setTitle('简洁日志模式').setDescription('开启后只显示关键日志，隐藏详细处理过程').setDefault(false)
      }).setTitle('高级设置').setDefault({})
    })
  )
});

const ConfigDB = new BncrPluginConfig(jsonSchema);

// 媒体下载到容器内的临时目录，超过 25MB 不下载，避免大视频拖垮容器
const TEMP_MEDIA_DIR = '/bncr/BncrData/temp_images';
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
// QQ 目标拿到的是本地文件时改用 base64 内联，太大了就不内联
const MAX_INLINE_QQ_BYTES = 5 * 1024 * 1024;
const DOWNLOAD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const IMAGE_EXTS = ['jpg', 'png', 'gif', 'webp', 'bmp'];
// 各目标平台适配器能直接发送的媒体类型，其余一律退回文字提示
// qq：图片/语音/视频走消息段，文件走 OneBot 的文件上传接口（qq 适配器 1.2.0 及以上）
// HumanTG：用容器内本地文件上传；QQ 语音是 silk 格式，Telegram 放不了，不发
// agentWechat：先上传到 agent-wechat daemon 再发（agentWechat 适配器 1.0.0 及以上）；语音用 qq 适配器转出的 WAV（_voiceWav），微信收不了 QQ 的 silk 格式
const TARGET_MEDIA_TYPES = {
  qq: ['image', 'voice', 'video', 'file'],
  HumanTG: ['image', 'video', 'file'],
  wxWorkApp: ['image', 'voice', 'video', 'file'],
  wecomapp: ['image', 'voice', 'video', 'file'],
  wxQianxunPro: ['image'],
  agentWechat: ['image', 'voice', 'video', 'file']
};
const WECOM_PLATFORMS = ['wxWorkApp', 'wecomapp'];
// 这些适配器按本地路径的文件名命名上传的文件：发之前另存一份带原始文件名的副本
const PATH_NAME_PLATFORMS = ['HumanTG'];
// 合并转发的聊天记录展开成文字时的长度上限（企业微信单条 2048 字节，Telegram 单条 4096 字符）
const FORWARD_TEXT_LIMIT = 3000;
// 企业微信应用消息对媒体格式与大小的限制；exts 为空表示不限格式
const WECOM_MEDIA_LIMITS = {
  image: { exts: ['jpg', 'png'], maxBytes: 10 * 1024 * 1024 },
  voice: { exts: ['amr'], maxBytes: 2 * 1024 * 1024 },
  video: { exts: ['mp4'], maxBytes: 10 * 1024 * 1024 },
  file: { exts: [], maxBytes: 20 * 1024 * 1024 },
};

// 规则里嵌套对象的默认值（与配置界面一致）：手写或早期保存的规则缺字段时按默认值处理，避免读到 undefined
const FILTER_DEFAULTS = { enableText: true, enableImage: true, enableFile: true, enableVoice: false, enableVideo: false };
const ADV_DEFAULTS = { enableDebug: false, retryOnFail: true, maxRetries: 3, cacheEnabled: true, simpleLogs: false };
function normalizeRule(rule) {
  const src = rule || {};
  return {
    enable: Boolean(src.enable),
    showSource: Boolean(src.showSource),
    showTime: Boolean(src.showTime),
    messageFilter: { ...FILTER_DEFAULTS, ...(src.messageFilter || {}) },
    advanced: { ...ADV_DEFAULTS, ...(src.advanced || {}) },
    listen: (Array.isArray(src.listen) ? src.listen : []).map(item => ({
      from: String(item?.from || ''),
      type: item?.type === 'userId' ? 'userId' : 'groupId',
      id: Array.isArray(item?.id) ? item.id.map(String) : []
    })),
    // 没写关键词、监听来源或目标时保持“不匹配 / 不发送”，不替用户补成“全部转发”
    rule: Array.isArray(src.rule) ? src.rule : [],
    toSender: Array.isArray(src.toSender) ? src.toSender.filter(Boolean) : [],
    replace: Array.isArray(src.replace) ? src.replace.filter(Boolean) : [],
    addText: String(src.addText || '')
  };
}

// 消息处理器类
class MessageProcessor {
  constructor() {
    this.debug = false;
    this.simpleLogs = false;
    this.messageCache = new Map();
    this.platformNames = {
      'qq': 'QQ',
      'wxQianxunPro': '微信',
      'wxQianxun': '微信',
      'wechaty': '微信',
      'tgBot': 'Telegram',
      'HumanTG': 'Telegram',
      'wecomapp': '企业微信',
      'wxWorkApp': '企业微信应用',
      'wxWorkKF': '企业微信客服',
      'wxMP': '微信公众号',
      'ssh': 'SSH',
      'wxXyo': '微信',
      'agentWechat': '微信'
    };
  }
  
  setDebug(debug) {
    this.debug = debug;
  }
  
  setSimpleLogs(simpleLogs) {
    this.simpleLogs = simpleLogs;
  }
  
  // 详细日志 - 只在调试模式且非简洁模式显示
  log(message) {
    if (this.debug && !this.simpleLogs) {
      console.log(`[消息转发] ${message}`);
    }
  }
  
  // 简洁日志 - 只在简洁模式显示
  simpleLog(message) {
    if (this.simpleLogs) {
      console.log(`[转发] ${message}`);
    }
  }
  
  // 关键日志 - 无论如何都会显示
  keyLog(message) {
    console.log(`[消息转发] ${message}`);
  }

  // 日志里不带出 access_token
  safeError(error) {
    return String(error?.message || error).replace(/access_token=[^&\s"']+/gi, 'access_token=***');
  }
  
  // 自动清理临时图片和缓存
  cleanup() {
    this.cleanupTempImages();
    this.cleanupMessageCache();
  }
  
  cleanupTempImages() {
    try {
      const fs = require('fs');
      const path = require('path');
      
      if (!fs.existsSync(TEMP_MEDIA_DIR)) return;
      
      const files = fs.readdirSync(TEMP_MEDIA_DIR);
      const now = Date.now();
      const oneHour = 60 * 60 * 1000;
      let cleanedCount = 0;
      
      for (const file of files) {
        try {
          const filePath = path.join(TEMP_MEDIA_DIR, file);
          const stats = fs.statSync(filePath);
          
          if (now - stats.mtimeMs > oneHour) {
            // 带原始文件名的副本放在子目录里，整个目录一起清
            if (stats.isDirectory()) fs.rmSync(filePath, { recursive: true, force: true });
            else fs.unlinkSync(filePath);
            cleanedCount++;
          }
        } catch {
          // 忽略错误
        }
      }
      
      if (cleanedCount > 0 && this.debug && !this.simpleLogs) {
        this.log(`🧹 清理 ${cleanedCount} 个过期图片文件`);
      }
    } catch (error) {
      // 静默处理错误
    }
  }
  
  // 清理消息缓存
  cleanupMessageCache() {
    const now = Date.now();
    const fiveMinutes = 5 * 60 * 1000;
    
    for (const [key, timestamp] of this.messageCache.entries()) {
      if (now - timestamp > fiveMinutes) {
        this.messageCache.delete(key);
      }
    }
  }
  
  // 消息去重检查
  isDuplicateMessage(msgInfo) {
    const msgId = String(msgInfo.msgId || '').trim();
    const sender = `${msgInfo.from || ''}_${msgInfo.userId || ''}_${msgInfo.groupId || '0'}`;
    let cacheKey;

    if (msgId) {
      cacheKey = `${sender}_${msgId}`;
    } else {
      // 没有消息 ID 时不能只按文本去重，否则不同人发相同内容会被误判
      const crypto = require('crypto');
      const contentHash = crypto.createHash('sha1')
        .update(String(msgInfo.msg || ''))
        .digest('hex');
      cacheKey = `${sender}_${contentHash}`;
    }

    const now = Date.now();
    
    if (this.messageCache.has(cacheKey)) {
      return true;
    }
    
    this.messageCache.set(cacheKey, now);
    return false;
  }
  
  // 处理wxQianxunPro图片消息格式
  parseWxQianxunProImage(msg) {
    const picReg = /\[pic=([^,]+),isDecrypt=1\]/i;
    const match = msg.match(picReg);
    
    if (match?.[1]) {
      const localPath = match[1].replace(/\\/g, '/');
      const textContent = msg.replace(/\[pic=[^\]]+\]/g, '').trim();
      
      this.log(`解析wxQianxunPro图片: ${require('path').basename(localPath)}`);
      
      return {
        type: 'image',
        localPath,
        originalMsg: msg,
        hasImage: true,
        fileName: require('path').basename(localPath),
        textContent
      };
    }
    
    return {
      type: 'text',
      originalMsg: msg,
      hasImage: false,
      textContent: msg
    };
  }

  // 清理 QQ CQ 码，保留可读文本（发往非 QQ 平台时使用）。
  // 适配器取回了合并转发内容的消息（msgInfo._forward），聊天记录码会展开成逐条文字
  cleanCQText(msg, msgInfo = null) {
    // 取 CQ 码里的参数（地址里的 & 记作 &amp;），再拼成“[类型] 标题”形式的提示
    const param = (params, name) => {
      const hit = new RegExp(`(?:^|,)${name}=([^,\\]]*)`, 'i').exec(params || '');
      return hit ? this.unescapeCQ(hit[1]) : '';
    };
    const titled = (label, params, ...keys) => {
      const text = keys.map(k => param(params, k)).filter(Boolean).join(' ');
      return text ? `[${label}] ${text}` : `[${label}]`;
    };
    const plain = {
      mface: '[动画表情]', dice: '[骰子]', rps: '[猜拳]', cardimage: '[卡片图片]', tts: '[语音]',
      gift: '[礼物]', redbag: '[红包]', contact: '[名片]', location: '[位置]', poke: '[戳一戳]'
    };
    let text = String(msg || '');
    for (const [type, label] of Object.entries(plain)) {
      text = text.replace(new RegExp(`\\[CQ:${type}[^\\]]*\\]`, 'gi'), label);
    }
    // 兜底放在最后：json / xml 卡片要先转成文字，剩下的才是真没见过的类型
    return this.replaceQQCards(text
      .replace(/\[CQ:image[^\]]*\]/gi, '')
      .replace(/\[CQ:forward,[^\]]*\]/gi, () => this.formatQQForward(msgInfo?._forward))
      .replace(/\[CQ:at,[^\]]*qq=([^,\]]+)[^\]]*\]/gi, (_, qq) =>
        qq === 'all' ? '@全体成员' : `@${qq}`)
      .replace(/\[CQ:face[^\]]*\]/gi, '[表情]')
      .replace(/\[CQ:reply[^\]]*\]/gi, '[回复]')
      .replace(/\[CQ:record[^\]]*\]/gi, '[语音]')
      .replace(/\[CQ:video[^\]]*\]/gi, '[视频]')
      .replace(/\[CQ:file,([^\]]*)\]/gi, (_, params) => titled('文件', params, 'name'))
      .replace(/\[CQ:share,([^\]]*)\]/gi, (_, params) => titled('链接分享', params, 'title', 'url'))
      .replace(/\[CQ:music,([^\]]*)\]/gi, (_, params) => titled('音乐', params, 'title', 'artist'))
      .replace(/\[CQ:node[^\]]*\]/gi, ''))
      // 没见过的类型留个提示，不让内容悄悄丢掉
      .replace(/\[CQ:([a-z]+)[^\]]*\]/gi, (_, type) => `[QQ${type}消息]`)
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  // 把一段文字里的 QQ 卡片码（json / xml）换成可读文字；卡片前紧挨着文字时补一个换行。
  // 用于发往非 QQ 平台，以及原生卡片发不出去时的退回
  replaceQQCards(text) {
    const convert = type => (match, data, offset, whole) => {
      const prev = offset > 0 ? whole[offset - 1] : '';
      return (prev && !/[\s\n]/.test(prev) ? '\n' : '') + this.formatQQCard(type, data);
    };
    return String(text || '')
      .replace(/\[CQ:json,data=([^\]]*)\]/gi, convert('json'))
      .replace(/\[CQ:xml,data=([^\]]*)\]/gi, convert('xml'));
  }

  qqCardsToText(text) {
    return this.replaceQQCards(text)
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  hasQQCard(text) {
    return /\[CQ:(?:json|xml),/i.test(String(text || ''));
  }

  // QQ 的 json / xml 卡片（分享链接、聊天记录、音乐等）转成可读文字；解析不了时保留占位
  formatQQCard(type, rawData) {
    const clean = value => String(value ?? '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/\s+/g, ' ').trim();
    const clip = (value, max) => {
      const text = clean(value);
      return text.length > max ? text.slice(0, max) + '…' : text;
    };
    try {
      const data = this.unescapeCQ(rawData);
      if (type === 'json') {
        let card;
        try { card = JSON.parse(data); } catch { return '[卡片消息]'; }
        const meta = card && typeof card.meta === 'object' && card.meta ? card.meta : {};
        const detail = Object.values(meta).find(v => v && typeof v === 'object') || {};
        // 合并转发的聊天记录：逐条列出标题与内容
        if (Array.isArray(detail.news)) {
          const lines = detail.news.slice(0, 20).map(item =>
            `· ${clip(item?.title, 60)}${item?.text ? '：' + clip(item.text, 120) : ''}`.trimEnd());
          return [`📚 ${clip(detail.summary || detail.source, 80) || '聊天记录'}`, ...lines].join('\n');
        }
        const pick = (...keys) => {
          for (const key of keys) {
            const value = detail[key] ?? meta[key] ?? card[key];
            if (value) return value;
          }
          return '';
        };
        const icon = /music/i.test(String(card.app || '')) ? '🎵' : /miniapp/i.test(String(card.app || '')) ? '💬 小程序' : '🔗';
        const parts = [`${icon} ${clip(pick('title', 'name'), 120) || '分享'}`];
        const desc = clip(pick('desc', 'description', 'summary'), 200);
        const link = clip(pick('jumpUrl', 'url', 'href'), 300);
        if (desc) parts.push(desc);
        if (link) parts.push(this.withScheme(link));
        return parts.join('\n');
      }
      const field = names => {
        for (const name of names) {
          const hit = new RegExp(`<${name}[^>]*>([^<]*)</${name}>`, 'i').exec(data);
          if (hit) return hit[1];
        }
        return '';
      };
      const attr = names => {
        for (const name of names) {
          const hit = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(data);
          if (hit) return hit[1];
        }
        return '';
      };
      const parts = [];
      const title = clip(field(['title']), 120);
      const desc = clip(field(['des', 'summary', 'content', 'itemname']), 200);
      // action 属性是动作类型（web / app …），只有它本身是网址时才当作链接
      const action = attr(['action']);
      const link = clip(attr(['url', 'href']) || field(['url', 'href']) || (/^https?:\/\//i.test(action) ? action : ''), 300);
      if (title) parts.push('🔗 ' + title);
      if (desc) parts.push(desc);
      if (link) parts.push(this.withScheme(link));
      return parts.length ? parts.join('\n') : '[卡片消息]';
    } catch {
      return '[卡片消息]';
    }
  }
  
  // 发往 QQ 私聊时使用：QQ 不允许在私聊里 @ 人（含 @全体），带 [CQ:at] 的消息会整条发送失败，
  // 所以把 @ 转成纯文本，其余 CQ 码（表情、回复等）原样保留
  cqAtToText(msg) {
    return String(msg || '')
      .replace(/\[CQ:at,[^\]]*qq=([^,\]]+)[^\]]*\]/gi, (_, qq) =>
        qq === 'all' ? '@全体成员' : `@${qq}`)
      .replace(/\[CQ:at,[^\]]*\]/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }
  
  // 链接没有协议头时（卡片里常见，如 m.q.qq.com/a/s/xxx）补上 https://，否则在别的平台点不开
  withScheme(link) {
    const text = String(link || '').trim();
    if (!text || /^[a-z][a-z0-9+.-]*:/i.test(text)) return text;
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#]|$)/i.test(text) ? `https://${text}` : text;
  }

  // 合并转发的聊天记录（[CQ:forward]）：qq 适配器先向 OneBot 取出里面的消息放在 msgInfo._forward 上，
  // 这里逐条展开成“【发言人】内容”；取不到内容时留占位。内容太长时截断（企业微信单条 2048 字节、Telegram 4096 字符）
  formatQQForward(messages) {
    if (!Array.isArray(messages) || !messages.length) return '[聊天记录（合并转发）]';
    const lines = [];
    for (const item of messages) {
      const line = `【${this.clipText(this.senderNameOf(item), 40)}】${this.segmentsToText(item?.message)}`;
      if (lines.length && lines.join('\n').length + line.length > FORWARD_TEXT_LIMIT) {
        lines.push(`…（内容较长，共 ${messages.length} 条，只显示前 ${lines.length} 条）`);
        break;
      }
      lines.push(line);
    }
    return [`📋 聊天记录（共 ${messages.length} 条）`, ...lines].join('\n');
  }

  // OneBot 消息段数组转成一行可读文字
  segmentsToText(message) {
    if (typeof message === 'string') return this.cleanCQText(message);
    if (!Array.isArray(message)) return '';
    const names = {
      image: '图片', record: '语音', video: '视频', face: '表情', mface: '动画表情', reply: '回复',
      forward: '聊天记录', poke: '戳一戳', location: '位置', contact: '名片'
    };
    return message.map(seg => {
      const type = String(seg?.type || '').toLowerCase();
      const data = seg?.data || {};
      if (type === 'text') return String(data.text || '');
      if (type === 'at') return data.qq === 'all' ? '@全体成员' : `@${data.qq || ''}`;
      if (type === 'file') return data.name ? `[文件]${data.name}` : '[文件]';
      if (type === 'share' || type === 'music') {
        const title = [data.title, data.artist].filter(Boolean).join(' ');
        return `[${type === 'music' ? '音乐' : '链接分享'}]${title}${data.url ? ' ' + data.url : ''}`;
      }
      if (type === 'json' || type === 'xml') {
        const raw = type === 'json' ? (typeof data.data === 'string' ? data.data : JSON.stringify(data)) : String(data.data || '');
        return this.formatQQCard(type, raw);
      }
      return names[type] ? `[${names[type]}]` : (type ? `[${type}]` : '');
    }).join('').replace(/\s+/g, ' ').trim();
  }

  senderNameOf(item) {
    const sender = item?.sender || {};
    return String(sender.nickname || sender.card || sender.name || sender.user_id || '');
  }

  clipText(value, max) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    return text.length > max ? text.slice(0, max) + '…' : text;
  }

  // 把临时文件以原始文件名另存一份（同一文件系统内用硬链接，不占额外空间），失败返回空字符串
  saveAsNamedCopy(localPath, title) {
    const fs = require('fs');
    const path = require('path');
    const crypto = require('crypto');
    try {
      const name = String(title).replace(/[\\/:*?"<>|\r\n]+/g, '_').trim();
      if (!name || name === '.' || name === '..') return '';
      const dir = path.join(TEMP_MEDIA_DIR, `n-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, name);
      try {
        fs.linkSync(localPath, target);
      } catch {
        fs.copyFileSync(localPath, target);
      }
      return target;
    } catch {
      return '';
    }
  }

  // 还原 CQ 码转义：OneBot 会把地址里的 & 写成 &amp;
  unescapeCQ(value) {
    return String(value || '')
      .replace(/&#44;/g, ',')
      .replace(/&#91;/g, '[')
      .replace(/&#93;/g, ']')
      .replace(/&amp;/g, '&');
  }
  
  // 解析 QQ 消息里的全部媒体 CQ 码（图片/语音/视频/文件）
  parseQQMedias(msg) {
    const list = [];
    const typeMap = { image: 'image', record: 'voice', video: 'video', file: 'file' };
    const reg = /\[CQ:(image|record|video|file)((?:,[^\]]*)?)\]/gi;
    let match;
    
    while ((match = reg.exec(msg)) !== null) {
      const params = match[2] || '';
      const pick = name => {
        const hit = new RegExp(`(?:^|,)${name}=([^,\\]]*)`, 'i').exec(params);
        return hit ? this.unescapeCQ(hit[1]) : '';
      };
      
      // file= 多数实现里只是图片标识（如 xxx.png），url= 才是可下载地址
      const source = pick('url') || pick('file');
      const type = typeMap[match[1].toLowerCase()];
      const item = { type, source };
      // QQ 群文件码里带原始文件名（name=），转发到企业微信时沿用
      const fileName = type === 'file' ? pick('name') : '';
      if (fileName) item.title = fileName;
      list.push(item);
    }
    
    return list;
  }

  // 按文件头判断真实类型
  sniffExt(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
    if (buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp';
    if (buf.subarray(0, 3).toString('latin1') === 'GIF') return 'gif';
    if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
    if (buf.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
    if (buf.subarray(0, 5).toString('latin1') === '#!AMR') return 'amr';
    if (buf[0] === 0x02 && buf.subarray(1, 7).toString('latin1') === '#!SILK') return 'silk';
    return '';
  }
  
  // 取本地文件的类型扩展名：先看文件头，看不出再按文件名
  fileExtOf(filePath) {
    const fs = require('fs');
    try {
      const fd = fs.openSync(filePath, 'r');
      const head = Buffer.alloc(12);
      const size = fs.readSync(fd, head, 0, 12, 0);
      fs.closeSync(fd);
      const sniffed = this.sniffExt(head.subarray(0, size));
      if (sniffed) return sniffed;
    } catch {
      // 读不了就按文件名判断
    }
    const match = String(filePath).match(/\.([a-z0-9]{1,5})$/i);
    return match ? match[1].toLowerCase().replace(/^jpeg$/, 'jpg') : '';
  }

  // 提取消息里的媒体（只解析不下载）
  // rawText：QQ 目标能直接解析 CQ 码时使用的原文（已去掉媒体码）
  // cleanText：其它平台使用的可读文字
  extractMedias(msgInfo) {
    const msg = String(msgInfo?.msg || '');
    const from = msgInfo?.from;
    const list = [];
    let rawText = msg;
    let cleanText = msg;
    
    if (from === 'qq') {
      list.push(...this.parseQQMedias(msg));
      // qq 适配器让 OneBot 把 QQ 语音转成了一份 WAV（msgInfo._voiceWav）：微信这类不认 silk 的平台用它来发语音
      if (msgInfo?._voiceWav) {
        for (const media of list) if (media.type === 'voice') media.wavPath = String(msgInfo._voiceWav);
      }
      // 每个媒体都会被单独处理（发出或退回文字提示），所以文字里不再保留它们的占位符
      const noMedia = msg.replace(/\[CQ:(?:image|record|video|file)[^\]]*\]/gi, '');
      rawText = noMedia;
      cleanText = this.cleanCQText(noMedia, msgInfo);
    } else if (from === 'wxQianxunPro' && msg.includes('[pic=')) {
      const parsed = this.parseWxQianxunProImage(msg);
      if (parsed.hasImage) {
        list.push({ type: 'image', source: parsed.localPath });
        rawText = cleanText = parsed.textContent;
      }
    } else if (['wecomapp', 'wxWorkApp'].includes(from)) {
      const match = msg.match(/^\[(图片|语音|视频|文件)\]\s*(\S+)/);
      if (match) {
        const typeMap = { 图片: 'image', 语音: 'voice', 视频: 'video', 文件: 'file' };
        const rest = msg.replace(/^\[[^\]]+\]\s*\S+/, '').trim();
        // 文件名随媒体带走，转发到企业微信时沿用原始文件名
        list.push({ type: typeMap[match[1]], source: match[2], title: match[1] === '文件' ? rest : '' });
        rawText = cleanText = rest;
      }
    }
    
    // 兜底：适配器直接在消息对象上给出媒体地址（如 agentWechat 适配器下载好的本地文件），文件名从 _mediaTitle 取
    if (!list.length) {
      const source = msgInfo?._mediaUrl || msgInfo?.path || msgInfo?.url;
      const known = ['image', 'voice', 'video', 'file'];
      const type = known.includes(msgInfo?._mediaType) ? msgInfo._mediaType
        : known.includes(msgInfo?.type) ? msgInfo.type : 'image';
      if (source) list.push({ type, source: String(source), title: type === 'file' ? String(msgInfo?._mediaTitle || '').trim() : '' });
      // 适配器标明文字只是占位（如 agentWechat 的 [图片] / [文件] 文件名）：媒体发出去后不再把占位文字当正文发
      if (list.length && msgInfo?._mediaOnly) rawText = cleanText = '';
    }
    
    // 空内容但适配器标了媒体类型（如企业微信旧行为），保留一条占位，转发时退回文字提示
    if (!list.length && !msg.trim()) {
      const flagType = msgInfo?._isImage ? 'image' : msgInfo?._isVoice ? 'voice'
        : msgInfo?._isVideo ? 'video' : msgInfo?._isFile ? 'file' : '';
      if (flagType) list.push({ type: flagType, source: '' });
    }
    
    return { list, rawText: rawText.trim(), cleanText: cleanText.trim() };
  }
  
  // 按目标平台准备媒体，返回 null 表示这个目标只能收到文字提示
  async prepareMediaForTarget(media, platform) {
    const fs = require('fs');
    const source = String(media?.source || '').trim();
    if (!source || !TARGET_MEDIA_TYPES[platform]?.includes(media.type)) return null;
    
    const isUrl = /^https?:\/\//i.test(source);
    const isLocal = source.startsWith('/') && fs.existsSync(source);

    // 微信：QQ 语音是 silk 格式，微信收不了，改用 qq 适配器转好的 WAV 发语音；没有 WAV 就退回文字提示
    if (platform === 'agentWechat' && media.type === 'voice') {
      const wav = String(media.wavPath || '');
      if (!wav.startsWith('/') || !fs.existsSync(wav)) return null;
      return { type: 'voice', value: wav, isUrl: false };
    }

    // QQ：图片/语音/视频由 OneBot 自己按地址取媒体，直接给 URL；
    // 文件地址交给 OneBot 的文件上传接口（适配器里拼 upload_*_file）；
    // 本地文件改用 base64 内联，因为 OneBot 通常不在同一个容器里，读不到本地路径
    if (platform === 'qq') {
      if (isUrl) return { type: media.type, value: source, isUrl: true };
      if (isLocal && fs.statSync(source).size <= MAX_INLINE_QQ_BYTES) {
        return { type: media.type, value: `base64://${fs.readFileSync(source).toString('base64')}`, isUrl: false };
      }
      return null;
    }
    
    // 企业微信 / wxQianxunPro：适配器上传时需要容器内可读的本地文件
    let localPath = media.cachedPath || '';
    if (!localPath) {
      localPath = isLocal ? source : (isUrl ? await this.downloadMedia(source, media.type) : '');
      if (!localPath) return null;
      media.cachedPath = localPath;
    }
    
    // 企业微信对图片/语音/视频的格式和各类媒体的大小有限制，不满足的直接退回文字提示，不做无谓的上传重试
    if (WECOM_PLATFORMS.includes(platform)) {
      const limit = WECOM_MEDIA_LIMITS[media.type];
      const ext = this.fileExtOf(localPath);
      const size = fs.statSync(localPath).size;
      if (limit) {
        // QQ 里的动图（GIF 等）企业微信的图片消息发不了（只收 JPG/PNG），改用文件形式发出，接收方仍能看到原图
        if (media.type === 'image' && ext && !limit.exts.includes(ext)) {
          return size <= WECOM_MEDIA_LIMITS.file.maxBytes
            ? { type: 'file', value: localPath, isUrl: false, title: `QQ图片.${ext}` }
            : null;
        }
        // 视频发不了视频消息时（不是 MP4，或超过 10MB），不超过文件 20MB 限制的改用文件形式发出
        if (media.type === 'video' && (ext !== 'mp4' || size > limit.maxBytes) && size <= WECOM_MEDIA_LIMITS.file.maxBytes) {
          return { type: 'file', value: localPath, isUrl: false, title: `QQ视频.${ext || 'mp4'}` };
        }
        if (limit.exts.length && !limit.exts.includes(ext)) return null;
        if (size > limit.maxBytes) return null;
      }
    }

    // 按本地路径的文件名命名上传文件的适配器（如 HumanTG）：另存一份带原始文件名的副本，接收方看到的才是原文件名
    if (PATH_NAME_PLATFORMS.includes(platform) && media.title) {
      localPath = this.saveAsNamedCopy(localPath, media.title) || localPath;
    }

    return { type: platform === 'wxQianxunPro' ? 'file' : media.type, value: localPath, isUrl: false };
  }
  
  // 下载媒体到容器内临时目录，失败返回空字符串
  async downloadMedia(url, mediaType = 'image') {
    const fs = require('fs');
    const path = require('path');
    const crypto = require('crypto');
    
    try {
      const { buffer, contentType } = await this.downloadUrlBuffer(url, 5);
      if (!buffer?.length) throw new Error('下载内容为空');
      
      const sniffed = this.sniffExt(buffer);
      // QQ 图片地址有时效，过期后服务端会返回一段 JSON，不能当图片往下传
      if (mediaType === 'image' && !IMAGE_EXTS.includes(sniffed)) {
        throw new Error(`下载内容不是图片（${contentType || '未知类型'}）`);
      }
      // 视频同理：地址过期时拿到的不是视频，不能当成 MP4 上传
      if (mediaType === 'video' && sniffed !== 'mp4') {
        throw new Error(`下载内容不是 MP4 视频（${contentType || '未知类型'}）`);
      }
      
      const extByMime = {
        'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
        'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/amr': 'amr', 'audio/silk': 'silk'
      };
      let ext = sniffed
        || extByMime[String(contentType || '').split(';')[0].trim().toLowerCase()]
        || '';
      if (!ext) {
        try {
          ext = path.extname(new URL(url).pathname).slice(1).toLowerCase();
        } catch {
          ext = '';
        }
      }
      if (!/^[a-z0-9]{1,5}$/.test(ext)) {
        ext = { image: 'jpg', video: 'mp4', voice: 'silk', file: 'bin' }[mediaType] || 'bin';
      }
      
      fs.mkdirSync(TEMP_MEDIA_DIR, { recursive: true });
      const filePath = path.join(TEMP_MEDIA_DIR, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`);
      fs.writeFileSync(filePath, buffer);
      this.log(`媒体已下载: ${url.substring(0, 80)} -> ${filePath} (${buffer.length} bytes)`);
      return filePath;
    } catch (error) {
      this.log(`媒体下载失败: ${url.substring(0, 80)} ${this.safeError(error)}`);
      return '';
    }
  }
  
  // GET 下载，跟随重定向，带超时和大小限制
  downloadUrlBuffer(url, redirects = 5) {
    return new Promise((resolve, reject) => {
      const lib = url.startsWith('https:') ? require('https') : require('http');
      const req = lib.get(url, { headers: { 'User-Agent': DOWNLOAD_UA }, timeout: 20000 }, res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) &&
            res.headers.location && redirects > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          return resolve(this.downloadUrlBuffer(nextUrl, redirects - 1));
        }
        
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        
        if (Number(res.headers['content-length']) > MAX_MEDIA_BYTES) {
          res.resume();
          return reject(new Error('媒体文件超过 25MB 限制'));
        }
        
        const chunks = [];
        let totalSize = 0;
        res.on('data', chunk => {
          totalSize += chunk.length;
          if (totalSize > MAX_MEDIA_BYTES) {
            req.destroy(new Error('媒体文件超过 25MB 限制'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ buffer: Buffer.concat(chunks), contentType: res.headers['content-type'] }));
        res.on('error', reject);
      });
      
      req.on('timeout', () => req.destroy(new Error('下载超时')));
      req.on('error', reject);
    });
  }
  
  // 规则的“转发内容”开关各管各的：关闭的媒体类型不转发，同一消息里的文字和其它媒体不受影响
  splitByFilter(mediaList, conf) {
    const filter = conf.messageFilter || FILTER_DEFAULTS;
    const switchOf = { image: 'enableImage', voice: 'enableVoice', video: 'enableVideo', file: 'enableFile' };
    return mediaList.reduce((acc, media) => {
      (filter[switchOf[media.type]] ? acc.enabled : acc.disabled).push(media);
      return acc;
    }, { enabled: [], disabled: [] });
  }

  // 媒体的文字提示，如 🖼️ [QQ图片消息]
  mediaLabel(media, sourceName = '') {
    const icons = { image: '🖼️', voice: '🎤', video: '📹', file: '📎' };
    const names = { image: '图片', voice: '语音', video: '视频', file: '文件' };
    return `${icons[media.type] || '📎'} [${sourceName}${names[media.type] || media.type}消息]`;
  }
  
  // 媒体发不出原文件时的文字提示；带文件名却发不了的（如 QQ 群文件转给 QQ），把文件名一并写上，正文里已有则不重复
  fallbackLabel(media, sourceName = '', text = '') {
    const label = this.mediaLabel(media, sourceName);
    return media.type === 'file' && media.title && !String(text || '').includes(media.title)
      ? `${label}\n${media.title}` : label;
  }
  
  // 解析微信XML消息
  parseWechatXML(xmlContent) {
    try {
      if (!xmlContent?.includes('<msg>')) {
        return { type: 'text', content: xmlContent };
      }
      
      const title = xmlContent.match(/<title>([^<]+)<\/title>/)?.[1] || '';
      const description = xmlContent.match(/<des>([^<]*)<\/des>/)?.[1] || '';
      const referContent = xmlContent.match(/<content>([^<]+)<\/content>/)?.[1] || '';
      
      const readableContent = [
        title && `📱 分享: ${title}`,
        description && `📝 ${description}`,
        referContent && `💬 引用: ${referContent}`
      ].filter(Boolean).join('\n') || '[微信消息]';
      
      this.log(`解析微信XML消息: ${title || '无标题'}`);
      
      return { 
        type: 'xml_message', 
        content: readableContent,
        title,
        description 
      };
    } catch (error) {
      return { type: 'text', content: '[微信特殊消息]' };
    }
  }
  
  // 获取平台显示名称
  getPlatformDisplayName(platform) {
    return this.platformNames[platform] || platform;
  }
  
  // 构建额外信息
  buildExtraInfo(msgInfo, conf) {
    const parts = [];
    
    if (conf.showSource && conf.advanced?.enableSourceInfo !== false) {
      const srcType = msgInfo.groupId && msgInfo.groupId !== '0' ? '群' : '用户';
      const platformName = this.getPlatformDisplayName(msgInfo.from);
      const sourceId = msgInfo.groupId && msgInfo.groupId !== '0' ? msgInfo.groupId : msgInfo.userId;
      parts.push(`[来自${platformName}${srcType}:${sourceId}]`);
    }
    
    if (conf.showTime) {
      const t = new Date();
      const timeStr = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
      parts.push(`[${timeStr}]`);
    }
    
    return parts.join('\n');
  }
  
  
  // 应用替换规则
  applyReplaceRules(text, replaceRules) {
    if (!text || !replaceRules?.length) return text;
    
    let result = String(text);
    for (const rule of replaceRules) {
      if (!rule || !rule.old) continue;
      
      try {
        const original = result;
        const reg = new RegExp(rule.old, 'g');
        result = result.replace(reg, rule.new || '');
        if (original !== result) {
          this.log(`应用替换: "${rule.old}" -> "${rule.new || ''}"`);
        }
      } catch (err) {
        this.log(`替换规则无效，已跳过: "${rule.old}"，原因: ${err.message}`);
      }
    }
    return result;
  }
  
  // 构建最终消息内容
  buildFinalMessage(baseContent, extraInfo, addText) {
    const parts = [baseContent];
    
    if (addText) {
      parts.push(addText.replaceAll('\\n', '\n'));
    }
    
    if (extraInfo) {
      parts.push(extraInfo);
    }
    
    return parts.filter(part => part && part.trim()).join('\n').trim();
  }
  
  // 转发到单个目标：媒体按目标平台的能力发原文件，发不了的退回文字提示
  async forwardToTarget(msgInfo, dst, conf, extracted) {
    const samePlatform = msgInfo.from === dst.from;
    this.log(`${samePlatform ? '🔄 相同平台转发' : '🌐 跨平台转发'}: ${msgInfo.from} -> ${dst.from}`);
    
    // QQ 目标能直接解析 CQ 码，表情/回复等保留原样；其它平台转成可读文字。
    // QQ 私聊不允许 @ 人，带 [CQ:at] 会整条发送失败，所以私聊里把 @ 转成纯文本
    const textEnabled = conf.messageFilter.enableText !== false;
    let finalMsg = String((dst.from === 'qq' ? extracted.rawText : extracted.cleanText) || '');
    if (dst.from === 'qq' && dst.type !== 'groupId') {
      finalMsg = this.cqAtToText(finalMsg);
    }
    
    if (!extracted.list.length && String(msgInfo.from || '').includes('wx') &&
        String(msgInfo.msg || '').includes('<msg>')) {
      finalMsg = this.parseWechatXML(msgInfo.msg).content;
      this.log('检测到微信XML消息');
    }
    
    finalMsg = this.applyReplaceRules(finalMsg, conf.replace);
    // 规则关闭了文字转发：这条消息里的文字不发；媒体和来源信息等附加内容照常
    if (!textEnabled) finalMsg = '';

    // 规则关闭的媒体类型不转发，同一消息里的文字和其它媒体不受影响
    const { enabled: mediaList } = this.splitByFilter(extracted.list, conf);
    // 文字被关闭或为空、媒体也都被关闭：没有可发的内容，整条跳过
    if (!finalMsg && !mediaList.length) return false;
    
    const obj = this.buildTargetObject(dst);
    const extra = this.buildExtraInfo(msgInfo, conf);
    const caption = this.buildFinalMessage(finalMsg, extra, conf.addText);
    const sourceName = this.getPlatformDisplayName(msgInfo.from);
    
    const pendingLabels = [];
    let sentMedia = 0;
    
    for (const media of mediaList) {
      let prepared = null;
      try {
        prepared = await this.prepareMediaForTarget(media, dst.from);
      } catch (error) {
        this.log(`媒体处理失败: ${this.safeError(error)}`);
      }
      if (!prepared) {
        pendingLabels.push(this.fallbackLabel(media, sourceName, finalMsg));
        continue;
      }
      
      const mediaObj = { ...obj, type: prepared.type, path: prepared.value };
      if (prepared.isUrl) mediaObj.url = prepared.value;
      if (media.title) mediaObj.title = media.title;
      else if (prepared.title) mediaObj.title = prepared.title;
      // qq 适配器 ws 模式取 path、http 模式取 msg 来拼 CQ 码，所以两处都放媒体地址
      mediaObj.msg = dst.from === 'qq' ? prepared.value : (caption || this.mediaLabel(media, sourceName));
      
      if (await this.sendMessage(mediaObj, conf)) {
        sentMedia++;
        this.simpleLog(`→ ${dst.from} : ${this.mediaLabel(media, sourceName)}`);
      } else {
        pendingLabels.push(this.fallbackLabel(media, sourceName, finalMsg));
      }
    }
    
    // 文字部分：发不了的媒体提示 + 正文 + 附加信息；纯图片且没有任何文字时不发空消息
    let textMsg = [...pendingLabels, caption].filter(Boolean).join('\n');
    // 文件已带着原文件名发出时，剩下的文字若只是文件名就不重复发了
    if (!pendingLabels.length && sentMedia > 0 && sentMedia === mediaList.length &&
        mediaList.some(media => String(media.title || '').trim() === caption.trim())) {
      textMsg = '';
    }
    let sentText = false;
    if (textMsg) {
      if (!samePlatform) this.simpleLog(`→ ${dst.from} : ${textMsg.substring(0, 100)}`);
      sentText = await this.sendMessage({ ...obj, type: 'text', msg: textMsg }, conf);
      // QQ 目标：原生卡片（json / xml）被 OneBot 拒绝时，退回成可读文字再发一次，不让整条消息丢掉
      if (!sentText && dst.from === 'qq' && this.hasQQCard(textMsg)) {
        const plain = this.qqCardsToText(textMsg);
        if (plain !== textMsg) {
          this.log('原生卡片发送失败，改用文字重发');
          sentText = await this.sendMessage({ ...obj, type: 'text', msg: plain }, conf);
        }
      }
    }
    
    return sentMedia > 0 || sentText;
  }
  
  // 构建目标对象：兼容企业微信应用的部门/标签目标
  buildTargetObject(dst) {
    const obj = { platform: dst.from };
    
    if (dst.from === 'wxWorkApp' && dst.type === 'groupId') {
      obj.partyId = dst.id; // 企业微信部门 ID
    } else if (dst.from === 'wxWorkApp' && dst.type === 'tagId') {
      obj.tagId = dst.id; // 企业微信标签 ID，预留
    } else {
      obj[dst.type] = dst.id;
    }
    
    return obj;
  }
  
  // 验证目标配置
  validateTargetConfig(dst, msgInfo) {
    if (!dst.from || !dst.id) {
      this.log(`跳过无效目标: 平台=${dst.from}, ID=${dst.id}`);
      return false;
    }
    
    const validPlatforms = ['qq', 'wxQianxunPro', 'wxQianxun', 'wechaty', 'tgBot', 'HumanTG', 'wecomapp', 'wxWorkApp', 'wxWorkKF', 'wxMP', 'ssh', 'wxXyo', 'agentWechat'];
    if (!validPlatforms.includes(dst.from)) {
      this.log(`目标平台可能配置错误: ${dst.from}`);
    }
    
    return true;
  }
  
  // 发送消息（带重试机制）
  async sendMessage(sendObj, conf, retryCount = 0) {
    try {
      if (!sendObj?.msg) {
        this.log('跳过发送: 消息内容为空');
        return false;
      }
      
      const result = await sysMethod.push(sendObj);
      this.log(`消息推送结果: ${JSON.stringify(result)}`);
      this.log(`消息已推送: ${sendObj.platform} -> ${JSON.stringify({
        userId: sendObj.userId,
        groupId: sendObj.groupId,
        partyId: sendObj.partyId,
        tagId: sendObj.tagId,
        type: sendObj.type
      })}`);
      
      // 适配器发送失败时可能返回 false 或空字符串；异常路径上还可能是 undefined / '0'，都不能算成功
      const ok = result !== false && result != null && String(result) !== '' && String(result) !== '0';
      return ok;
    } catch (error) {
      const maxRetries = conf.advanced?.maxRetries || 3;
      if (conf.advanced?.retryOnFail && retryCount < maxRetries) {
        this.log(`发送失败，第${retryCount + 1}次重试: ${this.safeError(error)}`);
        await new Promise(resolve => setTimeout(resolve, 1000 * (retryCount + 1)));
        return await this.sendMessage(sendObj, conf, retryCount + 1);
      }
      
      this.keyLog(`发送到 ${sendObj.platform} 失败: ${this.safeError(error)}`);
      return false;
    }
  }
}

// 创建处理器实例
const messageProcessor = new MessageProcessor();

module.exports = async s => {
  try {
    await ConfigDB.get();
    const configs = (ConfigDB.userConfig.configs || []).map(normalizeRule).filter(o => o.enable);
    const msgInfo = s.msgInfo;
    
    if (!configs.length) return 'next';
    
    // 设置调试模式和简洁日志模式
    const debugMode = configs.some(conf => conf.advanced?.enableDebug);
    const simpleLogs = configs.some(conf => conf.advanced?.simpleLogs);
    messageProcessor.setDebug(debugMode);
    messageProcessor.setSimpleLogs(simpleLogs);
    
    // 清理资源
    messageProcessor.cleanup();
    
    // 关键日志只记监听范围内的消息（来源匹配处打印）；其余消息只进调试 / 简洁日志，避免刷屏
    let inScope = false;
    
    // 详细日志
    messageProcessor.log(`📨 收到消息: 平台=${msgInfo.from}, 用户=${msgInfo.userId}, 群组=${msgInfo.groupId}`);
    
    if (debugMode && !simpleLogs) {
      messageProcessor.log(`🔍 消息详情: ${JSON.stringify(msgInfo)}`);
    }
    
    // 简洁日志
    messageProcessor.simpleLog(`← ${msgInfo.from} : ${msgInfo.msg || '[媒体消息]'}`);
    
    // 消息去重检查
    const cacheEnabled = configs.some(conf => conf.advanced?.cacheEnabled !== false);
    if (cacheEnabled && messageProcessor.isDuplicateMessage(msgInfo)) {
      messageProcessor.keyLog('跳过重复消息');
      return 'next';
    }
    
    let processedCount = 0;
    let extracted = null;
    
    for (const conf of configs) {
      const hitSource = conf.listen.some(src => {
        if (msgInfo.from !== src.from) return false;
        const currentId = String(msgInfo[src.type] ?? '').trim();
        const ids = (src.id || []).map(id => String(id).trim());
        return ids.includes('*') || ids.includes('全部') || ids.includes(currentId);
      });
      if (!hitSource) {
        messageProcessor.log(`来源不匹配: ${msgInfo.from} userId=${msgInfo.userId} groupId=${msgInfo.groupId}`);
        continue;
      }
      
      const hitKeyword = conf.rule.some(k => {
        const keyword = String(k ?? '').trim();
        if (!keyword || keyword === '任意' || keyword === '*' || keyword === '全部') return true;
        return String(msgInfo.msg || '').includes(keyword);
      });
      // 关键日志：只记监听范围内的消息
      if (!inScope) {
        inScope = true;
        messageProcessor.keyLog(`收到 ${msgInfo.from} 消息: ${String(msgInfo.msg || '').substring(0, 50) || '[空消息]'}`);
      }
      if (!hitKeyword) {
        messageProcessor.log(`关键词不匹配: ${String(msgInfo.msg || '').substring(0, 50) || '[空消息]'}`);
        continue;
      }
      
      // 规则关闭的内容类型在转发时按类型跳过（见 splitByFilter），不再整条丢弃
      
      messageProcessor.log(`✅ 配置匹配成功，开始处理消息`);
      
      // 媒体只解析一次，各目标共用（下载结果也共用）
      if (!extracted) extracted = messageProcessor.extractMedias(msgInfo);
      
      for (const dst of conf.toSender) {
        try {
          if (!messageProcessor.validateTargetConfig(dst, msgInfo)) {
            continue;
          }
          
          messageProcessor.log(`🎯 准备转发到: 平台=${dst.from}, 类型=${dst.type}, ID=${dst.id}`);
          
          if (await messageProcessor.forwardToTarget(msgInfo, dst, conf, extracted)) {
            processedCount++;
          }
          
        } catch (sendError) {
          messageProcessor.keyLog(`发送到 ${dst.from} 失败: ${messageProcessor.safeError(sendError)}`);
        }
      }
    }
    
    if (inScope) {
      messageProcessor.keyLog(processedCount > 0 ? `转发完成: ${processedCount} 条消息` : '没有消息需要转发');
    }
    
  } catch (err) {
    console.error('消息转发插件错误:', err);
  }
  
  return 'next';
};
