/* eslint-disable */
/**
 * desk-v1 · pdd-web 页面 hook v1
 * 注入目标：mms.pinduoduo.com/chat-merchant（拼多多商家聊天页）
 *
 * 设计原则（继承既有实现的已验证结论，修掉「页面重载重放历史」缺陷）：
 *  1) 不逆向任何平台签名。发送主通道是页面 UI 注入（写输入框 + 点发送 / 回车），
 *     anti-content 只做「观测 + 最近 6 秒缓存」，用于诊断与页面上下文内的降级请求。
 *  2) 采集双源：WebSocket 帧解析（结构化）+ DOM 兜底扫描（最可靠）。
 *  3) 队列三表：pendingByUid（待消费）/ sentByUid（卖家已发）/ claimedRows（已取走未确认）。
 *     取走失败可归还（releasePendingClaim），成功 discardClaim。
 *  4) self-send 8 秒 TTL：自己发出的文本回环成买家消息时丢弃。
 *  5) 持久化水位（本版新增）：按 uid 保存 {maxTs, 最近 msgId 集合} 到 localStorage。
 *     页面重载后，DOM/store 里的历史消息命中水位直接丢弃，不再整体重放进 pending。
 *  6) 任何异常只写 lastError，不抛到页面执行栈。
 *  7) 只读事件通道 drainEvents：环形缓冲 500 条、eventSeq 单调递增，
 *     与抖店 bridge 同语义（system/重复/回放/self-echo 不入），供消息监控实时打日志。
 *
 * 对外对象：window.__pddWeb
 * 版本标记：window.__PDD_WEB_VER = VER
 */
