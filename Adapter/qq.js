/**
 * This file is part of the App project.
 * @author Aming
 * @name qq
 * @team Bncr团队
 * @version 1.3.1
 * @description 外置qq机器人适配器
 * @adapter true
 * @public false
 * @disable false
 * @priority 10000
 * @classification ["官方适配器"]
 * @Copyright ©2023 Aming and Anmours. All rights reserved
 * Unauthorized copying of this file, via any medium is strictly prohibited
 */

/* 1.3.1：发送补上官方 1.0.1（仓库版）已有的两种类型——music（自定义音乐卡片）和 data（把 msg 当现成的 CQ 码原样发送），
 *         ws / http 两种模式都支持；http 模式下官方版的这两个分支写错了位置（写到了不存在的 body.params 上）。
 * 1.3.0：收到 QQ 语音时让 QQ 机器人端顺带转出一份 WAV（get_record，out_format=wav），路径挂在 msgInfo._voiceWav 上——
 *         QQ 语音本身是 silk 格式，微信等平台的语音接口不认，转发插件用这份 WAV 往那些平台发语音。
 * 1.2.0：发送支持语音（voice / audio → [CQ:record]）和文件（file → upload_private_file / upload_group_file）；
 * 收到合并转发的聊天记录（[CQ:forward]）时先向 OneBot 取出里面的消息，挂在 msgInfo._forward 上交给插件。
 * 1.1.0：ws 鉴权令牌进配置界面；未连接 / 断开时发送明确失败；模式下拉。 */

/* 鉴权令牌（旧写法，仅作兜底）：令牌请在 Bncr 配置界面“qq 适配器 → 鉴权令牌”里填写，修改后立即生效、无需重启。
 * 旧版本把令牌写在这里：适配器首次加载时会自动把它迁入配置并保存，之后以配置里的为准。 */
const WS_ACCESS_TOKEN = '';

/* 当前生效的鉴权令牌：配置界面里的优先，其次才是上面文件里的常量；都没有表示不校验 */
function expectedToken() {
  const fromConfig = String(ConfigDB?.userConfig?.wsAccessToken ?? '').trim();
  return fromConfig || String(WS_ACCESS_TOKEN || '').trim();
}