(function () {
  'use strict';

  var VER = 19;
  var reviewPageId=Date.now().toString(36)+Math.random().toString(36).slice(2);
  window.__PDD_WEB_VER = VER;

  var PREV = window.__pddWeb;
  if (PREV && PREV.ver === VER) return;
  if (PREV && typeof PREV.dispose === 'function') {
    try {
      PREV.dispose();
    } catch (e) {}
  }

  var LOG_PREFIX = '%c[PDD-WEB]';
  var LOG_STYLE = 'color:#00a6ff;font-weight:600';
  var CONF = {
    antiTtlMs: 6000,
    selfSendTtlMs: 8000,
    textDedupeMs: 180000,
    crossDedupeMs: 20000,
    replaySlackMs: 60000,
    bootstrapGraceMs: 60000,
    seenMax: 2000,
    watermarkMaxIds: 300,
    eventsMax: 500,
    eventsReturnMax: 200,
    pollMs: 1200,
    scanThrottleMs: 800,
    sendConfirmMs: 2000,
    mediaConfirmMs: 5000,
    pendingTailMax: 30,
    sentTailMax: 50,
    merchantSentMax: 200,
  };
  var WM_KEY = '__pdd_web_hook_watermark_v1';

  var state = {
    ver: VER,
    activeUid: '',
    selfUid: '',
    storeOk: false,
    convCache: [],
    events: [],
    eventSeq: 0,
    pendingByUid: new Map(),
    recentBuyerCards: new Map(),
    claimedRows: new Map(),
    sentByUid: new Map(),
    merchantSent: [],
    seen: new Map(),
    seenText: new Map(),
    seenTextAny: new Map(),
    csReplies: new Map(),
    selfSends: [],
    lastEcho: null,
    watermarks: new Map(),
    wmPersistTimer: null,
    anti: { value: '', at: 0, path: '' },
    sockets: [],
    aiEnabled: true,
    eventHandlers: [],
    logs: [],
    timers: [],
    lastError: '',
    bootAt: Date.now(),
    stats: {
      frames: 0,
      ingested: 0,
      watermarked: 0,
      replayed: 0,
      domScans: 0,
      domNodes: 0,
      domLeaf: 0,
      domSeen: 0,
      domNoUid: 0,
      domUidConflict: 0,
      domIdentityBlocked: 0,
      storeHits: 0,
      storeMiss: 0,
      storeConvs: 0,
      storeMsgs: 0,
      bubbleNodes: 0,
      sends: 0,
      startedAt: Date.now(),
    },
  };

  function log() {
    try {
      var args = Array.prototype.slice.call(arguments);
      var line = args.map(function (a) { return String(a); }).join(' ');
      state.logs.push(line);
      if (state.logs.length > 200) state.logs.splice(0, state.logs.length - 200);
      args.unshift(LOG_PREFIX, LOG_STYLE);
      console.log.apply(console, args);
    } catch (e) {}
  }

  function warn() {
    try {
      var args = Array.prototype.slice.call(arguments);
      var line = args.map(function (a) { return String(a); }).join(' ');
      state.logs.push('WARN ' + line);
      if (state.logs.length > 200) state.logs.splice(0, state.logs.length - 200);
      args.unshift('%c[PDD-WEB]', 'color:#ff9f0a;font-weight:600');
      console.warn.apply(console, args);
    } catch (e) {}
  }

  function fail(where, err) {
    var msg = (err && (err.stack || err.message)) || String(err);
    state.lastError = where + ': ' + msg;
    warn(where, msg);
  }

  /* ------------------------------------------------------------------ *
   * 基础工具
   * ------------------------------------------------------------------ */
  function nowSec() {
    return Math.floor(Date.now() / 1000);
  }
  function sleep(ms) {
    return new Promise(function (r) {
      setTimeout(r, ms);
    });
  }
  function hash32(str) {
    var h = 5381;
    var s = String(str || '');
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  function trimStr(v, max) {
    var s = String(v == null ? '' : v).trim();
    return max ? s.slice(0, max) : s;
  }
  function emptyRow() {
    return { uid: '', username: '', goodsId: '', goodsTitle: '', orderId: '', orderStatus: '', messages: [] };
  }
  function addTimer(fn, ms) {
    var t = setInterval(fn, ms);
    state.timers.push(t);
    return t;
  }
  function emit(kind, data) {
    try {
      window.postMessage({ __pddWeb: 1, kind: kind, data: data }, '*');
    } catch (e) {}
    for (var i = 0; i < state.eventHandlers.length; i++) {
      try {
        state.eventHandlers[i]({ kind: kind, data: data });
      } catch (e) {
        fail('emit.handler', e);
      }
    }
  }
  function markSeen(key) {
    if (!key) return false;
    if (state.seen.has(key)) return true;
    state.seen.set(key, Date.now());
    if (state.seen.size > CONF.seenMax) {
      var drop = state.seen.size - CONF.seenMax;
      var it = state.seen.keys();
      while (drop-- > 0) {
        var k = it.next();
        if (k.done) break;
        state.seen.delete(k.value);
      }
    }
    return false;
  }
  function hasNativeMessageId(id) {
    var text = trimStr(id);
    if (!text) return false;
    // h-/st:/dom: 是本 hook 在缺少平台 ID 时的本地指纹，不构成跨卡独立证据。
    return text.indexOf('h-') !== 0 && text.indexOf('st:') !== 0 && text.indexOf('dom:') !== 0;
  }
  function trimMap(map) {
    if (map.size <= CONF.seenMax) return;
    var drop = map.size - CONF.seenMax;
    var it = map.keys();
    while (drop-- > 0) {
      var k = it.next();
      if (k.done) break;
      map.delete(k.value);
    }
  }

  /* ------------------------------------------------------------------ *
   * 持久化水位：按 uid 记住「已处理到这里」
   * ------------------------------------------------------------------ */
  function wmStorage() {
    try {
      if (window.localStorage) return window.localStorage;
    } catch (e) {}
    try {
      if (window.sessionStorage) return window.sessionStorage;
    } catch (e2) {}
    return null;
  }
  function loadWatermarks() {
    var st = wmStorage();
    if (!st) return;
    try {
      var raw = st.getItem(WM_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      var uids = data && data.uids;
      if (!uids || typeof uids !== 'object') return;
      Object.keys(uids).forEach(function (uid) {
        var v = uids[uid];
        if (!v) return;
        state.watermarks.set(uid, {
          ts: Number(v.ts) || 0,
          ids: Array.isArray(v.ids) ? v.ids.slice(-CONF.watermarkMaxIds) : [],
          at: Number(v.at) || 0,
        });
      });
    } catch (e) {
      fail('loadWatermarks', e);
    }
  }
  function scheduleWmPersist() {
    if (state.wmPersistTimer) return;
    state.wmPersistTimer = setTimeout(function () {
      state.wmPersistTimer = null;
      var st = wmStorage();
      if (!st) return;
      try {
        var uids = {};
        state.watermarks.forEach(function (wm, uid) {
          uids[uid] = { ts: wm.ts, ids: wm.ids.slice(-CONF.watermarkMaxIds), at: wm.at };
        });
        st.setItem(WM_KEY, JSON.stringify({ v: 1, savedAt: Date.now(), uids: uids }));
      } catch (e) {
        fail('persistWatermarks', e);
      }
    }, 250);
  }
  function noteWatermark(uid, m) {
    if (!uid || !m) return;
    var wm = state.watermarks.get(uid);
    if (!wm) {
      wm = { ts: 0, ids: [], at: 0 };
      state.watermarks.set(uid, wm);
    }
    if (m.ts && m.ts > wm.ts) wm.ts = m.ts;
    if (m.msgId && wm.ids.indexOf(m.msgId) < 0) {
      wm.ids.push(m.msgId);
      if (wm.ids.length > CONF.watermarkMaxIds) wm.ids = wm.ids.slice(-CONF.watermarkMaxIds);
    }
    wm.at = Date.now();
    state.stats.watermarked++;
    scheduleWmPersist();
  }
  function isReplayByWatermark(uid, m) {
    var wm = state.watermarks.get(uid);
    if (!wm) return false;
    if (m.msgId && wm.ids.indexOf(m.msgId) >= 0) return true;
    // 没有时间的历史 DOM 一律视为旧消息
    if (!m.ts) return true;
    // 明显早于水位的，视为历史回放（留 60s 容忍时钟偏差/乱序）
    if (wm.ts && m.ts < wm.ts - CONF.replaySlackMs) return true;
    return false;
  }
  function isBootstrapHistory(uid, m) {
    // 首次注入（没有该 uid 的水位）时，只收「最近的新消息」；
    // 明显早于本次注入时间的 DOM/store 历史只用来打水位，不进 pending。
    if (state.watermarks.has(uid)) return false;
    if (!m.ts) return true;
    return m.ts < state.bootAt - CONF.bootstrapGraceMs;
  }
  function absorb(uid, m) {
    markSeen(m.msgId);
    noteWatermark(uid, m);
  }

  /* ------------------------------------------------------------------ *
   * self-send 8s TTL
   * ------------------------------------------------------------------ */
  function noteSelfSend(uid, content) {
    var now = Date.now();
    state.selfSends = state.selfSends.filter(function (r) {
      return now - r.ts < CONF.selfSendTtlMs;
    });
    state.selfSends.push({ uid: normUid(uid || ''), text: trimStr(content, 500), ts: now });
    if (state.selfSends.length > 50) state.selfSends = state.selfSends.slice(-50);
  }
  function isSelfEcho(uid, m) {
    if (!m || !m.content) return false;
    var now = Date.now();
    state.selfSends = state.selfSends.filter(function (r) {
      return now - r.ts < CONF.selfSendTtlMs;
    });
    var text = trimStr(m.content, 500);
    var key = normUid(uid || '');
    for (var i = state.selfSends.length - 1; i >= 0; i--) {
      var r = state.selfSends[i];
      if (r.text !== text) continue;
      if (r.uid && key && r.uid !== key) continue;
      return true;
    }
    return false;
  }

  /* ------------------------------------------------------------------ *
   * 方向 / 类型判定
   * ------------------------------------------------------------------ */
  function roleToFrom(role) {
    var r = trimStr(role).toLowerCase();
    if (!r) return '';
    if (/system|notice|系统/.test(r)) return 'system';
    if (/^(mall_cs|mall|merchant|seller|shop|cs|kefu|客服|商家)$/.test(r)) return 'seller';
    if (/^(user|buyer|consumer|customer|买家|顾客)$/.test(r)) return 'buyer';
    return '';
  }
  function typeFromNumber(v) {
    var n = Number(v);
    if (!isFinite(n)) return '';
    // 拼多多 WS 消息类型：1 文本、2/8 图片、3 视频、4/5 商品订单卡、6 语音、7 表情
    if (n === 1) return 'text';
    if (n === 2 || n === 8) return 'image';
    if (n === 3) return 'video';
    if (n === 4 || n === 5) return 'card';
    if (n === 6) return 'unknown';
    if (n === 7) return 'text';
    return '';
  }
  function typeFromContent(text) {
    var s = trimStr(text);
    if (!s) return 'unknown';
    if (/^https?:\/\/\S+\.(png|jpe?g|webp|gif|bmp)(\?\S*)?$/i.test(s)) return 'image';
    if (/^https?:\/\/\S+\.(mp4|mov|m3u8)(\?\S*)?$/i.test(s)) return 'video';
    return 'text';
  }
  function extractContent(node) {
    var c = node.content;
    if (c === undefined) c = node.message;
    if (c === undefined) c = node.msg;
    if (c === undefined) c = node.data;
    if (c && typeof c === 'object') {
      var url = c.url || c.image_url || c.img_url || c.imageUrl || c.video_url;
      if (url) return { type: typeFromContent(url), content: String(url) };
      if (c.text != null) return { type: 'text', content: trimStr(c.text) };
      if (c.title || c.goods_name || c.goodsName)
        return { type: 'card', content: trimStr(c.title || c.goods_name || c.goodsName) };
      return { type: 'unknown', content: '' };
    }
    var s = trimStr(c);
    var declared = typeFromNumber(node.type !== undefined ? node.type : node.msg_type);
    var guessed = typeFromContent(s);
    return { type: declared && declared !== 'text' ? declared : guessed, content: s };
  }

  function nestedObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  }
  // 新增卡片路径只接受页面实际给出的安全原始类型。顶层旧字段仍走原 trimStr
  // 契约（历史测试和旧页面可能使用非纯数字键），不能因新校验倒退。
  function explicitProductId(value) {
    if (typeof value === 'number') {
      if (!(isFinite(value) && value > 0 && Math.floor(value) === value && value <= 9007199254740991))
        return '';
      value = String(value);
    }
    if (typeof value !== 'string') return '';
    var text = value.trim();
    return /^[1-9][0-9]{5,31}$/.test(text) ? text : '';
  }
  function explicitProductTitle(value) {
    return typeof value === 'string' ? trimStr(value, 200) : '';
  }
  /**
   * 当前消息自身的显式商品字段，范围固定、绝不递归：
   * - 顶层 goods_id/goodsId、goods_name/goodsName/goods_title 保留原有优先权和字符串口径；
   * - type41 只读 info.goods_info.goods_id/goods_name；
   * - type0 只读 info.goodsID/goodsName。
   * ID 与标题必须来自同一个完整来源，不能把顶层标题和嵌套 ID 拼成不存在的商品。
   * 不解析正文/URL/JSON，不调用推荐商品，也不把历史卡或联系人预览补进当前消息。
   */
  function nestedProductOf(node) {
    var out = { goodsId: '', goodsTitle: '' };
    var info = nestedObject(node && node.info);
    if (!info) return out;
    var type = Number(node.type !== undefined ? node.type : node.msg_type);
    if (type === 41) {
      var goodsInfo = nestedObject(info.goods_info);
      if (!goodsInfo) return out;
      out.goodsId = explicitProductId(goodsInfo.goods_id);
      if (out.goodsId) out.goodsTitle = explicitProductTitle(goodsInfo.goods_name);
      return out;
    }
    if (type === 0) {
      out.goodsId = explicitProductId(info.goodsID);
      if (out.goodsId) out.goodsTitle = explicitProductTitle(info.goodsName);
    }
    return out;
  }
  function productOf(node) {
    var out = { goodsId: '', goodsTitle: '', productCard: false };
    if (!node || typeof node !== 'object') return out;
    var legacyId = trimStr(node.goods_id || node.goodsId || '');
    var legacyTitle = trimStr(node.goods_name || node.goodsName || node.goods_title || '');
    if (legacyId) {
      out.goodsId = legacyId;
      out.goodsTitle = legacyTitle;
    } else {
      var nested = nestedProductOf(node);
      if (nested.goodsId) {
        out.goodsId = nested.goodsId;
        out.goodsTitle = nested.goodsTitle;
      } else {
        // 只有旧顶层标题、没有可用 ID 时保留原 legacy 展示口径；它不会被拼到另一来源 ID。
        out.goodsTitle = legacyTitle;
      }
    }
    var type = Number(node.type !== undefined ? node.type : node.msg_type);
    // 只有原始 type0/41 且最终商品 ID 为明确数字时，才把它当作可独立于占位正文的实体卡。
    out.productCard =
      (type === 0 || type === 41) && !!explicitProductId(out.goodsId);
    return out;
  }

  // 拼多多机器人也可能带 manual_reply=1、is_aut=0。沿用已实测的原生来源标志，
  // 不用正文/客服昵称猜来源，也不让买家侧同名字段影响消息方向。
  function isPlatformRobot(node) {
    if (!node) return false;
    return node.is_aut === 1 || node.is_aut === true || node.is_aut === '1' ||
      node.show_auto === true ||
      /^mall_robot_/i.test(trimStr(node.template_name)) ||
      !!(node.biz_context && typeof node.biz_context === 'object' && node.biz_context.robot_msg_id);
  }

  function nativeRole(node) {
    if (!node) return '';
    var sender = node && (node.from || node.sender) || {};
    var type = Number(node && (node.type !== undefined ? node.type : node.msg_type));
    var template = trimStr(node && node.template_name).toLowerCase();
    if ((type === 41 && template === 'user_source') ||
        (type === 31 && template === 'mall_robot_man_intervention_and_restart') ||
        platformNoticeText(extractContent(node).content)) return 'system';
    return roleToFrom(sender.role || sender.type || (node && (node.role || node.send_type)));
  }

  // 旧页面/历史只剩正文时，仅识别这两个已确认的平台模板。
  function platformNoticeText(content) {
    var text = trimStr(content).replace(/\s+/g, '');
    return /^(?:\[商品\])?\[?当前用户来自商品详情页\]?$/.test(text) ||
      /^您接待过此消费者[，,]为避免插嘴[、，,]抢答[，,]机器人已暂停接待[，,](?:(?:&gt;|>){2})?点此【立即恢复接待】(?:(?:&lt;|<){2})?$/.test(text);
  }

  function nativePlatformRobot(node) {
    if (!isPlatformRobot(node)) return false;
    var role = nativeRole(node);
    return role !== 'buyer' && role !== 'system';
  }

  function normalizeNode(node) {
    if (!node || typeof node !== 'object' || nativePlatformRobot(node)) return null;
    var from = node.from || node.sender || {};
    var to = node.to || node.receiver || {};
    var fromUid = trimStr(from.uid || node.from_uid || node.uid || '');
    var toUid = trimStr(to.uid || node.to_uid || node.uid || '');
    var dir = nativeRole(node);
    if (dir === 'system') return null;
    if (!dir) {
      if (state.selfUid && fromUid && fromUid === state.selfUid) dir = 'seller';
      else if (node.manual_reply === 1 || node.is_aut === 0) dir = 'seller';
      // 未知方向既不能默认成买家，也不能当成真正的 system：system 会正常吸收并写入
      // seen/水位，导致同一消息稍后由 Vuex 补全角色时被去重吞掉。
      else dir = 'unknown';
    }
    var uid = dir === 'seller' ? toUid : fromUid;
    if (!uid) uid = toUid || fromUid || state.activeUid || '';
    var body = extractContent(node);
    var tsRaw = node.ts !== undefined ? node.ts : node.time !== undefined ? node.time : node.create_time;
    var ts = Number(tsRaw);
    if (!isFinite(ts) || ts <= 0) ts = 0;
    if (ts > 0 && ts < 1e12) ts = ts * 1000;
    var msgId = trimStr(node.msg_id || node.msgId || node.message_id || node.id || '');
    if (!msgId) msgId = 'h-' + hash32(uid + '|' + ts + '|' + body.content);
    var product = productOf(node);
    return {
      uid: uid,
      from: dir,
      message: {
        msgId: msgId,
        from: dir,
        type: body.type,
        content: body.content,
        ts: ts,
        goodsId: product.goodsId,
        goodsTitle: product.goodsTitle,
        productCard: product.productCard,
        orderId: trimStr(node.order_id || node.orderId || ''),
      },
      username: trimStr(node.username || node.user_name || node.nickname || node.buyer_name || ''),
      goodsId: product.goodsId,
      goodsTitle: product.goodsTitle,
      productCard: product.productCard,
      orderId: trimStr(node.order_id || node.orderId || ''),
      orderStatus: trimStr(node.order_status || node.orderStatus || ''),
    };
  }

  var MSG_ID_KEYS = ['msg_id', 'msgId', 'message_id'];
  var BODY_KEYS = ['content', 'message', 'msg', 'data'];
  function looksLikeMessage(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    var hasId = false;
    for (var i = 0; i < MSG_ID_KEYS.length; i++) if (o[MSG_ID_KEYS[i]] !== undefined) hasId = true;
    var hasBody = false;
    for (var j = 0; j < BODY_KEYS.length; j++) if (o[BODY_KEYS[j]] !== undefined) hasBody = true;
    var hasFrom = o.from !== undefined || o.sender !== undefined || o.role !== undefined || o.send_type !== undefined;
    return (hasId && hasBody) || (hasBody && hasFrom);
  }

  function collectMessages(payload) {
    var queue = [payload];
    var visited = 0;
    while (queue.length && visited < 4000) {
      var cur = queue.shift();
      visited++;
      if (!cur || typeof cur !== 'object') continue;
      if (looksLikeMessage(cur)) {
        try {
          var norm = normalizeNode(cur);
          if (norm && norm.message.content &&
              (norm.from !== 'seller' || !knownPlatformRobot(norm.uid, norm.message.msgId))) {
            ingestMessage(norm);
          }
        } catch (e) {
          fail('collectMessages.normalize', e);
        }
      }
      var keys = Object.keys(cur);
      for (var i = 0; i < keys.length; i++) {
        var v = cur[keys[i]];
        if (v && typeof v === 'object') queue.push(v);
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * 采集入库
   * ------------------------------------------------------------------ */
  function rowFor(uid) {
    var row = state.pendingByUid.get(uid);
    if (row) return row;
    row = emptyRow();
    row.uid = uid;
    row.firstAt = Date.now();
    state.pendingByUid.set(uid, row);
    return row;
  }

  /**
   * 把一条「真正新进的消息」写入只读事件环形缓冲。
   * 与抖店 bridge 的事件通道语义一致：
   *  - 只有通过水位/去重/self-echo 检查、且已入队（或已计入发送台账）的消息才写入；
   *  - 系统消息、重复消息、reload 历史回放、self-echo 一律不写；
   *  - content 保留原文，最长 2000 字符；
   *  - 只读出口，不清 pending、不影响 claim/sent。
   * 页面 reload 后由新注入的 state 从 seq=1 重新开始。
   */
  function pushEvent(uid, username, m, goodsTitle, goodsId) {
    if (!uid || !m) return null;
    state.eventSeq += 1;
    var content = m.content == null ? '' : String(m.content);
    var ev = {
      seq: state.eventSeq,
      uid: String(uid),
      username: trimStr(username),
      from: m.from === 'seller' ? 'seller' : 'buyer',
      type: m.type || 'text',
      content: content.length > 2000 ? content.slice(0, 2000) : content,
      msgId: m.msgId || '',
      ts: Number(m.ts) || Date.now(),
      goodsId: trimStr(goodsId || m.goodsId),
      goodsTitle: trimStr(goodsTitle || m.goodsTitle),
    };
    state.events.push(ev);
    if (state.events.length > CONF.eventsMax) {
      state.events.splice(0, state.events.length - CONF.eventsMax);
    }
    return ev;
  }

  function ingestMessage(norm) {
    if (!norm) return;
    var uid = norm.uid;
    if (!uid) return;
    var m = norm.message;
    if (!m || !m.content) return;

    // 方向未知的帧不进入任何队列，也不写 seen/水位：稍后 store/DOM 提供明确角色时
    // 必须仍能按真实买家/卖家归属；真正的 system 提示才按历史规则吸收。
    if (m.from === 'unknown' || m.from === 'system' || platformNoticeText(m.content)) return;
    // 持久化水位：页面重载后历史消息在这里被拦住
    if (isReplayByWatermark(uid, m)) {
      state.stats.replayed++;
      absorb(uid, m);
      return;
    }
    // 首次注入时的历史基线（只打水位，不入队）
    if (isBootstrapHistory(uid, m)) {
      absorb(uid, m);
      return;
    }
    // self-send 回环
    if (isSelfEcho(uid, m)) {
      if (m.from === 'seller') {
        state.lastEcho = { uid: uid, msgId: m.msgId, text: trimStr(m.content, 2000), at: Date.now() };
      }
      absorb(uid, m);
      return;
    }
    if (markSeen(m.msgId)) {
      noteWatermark(uid, m);
      return;
    }

    // 跨通道去重：同一条消息在 store 与 DOM 里的 id 体系不同，用文本指纹兜底。
    // 但买家显式商品卡如果有平台 native ID 和商品 ID，就代表一张独立实体卡：
    // 两张不同商品卡可能共用同一占位正文（如 [乐高卡片]），不能被文本指纹吞掉。
    // 纯文字、无商品 ID 或无 native ID 的消息仍走原去重规则。
    var incomingGoodsId = trimStr(norm.goodsId || m.goodsId || '');
    var incomingGoodsTitle = incomingGoodsId
      ? trimStr(norm.goodsId ? norm.goodsTitle : m.goodsTitle)
      : trimStr(norm.goodsTitle || m.goodsTitle || '');
    var distinctProductCard =
      m.from === 'buyer' &&
      !!(norm.productCard || m.productCard) &&
      !!incomingGoodsId &&
      hasNativeMessageId(m.msgId);
    var tkey = uid + '|' + m.from + '|' + trimStr(m.content, 200);
    if (!distinctProductCard) {
      var seenAt = state.seenText.get(tkey);
      if (seenAt && Date.now() - seenAt < CONF.textDedupeMs) {
        noteWatermark(uid, m);
        return;
      }
      // 跨通道同文去重：同一句话在 store 与 DOM 里 from 可能判得不一样，20 秒内只留先到的一条
      var anyKey = uid + '|' + trimStr(m.content, 200);
      var prevAny = state.seenTextAny.get(anyKey);
      if (prevAny && prevAny.from !== m.from && Date.now() - prevAny.ts < CONF.crossDedupeMs) {
        noteWatermark(uid, m);
        return;
      }
      state.seenTextAny.set(anyKey, { ts: Date.now(), from: m.from });
      trimMap(state.seenTextAny);
    }
    state.seenText.set(tkey, Date.now());
    trimMap(state.seenText);
    state.stats.ingested++;

    var row;
    if (m.from === 'seller') {
      var list = state.sentByUid.get(uid) || [];
      list.push(m);
      if (list.length > CONF.sentTailMax) list = list.slice(-CONF.sentTailMax);
      state.sentByUid.set(uid, list);
      state.merchantSent.push({ uid: uid, message: m, ts: Date.now() });
      if (state.merchantSent.length > CONF.merchantSentMax)
        state.merchantSent.splice(0, state.merchantSent.length - CONF.merchantSentMax);
      state.csReplies.set(uid, Date.now());
      row = state.pendingByUid.get(uid);
      if (row) row.selfRepliedAt = Date.now();
      noteWatermark(uid, m);
      pushEvent(uid, norm.username, m, norm.goodsTitle, norm.goodsId);
      emit('message', { uid: uid, message: m });
      return;
    }

    // Retain the latest verified buyer card across reply batches in this conversation.
    if (distinctProductCard && m.ts) {
      var previousCard = state.recentBuyerCards.get(uid);
      if (!previousCard || m.ts > previousCard.ts) {
        state.recentBuyerCards.set(uid, { id: incomingGoodsId, title: incomingGoodsTitle, ts: m.ts });
        trimMap(state.recentBuyerCards);
      } else if (m.ts === previousCard.ts && previousCard.id !== incomingGoodsId) {
        state.recentBuyerCards.set(uid, { id: '', title: '', ts: m.ts });
      }
    }
    row = rowFor(uid);
    // Product identity belongs to the buyer conversation, independent of wording.
    if (!incomingGoodsId && m.type === 'text') {
      var recentCard = precedingBuyerProduct(uid, m);
      if (recentCard) {
        incomingGoodsId = recentCard.id;
        incomingGoodsTitle = recentCard.title;
      }
    }
    if (norm.username) row.username = norm.username;
    // ID 和标题按同一来源成对更新；新 ID 即使没有标题也要清掉旧标题，不能 P2+T1。
    // 只有标题没有 ID 的元数据不能覆盖已有 ID 的标题，也不能与旧 ID 拼成假商品。
    if (incomingGoodsId) {
      row.goodsId = incomingGoodsId;
      row.goodsTitle = incomingGoodsTitle;
    } else if (!row.goodsId && incomingGoodsTitle) {
      row.goodsTitle = incomingGoodsTitle;
    }
    if (norm.orderId) row.orderId = norm.orderId;
    if (norm.orderStatus) row.orderStatus = norm.orderStatus;
    if (m.orderId && !row.orderId) row.orderId = m.orderId;
    row.messages.push(m);
    if (row.messages.length > CONF.pendingTailMax) row.messages = row.messages.slice(-CONF.pendingTailMax);
    row.lastAt = Date.now();
    noteWatermark(uid, m);
    pushEvent(uid, row.username, m, row.goodsTitle, row.goodsId);
    emit('message', { uid: uid, message: m, username: row.username });
  }

  function pushSent(uid, message) {
    var u = uid || state.activeUid || '';
    if (!u) return;
    noteSelfSend(u, message.content);
    var list = state.sentByUid.get(u) || [];
    var dup = false;
    for (var i = list.length - 1; i >= 0; i--) {
      if (
        list[i].from === message.from &&
        trimStr(list[i].content, 500) === trimStr(message.content, 500) &&
        Math.abs((list[i].ts || 0) - (message.ts || 0)) < CONF.selfSendTtlMs
      ) {
        dup = true;
        break;
      }
    }
    if (!dup) list.push(message);
    if (list.length > CONF.sentTailMax) list = list.slice(-CONF.sentTailMax);
    state.sentByUid.set(u, list);
    state.merchantSent.push({ uid: u, message: message, ts: Date.now() });
    if (state.merchantSent.length > CONF.merchantSentMax)
      state.merchantSent.splice(0, state.merchantSent.length - CONF.merchantSentMax);
    state.csReplies.set(u, Date.now());
    noteWatermark(u, message);
    var row = state.pendingByUid.get(u);
    pushEvent(u, row ? row.username : '', message, row ? row.goodsTitle : '', row ? row.goodsId : '');
  }

  /* ------------------------------------------------------------------ *
   * WebSocket 帧采集
   * ------------------------------------------------------------------ */
  function decodeFrame(data) {
    try {
      if (typeof data === 'string') return data;
      if (data instanceof ArrayBuffer) return new TextDecoder('utf-8', { fatal: false }).decode(data);
      if (data && typeof data === 'object' && typeof data.text === 'function') return ''; // Blob 异步，跳过
      return '';
    } catch (e) {
      return '';
    }
  }

  function ingestFrame(data) {
    var text = decodeFrame(data);
    if (!text || text.length > 800000) return;
    state.stats.frames++;
    var payload;
    try {
      payload = JSON.parse(text);
    } catch (e) {
      return;
    }
    try {
      collectMessages(payload);
    } catch (e) {
      fail('ingestFrame', e);
    }
  }

  function hookSockets() {
    var NativeWS = window.WebSocket;
    if (!NativeWS || NativeWS.__pddWebWrapped) return;
    function HookedWebSocket(url, protocols) {
      var ws = arguments.length > 1 ? new NativeWS(url, protocols) : new NativeWS(url);
      try {
        if (!ws.__pddWebHooked) {
          ws.__pddWebHooked = true;
          state.sockets.push(ws);
          if (state.sockets.length > 8) state.sockets.splice(0, state.sockets.length - 8);
          ws.addEventListener('message', function (ev) {
            ingestFrame(ev && ev.data);
          });
        }
      } catch (e) {
        fail('hookSockets.attach', e);
      }
      return ws;
    }
    HookedWebSocket.prototype = NativeWS.prototype;
    try {
      HookedWebSocket.CONNECTING = NativeWS.CONNECTING;
      HookedWebSocket.OPEN = NativeWS.OPEN;
      HookedWebSocket.CLOSING = NativeWS.CLOSING;
      HookedWebSocket.CLOSED = NativeWS.CLOSED;
    } catch (e) {}
    HookedWebSocket.__pddWebWrapped = true;
    try {
      window.WebSocket = HookedWebSocket;
      log('WebSocket 已接管');
    } catch (e) {
      fail('hookSockets.replace', e);
    }
  }

  /* ------------------------------------------------------------------ *
   * anti-content 观测：只缓存 6 秒，不生成、不复刻签名
   * ------------------------------------------------------------------ */
  function rememberAnti(value, path) {
    var v = trimStr(value);
    if (!v || v.length < 8) return;
    state.anti = { value: v, at: Date.now(), path: trimStr(path || '') };
  }
  function pickAnti() {
    // 页面自身风控对象存在时，只读它当前产出的值（仍不伪造）
    try {
      var store = storeOf();
      var rc = window.riskControlCrawler || (store && store.state && store.state.riskControlCrawler);
      if (rc) {
        if (!state.anti.value && typeof rc.messagePack === 'function') {
          var packed = trimStr(rc.messagePack());
          if (packed && packed.length >= 8) {
            state.anti = { value: packed, at: Date.now(), path: 'riskControlCrawler.messagePack' };
          }
        }
      }
    } catch (e) {
      fail('pickAnti.crawler', e);
    }
    if (!state.anti.value) return '';
    if (Date.now() - state.anti.at > CONF.antiTtlMs) return '';
    return state.anti.value;
  }
  function headersGet(headers, name) {
    try {
      if (!headers) return '';
      if (typeof headers.get === 'function') return headers.get(name) || '';
      if (Array.isArray(headers)) {
        for (var i = 0; i < headers.length; i++) {
          if (String(headers[i][0]).toLowerCase() === name) return headers[i][1];
        }
        return '';
      }
      var keys = Object.keys(headers);
      for (var j = 0; j < keys.length; j++) {
        if (keys[j].toLowerCase() === name) return headers[keys[j]];
      }
    } catch (e) {}
    return '';
  }
  function hookNetwork() {
    var nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function' && !nativeFetch.__pddWebWrapped) {
      var wrapped = function (input, init) {
        try {
          var h = init && init.headers;
          var anti = headersGet(h, 'anti-content');
          if (anti) rememberAnti(anti, typeof input === 'string' ? input : (input && input.url) || '');
        } catch (e) {}
        return nativeFetch.apply(this, arguments);
      };
      wrapped.__pddWebWrapped = true;
      try {
        window.fetch = wrapped;
      } catch (e) {
        fail('hookNetwork.fetch', e);
      }
    }
    var XHR = window.XMLHttpRequest;
    if (XHR && XHR.prototype && !XHR.prototype.__pddWebWrapped) {
      var nativeSet = XHR.prototype.setRequestHeader;
      var nativeOpen = XHR.prototype.open;
      XHR.prototype.open = function (method, url) {
        try {
          this.__pddWebUrl = url;
        } catch (e) {}
        return nativeOpen.apply(this, arguments);
      };
      XHR.prototype.setRequestHeader = function (name, value) {
        try {
          if (String(name).toLowerCase() === 'anti-content') rememberAnti(value, this.__pddWebUrl || '');
        } catch (e) {}
        return nativeSet.apply(this, arguments);
      };
      XHR.prototype.__pddWebWrapped = true;
    }
  }

  /* ------------------------------------------------------------------ *
   * DOM 兜底采集
   * ------------------------------------------------------------------ */
  var PANEL_SELECTORS = [
    '[class*="chatMessage"]',
    '[class*="messageList"]',
    '[class*="message-list"]',
    '[class*="chatContent"]',
    '[class*="chat-content"]',
    '[class*="conversationDetail"]',
    '[class*="chatWrap"]',
    '[class*="chat-container"]',
    '#chat-container',
  ];
  var NODE_SELECTORS = '[class*="bubble"],[class*="msg"],[class*="message"],[class*="text"]';

  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }
  function findPanel() {
    for (var i = 0; i < PANEL_SELECTORS.length; i++) {
      var els = document.querySelectorAll(PANEL_SELECTORS[i]);
      for (var j = 0; j < els.length; j++) if (visible(els[j])) return els[j];
    }
    return null;
  }
  function storeSelectingUid() {
    try {
      var store = storeOf();
      return normUid(store && store.state && store.state.selectingChatUid);
    } catch (e) {}
    return '';
  }
  function storeCurrentUid() {
    try {
      var store = storeOf();
      var cur = store && store.state && store.state.currentUserInfo;
      return normUid(cur && cur.userInfo && cur.userInfo.uid);
    } catch (e) {}
    return '';
  }
  function domSelectedUid() {
    try {
      var box = document.querySelector(
        '.chat-item-box[data-random].active,.chat-item-box[data-random].selected,.chat-item-box[data-random][class*="active"]',
      );
      if (box) {
        var dr = box.getAttribute('data-random');
        if (dr) return trimStr(String(dr).split('-')[0]);
      }
    } catch (e) {}
    return '';
  }
  function resolveActiveUid() {
    try {
      var store = storeOf();
      var sel = store && store.state && store.state.selectingChatUid;
      if (sel) return normUid(sel);
      var u = new URL(location.href);
      var keys = ['uid', 'uid_enc', 'to_uid', 'targetUid'];
      for (var i = 0; i < keys.length; i++) {
        var v = u.searchParams.get(keys[i]);
        if (v) return trimStr(v);
      }
      var cur = store && store.state && store.state.currentUserInfo;
      if (cur && cur.userInfo && cur.userInfo.uid) return normUid(cur.userInfo.uid);
      var dom = domSelectedUid();
      if (dom) return dom;
    } catch (e) {}
    return state.activeUid || '';
  }
  /**
   * 消息区身份必须由选择状态、currentUserInfo 和列表实际选中项共同确认。
   * 任一已知来源不一致就返回空串（fail closed），不能把 selectingChatUid 当成
   * 「页面已经显示该买家」的证据；切换期间旧的 DOM 气泡仍可能留在页面上。
   */
  function identityUid() {
    var ids = [storeSelectingUid(), storeCurrentUid(), domSelectedUid()].filter(function (v) {
      return !!v;
    });
    if (!ids.length) return '';
    for (var i = 1; i < ids.length; i++) {
      if (ids[i] !== ids[0]) {
        state.stats.domUidConflict++;
        return '';
      }
    }
    return ids[0];
  }
  function messageListOf(conv) {
    var list = conv && Array.isArray(conv.messageList) ? conv.messageList : [];
    if (!list.length && conv && conv.lastMessage) list = [conv.lastMessage];
    return list;
  }
  function latestMessageId(list) {
    for (var i = list.length - 1; i >= 0; i--) {
      var m = list[i];
      var id = trimStr(m && (m.msg_id || m.msgId || m.message_id || ''));
      if (id) return id;
    }
    return '';
  }
  function conversationFor(uid) {
    try {
      var store = storeOf();
      if (!store) return null;
      // 原 getter 路径优先，命中即保持既有行为；不改 conversationsOf 的采集分组/提前返回。
      var convs = conversationsOf(store);
      for (var i = convs.length - 1; i >= 0; i--) {
        var conv = convs[i];
        if (conv && conv.userInfo && normUid(conv.userInfo.uid) === uid) return conv;
      }
      // 1.0.64 实店：平台机器人回复后，目标买家可能已漂移到 todayChatFilter 未参与
      // conversationFor 的原始列表。只在“原 getter 没有目标 UID”时做只读精确补查，
      // 不扩大 scanStore 的主采集范围，也不把 currentUserInfo 当成归属证据。
      var st = store.state || {};
      var lists = [st.todayChatList, st.chatList, st.searchChatList];
      var candidates = [];
      for (var l = 0; l < lists.length; l++) {
        var list = lists[l];
        if (!Array.isArray(list)) continue;
        for (var j = 0; j < list.length; j++) {
          var item = list[j];
          if (!item || !item.userInfo || normUid(item.userInfo.uid) !== uid) continue;
          if (candidates.indexOf(item) < 0) candidates.push(item);
        }
      }
      if (!candidates.length) return null;
      // 同 UID 多份副本必须证明是同一更新状态。latestID 不一致或一份有 ID、一份无 ID
      // 都返回 null，让 panelMatchesUid 继续 fail closed；不挑“最像 current”的那份。
      // latestID 相同仍要经过 current/listed ID、行 ID 和 DOM/Vuex role 全套校验。
      var latest = null;
      for (var c = 0; c < candidates.length; c++) {
        var id = latestMessageId(messageListOf(candidates[c]));
        if (c === 0) latest = id;
        else if (latest !== id) return null;
      }
      // 与原 pushConv 的 marked 优先一致；仍有同 UID 同更新状态副本时按列表顺序取首个。
      for (var m = 0; m < candidates.length; m++) {
        if (convMarked(candidates[m])) return candidates[m];
      }
      return candidates[0];
    } catch (e) {}
    return null;
  }
  function storeMessageContent(m) {
    try {
      var body = extractContent(m);
      return body && body.content ? trimStr(body.content, 500) : '';
    } catch (e) {
      return '';
    }
  }
  /**
   * 真实消息区投影（1.0.62 实店结构）：每条消息是
   * LI#middlePanel_list_<msgId>.clearfix.onemsg，方向由行内 DIV.cs-item（商家/客服）
   * 与 DIV.buyer-item（买家）标记。DIV.merchantMessage 是所有消息行共用的包裹层，
   * 不是卖家痕迹；左侧 .chat-item-box[data-random] 里的 p.chat-message-content 只是
   * 联系人预览/隐藏缓存，绝不能当消息归属证据。
   * 历史 DOM（无 middlePanel_list_ 行）才回退到 .chatMessage 内的无 ID 气泡。
   */
  function messageRows() {
    var rows = document.querySelectorAll('[id^="middlePanel_list_"]');
    if (rows.length) return Array.prototype.slice.call(rows);
    var legacy = document.querySelectorAll('.chatMessage .chat-item');
    if (!legacy.length) legacy = document.querySelectorAll('.chatMessage .chat-message-content');
    var out = [];
    for (var i = 0; i < legacy.length; i++) {
      if (legacy[i].closest && legacy[i].closest('.chat-item-box[data-random]')) continue;
      out.push(legacy[i]);
    }
    return out;
  }
  function rowMessageId(row) {
    var id = trimStr((row && row.getAttribute && row.getAttribute('id')) || '');
    return id.indexOf('middlePanel_list_') === 0 ? trimStr(id.slice('middlePanel_list_'.length)) : '';
  }
  // 新 DOM 的显式方向标记；merchantMessage 不能作为卖家证据（见上）。
  function rowDomRole(row) {
    try {
      if (!row || !row.querySelector) return '';
      if (row.querySelector('.cs-item')) return 'seller';
      if (row.querySelector('.buyer-item')) return 'buyer';
    } catch (e) {}
    return '';
  }
  // 只取已核实的正文节点；时间、昵称、机器人标签、菜单动作、卡片价格和按钮都不进入正文。
  // floor_item.text 在实店样本里与菜单项同级，未证明是正文，故不列入。
  var ROW_CONTENT_SEL = '.msg-content-box, .good-name, .msg-content .text, .msg-content .title, .msg-content .content';
  var ROW_CHROME_SEL = '.message-time,.nickname,.robot-text,.menu_item,.good-copy-btn,.btn,.avatar,button';
  function rowText(row, max) {
    var parts = [];
    try {
      var nodes = row.querySelectorAll(ROW_CONTENT_SEL);
      for (var i = 0; i < nodes.length; i++) {
        // 菜单/隐藏控件不是正文：跳过 menu/floor 项以及 display:none/hidden 的节点。
        if (nodes[i].closest && nodes[i].closest('.menu_item,.floor_item,.good-copy-btn')) continue;
        if (hiddenByStyle(nodes[i])) continue;
        if (nodes[i].querySelector(ROW_CONTENT_SEL)) continue;
        var t = trimStr(nodes[i].textContent || '');
        if (t && parts.indexOf(t) < 0) parts.push(t);
      }
      // 新 DOM 没有可核实正文节点时保持空文本（图片/卡片由 media 或权威正文处理），
      // 只有历史无 ID 面板才回退整行去装饰文本。
      if (!parts.length && !rowMessageId(row)) {
        var clone = row.cloneNode(true);
        var drop = clone.querySelectorAll(ROW_CHROME_SEL);
        for (var d = 0; d < drop.length; d++)
          if (drop[d].parentNode) drop[d].parentNode.removeChild(drop[d]);
        var all = trimStr(clone.textContent || '');
        if (all) parts.push(all);
      }
    } catch (e) {}
    return trimStr(parts.join(' '), max || 500);
  }
  function platformRobotRow(row, known) {
    var stored = known[rowMessageId(row)];
    if (stored && stored.platformRobot) return true;
    return platformRobotBadge(row);
  }
  function platformRobotBadge(row) {
    var badge = row.querySelector('.robot-text');
    if (!visible(row) || !visible(badge) || hiddenByStyle(badge)) return false;
    var style = window.getComputedStyle(badge);
    return style.visibility !== 'hidden' && style.visibility !== 'collapse' &&
      style.display !== 'none' &&
      /^(机器人|此消息由机器人发送)$/.test(trimStr(badge.textContent || ''));
  }
  function knownPlatformRobot(uid, msgId, known) {
    var key = normUid(uid);
    if (!key || !hasNativeMessageId(msgId)) return false;
    known = known || knownMessageIndex(key);
    if (known[msgId] && known[msgId].platformRobot) return true;
    var row = document.getElementById('middlePanel_list_' + msgId);
    return !!row && rowRole(row, known) === 'seller' && platformRobotBadge(row) &&
      identityUid() === key && panelMatchesUid(key);
  }
  function hiddenByStyle(el) {
    try {
      var n = el;
      for (var i = 0; i < 6 && n && n.nodeType === 1; i++, n = n.parentElement) {
        if (n.hidden) return true;
        var s = n.style || {};
        if (String(s.display).toLowerCase() === 'none' || String(s.visibility).toLowerCase() === 'hidden') return true;
      }
    } catch (e) {}
    return false;
  }
  function rowMedia(row) {
    var media = [];
    try {
      var parts = row.querySelectorAll('img:not([class*="avatar"]),video,audio');
      for (var i = 0; i < parts.length; i++) {
        var src = parts[i].getAttribute('src') || parts[i].getAttribute('data-src') || '';
        if (src) media.push(parts[i].tagName + ':' + src);
      }
    } catch (e) {}
    return media;
  }
  function storeMessageText(m) {
    try {
      var body = extractContent(m);
      return body && body.content ? trimStr(body.content, 2000) : '';
    } catch (e) {
      return '';
    }
  }
  // 当前已确认买家的已知消息：msgId → 明确角色/类型/正文/时间，只用于同一 UID 的归属核对。
  function knownMessageIndex(uid) {
    var byId = Object.create(null);
    var listed = conversationFor(uid);
    var store = storeOf();
    var current = store && store.state && store.state.currentUserInfo;
    var loaded = current && normUid(current.userInfo && current.userInfo.uid) === uid ? current : null;
    var list = messageListOf(loaded || listed);
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      var id = trimStr(m && (m.msg_id || m.msgId || m.message_id || ''));
      if (!id) continue;
      var role = nativeRole(m);
      // 与 normalizeNode 同口径：ts/time/create_time，秒级时间戳转毫秒。
      var ts = Number(m.ts !== undefined ? m.ts : m.time !== undefined ? m.time : m.create_time);
      if (isFinite(ts) && ts > 0 && ts < 1e12) ts = ts * 1000;
      var body = { type: 'unknown', content: '' };
      try {
        body = extractContent(m);
      } catch (e) {}
      var product = productOf(m);
      byId[id] = {
        role: role,
        platformRobot: nativePlatformRobot(m),
        ts: isFinite(ts) && ts > 0 ? ts : 0,
        type: body && body.type ? body.type : 'unknown',
        content: storeMessageText(m),
        goodsId: product.goodsId,
        goodsTitle: product.goodsTitle,
        productCard: product.productCard,
      };
    }
    return byId;
  }
  // History supplies context for this new question only. It never enters the reply queue.
  function precedingBuyerProduct(uid, question) {
    if (!question.ts || !hasNativeMessageId(question.msgId)) return null;
    var best = state.recentBuyerCards.get(uid) || null;
    if (best && (best.ts > question.ts || question.ts - best.ts > 15 * 60 * 1000)) best = null;
    var known = knownMessageIndex(uid);
    Object.keys(known).forEach(function (msgId) {
      var item = known[msgId];
      if (msgId === question.msgId || item.role !== 'buyer' || !item.ts ||
          item.ts >= question.ts || question.ts - item.ts > 24 * 60 * 60 * 1000) return;
      var id = item.productCard ? explicitProductId(item.goodsId) : '';
      var title = id ? item.goodsTitle : '';
      if (!id && /^https:\/\/mobile\.yangkeduo\.com\/goods\.html\?/i.test(item.content)) {
        try {
          var url = new URL(item.content);
          id = explicitProductId(url.searchParams.get('goods_id'));
        } catch (e) {}
      }
      if (!id) return;
      if (!best || item.ts > best.ts) best = { id: id, title: title, ts: item.ts };
      else if (item.ts === best.ts && best.id !== id) best = { id: '', title: '', ts: item.ts };
    });
    return best && best.id ? best : null;
  }
  /**
   * 行正文：同一 msgId 的 Vuex 普通文本是权威来源（补全 ID/时间或页面装饰变化不改指纹）；
   * 图片/视频 URL、JSON 卡片载荷不写进正文，退回已核实的正文节点。
   */
  function rowContent(row, known, max) {
    var id = rowMessageId(row);
    var stored = id && known ? known[id] : null;
    if (stored && stored.type === 'text' && stored.content && !/^[{[]/.test(stored.content))
      return trimStr(stored.content, max || 500);
    return rowText(row, max || 500);
  }
  // 有 middlePanel ID 的行只认同一 msgId 的 Vuex 角色（权威）；新行先于 Vuex 时等待，
  // 不按 DOM 布局猜角色。无 ID 的旧行须匹配同会话原文，且角色无歧义。
  function rowRole(row, known) {
    var id = rowMessageId(row);
    if (id) {
      var stored = known && known[id];
      return stored && stored.role ? stored.role : '';
    }
    var text = rowText(row, 2000);
    if (!text) return '';
    if (platformNoticeText(text)) return 'system';
    var roles = new Set(Object.keys(known).filter(function (key) {
      return known[key].content === text;
    }).map(function (key) { return known[key].role; }));
    return roles.size === 1 ? roles.values().next().value : '';
  }
  /**
   * 已知会话数据下，真实消息行必须属于当前买家；否则说明消息区仍是旧会话
   * （currentUserInfo 已换 uid 但 messageList 未换），本轮 fail closed。
   * 有 ID 的行由 ID 唯一证明归属（卡片/图片/菜单可见文本与 store 正文不同构，
   * 不能再用文本比对）；只有历史无 ID 行才用文本归属兜底。
   */
  function panelMatchesUid(uid) {
    var store = storeOf();
    if (!store) return true;
    var current = store.state && store.state.currentUserInfo;
    var loaded = current && normUid(current.userInfo && current.userInfo.uid) === uid ? current : null;
    var listed = conversationFor(uid);
    // 列表里没有该买家时无法核对已知消息归属，不能只凭 currentUserInfo 或 DOM 猜测。
    if (!listed) return false;
    if (loaded && loaded !== listed) {
      var loadedId = latestMessageId(messageListOf(loaded));
      var listedId = latestMessageId(messageListOf(listed));
      if (!loadedId || !listedId || loadedId !== listedId) return false;
    }
    var list = messageListOf(loaded || listed);
    var contents = [];
    var knownIds = [];
    // 无原型字典：constructor/toString/__proto__ 等继承属性不能被当成已知消息文本。
    var knownTexts = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var content = storeMessageContent(list[i]);
      if (content) {
        contents.push(content);
        knownTexts[content] = true;
      }
      var msgId = trimStr(list[i] && (list[i].msg_id || list[i].msgId || list[i].message_id || ''));
      if (msgId) knownIds.push(msgId);
    }
    if (!contents.length) return false;
    var rows = messageRows();
    if (!rows.length) return false;
    var known = knownMessageIndex(uid);
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var id = rowMessageId(row);
      if (id) {
        // 任一行 ID 不属于当前买家，说明消息区混有旧会话/其他买家内容。
        if (knownIds.indexOf(id) < 0) return false;
        var dom = rowDomRole(row);
        var stored = known[id] && known[id].role;
        // 同一消息的 DOM 方向与 Vuex 角色冲突时，页面数据不可信。
        if (dom && stored && stored !== 'system' && dom !== stored) return false;
        continue;
      }
      // 历史无 ID 行：单条相同文本可能只是两位买家的公共问候，不能据此把整个旧面板
      // 认成当前买家；只要有一条无法证明归属就 fail closed。
      var text = rowText(row, 500);
      if (platformNoticeText(text)) continue;
      if (!text || !knownTexts[text]) return false;
    }
    return true;
  }

  /* ------------------------------------------------------------------ *
   * 原生采集：Vuex store
   * ------------------------------------------------------------------ */
  function storeOf() {
    try {
      var app = document.querySelector('#app');
      var vm = app && app.__vue__;
      return (vm && vm.$store) || null;
    } catch (e) {
      return null;
    }
  }
  function normUid(u) {
    return String(u == null ? '' : u)
      .trim()
      .replace(/-\d+-reply$/, '')
      .replace(/-0-all$/, '');
  }
  function convMarked(conv) {
    return !!(conv && (conv.markType || conv.unreply || conv.unreplyTime));
  }
  function pushConv(map, conv) {
    if (!conv || !conv.userInfo || !conv.userInfo.uid) return;
    var key = normUid(conv.userInfo.uid);
    if (!key) return;
    var old = map.get(key);
    if (!old || (convMarked(conv) && !convMarked(old))) map.set(key, conv);
  }
  function conversationsOf(store) {
    var out = new Map();
    var f = store.getters && store.getters['l/todayChatFilter'];
    if (f && typeof f === 'object') {
      var groups = [f.fiveMinutesList, f.timeoutReplyList, f.nightUnreplyList, f.alreadyReplyNeedReplyList, f.isArgueList];
      for (var i = 0; i < groups.length; i++) {
        var arr = groups[i];
        if (!Array.isArray(arr)) continue;
        for (var j = 0; j < arr.length; j++) pushConv(out, arr[j]);
      }
      if (out.size) return Array.from(out.values());
    }
    var st = store.state || {};
    var lists = [st.todayChatList, st.chatList, st.searchChatList];
    for (var k = 0; k < lists.length; k++) {
      var l = lists[k];
      if (!Array.isArray(l)) continue;
      for (var m = 0; m < l.length; m++) pushConv(out, l[m]);
    }
    return Array.from(out.values());
  }
  var STORE_TAIL = 12;
  var MEDIA_RE = /^\[(图片|视频|文件|乐高卡片|表情|语音)\]\s*$/;
  function bodyOf(node) {
    var body = extractContent(node);
    if (body.content) {
      if (MEDIA_RE.test(body.content)) {
        var mt = typeFromContent(body.content);
        return { type: mt === 'text' ? 'card' : mt, content: body.content };
      }
      return body;
    }
    var info = (node && node.info) || {};
    var title = trimStr(info.title || info.goods_name || info.goodsName || '');
    if (!title) {
      var product = productOf(node);
      if (product.goodsId) title = product.goodsTitle;
    }
    if (title) return { type: 'card', content: '[商品] ' + title };
    return { type: 'text', content: '' };
  }
  function ingestConv(conv, buyerStart, robotIds) {
    var uid = normUid(conv.userInfo && conv.userInfo.uid);
    if (!uid) return;
    var uinfo = conv.userInfo || {};
    var nick = trimStr(uinfo.nickname || uinfo.nickName || uinfo.nick || uinfo.user_name || uinfo.username || '');
    var list = Array.isArray(conv.messageList) ? conv.messageList : [];
    if (!list.length && conv.lastMessage) list = [conv.lastMessage];
    var start = Math.max(buyerStart || 0, list.length - STORE_TAIL);
    for (var i = start; i < list.length; i++) {
      var m = list[i];
      if (!m || typeof m !== 'object' || nativePlatformRobot(m)) continue;
      var from = nativeRole(m);
      if (buyerStart !== undefined && from !== 'buyer') continue;
      if (from !== 'buyer' && from !== 'seller') continue;
      var body = bodyOf(m);
      if (!body.content) continue;
      state.stats.storeMsgs++;
      var msgId = trimStr(m.msg_id || m.msgId || m.message_id || '');
      if (from === 'seller' && robotIds && robotIds.has(msgId)) continue;
      var ts = Number(m.ts || m.time || m.timestamp || 0);
      if (isFinite(ts) && ts > 0) {
        if (ts < 1e12) ts = ts * 1000;
      } else {
        if (buyerStart !== undefined) continue;
        // 缺时间：只有最后一条按「刚发生」，其余当历史（由水位/基线筛掉）
        ts = i === list.length - 1 ? nowSec() * 1000 : 0;
      }
      if (!msgId) msgId = 'st:' + uid + ':' + hash32(String(ts) + '|' + body.content + '|' + from);
      var product = productOf(m);
      try {
        ingestMessage({
          uid: uid,
          username: nick,
          message: {
            msgId: msgId,
            from: from,
            type: body.type,
            content: body.content,
            ts: ts,
            goodsId: product.goodsId,
            goodsTitle: product.goodsTitle,
            productCard: product.productCard,
          },
          goodsId: product.goodsId,
          goodsTitle: product.goodsTitle,
          productCard: product.productCard,
        });
      } catch (e) {
        fail('scanStore.ingest', e);
      }
    }
  }
  function robotAnsweredBuyerStart(conv) {
    var list = messageListOf(conv);
    var floor = Math.max(0, list.length - STORE_TAIL);
    var summary = conv && conv.lastMessage;
    var summaryId = summary && latestMessageId([summary]);
    if (summary && summary !== list[list.length - 1] &&
        (!summaryId || summaryId !== latestMessageId(list)) &&
        !nativePlatformRobot(summary) && nativeRole(summary) !== 'system') {
      // 列表摘要比明细更新时，旧机器人末条不能盖过新的人工回复或方向不明的消息。
      var summaryTs = Number(summary.ts || summary.time || summary.timestamp || 0);
      var tail = list[list.length - 1] || {};
      var tailTs = Number(tail.ts || tail.time || tail.timestamp || 0);
      if (summaryTs > 0 && summaryTs < 1e12) summaryTs *= 1000;
      if (tailTs > 0 && tailTs < 1e12) tailTs *= 1000;
      if (!summaryTs || !tailTs || summaryTs >= tailTs) return -1;
    }
    var hasRobot = false, firstBuyer = -1;
    for (var i = list.length - 1; i >= floor; i--) {
      var message = list[i], role = nativeRole(message);
      if (nativePlatformRobot(message)) {
        hasRobot = true;
        continue;
      }
      if (role === 'system') continue;
      if (!hasRobot || role !== 'buyer') break;
      firstBuyer = i;
    }
    return firstBuyer;
  }
  function scanRobotAnsweredConversations(store, grouped) {
    var scanned = new Set(grouped.map(function(conv) { return normUid(conv.userInfo.uid); }));
    var st = store.state || {};
    var lists = [st.todayChatList, st.chatList];
    for (var i = 0; i < lists.length; i++) {
      if (!Array.isArray(lists[i])) continue;
      for (var j = 0; j < lists[i].length; j++) {
        var listed = lists[i][j];
        var uid = normUid(listed && listed.userInfo && listed.userInfo.uid);
        if (!uid || scanned.has(uid)) continue;
        if (robotAnsweredBuyerStart(listed) < 0) continue;
        scanned.add(uid);
        // 已被平台机器人移出待回复的会话，沿用多份列表冲突时拒绝归属的保护。
        var conv = conversationFor(uid);
        var start = robotAnsweredBuyerStart(conv);
        if (start >= 0) ingestConv(conv, start);
      }
    }
  }
  function scanStore(activeUid, robotIds) {
    var store = storeOf();
    if (!store) {
      state.stats.storeMiss++;
      state.storeOk = false;
      return;
    }
    state.stats.storeHits++;
    state.storeOk = true;
    var convs = conversationsOf(store);
    state.convCache = convs;
    state.stats.storeConvs = convs.length;
    for (var i = 0; i < convs.length; i++) {
      var conv = convs[i];
      ingestConv(conv, undefined, normUid(conv.userInfo.uid) === activeUid ? robotIds : null);
    }
    scanRobotAnsweredConversations(store, convs);
  }

  /* ------------------------------------------------------------------ *
   * 原生采集：真实 MMS 气泡 DOM
   * ------------------------------------------------------------------ */
  var TIME_SEL = '.chat-time, .message-time, .msg-time, .chat-item-time, .time, time';
  function parseClock(text) {
    var s = trimStr(text || '', 60);
    if (!s) return 0;
    var m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6] || 0).getTime();
    m = /(昨天|前天)\s*(\d{1,2}):(\d{2})/.exec(s);
    if (m) {
      var d = new Date();
      d.setDate(d.getDate() - (m[1] === '昨天' ? 1 : 2));
      d.setHours(+m[2], +m[3], 0, 0);
      return d.getTime();
    }
    m = /(\d{1,2})[-/.](\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(s);
    if (m) return new Date(new Date().getFullYear(), +m[1] - 1, +m[2], +m[3], +m[4], 0, 0).getTime();
    m = /(\d{1,2}):(\d{2})/.exec(s);
    if (m) {
      var t = new Date();
      t.setHours(+m[1], +m[2], 0, 0);
      if (t.getTime() > Date.now() + 60000) t.setDate(t.getDate() - 1);
      return t.getTime();
    }
    return 0;
  }
  function timeNear(el) {
    try {
      var item =
        (el.closest && (el.closest('[id^="middlePanel_list_"]') || el.closest('.chat-item'))) || el;
      var scope = [item, item && item.previousElementSibling, item && item.nextElementSibling];
      for (var i = 0; i < scope.length; i++) {
        var s = scope[i];
        if (!s || !s.querySelectorAll) continue;
        var list = s.querySelectorAll(TIME_SEL);
        for (var j = 0; j < list.length; j++) {
          var t = parseClock(list[j].textContent || '');
          if (t) return t;
        }
        if (s !== item) {
          var t2 = parseClock(trimStr(s.textContent || '', 40));
          if (t2) return t2;
        }
      }
    } catch (e) {}
    return 0;
  }
  function scanBubbles(scanUid) {
    // 只读真实消息行；联系人预览和模板/弹窗不在投影内。
    var rows = messageRows();
    if (!rows.length) return false;
    var uid = scanUid || resolveActiveUid();
    state.stats.bubbleNodes += rows.length;
    if (!uid) {
      state.stats.domNoUid++;
      return true;
    }
    var known = knownMessageIndex(uid);
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      // 只读权威正文（同一 msgId 的 Vuex 文本）或已核实的正文节点，装饰文本不进入消息。
      var text = rowContent(row, known);
      if (!text) continue; // 纯图片/语音行没有可归属文本，由 reviewHistory/media 处理
      var id = rowMessageId(row);
      var stored = id && known[id] ? known[id] : null;
      // 未知方向绝不落成买家：既不能冒充待回复，也不能被当成已发送。
      var from = rowRole(row, known);
      if (from !== 'seller' && from !== 'buyer') continue;
      if (from === 'seller' && platformRobotRow(row, known)) continue;
      var ts = (stored && stored.ts) || timeNear(row);
      if (!ts && i >= rows.length - 3) ts = Date.now();
      var type = MEDIA_RE.test(text) ? (typeFromContent(text) === 'text' ? 'card' : typeFromContent(text)) : typeFromContent(text);
      // DOM 只从同一 UID、同一 native msgId 的 Vuex 条目取商品字段；联系人预览、
      // 其他会话和未知行没有 known[id]，因此绝不会借用当前页面其它 UID 的商品。
      var product = stored
        ? {
            goodsId: stored.goodsId || '',
            goodsTitle: stored.goodsTitle || '',
            productCard: !!stored.productCard,
          }
        : { goodsId: '', goodsTitle: '', productCard: false };
      try {
        ingestMessage({
          uid: uid,
          username: '',
          message: {
            // 有原生消息 ID 时与 store/WS 使用同一身份，避免延迟 DOM 在文本去重窗口后重复入队；
            // 只有历史无 ID DOM 才用带前缀的文本哈希。
            msgId: id ? id : 'dom:' + uid + ':' + hash32(text),
            from: from,
            type: type,
            content: text,
            ts: ts,
            goodsId: product.goodsId,
            goodsTitle: product.goodsTitle,
            productCard: product.productCard,
          },
          goodsId: product.goodsId,
          goodsTitle: product.goodsTitle,
          productCard: product.productCard,
        });
      } catch (e) {
        fail('scanBubbles.ingest', e);
      }
    }
    return true;
  }
  function unreplyUids() {
    var set = new Set();
    var add = function (box) {
      if (!box) return;
      var dr = box.getAttribute && box.getAttribute('data-random');
      if (!dr) return;
      var k = trimStr(String(dr).split('-')[0]);
      if (k) set.add(k);
    };
    try {
      document.querySelectorAll('.chat-unreply-time, .chat-unreply-over-time').forEach(function (n) {
        add(n.closest && n.closest('.chat-item-box'));
      });
      document
        .querySelectorAll(
          '.five-minute .chat-item-box[data-random], .timeout-unreply .chat-item-box[data-random], ul.already-unreply .chat-item-box[data-random]',
        )
        .forEach(add);
    } catch (e) {}
    return set;
  }

  function scanGenericDom(scanUid) {
    var panel = findPanel();
    if (!panel) return;
    state.stats.domScans++;
    var pr;
    try {
      pr = panel.getBoundingClientRect();
    } catch (e) {
      return;
    }
    if (!pr || pr.width < 50) return;
    var nodes = panel.querySelectorAll(NODE_SELECTORS);
    state.stats.domNodes += nodes.length;
    var uid = scanUid || resolveActiveUid();
    var known = uid ? knownMessageIndex(uid) : null;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.querySelector(NODE_SELECTORS)) continue; // 只取叶子节点，避免父容器重复文本
      var text = trimStr(el.innerText || el.textContent || '', 500);
      if (!text) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      if (r.bottom < pr.top - 200 || r.top > pr.bottom + 200) continue;
      state.stats.domLeaf++;
      if (!uid) {
        state.stats.domNoUid++;
        continue;
      }
      var key = 'dom:' + uid + ':' + hash32(text);
      if (state.seen.has(key)) {
        state.stats.domSeen++;
        continue;
      }
      // 无法证实消息行与发送方时，网页文字不能进入会话。
      var from = rowRole(el, known);
      if (from !== 'buyer' && from !== 'seller') continue;
      var t = typeFromContent(text);
      try {
        var gts = timeNear(el);
        if (!gts && i >= nodes.length - 3) gts = Date.now();
        ingestMessage({
          uid: uid,
          username: '',
          message: { msgId: key, from: from, type: t, content: text, ts: gts },
        });
      } catch (e) {
        fail('scanGenericDom.ingest', e);
      }
    }
  }

  function scanDom() {
    var uid = '', robotIds = new Set();
    try {
      uid = identityUid();
      // 选择状态、currentUserInfo 与列表面板一致还不够：已知会话数据时，
      // 气泡必须对应该买家自己的消息，避免 currentUserInfo 换了 uid 而消息区未换。
      if (uid && !panelMatchesUid(uid)) {
        state.stats.domIdentityBlocked++;
        uid = '';
      }
      if (uid) {
        var known = knownMessageIndex(uid);
        messageRows().forEach(function(row) {
          var id = rowMessageId(row);
          if (id && rowRole(row, known) === 'seller' && platformRobotBadge(row)) robotIds.add(id);
        });
      }
    } catch (e) {
      fail('scanDom.identity', e);
      uid = '';
    }
    try {
      scanStore(uid, robotIds);
    } catch (e) {
      fail('scanStore.timer', e);
    }
    if (!uid) return;
    var nativeHit = false;
    try {
      nativeHit = scanBubbles(uid);
    } catch (e) {
      fail('scanBubbles.timer', e);
    }
    if (!nativeHit) scanGenericDom(uid);
  }

  /* ------------------------------------------------------------------ *
   * 发送：UI 注入（主通道，优先）
   * ------------------------------------------------------------------ */
  function findInput() {
    var selectors = [
      'textarea',
      '[contenteditable="true"]',
      '[class*="editor"][contenteditable]',
      '[class*="input"] textarea',
      '[class*="chat"] [contenteditable]',
    ];
    for (var i = 0; i < selectors.length; i++) {
      var els = document.querySelectorAll(selectors[i]);
      for (var j = 0; j < els.length; j++) {
        var el = els[j];
        if (!visible(el)) continue;
        if (el.closest('[class*="sidebar"],[class*="search"]')) continue;
        return el;
      }
    }
    return null;
  }
  function readEditor(el) {
    if (!el) return '';
    if ('value' in el && typeof el.value === 'string') return el.value;
    return el.innerText || el.textContent || '';
  }
  function setEditor(el, value, inputData) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, value);
      else el.value = value;
    } else {
      try {
        var sel = window.getSelection();
        var range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand('insertText', false, value);
      } catch (e) {}
      if (readEditor(el).trim() !== value.trim()) {
        el.innerHTML = '';
        var p = document.createElement('div');
        p.textContent = value;
        el.appendChild(p);
      }
    }
    try {
      el.dispatchEvent(
        new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: inputData===undefined?value:inputData }),
      );
    } catch (e) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function findSendButton() {
    // Select an actual send action, never a broad .send* composer wrapper.
    var buttons = document.querySelectorAll('button,[role="button"],[class*="send"],[class*="btn"]');
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      if (!visible(b) || b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
      var t = trimStr(b.innerText || b.textContent || '');
      if (/^(发送|send)(?:\s*[(（][^()（）]*[)）])?$/i.test(t)) {
        // A wrapper with the same text can contain the real button.
        var child = b.querySelector('button,[role="button"]');
        if (child && visible(child)) continue;
        return b;
      }
    }
    return null;
  }

  function pressEnter(el) {
    var opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
  }
  function clickEl(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    var opt = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
    };
    // Exactly one click. Dispatching a click and then calling .click() invoked send twice.
    try {
      if (typeof el.click === 'function') el.click();
      else el.dispatchEvent(new MouseEvent('click', opt));
    } catch (e) { return false; }
    return true;
  }

  async function uiSendText(uid, text) {
    var el = findInput();
    if (!el) return { ok: false, reason: 'input_not_found' };
    if (trimStr(readEditor(el))) return { ok: false, reason: 'input_busy' };
    if(resolveActiveUid()!==normUid(uid))return {ok:false,reason:'conversation_not_found'};
    setEditor(el, text);
    await sleep(80);
    // 云朵 2026-11-12：发送前逐字复核，不能把人工中途编辑的内容误发出去。
    if (readEditor(el).trim() !== text.trim()) {
      return { ok: false, reason: 'input_busy', detail: 'editor_changed_before_send' };
    }
    if(resolveActiveUid()!==normUid(uid))return {ok:false,reason:'conversation_not_found'};
    // 点击前登记 self-send：页面回显可能比本函数返回更早发生
    noteSelfSend(uid, text);
    var btn = findSendButton();
    if (!btn) return { ok: false, reason: 'input_not_found', detail: 'send_button_not_found' };
    // 严格网页按钮模式：只点击一次，没有按钮或点击失败时不补回车。
    if (!clickEl(btn)) return { ok: false, reason: 'send_unconfirmed', detail: 'send_click_failed' };
    await sleep(150);
    await sleep(200);
    var left = trimStr(readEditor(el));
    return left ? { ok: false, reason: 'send_unconfirmed', detail: 'editor_still_has_text' } : { ok: true, method: 'ui' };
  }

  /** 契约要求：成功前确认消息真的进入会话（DOM/消息流回显），不能只看输入框清空 */
  function sellerEchoCount(uid,text){
    var key=normUid(uid);
    // 回显必须同时满足三路身份与当前面板归属：B/旧会话、隐藏模板或其他买家的
    // cs-item 行不能提前确认本次发送；新 seller 行先于 Vuex 角色时等待补全。
    if(!key||identityUid()!==key||!panelMatchesUid(key))return 0;
    var rows=messageRows(),count=0,target=trimStr(text,2000),known=knownMessageIndex(key);
    // 与 reviewHistory/scanBubbles 同一投影：只有明确 seller 的当前会话行才算回显。
    for(var i=0;i<rows.length;i++){
      var row=rows[i];
      if(rowRole(row,known)!=='seller'||platformRobotRow(row,known))continue;
      if(rowContent(row,known,2000)===target)count++;
    }
    return count;
  }
  function duplicateReplyWarning() {
    var controls = document.querySelectorAll('button,[role="button"]');
    for (var i = 0; i < controls.length; i++) {
      var edit = controls[i];
      if (trimStr(edit.textContent) !== '去修改' || !visible(edit) || hiddenByStyle(edit)) continue;
      var box = edit.parentElement;
      for (var depth = 0; box && box !== document.body && depth < 6; depth++, box = box.parentElement) {
        var text = trimStr(box.textContent).replace(/\s+/g, '');
        if (!text.startsWith('服务态度提醒') ||
            !/您已向当前消费者发送过\d+条相同内容的消息[，,]确认继续发送[？?]/.test(text)) continue;
        var buttons = box.querySelectorAll('button,[role="button"]');
        if (Array.prototype.some.call(buttons, function (button) {
          return trimStr(button.textContent) === '继续发送' && visible(button) && !hiddenByStyle(button);
        })) return true;
      }
    }
    return false;
  }
  async function waitForEcho(uid, text, timeoutMs, since, baseline, interrupted) {
    var target = trimStr(text, 2000);
    var key = normUid(uid || '');
    var from = Number(since) || Date.now();
    var deadline = Date.now() + (timeoutMs || CONF.sendConfirmMs);
    while (Date.now() < deadline) {
      var e = state.lastEcho;
      if (e && e.text === target && e.at >= from && e.uid === key &&
          !knownPlatformRobot(key, e.msgId)) return true;
      if(sellerEchoCount(key,target)>baseline)return true;
      if (interrupted && interrupted()) return false;
      await sleep(80);
    }
    return false;
  }

  function dataUrlToBlob(dataUrl) {
    var parts = String(dataUrl).split(',');
    var meta = parts[0] || '';
    var mime = (meta.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
    var bin = atob(parts[1] || '');
    var buf = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return new Blob([buf], { type: mime });
  }
  async function toFile(payload) {
    var p = payload || {};
    var raw = p.payload || p.dataUrl || p.url || '';
    var mode = p.mode || (String(raw).slice(0, 5) === 'data:' ? 'dataurl' : 'url');
    var filename = trimStr(p.filename) || (mode === 'url' && /\.(mp4|mov)(\?|$)/i.test(raw) ? 'video.mp4' : 'image.png');
    if (mode === 'dataurl') {
      var blob = dataUrlToBlob(raw);
      return new File([blob], filename, { type: p.mime || blob.type });
    }
    if (mode === 'base64') {
      var blob2 = dataUrlToBlob('data:' + (p.mime || 'image/png') + ';base64,' + raw);
      return new File([blob2], filename, { type: blob2.type });
    }
    var res = await fetch(raw, { credentials: 'omit' });
    if (!res.ok) throw new Error('文件下载失败 ' + res.status);
    var b3 = await res.blob();
    return new File([b3], filename, { type: p.mime || b3.type });
  }
  async function uiSendFile(payload) {    var file;
    try {
      file = await toFile(payload);
    } catch (e) {
      return { ok: false, reason: 'invalid_payload', detail: String((e && e.message) || e) };
    }
    if (!file || !file.size) return { ok: false, reason: 'invalid_payload' };
    var dt = new DataTransfer();
    dt.items.add(file);
    var el = findInput();
    var panel = findPanel();
    var target = el || panel || document.body;
    try {
      target.focus && target.focus();
    } catch (e) {}
    var pasted = false;
    try {
      var ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
      pasted = target.dispatchEvent(ev);
    } catch (e) {}
    try {
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    } catch (e) {}
    return { ok: true, via: pasted ? 'paste' : 'drop', filename: file.name, size: file.size };
  }

  /** 媒体发送确认：会话区出现新的 img/video/文件节点才算成功 */
  function mediaNodeCount() {
    try {
      var panel = findPanel() || document.body;
      return panel.querySelectorAll(
        'img,video,[class*="image"],[class*="img-wrap"],[class*="video"],[class*="file-item"],[class*="media"]',
      ).length;
    } catch (e) {
      return 0;
    }
  }
  async function waitForMediaEcho(base, timeoutMs) {
    var deadline = Date.now() + (timeoutMs || CONF.mediaConfirmMs);
    while (Date.now() < deadline) {
      if (mediaNodeCount() > base) return true;
      await sleep(120);
    }
    return false;
  }

  /* ------------------------------------------------------------------ *
   * 页面内 fetch（卡片动作 / 优惠券 / 历史），只使用页面上下文
   * ------------------------------------------------------------------ */
  async function pageJson(path, opts) {
    var o = opts || {};
    var url = path;
    if (o.query) {
      var qs = Object.keys(o.query)
        .map(function (k) {
          return encodeURIComponent(k) + '=' + encodeURIComponent(o.query[k]);
        })
        .join('&');
      if (qs) url += (url.indexOf('?') >= 0 ? '&' : '?') + qs;
    }
    var headers = { 'content-type': 'application/json' };
    var anti = pickAnti();
    if (anti) headers['anti-content'] = anti;
    var init = { method: o.method || (o.body ? 'POST' : 'GET'), credentials: 'include', headers: headers };
    if (o.body !== undefined) init.body = JSON.stringify(o.body);
    var res = await fetch(url, init);
    var text = await res.text();
    var data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = { raw: text.slice(0, 500) };
    }
    return { status: res.status, ok: res.ok, data: data };
  }
  function apiOk(r) {
    var d = r && r.data;
    if (!r || !r.ok) return false;
    if (d && d.success === false) return false;
    if (d && d.error_code && Number(d.error_code) !== 1000000) return false;
    return true;
  }
  function markConversation(uid, markType) {
    var store = storeOf();
    if (!store) return false;
    try {
      var marked = normUid(uid) + '-' + Number(markType || 0) + '-reply';
      if (store._mutations && store._mutations['MARK_CONVERSATION']) {
        store.commit('MARK_CONVERSATION', { uid: marked, markType: Number(markType || 0) });
        return true;
      }
      var conv = null;
      var lists = [store.state && store.state.chatList, store.state && store.state.todayChatList];
      for (var i = 0; i < lists.length && !conv; i++) {
        var l = lists[i];
        if (!Array.isArray(l)) continue;
        for (var j = 0; j < l.length; j++) {
          if (l[j] && l[j].userInfo && normUid(l[j].userInfo.uid) === normUid(uid)) {
            conv = l[j];
            break;
          }
        }
      }
      if (conv) conv.markType = Number(markType || 0);
      return !!conv;
    } catch (e) {
      return false;
    }
  }
  async function cardAction(path, body) {
    try {
      if (!pickAnti()) return { ok: false, reason: 'anti_missing' };
      var r = await pageJson(path, { method: 'POST', body: body });
      return { ok: apiOk(r), status: r.status };
    } catch (e) {
      fail('cardAction', e);
      return { ok: false, reason: 'send_failed', detail: String((e && e.message) || e) };
    }
  }

  /* ------------------------------------------------------------------ *
   * 对外能力对象
   * ------------------------------------------------------------------ */
  var nativeTextSend = null;
  var cancelledNativeTextSends = new Set();
  function clearNativeTextSend() {
    if (!nativeTextSend) return;
    document.removeEventListener('keydown', nativeTextSend.guard, true);
    ['mousedown','mouseup','click'].forEach(function(type){document.removeEventListener(type,nativeTextSend.guard,true);});
    clearTimeout(nativeTextSend.timer);
    nativeTextSend = null;
  }
  var api = {
    ver: VER,
    global: '__pddWeb',
    get lastError() {
      return state.lastError;
    },
    logs: function () {
      return state.logs.slice();
    },
    last: function () {
      return state.logs[state.logs.length - 1] || '';
    },
    currentUid: function () {
      return resolveActiveUid();
    },
    stats: function () {
      return {
        ver: VER,
        frames: state.stats.frames,
        ingested: state.stats.ingested,
        watermarked: state.stats.watermarked,
        replayed: state.stats.replayed,
        domScans: state.stats.domScans,
        domNodes: state.stats.domNodes,
        domLeaf: state.stats.domLeaf,
        domSeen: state.stats.domSeen,
        domNoUid: state.stats.domNoUid,
        domUidConflict: state.stats.domUidConflict,
        domIdentityBlocked: state.stats.domIdentityBlocked,
        storeHits: state.stats.storeHits,
        storeMiss: state.stats.storeMiss,
        storeConvs: state.stats.storeConvs,
        storeMsgs: state.stats.storeMsgs,
        bubbleNodes: state.stats.bubbleNodes,
        storeOk: state.storeOk,
        needLogin: loginReported,
        unreply: (function () {
          try {
            return unreplyUids().size;
          } catch (e) {
            return 0;
          }
        })(),
        sends: state.stats.sends,
        events: state.events.length,
        eventSeq: state.eventSeq,
        pending: state.pendingByUid.size,
        claimed: state.claimedRows.size,
        hasInput: !!findInput(),
        hasSendButton: !!findSendButton(),
        hasPanel: !!findPanel(),
        hasAnti: !!pickAnti(),
        activeUid: resolveActiveUid(),
        watermarkUids: state.watermarks.size,
        aiEnabled: state.aiEnabled,
        startedAt: state.stats.startedAt,
      };
    },
    /**
     * 只读事件出口：返回 seq > sinceSeq 的新消息事件。
     * 缺省 sinceSeq 时从 0 开始，但最多返回缓冲内最后 eventsReturnMax（200）条。
     * 不清 pending、不影响 claim/sent；返回形状与抖店 bridge 一致：
     *   { ok:true, seq, events:[{seq,uid,username,from,type,content,msgId,ts,goodsTitle}] }
     */
    drainEvents: function (params) {
      var p = params || {};
      var raw = p.sinceSeq;
      var hasSince =
        raw !== undefined && raw !== null && raw !== '' && isFinite(Number(raw));
      var since = hasSince ? Math.max(0, Number(raw)) : 0;
      var events = state.events.filter(function (e) {
        return e.seq > since;
      });
      if (!hasSince) events = events.slice(-CONF.eventsReturnMax);
      events = events.map(function (e) {
        return {
          seq: e.seq,
          uid: e.uid,
          username: e.username,
          from: e.from,
          type: e.type,
          content: e.content,
          msgId: e.msgId,
          ts: e.ts,
          goodsId: e.goodsId,
          goodsTitle: e.goodsTitle,
        };
      });
      return { ok: true, seq: state.eventSeq, events: events };
    },
    selfTest: function () {
      return {
        input: !!findInput(),
        sendButton: !!findSendButton(),
        panel: !!findPanel(),
        panelTag: findPanel() ? findPanel().className : '',
        antiAgeMs: state.anti.at ? Date.now() - state.anti.at : -1,
        sockets: state.sockets.length,
        activeUid: resolveActiveUid(),
        watermarkUids: state.watermarks.size,
      };
    },
    onMsg: function (fn) {
      if (typeof fn === 'function') state.eventHandlers.push(fn);
      return function () {
        var i = state.eventHandlers.indexOf(fn);
        if (i >= 0) state.eventHandlers.splice(i, 1);
      };
    },
    pending: function () {
      var out = {};
      state.pendingByUid.forEach(function (row, uid) {
        out[uid] = {
          uid: uid,
          username: row.username,
          goodsId: row.goodsId,
          goodsTitle: row.goodsTitle,
          orderId: row.orderId,
          orderStatus: row.orderStatus,
          messages: row.messages.slice(),
        };
      });
      return out;
    },
    popPending: function () {
      var best = null;
      state.pendingByUid.forEach(function (row) {
        if (state.claimedRows.has(row.uid)) return;
        if (!best || (row.firstAt || 0) < (best.firstAt || 0)) best = row;
      });
      if (!best) return emptyRow();
      state.pendingByUid.delete(best.uid);
      best.claimAt = Date.now();
      state.claimedRows.set(best.uid, best);
      return {
        uid: best.uid,
        username: best.username || '',
        goodsId: best.goodsId || '',
        goodsTitle: best.goodsTitle || '',
        orderId: best.orderId || '',
        orderStatus: best.orderStatus || '',
        messages: best.messages.slice(),
      };
    },
    releasePendingClaim: function (uid) {
      var key = String(uid || '');
      var row = state.claimedRows.get(key);
      if (!row) return false;
      state.claimedRows.delete(key);
      var cur = state.pendingByUid.get(row.uid);
      if (cur) {
        cur.messages = row.messages.concat(cur.messages).slice(-CONF.pendingTailMax);
        cur.firstAt = Math.min(cur.firstAt || Date.now(), row.firstAt || Date.now());
      } else {
        state.pendingByUid.set(row.uid, row);
      }
      return true;
    },
    discardClaim: function (uid) {
      return state.claimedRows.delete(String(uid || ''));
    },
    discardBefore: function (uid, beforeTs) {
      var key = String(uid || '');
      var ts = Number(beforeTs) || 0;
      if (!key || ts <= 0) return false;
      var row = state.pendingByUid.get(key);
      if (!row) return false;
      row.messages = row.messages.filter(function (m) {
        return !m.ts || m.ts >= ts;
      });
      if (!row.messages.length) state.pendingByUid.delete(key);
      return true;
    },
    sent: function (uid) {
      var list = state.sentByUid.get(String(uid || '')) || [];
      return list.map(function (m) {
        return { msgId: m.msgId, from: m.from, type: m.type, content: m.content, ts: m.ts };
      });
    },
    popSent: function (uid) {
      var key = String(uid || '');
      if (!key) return [];
      var list = state.sentByUid.get(key) || [];
      state.sentByUid.set(key, []);
      return list.map(function (m) {
        return { msgId: m.msgId, from: m.from, type: m.type, content: m.content, ts: m.ts };
      });
    },
    popMerchantSent: function () {
      var indexes = new Map();
      var out = state.merchantSent.filter(function(r) {
        if (!indexes.has(r.uid)) indexes.set(r.uid, knownMessageIndex(r.uid));
        return !knownPlatformRobot(r.uid, r.message.msgId, indexes.get(r.uid));
      }).map(function (r) {
        return { uid: r.uid, ts: r.ts, message: r.message };
      });
      state.merchantSent = [];
      return out;
    },
    drainPendingQueue: function () {
      var out = [];
      for (;;) {
        var row = api.popPending();
        if (!row.uid) break;
        out.push(row);
      }
      return out;
    },
    drainSentQueue: function () {
      var out = [];
      state.sentByUid.forEach(function (list, uid) {
        if (list.length) out.push({ uid: uid, messages: api.popSent(uid) });
      });
      return out;
    },
    lastCsReplyTs: function (uid) {
      return state.csReplies.get(String(uid || '')) || 0;
    },
    markTransferredOut: function (uid) {
      var key = String(uid || '');
      state.pendingByUid.delete(key);
      state.claimedRows.delete(key);
      return true;
    },
    syncAiEnabled: function (enabled) {
      state.aiEnabled = enabled !== false;
      return true;
    },
    pendingSnapshot: function () {
      return api.pending();
    },
    watermark: function (uid) {
      var wm = state.watermarks.get(String(uid || ''));
      if (!wm) return null;
      return { uid: String(uid || ''), ts: wm.ts, ids: wm.ids.length, at: wm.at };
    },
    watermarkSnapshot: function () {
      var out = [];
      state.watermarks.forEach(function (wm, uid) {
        out.push({ uid: uid, ts: wm.ts, ids: wm.ids.length, at: wm.at });
      });
      return out;
    },
    clearWatermark: function (uid) {
      var key = String(uid || '');
      if (!key) return false;
      var had = state.watermarks.delete(key);
      if (had) scheduleWmPersist();
      return had;
    },
    clearSeen: function () {
      state.seen.clear();
      state.seenText.clear();
      state.seenTextAny.clear();
      return true;
    },
    // 云朵：发送确认只读取当前网页，不依赖历史 HTTP 接口；不把动态时间戳当新消息。
    // 身份不一致或已知会话数据无法对应网页气泡时返回 known:false，绝不生成可能属于其他买家的基线。
    reviewHistory: function(uid){
      var key=normUid(uid),out=[];
      if(!key||identityUid()!==key)return {known:false,uid:key,page:reviewPageId,messages:[],reason:'different_conversation'};
      if(!panelMatchesUid(key))return {known:false,uid:key,page:reviewPageId,messages:[],reason:'conversation_identity_unconfirmed'};
      var rows=messageRows(),known=knownMessageIndex(key),complete=true;
      for(var i=0;i<rows.length;i++){
        var row=rows[i];
        if(!visible(row))continue;
        // 未知方向的行不猜测：既不当买家写入待回复，也不当卖家确认回显；
        // 页面仍有无法归属的可见行时不能声称基线完整，否则批准后新未知消息会被指纹忽略。
        var from=rowRole(row,known);
        if(from==='system')continue;
        if(from!=='seller'&&from!=='buyer'){complete=false;continue;}
        if(from==='seller'&&platformRobotRow(row,known))continue;
        var content=rowContent(row,known,2000),media=rowMedia(row);
        if(!content&&!media.length)continue;
        out.push({from:from,content:content,media:media});
      }
      if(!complete)return {known:false,uid:key,page:reviewPageId,messages:[],reason:'role_unconfirmed'};
      return {known:out.length>0,uid:key,page:reviewPageId,messages:out.slice(-100),reason:out.length?'':'messages_not_loaded'};
    },
    conversationHistory: async function (uid, limit) {
      var key = String(uid || '');
      if (!key) return [];
      var n = Number(limit) > 0 ? Math.min(Number(limit), 100) : 20;
      try {
        var r = await pageJson('/latitude/search/message/getMessages', {
          query: { uid: key, page: 1, page_size: n },
        });
        if (!apiOk(r)) return {ok:false,reason:'hook_not_ready',detail:'history_request_failed'};
        var rows =
          (r.data && (r.data.result && (r.data.result.messages || r.data.result.list))) ||
          (r.data && r.data.messages) ||
          null;
        if (!Array.isArray(rows)) return {ok:false,reason:'hook_not_ready',detail:'history_invalid_response'};
        var out = [], known = knownMessageIndex(key);
        for (var i = 0; i < rows.length; i++) {
          var node = normalizeNode(rows[i]);
          if (node && (node.from !== 'seller' || !knownPlatformRobot(key, node.message.msgId, known))) {
            out.push(node.message);
          }
        }
        return out.slice(-n);
      } catch (e) {
        fail('conversationHistory', e);
        return {ok:false,reason:'hook_not_ready',detail:'history_request_failed'};
      }
    },
    consultGoods: async function (uid) {
      try {
        var r = await pageJson('/latitude/goods/recommendGoods', { query: { uid: String(uid || '') } });
        if (!apiOk(r)) return null;
        var list = (r.data && r.data.result && (r.data.result.goodsList || r.data.result.list)) || [];
        var g = list[0] || null;
        if (!g) return null;
        return {
          goodsId: trimStr(g.goods_id || g.goodsId || ''),
          goodsName: trimStr(g.goods_name || g.goodsName || ''),
        };
      } catch (e) {
        return null;
      }
    },
    goodsContext: function (uid) {
      var row = state.pendingByUid.get(String(uid || '')) || state.claimedRows.get(String(uid || ''));
      if (!row) return { goodsId: '', goodsTitle: '', orderId: '', orderStatus: '' };
      return { goodsId: row.goodsId || '', goodsTitle: row.goodsTitle || '', orderId: row.orderId || '', orderStatus: row.orderStatus || '' };
    },
    focusConversation: async function (uid) {
      var key = normUid(uid);
      if (!key) return { ok: false, reason: 'invalid_payload' };
      if (resolveActiveUid() === key) return { ok: true, already: true };
      var boxes = document.querySelectorAll('.chat-item-box[data-random]');
      var box = null;
      for (var b = 0; b < boxes.length; b++) {
        if (String(boxes[b].getAttribute('data-random') || '').split('-')[0] !== key) continue;
        if (!box || visible(boxes[b])) box = boxes[b];
        if (visible(boxes[b])) break;
      }
      if (box) {
        try {
          box.scrollIntoView({ block: 'center' });
          // MMS selects the buyer on mousedown; click alone can return without switching.
          var target = box.querySelector('.chat-item') || box;
          var rect = target.getBoundingClientRect();
          var pointer = { bubbles: true, cancelable: true, view: window, button: 0,
            clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
          target.dispatchEvent(new MouseEvent('mousedown', Object.assign({}, pointer, { buttons: 1 })));
          target.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, pointer, { buttons: 0 })));
          clickEl(target);
          await sleep(500);
          if (resolveActiveUid() === key) return { ok: true, method: 'dom' };
        } catch (e) {}
      }
      var store = storeOf();
      if (store) {
        try {
          var conv = null;
          var lists = [
            store.state && store.state.chatList,
            store.state && store.state.todayChatList,
            store.state && store.state.searchChatList,
          ];
          for (var i = 0; i < lists.length && !conv; i++) {
            var l = lists[i];
            if (!Array.isArray(l)) continue;
            for (var j = 0; j < l.length; j++) {
              if (l[j] && l[j].userInfo && normUid(l[j].userInfo.uid) === key) {
                conv = l[j];
                break;
              }
            }
          }
          if (conv && store._mutations && store._mutations['CHAGNGE_CURRENT_USER_INFO']) {
            store.commit('CHAGNGE_CURRENT_USER_INFO', conv);
            await sleep(500);
            if (resolveActiveUid() === key) return { ok: true, method: 'store' };
          }
        } catch (e) {}
      }
      return { ok: false, reason: 'conversation_not_found' };
    },
    openChat: async function (uid) {
      return api.focusConversation(uid);
    },
    cancelNativeTextSend: function (uid, operationId) {
      if (typeof operationId !== 'string' || !operationId) return false;
      cancelledNativeTextSends.add(operationId);
      if (cancelledNativeTextSends.size > 100) cancelledNativeTextSends.delete(cancelledNativeTextSends.values().next().value);
      if (nativeTextSend && nativeTextSend.uid === normUid(uid) && nativeTextSend.token === operationId) clearNativeTextSend();
      return true;
    },
    prepareNativeTextSend: async function (uid, text, operationId, options) {
      if (typeof operationId !== 'string' || !operationId || cancelledNativeTextSends.has(operationId)) return { ok: false, reason: 'cancelled' };
      if (nativeTextSend) return { ok: false, reason: 'input_busy' };
      var buttonMode=options&&options.mode==='button';
      var key=normUid(uid),content=String(text==null?'':text).trim();
      if(!content||content.length>2000)return {ok:false,reason:'invalid_payload'};
      if (resolveActiveUid() !== key) {
        var focused = await api.focusConversation(uid);
        if (!focused.ok || resolveActiveUid() !== key) return { ok: false, reason: 'conversation_not_found' };
        if (cancelledNativeTextSends.has(operationId)) return { ok: false, reason: 'cancelled' };
      }
      var el = findInput();
      if (!el) return { ok: false, reason: 'input_not_found' };
      if (duplicateReplyWarning()) return { ok: false, reason: 'input_busy', detail: 'duplicate_reply_warning' };
      if (trimStr(readEditor(el))) return { ok: false, reason: 'input_busy' };
      var ctx = { uid: key, text: content, editor: el, baseline: sellerEchoCount(uid, content),
        at: Date.now(), token: operationId, attempted: false, cancelled: false };
      if(buttonMode&&options&&options.typeDelayMs){
        // 云朵：逐个可见字符输入；每一步检查会话、正文和消息变化，部分草稿不回滚覆盖人工修改。
        var units=typeof Intl.Segmenter==='function'?Array.from(new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(content),function(part){return part.segment;}):Array.from(content);
        var prefix='',typingBaseline=JSON.stringify(api.reviewHistory(uid)),delay=Math.max(1,Math.min(150,Number(options.typeDelayMs)||50));
        el.focus();
        for(var k=0;k<units.length;k++){
          if(cancelledNativeTextSends.has(operationId))return {ok:false,reason:'cancelled',detail:'typing_cancelled'};
          if(resolveActiveUid()!==key||JSON.stringify(api.reviewHistory(uid))!==typingBaseline)return {ok:false,reason:'conversation_not_found',detail:'conversation_changed_while_typing'};
          if(document.activeElement!==el||readEditor(el)!==prefix)return {ok:false,reason:'input_busy',detail:'editor_changed_while_typing'};
          prefix+=units[k];setEditor(el,prefix,units[k]);
          await sleep(delay);
        }
        if(JSON.stringify(api.reviewHistory(uid))!==typingBaseline)return {ok:false,reason:'conversation_not_found',detail:'conversation_changed_while_typing'};
      }else setEditor(el, content);
      await sleep(80);
      if (cancelledNativeTextSends.has(operationId)) return { ok: false, reason: 'cancelled' };
      if (resolveActiveUid() !== key || readEditor(el).trim() !== content) return { ok: false, reason: 'conversation_not_found' };
      ctx.at=Date.now(); // 点击守卫的 10 秒窗口从逐字输入完成后开始。
      el.focus();
      var button=buttonMode?findSendButton():null,point;
      if(buttonMode){
        if(!button)return {ok:false,reason:'input_not_found',detail:'send_button_not_found'};
        button.scrollIntoView({block:'nearest',inline:'nearest'});
        var rect=button.getBoundingClientRect();point={x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+rect.height/2)};
        var hit=document.elementFromPoint(point.x,point.y);
        if(!hit||!(hit===button||button.contains(hit)))return {ok:false,reason:'input_busy',detail:'send_button_obscured'};
      }
      ctx.guard = function (event) {
        if(buttonMode){
          if(event.type==='keydown'){if(event.key==='Enter'||event.keyCode===13){event.preventDefault();event.stopImmediatePropagation();}return;}
          var targetOk=event.target===button||button.contains(event.target);
          if(!event.isTrusted||!targetOk||ctx.cancelled||ctx.attempted||resolveActiveUid()!==key||readEditor(el).trim()!==content||Date.now()-ctx.at>10000||button.disabled||button.getAttribute('aria-disabled')==='true'){event.preventDefault();event.stopImmediatePropagation();ctx.cancelled=true;return;}
          if(event.type==='click'){ctx.attempted=true;noteSelfSend(uid,content);}return;
        }
        if (event.key !== 'Enter' && event.keyCode !== 13) return;
        if (!event.isTrusted || ctx.cancelled || ctx.attempted || resolveActiveUid() !== key ||
            document.activeElement !== el || readEditor(el).trim() !== content || Date.now() - ctx.at > 10000) {
          event.preventDefault(); event.stopImmediatePropagation(); ctx.cancelled = true; return;
        }
        ctx.attempted = true;
        noteSelfSend(uid, content);
      };
      nativeTextSend = ctx;
      document.addEventListener('keydown', ctx.guard, true);
      if(buttonMode)['mousedown','mouseup','click'].forEach(function(type){document.addEventListener(type,ctx.guard,true);});
      // Keep the guard installed on expiry so a late native event cannot reach another buyer.
      ctx.timer = setTimeout(function () { ctx.cancelled = true; }, 10000);
      state.stats.sends++;
      return { ok: true, token: ctx.token, point: point };
    },
    confirmNativeTextSend: async function (uid, token) {
      var ctx = nativeTextSend;
      if (!ctx || ctx.uid !== normUid(uid) || ctx.token !== token) return { ok: false, reason: 'send_unconfirmed' };
      try {
        var duplicate = false;
        var confirmed = await waitForEcho(uid, ctx.text, CONF.sendConfirmMs, ctx.at, ctx.baseline, function () {
          duplicate = ctx.attempted && !ctx.cancelled && resolveActiveUid() === ctx.uid &&
            trimStr(readEditor(ctx.editor)) === ctx.text && duplicateReplyWarning();
          return duplicate;
        });
        if (duplicate) return { ok: false, reason: 'send_unconfirmed', detail: 'duplicate_reply_warning' };
        if (!confirmed || !ctx.attempted || ctx.cancelled) return { ok: false, reason: 'send_unconfirmed', detail: 'no_native_send_echo' };
        var msgId = 'ui-' + Date.now().toString(36) + '-' + hash32(ctx.text);
        pushSent(uid, { msgId: msgId, from: 'seller', type: 'text', content: ctx.text, ts: Date.now() });
        try { markConversation(uid, 0); } catch (e) {}
        emit('sent', { uid: ctx.uid, message: { msgId: msgId, content: ctx.text } });
        return { ok: true, method: 'native', msgId: msgId };
      } finally { if (nativeTextSend === ctx) clearNativeTextSend(); }
    },
    sendText: async function (uid, text) {
      var content = String(text == null ? '' : text).trim();
      if (!content || content.length > 2000) return { ok: false, reason: 'invalid_payload' };
      state.stats.sends++;
      if(resolveActiveUid()!==normUid(uid)){var focus=await api.focusConversation(uid);if(!focus.ok||resolveActiveUid()!==normUid(uid))return {ok:false,reason:'conversation_not_found'};}
      var baseline=sellerEchoCount(uid,content);
      var startedAt = Date.now();
      var res;
      try {
        res = await uiSendText(uid, content);
      } catch (e) {
        fail('sendText.ui', e);
        return { ok: false, reason: 'send_unconfirmed', detail: String((e && e.message) || e) };
      }
      if (!res.ok) {
        return { ok: false, reason: res.reason || 'send_unconfirmed', detail: res.detail, method: 'ui' };
      }
      var confirmed = await waitForEcho(uid, content, CONF.sendConfirmMs, startedAt, baseline);
      if (!confirmed) {
        return { ok: false, reason: 'send_unconfirmed', detail: 'no_dom_or_stream_echo', method: 'ui' };
      }
      var msgId = 'ui-' + Date.now().toString(36) + '-' + hash32(content);
      pushSent(uid, { msgId: msgId, from: 'seller', type: 'text', content: content, ts: Date.now() });
      try {
        markConversation(uid, 0);
      } catch (e) {}
      emit('sent', { uid: uid || state.activeUid, message: { msgId: msgId, content: content } });
      return { ok: true, method: 'ui', msgId: msgId };
    },
    send: async function (uid, text) {
      return api.sendText(uid, text);
    },
    sendImage: async function (uid, payload) {
      state.stats.sends++;
      var key = normUid(uid);
      function current() { return key && identityUid() === key && panelMatchesUid(key); }
      if (!current()) return {ok:false, reason:'conversation_not_found'};
      var file = await toFile(payload), editor = findInput();
      if (!current() || !editor || !visible(editor)) return {ok:false, reason:'input_not_found'};
      if (trimStr(readEditor(editor))) return {ok:false, reason:'input_not_found', detail:'input_busy'};
      if (!file.size || !/^image\//i.test(file.type)) return {ok:false, reason:'input_not_found', detail:'invalid_image'};
      var transfer = new DataTransfer();
      transfer.items.add(file);
      editor.focus();
      if (!current() || findInput() !== editor) return {ok:false, reason:'conversation_not_found'};
      var prior = knownMessageIndex(key);
      // Submit once. A paste plus a drop can send the same file twice.
      editor.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:transfer}));
      var deadline = Date.now() + CONF.mediaConfirmMs;
      while (Date.now() < deadline) {
        if (identityUid() !== key) break;
        if (panelMatchesUid(key)) {
          var known = knownMessageIndex(key);
          var ids = messageRows().filter(visible).map(rowMessageId).filter(function(id) {
            return id && !prior[id] && known[id] && known[id].role === 'seller' && known[id].type === 'image';
          });
          if (ids.length === 1) {
            var msgId = ids[0];
            pushSent(key,{msgId:msgId,from:'seller',type:'image',content:file.name,ts:Date.now()});
            emit('sent',{uid:key,message:{msgId:msgId,type:'image',content:file.name}});
            return {ok:true,msgId:msgId};
          }
          if (ids.length > 1) break;
        }
        await sleep(100);
      }
      return {ok:false, reason:'send_unconfirmed', detail:'no_media_echo'};
    },
    sendPic: async function (uid, payload) {
      return api.sendImage(uid, payload);
    },
    sendImageBase64: async function (uid, payload) {
      var p = typeof payload === 'string' ? { mode: 'base64', payload: payload } : Object.assign({}, payload, { mode: 'base64' });
      return api.sendImage(uid, p);
    },
    sendVideo: async function (uid, payload) {
      var p = payload || {};
      var raw = trimStr(p.payload || p.url);
      if (!raw) return { ok: false, reason: 'invalid_payload' };
      state.stats.sends++;
      var base = mediaNodeCount();
      var res = await uiSendFile({
        mode: String(raw).slice(0, 5) === 'data:' ? 'dataurl' : 'url',
        payload: raw,
        filename: p.filename || 'video.mp4',
      });
      if (!res.ok) return res;
      if (!(await waitForMediaEcho(base, CONF.mediaConfirmMs))) {
        return { ok: false, reason: 'send_unconfirmed', detail: 'no_media_echo' };
      }
      pushSent(uid, {
        msgId: 'vid-' + Date.now().toString(36),
        from: 'seller',
        type: 'video',
        content: res.filename,
        ts: Date.now(),
      });
      return res;
    },
    sendCouponByName: async function (uid, name) {
      var target = trimStr(name);
      if (!target) return { ok: false, reason: 'invalid_payload' };
      var list = await pageJson('/latitude/coupon/allCouponList', { query: { uid: String(uid || '') } });
      if (!list.ok) return { ok: false, reason: 'coupon_list_failed', status: list.status };
      var d = (list.data && list.data.result) || {};
      var arr = d.allMallCouponList || d.couponList || [];
      var hit = null;
      for (var i = 0; i < arr.length; i++) {
        var desc = trimStr(arr[i].batchDesc || arr[i].batch_desc || arr[i].name || '');
        if (desc && desc === target) {
          hit = arr[i];
          break;
        }
        if (desc && target && desc.indexOf(target) >= 0) hit = hit || arr[i];
      }
      if (!hit) return { ok: false, reason: 'coupon_not_found' };
      var body = { uid: String(uid || ''), batch_id: hit.batchId || hit.batch_id, mall_id: hit.mallId || hit.mall_id };
      var r = await pageJson('/plateau/message/coupon_card/send', { method: 'POST', body: body });
      if (!apiOk(r)) return { ok: false, reason: 'send_failed', status: r.status };
      pushSent(uid, {
        msgId: 'cpn-' + Date.now().toString(36),
        from: 'seller',
        type: 'card',
        content: target,
        ts: Date.now(),
      });
      return { ok: true };
    },
    agreeModifyAddress: async function (uid) {
      return cardAction('/latitude/order/remarks/mallConfirm', { uid: String(uid || ''), type: 1 });
    },
    agreeOrderRemarks: async function (uid) {
      return cardAction('/latitude/order/remarks/mallConfirm', { uid: String(uid || ''), type: 2 });
    },
    appealCashBack: async function (uid) {
      return cardAction('/plateau/message/callback', { uid: String(uid || ''), action: 'cash_back_appeal' });
    },
    favoriteConversation: async function (uid) {
      try {
        var r = await pageJson('/plateau/chat/mark_conversation', {
          method: 'POST',
          body: { uid: String(uid || ''), mark: 1 },
        });
        return { ok: apiOk(r) };
      } catch (e) {
        return { ok: false, reason: 'send_failed' };
      }
    },
    markConversationRead: async function (uid) {
      try {
        var r = await pageJson('/plateau/chat/mark_conversation', {
          method: 'POST',
          body: { uid: String(uid || ''), mark: 0 },
        });
        return { ok: apiOk(r) };
      } catch (e) {
        return { ok: false, reason: 'send_failed' };
      }
    },
    anti: function () {
      return {
        value: pickAnti(),
        ageMs: state.anti.at ? Date.now() - state.anti.at : -1,
        path: state.anti.path,
        ttlMs: CONF.antiTtlMs,
      };
    },
    scanNow: function () {
      scanDom();
      return api.stats();
    },
    rescan: function () {
      return api.scanNow();
    },
    getMsgList: async function (uid) {
      return api.conversationHistory(uid, 20);
    },
    getChatHistory: async function (uid) {
      return api.conversationHistory(uid, 20);
    },
    dispose: function () {
      clearNativeTextSend();
      state.timers.forEach(function (t) {
        try {
          clearInterval(t);
        } catch (e) {}
      });
      state.timers = [];
      if (state.wmPersistTimer) {
        try {
          clearTimeout(state.wmPersistTimer);
        } catch (e) {}
        state.wmPersistTimer = null;
      }
      try {
        if (state.mo) state.mo.disconnect();
      } catch (e) {}
      state.eventHandlers = [];
    },
  };

  /* ------------------------------------------------------------------ *
   * 登录态巡检
   * ------------------------------------------------------------------ */
  var loginReported = false;
  function checkLogin() {
    var href = '';
    try {
      href = String(location.href || '');
    } catch (e) {}
    var loggedOut = /\/login(\/|\?|$)/.test(href) || /redirectUrl=/i.test(href);
    if (!loggedOut) {
      if (loginReported) {
        loginReported = false;
        emit('login_ok', { url: href });
      }
      return;
    }
    if (loginReported) return;
    loginReported = true;
    state.lastError = '拼多多后台未登录或会话已过期，请在店铺窗口完成登录';
    emit('need_login', { url: href });
  }

  /* ------------------------------------------------------------------ *
   * 启动
   * ------------------------------------------------------------------ */
  try {
    hookSockets();
    hookNetwork();
    loadWatermarks();
    state.activeUid = resolveActiveUid();
    addTimer(function () {
      try {
        state.activeUid = resolveActiveUid();
      } catch (e) {}
    }, 2000);

    var lastScan = 0;
    function scheduleScan() {
      var now = Date.now();
      if (now - lastScan < CONF.scanThrottleMs) return;
      lastScan = now;
      try {
        scanDom();
      } catch (e) {
        fail('scanDom.timer', e);
      }
    }
    addTimer(scheduleScan, CONF.pollMs);
    checkLogin();
    addTimer(checkLogin, 5000);
    try {
      state.mo = new MutationObserver(scheduleScan);
      state.mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (e) {}
    window.__pddWeb = api;
    scheduleScan();
    log('已启动 v' + VER + '，WS/DOM 双通道采集 + 持久化水位就绪');
  } catch (e) {
    state.lastError = '启动失败: ' + ((e && e.message) || e);
    window.__pddWeb = api;
    warn('启动失败', e);
  }
})();