/* 从握手请求中取出 OneBot 带来的令牌（兼容 Bncr 核心不传握手请求、只挂在 ws.upgradeReq 上的情况） */
function extractAccessToken(ws, req) {
  const readQuery = url => {
    try {
      return new URL(String(url || ''), 'http://localhost').searchParams.get('access_token') || '';
    } catch (e) {
      return '';
    }
  };
  let header = '';
  let query = '';
  for (const source of [req, ws?.upgradeReq]) {
    if (!source) continue;
    if (!header) header = String(source.headers?.authorization || '');
    if (!query) query = String(source.query?.access_token || readQuery(source.url || source.originalUrl));
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(header.trim());
  return String(bearer?.[1] || '').trim() || query.trim();
}

/* 恒定时间比较，避免通过响应时间猜测令牌 */
function tokenMatches(provided, expected) {
  const { createHash, timingSafeEqual } = require('crypto');
  const digest = value => createHash('sha256').update(String(value)).digest();
  return timingSafeEqual(digest(provided), digest(expected));
}

/* 取出语音码 [CQ:record,file=…] 里的 file 参数 */
function recordIdOf(msg) {
  return (/\[CQ:record,file=([^,\]\s]+)/i.exec(String(msg || '')) || [])[1] || '';
}

/* 是否要为收到的语音转一份 WAV（配置界面里的开关，没保存过该项时默认开） */
function voiceWavWanted() {
  return ConfigDB?.userConfig?.convertVoice !== false;
}

/* OneBot 的 get_record（out_format=wav）会带回 base64：存成容器里的临时文件，路径挂在 msgInfo._voiceWav 上 */
function saveVoiceWav(res, msgInfo) {
  const base64 = res && res.status === 'ok' ? res.data?.base64 : '';
  if (typeof base64 !== 'string' || !base64) return false;
  try {
    const fs = require('fs');
    const path = require('path');
    const crypto = require('crypto');
    const dir = process.env.QQ_VOICE_DIR || '/bncr/BncrData/temp_images';
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-qq-voice.wav`);
    fs.writeFileSync(file, Buffer.from(base64, 'base64'));
    msgInfo._voiceWav = file;
    return true;
  } catch (e) {
    console.log('qq:保存语音的 WAV 失败', (e && e.message) || e);
    return false;
  }
}

/* 配置构造器 */
const jsonSchema = BncrCreateSchema.object({
  enable: BncrCreateSchema.boolean().setTitle('是否开启适配器').setDescription(`设置为关则不加载该适配器`).setDefault(false),
  mode: BncrCreateSchema.string()
    .setTitle('适配器模式')
    .setDescription([
      `ws：QQ 机器人端（OneBot / NotRainMeow）用“WebSocket 反向客户端”主动连到无界，地址填 ws://<无界IP>:9090/api/bot/qqws —— 推荐`,
      `http：由无界主动请求 QQ 机器人端的 HTTP 接口，需要无界能访问到对方，并填写下面的 http交互发送地址`
    ].join('\n'))
    .setEnum(['ws', 'http'])
    .setEnumNames(['ws（反向 WebSocket，推荐）', 'http（无界主动请求对方）'])
    .setDefault('ws'),
  wsAccessToken: BncrCreateSchema.string()
    .setTitle('鉴权令牌')
    .setDescription([
      `ws 模式下强烈建议填写：与 QQ 机器人端的“鉴权令牌”保持一致（NotRainMeow 在「WebSocket 反向客户端」里填写）。`,
      `对方连接时必须携带该令牌，否则立即断开；留空 = 不校验，任何能访问到无界 9090 端口的程序都能冒充 QQ 机器人收发消息。`,
      `修改后立即生效（对新连接起作用），无需重启。`
    ].join('\n'))
    .setDefault(''),
  sendUrl: BncrCreateSchema.string()
    .setTitle('http交互发送地址')
    .setDescription(`仅 http 模式使用：QQ 机器人端的 HTTP 接口地址，例如 http://192.168.1.10:3000\n无界的上报地址为 http://<无界IP>:9090/api/bot/qqHttp`)
    .setDefault('http://192.168.31.192:9696'),
  convertVoice: BncrCreateSchema.boolean()
    .setTitle('语音转 WAV')
    .setDescription([
      `收到 QQ 语音时让 QQ 机器人端顺带转出一份 WAV，挂在消息的 _voiceWav 上，`,
      `供转发插件发到微信等不支持 QQ 语音格式的平台；不往其它平台转发语音可以关闭。`
    ].join('\n'))
    .setDefault(true),
});

/* 配置管理器 */
const ConfigDB = new BncrPluginConfig(jsonSchema);

module.exports = async () => {
  await ConfigDB.get();
  /* 如果用户未配置,userConfig则为空对象{} */
  if (!Object.keys(ConfigDB.userConfig).length) {
    sysMethod.startOutLogs('未配置qq适配器,退出.');
    return;
  }
  if (!ConfigDB?.userConfig?.enable) return sysMethod.startOutLogs('未启用外置qq 退出.');

  // 旧版本把令牌写在文件里：首次加载时迁入配置，之后以配置界面里的“鉴权令牌”为准
  if (!String(ConfigDB.userConfig.wsAccessToken || '').trim() && WS_ACCESS_TOKEN) {
    ConfigDB.userConfig.wsAccessToken = WS_ACCESS_TOKEN;
    if (typeof ConfigDB.set === 'function') {
      ConfigDB.set();
      console.log('qq:已把文件里的鉴权令牌迁入适配器配置，之后请在配置界面的“鉴权令牌”里修改');
    } else {
      console.log('qq:当前 Bncr 版本不支持保存配置（ConfigDB.set），鉴权令牌仍以文件里的常量为准');
    }
  }

  let qq = new Adapter('qq');
  if (ConfigDB.userConfig.mode === 'ws') await ws(qq);
  else if (ConfigDB.userConfig.mode === 'http') await http(qq);
  return qq;
};

async function ws(qq) {
  const events = require('events');
  const eventS = new events.EventEmitter();
  const { randomUUID } = require('crypto');
  const listArr = [];
  // 当前承载发送的连接：以最后一个通过鉴权的连接为准（OneBot 重连后会换上新连接）
  let activeWs = null;

  /* 还没有 OneBot 连接、或连接已断开时的发送方法：立即返回失败并说明原因，不让调用方干等 60 秒超时 */
  function setSendChannel(reason) {
      qq.reply = async function (replyInfo) {
          console.log(`qq:无法发送，${reason}`, `type=${replyInfo?.type || 'text'}`);
          return '';
      };
      qq.push = async function (replyInfo) {
          return await this.reply(replyInfo);
      };
  }
  setSendChannel('OneBot 尚未连接');

  /* 调用 OneBot 接口并等待响应（走当前连接，带 echo）；失败、超时或没有连接时得到 null */
  function callApi(action, params = {}, timeoutMs = 8000) {
      return new Promise(resolve => {
          if (!activeWs) return resolve(null);
          const uuid = randomUUID();
          listArr.push({ uuid, eventS, action, api: true });
          const timer = setTimeout(() => {
              delListens(uuid);
              resolve(null);
          }, timeoutMs);
          eventS.once(uuid, res => {
              clearTimeout(timer);
              delListens(uuid);
              resolve(res);
          });
          try {
              activeWs.send(JSON.stringify({ action, params, echo: uuid }));
          } catch (e) {
              clearTimeout(timer);
              delListens(uuid);
              resolve(null);
          }
      });
  }
  // 插件等外部代码需要查 OneBot 时可用（如取合并转发内容）
  qq.Bridge = { callApi };

  /* ws监听地址  ws://192.168.31.192:9090/api/qq/qqws */
  router.ws('/api/bot/qqws', (ws, req) => {
      // 鉴权：未携带正确令牌的连接立即断开，不注册任何收发处理
      const providedToken = extractAccessToken(ws, req);
      const clientIp = req?.socket?.remoteAddress || ws?._socket?.remoteAddress || '';
      const token = expectedToken();
      if (token) {
          if (!tokenMatches(providedToken, token)) {
              console.log(`qq:拒绝未授权的WebSocket连接 ${clientIp}（${providedToken ? '令牌错误' : '未携带令牌'}）`);
              try {
                  ws.close(4001, 'unauthorized');
              } catch (e) {
                  // 连接可能已经断开
              }
              return;
          }
          console.log(`qq:OneBot连接已通过鉴权 ${clientIp}`);
      } else {
          console.log(`qq:未启用鉴权（适配器配置里的“鉴权令牌”为空，任何客户端都能连接）${clientIp} 握手请求${req ? '可用' : '不可用'}，${providedToken ? '携带了令牌' : '未携带令牌'}`);
      }

      if (activeWs && activeWs !== ws) console.log('qq:OneBot 重新连接，发送通道切换到新连接', clientIp);
      activeWs = ws;
      ws.on('close', () => {
          // 只有“当前连接”断开才切回未连接状态；已被替换的旧连接断开不影响新连接
          if (activeWs === ws) {
              activeWs = null;
              setSendChannel('OneBot 连接已断开');
          }
          console.log('qq:OneBot 连接关闭', clientIp);
      });
      ws.on('error', err => console.log('qq:OneBot WebSocket 连接错误', clientIp, String((err && err.message) || err)));

      ws.on('message', msg => {
          let body;
          try {
              body = JSON.parse(msg);
          } catch (e) {
              // 非法帧只记日志，不能让异常冒泡拖垮整个进程
              return console.log('qq:收到无法解析的ws数据', String(msg).substring(0, 200));
          }
          /* 拒绝心跳链接消息 */
          // console.log('收到ws请求', body);
          if (!body || body.post_type === 'meta_event') return;
          // console.log('收到ws请求', body);
          if (body.echo) {
              for (const e of listArr) {
                  if (body.echo !== e.uuid) continue;
                  const data = body.data && typeof body.data === 'object' ? body.data : {};
                  const ok = body.status && body.status === 'ok';
                  // 插件发起的接口调用：把整个响应体交回去
                  if (e.api) return e.eventS.emit(e.uuid, ok ? body : null);
                  if (ok && data.message_id != null)
                      return e.eventS.emit(e.uuid, String(data.message_id));
                  // 文件上传接口（upload_private_file / upload_group_file）成功时不返回 message_id，只有 file_id
                  if (ok && e.action && e.action !== 'send_msg')
                      return e.eventS.emit(e.uuid, data.file_id != null ? String(data.file_id) : 'ok');
                  // OneBot 返回失败时留一条可见日志，方便排查（如图片地址过期、文件读不到）
                  console.log('qq:发送失败', JSON.stringify({
                      status: body.status,
                      retcode: body.retcode,
                      message: body.message || body.wording || ''
                  }).substring(0, 300));
                  return e.eventS.emit(e.uuid, '');
              }
          }
          /* 不是消息退出 */
          if (!body.post_type || body.post_type !== 'message') return;
          let msgInfo = {
              userId: String(body.sender?.user_id ?? ''),
              userName: body.sender?.nickname || '',
              groupId: body.group_id ? body.group_id + '' : '0',
              groupName: body.group_name || '',
              msg: body.raw_message || '',
              msgId: String(body.message_id ?? ''),
          };
          // console.log('最终消息：', msgInfo);
          // 合并转发的聊天记录只有一个资源 ID：先向 OneBot 取出里面的消息（挂在 msgInfo._forward 上）再交给插件；取不到也照常交给插件
          // 语音：让 OneBot 转出一份 WAV（挂在 msgInfo._voiceWav 上），转发到微信等平台时用；取不到也照常交给插件
          const forwardId = (/\[CQ:forward,id=([^\],\s]+)[^\]]*\]/i.exec(msgInfo.msg) || [])[1] || '';
          const recordId = recordIdOf(msgInfo.msg);
          const tasks = [];
          if (forwardId) {
              tasks.push(callApi('get_forward_msg', { id: forwardId }).then(res => {
                  const data = res && res.data;
                  const messages = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : null);
                  if (messages && messages.length) msgInfo._forward = messages;
              }));
          }
          if (recordId && voiceWavWanted()) {
              tasks.push(callApi('get_record', { file: recordId, out_format: 'wav' }, 15000).then(res => saveVoiceWav(res, msgInfo)).catch(() => false));
          }
          const deliver = () => {
              try {
                  qq.receive(msgInfo);
              } catch (e) {
                  console.error('qq:处理消息异常', e);
              }
          };
          if (!tasks.length) return deliver();
          return Promise.all(tasks).then(deliver, deliver);
      });

      /* 发送消息方法 */
      qq.reply = async function (replyInfo) {
          try {
              let uuid = randomUUID();
              // 文件不能塞进消息段，走 OneBot 的文件上传接口：私聊 upload_private_file / 群 upload_group_file
              const isFile = replyInfo.type === 'file';
              let body = {
                  action: isFile ? (+replyInfo.groupId ? 'upload_group_file' : 'upload_private_file') : 'send_msg',
                  params: {},
                  echo: uuid,
              };
              +replyInfo.groupId
                  ? (body.params.group_id = replyInfo.groupId)
                  : (body.params.user_id = replyInfo.userId);
              // 媒体地址优先取 path，其次 url，最后 msg（兼容只在 msg 里放地址的写法）；未填 type 按文字处理
              const type = replyInfo.type || 'text';
              const media = replyInfo.path || replyInfo.url || replyInfo.msg;
              if (type === 'text' || type === 'data') {
                  // data：把 msg 当作现成的 CQ 码原样发送（官方 1.0.1 的写法），与文字相同
                  body.params.message = replyInfo.msg;
              } else if (type === 'image') {
                  body.params.message = `[CQ:image,file=${media}]`;
              } else if (type === 'video') {
                  body.params.message = `[CQ:video,file=${media}]`;
              } else if (type === 'voice' || type === 'audio') {
                  body.params.message = `[CQ:record,file=${media}]`;
              } else if (type === 'music') {
                  // 自定义音乐卡片（官方 1.0.1 已有）：音频地址取 path / url；title / image / description 原样带上
                  body.params.message = [{
                      type: 'music',
                      data: { type: 'custom', url: replyInfo.url || media, audio: media, title: replyInfo.title, image: replyInfo.image, content: replyInfo.description }
                  }];
              } else if (type === 'file') {
                  // 文件名取 title，没给就按时间起一个
                  body.params.name = String(replyInfo.title || '').trim() || `file-${Date.now()}`;
                  body.params.file = media;
              } else {
                  console.log('qq:不支持的消息类型', type);
                  return '';
              }
              // console.log('推送消息运行了', body);
              ws.send(JSON.stringify(body));
              return new Promise((resolve, reject) => {
                  listArr.push({ uuid, eventS, action: body.action });
                  let timeoutID = setTimeout(() => {
                      delListens(uuid);
                      console.log('qq:发送超时，60秒内未收到OneBot响应', `type=${type}`);
                      eventS.emit(uuid, '');
                  }, 60 * 1000);
                  eventS.once(uuid, res => {
                      try {
                          delListens(uuid);
                          clearTimeout(timeoutID);
                          resolve(res || '');
                      } catch (e) {
                          console.error(e);
                          resolve('');
                      }
                  });
              });
          } catch (e) {
              // 连接刚好断开等异常：必须返回空字符串，返回 undefined 会被调用方当成发送成功
              console.error('qq:发送消息失败', (e && e.message) || e);
              return '';
          }
      };

      /* 推送消息 */
      qq.push = async function (replyInfo) {
          // console.log('replyInfo', replyInfo);
          return await this.reply(replyInfo);
      };

      /* 注入删除消息方法 */
      qq.delMsg = async function (argsArr) {
          try {
              argsArr.forEach(e => {
                  if (typeof e !== 'string' && typeof e !== 'number') return false;
                  ws.send(
                      JSON.stringify({
                          action: 'delete_msg',
                          params: { message_id: e },
                      })
                  );
              });
              return true;
          } catch (e) {
              console.log('qq撤回消息异常', e);
              return false;
          }
      };
  });

  /**向/api/系统路由中添加路由 */
  router.get('/api/bot/qqws', (req, res) =>
      res.send({ msg: '这是Bncr 外置qq Api接口，你的get请求测试正常~，请用ws交互数据' })
  );
  router.post('/api/bot/qqws', async (req, res) =>
      res.send({ msg: '这是Bncr 外置qq Api接口，你的post请求测试正常~，请用ws交互数据' })
  );

  function delListens(id) {
      listArr.forEach((e, i) => e.uuid === id && listArr.splice(i, 1));
  }
}

async function http(qq) {
  const request = require('util').promisify(require('request'));
  /* 上报地址（gocq监听地址） */
  let senderUrl = ConfigDB?.userConfig?.sendUrl;
  if (!senderUrl) {
      console.log('qq:配置文件未设置sendUrl');
      qq = null;
      return;
  }

  /* 接受消息地址为： http://bncrip:9090/api/bot/qqHttp */
  router.post('/api/bot/qqHttp', async (req, res) => {
      // 鉴权：与 ws 模式使用同一个令牌
      if (expectedToken() && !tokenMatches(extractAccessToken(null, req), expectedToken())) {
          console.log('qq:拒绝未授权的HTTP上报');
          return res.send({ status: 'failed', retcode: 1403, message: 'unauthorized' });
      }
      res.send('ok');
      const body = req.body;
      // console.log('req', req.body);
      /* 心跳消息退出 */
      if (body.post_type === 'meta_event') return;
      // console.log('收到qqHttp请求', body);
      /* 不是消息退出 */
      if (!body.post_type || body.post_type !== 'message') return;
      let msgInfo = {
          userId: String(body.sender?.user_id ?? ''),
          userName: body.sender?.nickname || '',
          groupId: body.group_id ? body.group_id + '' : '0',
          groupName: body.group_name || '',
          msg: body['raw_message'] || '',
          msgId: String(body.message_id ?? ''),
      };
          try {
              // 合并转发的聊天记录只有一个资源 ID：先向 OneBot 取出里面的消息（挂在 msgInfo._forward 上）再交给插件；取不到也照常交给插件
              const forwardId = (/\[CQ:forward,id=([^\],\s]+)[^\]]*\]/i.exec(msgInfo.msg) || [])[1] || '';
              if (forwardId) {
                  let res = null;
                  try { res = await requestPost('/get_forward_msg', { id: forwardId }); } catch (e) { res = null; }
                  const data = res && res.data;
                  const messages = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : null);
                  if (messages && messages.length) msgInfo._forward = messages;
              }
              // 语音：让 OneBot 转出一份 WAV（挂在 msgInfo._voiceWav 上），转发到微信等平台时用
              const recordId = recordIdOf(msgInfo.msg);
              if (recordId && voiceWavWanted()) {
                  let res = null;
                  try { res = await requestPost('/get_record', { file: recordId, out_format: 'wav' }); } catch (e) { res = null; }
                  saveVoiceWav(res, msgInfo);
              }
              qq.receive(msgInfo);
          } catch (e) {
          console.error('qq:处理消息异常', e);
      }
  });

  /**向/api/系统路由中添加路由 */
  router.get('/api/bot/qqHttp', (req, res) =>
      res.send({ msg: '这是Bncr 外置qq Api接口，你的get请求测试正常~，请用ws交互数据' })
  );
  router.post('/api/bot/qqHttp', async (req, res) =>
      res.send({ msg: '这是Bncr 外置qq Api接口，你的post请求测试正常~，请用ws交互数据' })
  );

  /* 回复 */
  qq.reply = async function (replyInfo) {
      try {
          let action = '/send_msg',
              body = {};
          +replyInfo.groupId ? (body['group_id'] = replyInfo.groupId) : (body['user_id'] = replyInfo.userId);
          // 与 ws 模式保持一致：未填 type 按文字处理，媒体地址优先取 path，其次 url，最后 msg
          const type = replyInfo.type || 'text';
          const media = replyInfo.path || replyInfo.url || replyInfo.msg;
          if (type === 'text' || type === 'data') {
              // data：把 msg 当作现成的 CQ 码原样发送，与文字相同
              body.message = replyInfo.msg;
          } else if (type === 'image') {
              body.message = `[CQ:image,file=${media}]`;
          } else if (type === 'video') {
              body.message = `[CQ:video,file=${media}]`;
          } else if (type === 'audio' || type === 'voice') {
              body.message = `[CQ:record,file=${media}]`;
          } else if (type === 'music') {
              // 自定义音乐卡片：音频地址取 path / url；title / image / description 原样带上
              body.message = [{
                  type: 'music',
                  data: { type: 'custom', url: replyInfo.url || media, audio: media, title: replyInfo.title, image: replyInfo.image, content: replyInfo.description }
              }];
          } else if (type === 'file') {
              // 文件不能塞进消息段，走 OneBot 的文件上传接口；文件名取 title，没给就按时间起一个
              action = +replyInfo.groupId ? '/upload_group_file' : '/upload_private_file';
              body.name = String(replyInfo.title || '').trim() || `file-${Date.now()}`;
              body.file = media;
          } else {
              console.log('qq:不支持的消息类型', type);
              return '';
          }
          let sendRes = await requestPost(action, body);
          // 失败一律返回空字符串：以前返回 '0'，会被调用方当成成功
          if (!sendRes) return '';
          if (sendRes.status && sendRes.status !== 'ok') {
              // OneBot 返回失败时留一条可见日志，方便排查（如图片地址过期、文件读不到）
              console.log('qq:发送失败', JSON.stringify({
                  status: sendRes.status,
                  retcode: sendRes.retcode,
                  message: sendRes.message || sendRes.wording || ''
              }).substring(0, 300));
              return '';
          }
          // 标准 OneBot v11 HTTP 响应把 message_id 放在 data 里，兼容个别实现在顶层返回
          const messageId = sendRes.data?.message_id ?? sendRes.message_id;
          if (messageId != null) return String(messageId);
          // 文件上传接口成功时不返回 message_id，只有 file_id
          return sendRes.data?.file_id != null ? String(sendRes.data.file_id) : '';
      } catch (e) {
          console.error('qq:发送消息失败', (e && e.message) || e);
          return '';
      }
  };
  /* 推送消息 */
  qq.push = async function (replyInfo) {
      return await this.reply(replyInfo);
  };

  /* 注入删除消息方法 */
  qq.delMsg = async function (argsArr) {
      try {
          argsArr.forEach(e => {
              if (typeof e === 'string' || typeof e === 'number') {
                  requestPost('/delete_msg', { message_id: e });
              }
          });
          return true;
      } catch (e) {
          console.log('qq撤回消息异常', e);
          return false;
      }
  };

  /* 请求 */
  async function requestPost(action, body) {
      return (
          await request({
              url: senderUrl + action,
              method: 'post',
              headers: { 'Content-Type': 'application/json' },
              body: body,
              json: true,
          })
      ).body;
  }
}
