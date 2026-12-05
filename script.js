/* ============================================================
   我的小小世界 — 脚本
   ============================================================ */

// ==============================
//  工具函数
// ==============================

/** 获取今日日期字符串 YYYY-MM-DD（本地时间） */
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

/** 生成唯一 ID */
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

/** 统计中文字数 + 英文单词数 */
function countWords(text) {
  if (!text) return 0;
  // 中文：每个汉字计 1 字
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  // 英文单词
  const words = (text.match(/[a-zA-Z0-9]+/g) || []).length;
  // 其他非空白非标点字符
  const other = (text.match(/[^\u4e00-\u9fff\u3400-\u4dbfa-zA-Z0-9\s.,!?;:'"()\[\]{}，。！？；：""''（）、【】《》…—\-\/\\@#$%^&*+=~`|<>]/g) || []).length;
  return cjk + words + other;
}

/** 将富文本 HTML 转为纯文本（用于字数统计与导出） */
function htmlToText(html) {
  if (!html) return '';
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.innerText || div.textContent || '';
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return y + '-' + m + '-' + day + ' ' + h + ':' + min;
}

function showToast(msg) {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(function () { el.remove(); }, 2500);
}

// ==============================
//  确认对话框
// ==============================
function confirmDialog(msg) {
  return new Promise(function (resolve) {
    var overlay = document.getElementById('modalOverlay');
    document.getElementById('modalMsg').textContent = msg;
    overlay.classList.remove('hidden');

    function cleanup() {
      overlay.classList.add('hidden');
      document.getElementById('modalCancel').removeEventListener('click', onCancel);
      document.getElementById('modalConfirm').removeEventListener('click', onConfirm);
    }
    function onCancel() { cleanup(); resolve(false); }
    function onConfirm() { cleanup(); resolve(true); }

    document.getElementById('modalCancel').addEventListener('click', onCancel);
    document.getElementById('modalConfirm').addEventListener('click', onConfirm);
  });
}

// ==============================
//  localStorage 读写
// ==============================
function loadData(key, fallback) {
  try {
    var raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    console.warn('读取 ' + key + ' 失败:', e);
    return fallback;
  }
}

function saveData(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch (e) {
    console.warn('保存 ' + key + ' 失败:', e);
    showToast('保存失败，可能存储空间不足');
  }
}

// ==============================
//  全局数据
// ==============================
var articles = loadData('pw_articles', []);

/** 保证每篇文章/章节有稳定 id（老数据补齐） */
function ensureArticleShape(article) {
  if (!article || typeof article !== 'object') return article;
  if (Array.isArray(article.chapters)) {
    article.chapters.forEach(function (ch) { if (ch && !ch.id) ch.id = uid(); });
  }
  return article;
}
articles.forEach(ensureArticleShape);

var writingRecords = loadData('pw_writing_records', {});   // { "YYYY-MM-DD": 字数 }
var checkInRecords = loadData('pw_checkin_records', {});    // { "YYYY-MM-DD": true }
var settings = loadData('pw_settings', { dailyGoal: 2000 });
var pointsData = loadData('pw_points', { total: 0, redeemed: [] }); // { total, redeemed: ["giftName", ...] }
var contentLinks = loadData('pw_content_links', []); // 正文 ↔ 大纲/情节 关联

// 附加状态最后一次本地改动时间：用于判断本地/云端谁更新，避免签到与积分被旧快照覆盖
var stateUpdatedAt = loadData('pw_state_updated_at', 0);
// 应用云端状态时暂停回传，防止刚拉下来的数据又被立即推回去
var suppressStatePush = false;
var stateDirty = false;
// 本地状态所属账号：避免换账号登录时把上一个人的签到/积分推到新账号
var stateOwner = loadData('pw_state_owner', '');

function currentStateOwner() {
  if (!window.Cloud || !Cloud.user) return '';
  return String(Cloud.user.id || Cloud.user.username || '');
}

function saveContentLinks() {
  saveData('pw_content_links', contentLinks);
  markStateChanged();
}

var currentArticleId = null;       // 当前正在编辑的文章 ID
var currentChapterIdx = 0;         // 当前章节索引
var wordCountBeforeEdit = 0;       // 开始编辑时的字数，用于追踪增量
var lastSavedContent = '';         // 上次保存的内容快照
var saveTimer = null;              // 自动保存定时器
var isComposing = false;           // 中文输入法组合输入进行中（避免打断选字）

// ==============================
//  云端同步（登录后使用）
// ==============================
function cloudReady() {
  return !!(window.Cloud && Cloud.isLoggedIn());
}

function updateCloudStatus(text) {
  var el = document.getElementById('editorSaveStatus');
  if (el) el.textContent = text;
}

// 登录态变化回调（由 cloud.js 调用）
function onAuthChange(user) {
  if (user) {
    // 先保存正在编辑的内容（仅本地），避免云端数据覆盖前丢失本地改动；
    // 此时云端可能还没有这篇文章，交给随后的 syncFromCloud 统一写入
    if (currentArticleId) autoSave(true);
    syncFromCloud();
  }
  renderHome();
  renderEditor();
  renderStats();
}

// 把日期字符串转成毫秒时间戳，用于比较新旧
function timestampOf(v) {
  if (!v) return 0;
  var t = new Date(v).getTime();
  return isNaN(t) ? 0 : t;
}

// 拉取云端文章，与本地做「以较新为准」的合并（冲突检测 v1）
function syncFromCloud() {
  if (!window.Cloud) return;
  Cloud.listArticles().then(function (cloudArticles) {
    if (!cloudArticles) {
      showToast('云同步失败，请检查网络');
      return;
    }
    var cloudMap = {};
    cloudArticles.forEach(function (a) { cloudMap[a.id] = a; });

    var tasks = [];
    var merged = {};
    for (var i = 0; i < articles.length; i++) {
      var local = articles[i];
      var cloud = cloudMap[local.id];
      if (!cloud) {
        // 本地独有 → 推送到云端
        tasks.push(Cloud.createArticle(local));
        merged[local.id] = local;
      } else if (timestampOf(local.updatedAt) > timestampOf(cloud.updatedAt)) {
        // 本地更新 → 覆盖云端
        tasks.push(Cloud.updateArticle(local.id, local));
        merged[local.id] = local;
      } else {
        // 云端更新或相同 → 采用云端
        merged[local.id] = cloud;
      }
    }
    cloudArticles.forEach(function (c) {
      if (!merged[c.id]) merged[c.id] = c;
    });

    Promise.all(tasks).then(function () {
      articles = Object.keys(merged).map(function (k) { return merged[k]; });
      articles.sort(function (a, b) { return timestampOf(b.updatedAt) - timestampOf(a.updatedAt); });
      saveArticles();
      // 同步附加状态（签到/统计/设置/积分/礼物/故事工坊）
      return fetchAndApplyState();
    }).then(function (stateOk) {
      renderAfterSync();
      if (stateOk === false) {
        updateCloudStatus('未同步');
        showToast('云同步失败，签到与积分仍保存在本地');
        return;
      }
      // 同步完成，云端与本地已一致，清掉可能残留的保存状态提示
      updateCloudStatus('已同步');
      showToast('已同步到云端');
    });
  });
}

// 旧版云端快照没有时间戳：签到取并集、积分取较大值，避免任何一端的数据被覆盖
function mergeLegacyState(state) {
  if (!state || typeof state !== 'object') return state;

  var remoteCheckins = (state.checkInRecords && typeof state.checkInRecords === 'object')
    ? state.checkInRecords
    : {};
  var mergedCheckins = {};
  Object.keys(remoteCheckins).forEach(function (k) {
    if (remoteCheckins[k]) mergedCheckins[k] = true;
  });
  Object.keys(checkInRecords).forEach(function (k) {
    if (checkInRecords[k]) mergedCheckins[k] = true;
  });

  var remotePoints = (state.points && typeof state.points === 'object') ? state.points : {};
  var remoteRedeemed = Array.isArray(remotePoints.redeemed) ? remotePoints.redeemed.slice() : [];
  var localRedeemed = Array.isArray(pointsData.redeemed) ? pointsData.redeemed : [];
  localRedeemed.forEach(function (name) {
    if (remoteRedeemed.indexOf(name) === -1) remoteRedeemed.push(name);
  });

  state.checkInRecords = mergedCheckins;
  state.points = {
    total: Math.max(Number(remotePoints.total) || 0, Number(pointsData.total) || 0),
    redeemed: remoteRedeemed
  };
  return state;
}

// 拉取云端的附加状态并写回本地
function fetchAndApplyState() {
  if (!window.Cloud) return Promise.resolve();
  return Cloud.fetchState().then(function (state) {
    if (!state) return false;

    var cloudAt = Number(state.clientUpdatedAt) || 0;
    var me = currentStateOwner();
    var ownerChanged = !!(stateOwner && me && stateOwner !== me);

    // 本地有比云端更新的改动：保留本地并补传，不能用旧快照覆盖签到与积分
    if (!ownerChanged && stateUpdatedAt && stateUpdatedAt > cloudAt) {
      return pushStateToCloud();
    }

    // 旧版云端数据没有时间戳时先合并，保证签到记录与积分不丢失
    // 换账号登录时不合并，避免把上一个账号的数据带进新账号
    if (!cloudAt && !ownerChanged) state = mergeLegacyState(state);

    suppressStatePush = true;
    try {
      applyStateToLocal(state);
    } catch (e) {
      suppressStatePush = false;
      throw e;
    }
    suppressStatePush = false;

    stateOwner = me;
    saveData('pw_state_owner', stateOwner);

    if (!cloudAt && !ownerChanged) {
      // 合并后的结果回传一次，让云端补齐签到与积分
      stateDirty = true;
      stateUpdatedAt = Date.now();
      saveData('pw_state_updated_at', stateUpdatedAt);
      return pushStateToCloud();
    }

    stateDirty = false;
    stateUpdatedAt = cloudAt;
    saveData('pw_state_updated_at', stateUpdatedAt);
    return true;
  });
}

// 把云端状态写回本地内存与 localStorage
function applyStateToLocal(state) {
  if (state.settings) { settings = state.settings; saveUserSettings(); }
  if (state.points) { pointsData = state.points; savePoints(); }
  if (state.checkInRecords) { checkInRecords = state.checkInRecords; saveData('pw_checkin_records', checkInRecords); }
  if (state.writingRecords) { writingRecords = state.writingRecords; saveData('pw_writing_records', writingRecords); }
  if (state.gifts) { gifts = state.gifts; saveGifts(); }
  if (state.storyData) {
    var storyData = { projects: state.storyData };
    if (typeof swNormalizeStoryData === 'function') storyData = swNormalizeStoryData(storyData);
    saveData('pw_story_data', storyData);
    if (typeof swData !== 'undefined') swData = storyData;
  }
  if (state.storyLayout) {
    saveData('pw_story_layout', state.storyLayout);
    if (typeof swLayout !== 'undefined') swLayout = state.storyLayout;
  }
  if (Array.isArray(state.contentLinks)) {
    contentLinks = state.contentLinks;
    saveData('pw_content_links', contentLinks);
  }
}

// 同步完成后刷新各视图数据
function renderAfterSync() {
  flushPendingEdit().then(function () {
    renderHome();
    renderEditor();
    renderStats();
    renderCheckin();
    renderRedeemedGifts();
    if (typeof refreshCollections === 'function') refreshCollections();
    var storyView = document.getElementById('view-story');
    if (storyView && storyView.classList.contains('active') && typeof swOnViewEnter === 'function') {
      swOnViewEnter();
    }
  });
}

// ==============================
//  附加状态实时同步（签到/统计/设置/积分/礼物/故事工坊）
//  =改动后防抖 1.5s 推送到云端
// ==============================
var statePushTimer = null;

function scheduleStatePush() {
  if (suppressStatePush) return;
  if (!cloudReady() || !window.Cloud) return;
  if (statePushTimer) clearTimeout(statePushTimer);
  statePushTimer = setTimeout(function () {
    statePushTimer = null;
    pushStateToCloud();
  }, 1500);
}

// 标记签到/积分等附加状态已改动，并安排上传
function markStateChanged() {
  if (suppressStatePush) return;
  stateDirty = true;
  stateUpdatedAt = Date.now();
  saveData('pw_state_updated_at', stateUpdatedAt);
  scheduleStatePush();
}

// 汇总需要上传的附加状态
function buildStateSnapshot() {
  var swProj = (typeof swData !== 'undefined') ? swData.projects : [];
  var swLay = (typeof swLayout !== 'undefined') ? swLayout : {};
  return {
    settings: settings,
    points: pointsData,
    checkInRecords: checkInRecords,
    writingRecords: writingRecords,
    gifts: gifts,
    storyData: swProj,
    storyLayout: swLay,
    contentLinks: contentLinks,
    clientUpdatedAt: stateUpdatedAt
  };
}

// 上传附加状态；失败时明确提示，不再静默丢数据
function pushStateToCloud(options) {
  if (!cloudReady() || !window.Cloud) return Promise.resolve(false);
  if (statePushTimer) {
    clearTimeout(statePushTimer);
    statePushTimer = null;
  }
  var snapshotAt = stateUpdatedAt;
  return Cloud.saveState(buildStateSnapshot(), options).then(function (r) {
    if (r && r.ok) {
      // 若上传期间又有新改动，不能把新改动标记成已同步
      if (stateUpdatedAt === snapshotAt) stateDirty = false;
      stateOwner = currentStateOwner();
      saveData('pw_state_owner', stateOwner);
      updateCloudStatus('已同步');
      return true;
    }
    updateCloudStatus('未同步');
    return false;
  });
}

// 页面关闭或切到后台时立即上传，避免 1.5 秒防抖还没触发就丢失
function flushStatePush() {
  if (!stateDirty) return;
  if (!cloudReady() || !window.Cloud) return;
  if (statePushTimer) {
    clearTimeout(statePushTimer);
    statePushTimer = null;
  }
  try {
    Cloud.saveState(buildStateSnapshot(), { keepalive: true }).catch(function () { });
  } catch (e) { /* 忽略页面关闭时的上传异常 */ }
}

// ==============================
//  导航系统
// ==============================
function switchView(viewName) {
  // 离开编辑器前，先保存尚未自动保存的内容，避免切换视图时丢失
  var prev = document.querySelector('.view.active');
  if (prev && prev.id === 'view-editor' && viewName !== 'editor') {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (currentArticleId) autoSave();
  }

  document.querySelectorAll('.view').forEach(function (v) { v.classList.remove('active'); });
  var target = document.getElementById('view-' + viewName);
  if (target) target.classList.add('active');

  // 专注模式只属于编辑器：离开编辑器时自动退出，避免首页 / 签到页没有导航栏
  if (viewName !== 'editor' && focusMode) {
    focusMode = false;
    applyFocusMode(true);
  }

  document.querySelectorAll('.nav-links a').forEach(function (a) { a.classList.remove('active'); });
  var link = document.querySelector('.nav-links a[data-view="' + viewName + '"]');
  if (link) link.classList.add('active');

  // 关闭移动端菜单
  document.getElementById('navLinks').classList.remove('open');

  // 页面渲染
  if (viewName === 'home') renderHome();
  if (viewName === 'editor') renderEditor();
  if (viewName === 'collections') { if (typeof refreshCollections === 'function') refreshCollections(); }
  if (viewName === 'story') { if (typeof swOnViewEnter === 'function') swOnViewEnter(); }
  if (viewName === 'checkin') renderCheckin();
  if (viewName === 'stats') renderStats();
}

// 导航点击事件
document.querySelectorAll('[data-view]').forEach(function (el) {
  el.addEventListener('click', function (e) {
    e.preventDefault();
    var viewName = el.getAttribute('data-view');
    switchView(viewName);

    // 首页快捷按钮中的「开始写作」还需要新建文章
    if (el.getAttribute('data-action') === 'new') {
      createNewArticle();
    }
  });
});

// 移动端菜单
document.getElementById('navToggle').addEventListener('click', function () {
  document.getElementById('navLinks').classList.toggle('open');
});

// ==============================
//  字数统计逻辑
// ==============================

/** 获取当天写作记录的字数 */
function getTodayWordCount() {
  return writingRecords[todayStr()] || 0;
}

/** 记录当天新增字数 */
function addTodayWords(delta) {
  if (delta <= 0) return;
  var today = todayStr();
  writingRecords[today] = (writingRecords[today] || 0) + delta;
  saveData('pw_writing_records', writingRecords);
  markStateChanged();
}

/** 获取本月累计字数 */
function getMonthWordCount() {
  var d = new Date();
  var year = d.getFullYear();
  var month = String(d.getMonth() + 1).padStart(2, '0');
  var prefix = year + '-' + month + '-';
  var total = 0;
  Object.keys(writingRecords).forEach(function (date) {
    if (date.startsWith(prefix)) {
      total += writingRecords[date];
    }
  });
  return total;
}

/** 获取累计总字数 */
function getTotalWordCount() {
  var total = 0;
  Object.keys(writingRecords).forEach(function (date) {
    total += writingRecords[date];
  });
  return total;
}

/** 获取文章全部章节的总字数 */
function getArticleWordCount(article) {
  if (!article) return 0;
  if (article.isSeries && article.chapters) {
    return article.chapters.reduce(function (sum, ch) { return sum + countWords(htmlToText(ch.content || '')); }, 0);
  }
  return countWords(htmlToText(article.content || ''));
}

/** 获取当前章节内容 */
function getCurrentChapterContent(article) {
  if (!article) return '';
  if (article.isSeries && article.chapters && article.chapters.length > 0) {
    var idx = Math.min(currentChapterIdx, article.chapters.length - 1);
    return article.chapters[idx].content || '';
  }
  return article.content || '';
}

/** 判断是否为系列文章 */
function isSeries(article) {
  return article && article.isSeries === true;
}

// ==============================
//  编辑器 —— 字数追踪
// ==============================

function startEditTracking(article) {
  // 记录开始编辑时的总字数
  wordCountBeforeEdit = getArticleWordCount(article);
  lastSavedContent = getCurrentChapterContent(article);
}

function recordEditDelta(article) {
  // 计算当前内容与上次保存内容的字数差
  var currentContent = getCurrentChapterContent(article);
  var currentWords = countWords(htmlToText(currentContent));
  var lastWords = countWords(htmlToText(lastSavedContent));

  // 只有当前字数超过之前记录时才计入新增
  var delta = currentWords - lastWords;
  if (delta > 0) {
    addTodayWords(delta);
  }
  // 更新快照
  lastSavedContent = currentContent;
}

// ==============================
//  编辑器核心
// ==============================

function createNewArticle() {
  // 新建前先保存当前文章
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (currentArticleId) {
    autoSave();
  }
  var article = {
    id: uid(),
    title: '未命名文章',
    content: '',
    isSeries: false,
    chapters: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  articles.unshift(article);
  saveArticles();
  if (cloudReady()) {
    Cloud.createArticle(article).then(function (created) {
      if (created) updateCloudStatus('已同步');
    });
  }
  selectArticle(article.id);
  switchView('editor');
  showToast('已创建新文章');
}

function saveArticles() {
  saveData('pw_articles', articles);
}

function selectArticle(id) {
  // 切换文章前先保存当前文章的待保存内容
  flushPendingEdit().then(function () {
    currentArticleId = id;
    currentChapterIdx = 0;
    renderEditor();
  });
}

function getArticleById(id) {
  return articles.find(function (a) { return a.id === id; }) || null;
}

function deleteArticle(id) {
  var article = getArticleById(id);
  if (!article) return;
  confirmDialog('确定要删除「' + article.title + '」吗？此操作不可恢复。').then(function (confirmed) {
    if (!confirmed) return;
    articles = articles.filter(function (a) { return a.id !== id; });
    saveArticles();
    if (cloudReady()) { Cloud.deleteArticle(id); }
    if (currentArticleId === id) {
      currentArticleId = null;
    }
    renderEditor();
    renderStats();
    showToast('已删除');
  });
}

function renameArticle(id) {
  var article = getArticleById(id);
  if (!article) return;
  var newTitle = prompt('请输入新标题：', article.title);
  if (newTitle && newTitle.trim()) {
    article.title = newTitle.trim();
    article.updatedAt = new Date().toISOString();
    saveArticles();
    renderEditor();
    showToast('已重命名');
  }
}

function exportTxt(article, scope) {
  if (!article) return;
  var chapters = (article.isSeries && article.chapters && article.chapters.length)
    ? article.chapters
    : [{ title: article.title, content: article.content }];
  if (scope === 'chapter' && chapters.length > 1) {
    var idx = article.id === currentArticleId ? Math.min(currentChapterIdx, chapters.length - 1) : 0;
    chapters = [chapters[idx]];
  }
  var text = chapters.map(function (ch, i) {
    var head = (chapters.length > 1 ? '第' + (i + 1) + '章 ' : '') + (ch.title || '');
    return head + '\n\n' + htmlToText(ch.content || '');
  }).join('\n\n');
  var blob = new Blob(['\uFEFF' + text], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, (article.title || '导出') + '.txt');
  showToast('已导出 TXT');
}

// ==============================
//  文件下载 / Word / PDF / TXT 导入 / 导出
// ==============================

function triggerBlobDownload(blob, filename) {
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = filename || '导出';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}

function el(id) { return document.getElementById(id); }

// ---- 导出弹窗 ----
var exportFormat = 'docx';        // docx | pdf | epub | txt
var exportScope = 'article';      // chapter | article
var exportArticleId = null;       // 本次要导出的文章（可能是作品管理里点的那篇）

function setChips(containerId, attr, value) {
  var box = el(containerId);
  if (!box) return;
  box.querySelectorAll('.annot-chip').forEach(function (chip) {
    chip.classList.toggle('active', chip.getAttribute(attr) === value);
  });
}

function setExportLabelHidden(id, hidden) {
  var input = el(id);
  if (!input) return;
  var label = input.closest ? input.closest('.doc-check') : input.parentNode;
  if (label) label.classList.toggle('hidden', hidden);
}

function syncExportRows() {
  var isTxt = exportFormat === 'txt';
  var isEpub = exportFormat === 'epub';
  el('exportExtrasRow').classList.toggle('hidden', isTxt);
  el('exportLayoutRow').classList.toggle('hidden', isTxt);
  // EPUB 由阅读器排版，纸张 / 页边距 / 页码等设置不适用
  el('exportMore').classList.toggle('hidden', isTxt || isEpub);
  setExportLabelHidden('exportChapterBreak', isEpub);
  setExportLabelHidden('exportPageNumbers', isEpub);
  if (isTxt) el('exportScopeRow').classList.toggle('hidden', exportScopeHidden);

  var needLogin = !isTxt && !cloudReady();
  var notes = '';
  if (needLogin) {
    notes = '导出 Word / PDF / EPUB 需要登录后使用；离线可用「纯文本」。';
  } else if (isEpub) {
    notes = 'EPUB 适合手机、iPad 和电子书阅读器，生成后可导入 Apple Books 等阅读应用。';
  }
  el('exportNotes').textContent = notes;
  el('btnExportConfirm').disabled = needLogin;
}

var exportScopeHidden = true;

function openExportModal(articleId) {
  var id = articleId || currentArticleId;
  var article = getArticleById(id);
  if (!article) { showToast('请先选择一篇文章'); return; }
  exportArticleId = id;

  var series = isSeries(article) && article.chapters && article.chapters.length > 0;
  // 只有正在编辑的系列文章才知道「当前章节」；从作品管理点进来时只能整篇导出
  exportScopeHidden = !series || id !== currentArticleId;
  el('exportScopeRow').classList.toggle('hidden', exportScopeHidden);
  exportScope = (series && id === currentArticleId) ? 'chapter' : 'article';

  setChips('exportFormat', 'format', exportFormat);
  setChips('exportScope', 'scope', exportScope);
  syncExportRows();
  el('exportModal').classList.remove('hidden');
}

function closeExportModal() {
  el('exportModal').classList.add('hidden');
}

function buildExportParams() {
  var checked = function (id) { return el(id).checked ? '1' : '0'; };
  var params = {
    scope: exportScope,
    includeTitle: checked('exportIncludeTitle'),
    includeChapterTitles: checked('exportChapterTitles'),
    chapterPageBreak: checked('exportChapterBreak'),
    pageNumbers: checked('exportPageNumbers'),
    includeCover: checked('exportCover'),
    includeToc: checked('exportToc'),
    includeAnnotations: checked('exportAnnotations'),
    includeOutline: checked('exportOutline'),
    paper: el('exportPaper').value,
    marginMm: el('exportMargin').value,
    fontSizePt: el('exportFontSize').value,
    lineSpacing: el('exportLineSpacing').value,
    headerTitle: el('exportHeaderTitle').value.trim(),
    author: el('exportAuthor').value.trim()
  };
  if (exportScope === 'chapter') {
    var info = getCurrentChapterInfo();
    if (exportArticleId === currentArticleId && info && info.chapterId) params.chapterId = info.chapterId;
  }
  return params;
}

function runExport() {
  var article = getArticleById(exportArticleId);
  if (!article) { showToast('文章不存在'); return; }
  if (exportFormat === 'txt') {
    exportTxt(article, exportScope);
    closeExportModal();
    return;
  }
  if (!cloudReady()) { showToast('导出 Word / PDF / EPUB 需要登录后使用'); return; }

  var btn = el('btnExportConfirm');
  btn.disabled = true;
  btn.textContent = '导出中…';
  var format = exportFormat;

  flushPendingEdit().then(function () {
    return Cloud.exportDocument(article.id, format, buildExportParams());
  }).then(function (res) {
    btn.disabled = false;
    btn.textContent = '导出';
    if (!res || !res.ok) {
      showToast((res && res.error) || '导出失败，请稍后再试');
      return;
    }
    var ext = format === 'pdf' ? '.pdf' : (format === 'epub' ? '.epub' : '.docx');
    var name = res.filename || (article.title + ext);
    triggerBlobDownload(res.blob, name);
    showToast('已导出 ' + name);
    closeExportModal();
  });
}

// ---- 文档导入弹窗（Word / PDF / TXT 共用） ----
var wordPreviewId = null;
var importFormat = 'docx'; // docx | pdf | txt
var IMPORT_TITLES = { docx: '导入 Word 文档', pdf: '导入 PDF 文档', txt: '导入 TXT 文档' };

function closeWordImportModal() {
  el('wordImportModal').classList.add('hidden');
  wordPreviewId = null;
}

function openWordImportLoading(filename, format) {
  importFormat = IMPORT_TITLES[format] ? format : 'docx';
  wordPreviewId = null;
  el('wordImportTitleLabel').textContent = IMPORT_TITLES[importFormat];
  el('wordImportHint').textContent = '正在解析「' + filename + '」…';
  el('wordImportHint').classList.remove('hidden');
  el('wordImportForm').classList.add('hidden');
  el('btnWordImportConfirm').disabled = true;
  el('btnWordImportConfirm').textContent = '确认导入';
  el('wordImportModal').classList.remove('hidden');
}

function renderWordImportPreview(p) {
  wordPreviewId = p.previewId;
  el('wordImportHint').classList.add('hidden');
  el('wordImportForm').classList.remove('hidden');
  el('wordImportTitle').value = p.suggestedTitle || '';

  var stats = p.stats || {};
  el('wordImportMeta').textContent =
    '共 ' + (p.chars || 0) + ' 字 · 段落 ' + (stats.paragraphs || 0) +
    ' · 标题 ' + (stats.headings || 0) + ' · 列表 ' + (stats.lists || 0);
  el('wordImportPreview').textContent = p.previewText || '';

  // 导入目标
  var sel = el('wordImportTarget');
  sel.innerHTML = '<option value="new">新建一篇文章</option>';
  articles.slice(0, 50).forEach(function (a) {
    var o = document.createElement('option');
    o.value = 'append:' + a.id;
    o.textContent = '追加到「' + a.title + '」';
    sel.appendChild(o);
  });

  // 按标题拆章
  var splitRow = el('wordImportSplitRow');
  var splitBox = el('wordImportSplit');
  var levelSel = el('wordImportSplitLevel');
  splitBox.checked = false;
  levelSel.classList.add('hidden');
  if (p.canSplitByHeadings) {
    splitRow.classList.remove('hidden');
    levelSel.innerHTML = '';
    for (var lv = p.minimalHeadingLevel || 1; lv <= 6; lv++) {
      var opt = document.createElement('option');
      opt.value = String(lv);
      opt.textContent = '第 ' + lv + ' 级标题';
      levelSel.appendChild(opt);
    }
    levelSel.value = String(p.minimalHeadingLevel || 1);
  } else {
    splitRow.classList.add('hidden');
  }

  var notes = [];
  if (p.unsupported && p.unsupported.length) notes.push('未导入：' + p.unsupported.join('；'));
  if (p.warnings && p.warnings.length) notes.push('提示：' + p.warnings.slice(0, 3).join('；'));
  el('wordImportNotes').textContent = notes.join('\n');

  el('btnWordImportConfirm').disabled = false;
}

/** 导入成功后把服务端返回的文章落到本地并刷新界面 */
function applyImportedArticle(article) {
  if (!article) return;
  ensureArticleShape(article);
  var idx = -1;
  for (var i = 0; i < articles.length; i++) {
    if (articles[i].id === article.id) { idx = i; break; }
  }
  if (idx >= 0) articles[idx] = article;
  else articles.unshift(article);
  saveArticles();
  renderEditor();
  renderStats();
  renderHome();
}

function commitWordImport() {
  if (!wordPreviewId) return;
  var title = el('wordImportTitle').value.trim();
  if (!title) { showToast('请填写文章标题'); return; }

  var targetVal = el('wordImportTarget').value;
  var target = targetVal.indexOf('append:') === 0
    ? { mode: 'append', articleId: targetVal.slice(7) }
    : { mode: 'new', articleId: '' };
  var split = el('wordImportSplit').checked;
  var splitLevel = parseInt(el('wordImportSplitLevel').value, 10) || 1;

  var btn = el('btnWordImportConfirm');
  btn.disabled = true;
  btn.textContent = '导入中…';

  var commit = importFormat === 'pdf' ? Cloud.commitPdf
    : (importFormat === 'txt' ? Cloud.commitTxt : Cloud.commitDocx);
  flushPendingEdit().then(function () {
    return commit({
      previewId: wordPreviewId,
      title: title,
      split: split,
      splitLevel: splitLevel,
      target: target
    });
  }).then(function (r) {
    btn.disabled = false;
    btn.textContent = '确认导入';
    if (!r || !r.ok || !r.data || !r.data.article) {
      showToast((r && r.data && r.data.error) || '导入失败，请重试');
      return;
    }
    applyImportedArticle(r.data.article);
    closeWordImportModal();
    showToast('已导入「' + r.data.article.title + '」');
  });
}

document.getElementById('btnExport').addEventListener('click', function () { openExportModal(currentArticleId); });
document.getElementById('btnExportClose').addEventListener('click', closeExportModal);
document.getElementById('btnExportCancel').addEventListener('click', closeExportModal);
document.getElementById('btnExportConfirm').addEventListener('click', runExport);
document.getElementById('exportModal').addEventListener('click', function (e) {
  if (e.target === el('exportModal')) closeExportModal();
});
document.getElementById('exportFormat').addEventListener('click', function (e) {
  var chip = e.target.closest('.annot-chip');
  if (!chip) return;
  exportFormat = chip.getAttribute('data-format');
  setChips('exportFormat', 'format', exportFormat);
  syncExportRows();
});
document.getElementById('exportScope').addEventListener('click', function (e) {
  var chip = e.target.closest('.annot-chip');
  if (!chip) return;
  exportScope = chip.getAttribute('data-scope');
  setChips('exportScope', 'scope', exportScope);
});

/** 上传文件 → 服务端解析预览（Word / PDF / TXT 共用同一弹窗） */
function runImportPreview(file, format) {
  openWordImportLoading(file.name, format);
  var preview = format === 'pdf' ? Cloud.previewPdf
    : (format === 'txt' ? Cloud.previewTxt : Cloud.previewDocx);
  var fallback = format === 'pdf'
    ? '解析失败，请确认文件是有效的 PDF'
    : (format === 'txt' ? '解析失败，请确认文件是有效的 .txt 文本' : '解析失败，请确认文件是有效的 .docx');
  preview(file).then(function (r) {
    if (!r || !r.ok || !r.data || !r.data.preview) {
      closeWordImportModal();
      showToast((r && r.data && r.data.error) || (r && r.error) || fallback);
      return;
    }
    renderWordImportPreview(r.data.preview);
  });
}

document.getElementById('btnImportWord').addEventListener('click', function () {
  if (!cloudReady()) { showToast('导入 Word 需要登录后使用'); return; }
  document.getElementById('wordImportFile').click();
});
document.getElementById('wordImportFile').addEventListener('change', function (e) {
  var file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (/\.doc$/i.test(file.name)) {
    showToast('暂不支持旧版 .doc，请在 Word 中「另存为」.docx 后再导入');
    return;
  }
  if (!/\.docx$/i.test(file.name)) {
    showToast('仅支持 .docx 文件');
    return;
  }
  runImportPreview(file, 'docx');
});
document.getElementById('btnImportPdf').addEventListener('click', function () {
  if (!cloudReady()) { showToast('导入 PDF 需要登录后使用'); return; }
  document.getElementById('pdfImportFile').click();
});
document.getElementById('pdfImportFile').addEventListener('change', function (e) {
  var file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!/\.pdf$/i.test(file.name)) {
    showToast('仅支持 .pdf 文件');
    return;
  }
  runImportPreview(file, 'pdf');
});
document.getElementById('btnImportTxt').addEventListener('click', function () {
  if (!cloudReady()) { showToast('导入 TXT 需要登录后使用'); return; }
  document.getElementById('txtImportFile').click();
});
document.getElementById('txtImportFile').addEventListener('change', function (e) {
  var file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!/\.txt$/i.test(file.name)) {
    showToast('仅支持 .txt 文件');
    return;
  }
  runImportPreview(file, 'txt');
});
document.getElementById('btnWordImportClose').addEventListener('click', closeWordImportModal);
document.getElementById('btnWordImportCancel').addEventListener('click', closeWordImportModal);
document.getElementById('btnWordImportConfirm').addEventListener('click', commitWordImport);
document.getElementById('wordImportModal').addEventListener('click', function (e) {
  if (e.target === el('wordImportModal')) closeWordImportModal();
});
document.getElementById('wordImportSplit').addEventListener('change', function () {
  el('wordImportSplitLevel').classList.toggle('hidden', !this.checked);
});

// ---- 章节操作 ----
function addChapter(articleId) {
  var article = getArticleById(articleId);
  if (!article) return;
  flushPendingEdit().then(function () {
    if (!article.isSeries) {
      // 将现有内容转为章节
      article.isSeries = true;
      article.chapters = [{ id: uid(), title: '第1章', content: article.content || '' }];
      article.content = '';
      currentChapterIdx = 0;
    }
    var chNum = article.chapters.length + 1;
    article.chapters.push({ id: uid(), title: '第' + chNum + '章', content: '' });
    currentChapterIdx = article.chapters.length - 1;
    article.updatedAt = new Date().toISOString();
    saveArticles();
    renderEditor();
  });
}

function deleteChapter(articleId, chIdx) {
  var article = getArticleById(articleId);
  if (!article || !article.chapters) return;
  if (article.chapters.length <= 1) {
    showToast('至少保留一个章节');
    return;
  }
  confirmDialog('确定删除「' + article.chapters[chIdx].title + '」吗？').then(function (ok) {
    if (!ok) return;
    flushPendingEdit().then(function () {
      article.chapters.splice(chIdx, 1);
      if (currentChapterIdx >= article.chapters.length) {
        currentChapterIdx = article.chapters.length - 1;
      }
      article.updatedAt = new Date().toISOString();
      saveArticles();
      renderEditor();
    });
  });
}

// ==============================
//  编辑器渲染
// ==============================
function renderEditor() {
  var article = getArticleById(currentArticleId);
  var listEl = document.getElementById('articleList');
  var sidebarHint = document.getElementById('sidebarHint');
  var editorEmpty = document.getElementById('editorEmpty');
  var editorWorkspace = document.getElementById('editorWorkspace');
  var searchTerm = (document.getElementById('articleSearch').value || '').toLowerCase();
  if (typeof syncEditorCollectionSelect === 'function') syncEditorCollectionSelect();

  // 文章列表（支持按合集筛选）
  var filtered = articles;
  if (searchTerm) {
    filtered = filtered.filter(function (a) { return a.title.toLowerCase().indexOf(searchTerm) !== -1; });
  }
  if (typeof collectionIdOfArticle === 'function') {
    var colFilter = getCollectionFilter();
    if (colFilter === '__none__') {
      filtered = filtered.filter(function (a) { return !collectionIdOfArticle(a.id); });
    } else if (colFilter) {
      filtered = filtered.filter(function (a) { return collectionIdOfArticle(a.id) === colFilter; });
    }
  }
  listEl.innerHTML = '';
  filtered.forEach(function (a) {
    var li = document.createElement('li');
    li.className = (a.id === currentArticleId) ? 'active' : '';
    li.setAttribute('data-article-id', a.id);
    li.innerHTML = '<span class="al-title">' + escapeHtml(a.title) + '</span><span class="al-count">' + getArticleWordCount(a) + '字</span>';
    li.addEventListener('click', function () { selectArticle(a.id); });
    listEl.appendChild(li);
  });

  if (filtered.length === 0) {
    sidebarHint.classList.remove('hidden');
  } else {
    sidebarHint.classList.add('hidden');
  }

  // 是否有选中的文章
  if (!article) {
    editorEmpty.classList.remove('hidden');
    editorWorkspace.classList.add('hidden');
    annotations = [];
    annotLoadKey = null;
    annotAnchors = {};
    renderAnnotationPanel();
    renderAnnotationMarks();
    return;
  }

  editorEmpty.classList.add('hidden');
  editorWorkspace.classList.remove('hidden');

  // 初始化编辑追踪
  startEditTracking(article);

  // 标题
  document.getElementById('editorTitle').value = article.title;

  // 章节
  var chapterBar = document.getElementById('chapterBar');
  var chapterTabs = document.getElementById('chapterTabs');
  var addChapterBtn = document.getElementById('btnAddChapter');

  if (article.isSeries && article.chapters && article.chapters.length > 0) {
    chapterBar.style.display = 'flex';
    chapterTabs.innerHTML = '';
    article.chapters.forEach(function (ch, i) {
      var tab = document.createElement('span');
      tab.className = 'chapter-tab' + (i === currentChapterIdx ? ' active' : '');
      var titleText = ch.title || '第' + (i + 1) + '章';
      tab.innerHTML = escapeHtml(titleText) + (article.chapters.length > 1 ? '<span class="ch-del" data-idx="' + i + '">×</span>' : '');
      tab.querySelector('.ch-del') && tab.querySelector('.ch-del').addEventListener('click', function (e) {
        e.stopPropagation();
        deleteChapter(article.id, parseInt(this.getAttribute('data-idx')));
      });
      tab.addEventListener('click', function () {
        // 切换章节前先保存当前章节未保存的内容，避免丢失
        flushPendingEdit().then(function () {
          currentChapterIdx = i;
          renderEditor();
        });
      });
      chapterTabs.appendChild(tab);
    });
  } else {
    chapterBar.style.display = 'flex';
    chapterTabs.innerHTML = '<span class="chapter-tab active">正文</span>';
  }

  // 正文
  var content = getCurrentChapterContent(article);
  document.getElementById('editorContent').innerHTML = content;
  lastSnapshotTime = Date.now();
  lastSnapshotContent = content;

  // 更新状态
  updateEditorStatus(article);

  // 同步工具栏按钮状态
  syncToolbarState();

  // 批注：加载当前文章批注并重算锚点
  loadAnnotations();
  annotRecompute();
  renderAnnotationPanel();
  renderAnnotationMarks();
}

function updateEditorStatus(article) {
  var el = document.getElementById('editorContent');
  var content = (el && (el.innerText || el.textContent)) || '';
  var wc = countWords(content);
  document.getElementById('editorWordCount').textContent = wc + ' 字';
  document.getElementById('editorLastModified').textContent = '修改于 ' + formatDate(article ? article.updatedAt : '');
}

// ==============================
//  编辑器事件
// ==============================

// 自动保存（skipCloud 为 true 时只写本地，用于登录同步前的保护性保存）
function autoSave(skipCloud) {
  var article = getArticleById(currentArticleId);
  if (!article) return;

  var title = document.getElementById('editorTitle').value.trim();
  var content = document.getElementById('editorContent').innerHTML;

  article.title = title || '未命名文章';
  article.updatedAt = new Date().toISOString();

  if (article.isSeries && article.chapters && article.chapters.length > 0) {
    var idx = Math.min(currentChapterIdx, article.chapters.length - 1);
    article.chapters[idx].content = content;
  } else {
    article.content = content;
  }

  // 记录字数增量
  recordEditDelta(article);
  saveArticles();

  // 云端同步（异步，不阻塞本地保存；以本地为准直接覆盖）
  var cloudTask = Promise.resolve();
  if (cloudReady() && !skipCloud) {
    updateCloudStatus('保存中…');
    cloudTask = Cloud.updateArticle(article.id, article).then(function (res) {
      if (res && res.ok) {
        updateCloudStatus('已同步');
        maybeAutoSnapshot();
      } else {
        updateCloudStatus('未同步');
      }
    });
  } else {
    updateCloudStatus('已保存');
  }
  updateEditorStatus(article);

  // 同步更新侧边栏列表中的对应条目
  updateSidebarItem(article);

  return cloudTask;
}

/** 导出 / 导入前先把未保存的编辑落盘，避免服务端读到旧内容 */
function flushPendingEdit() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  var article = getArticleById(currentArticleId);
  var editor = document.getElementById('editorContent');
  if (!article || !editor) return Promise.resolve();
  if (editor.innerHTML === getCurrentChapterContent(article)) return Promise.resolve();
  return autoSave();
}

// ==============================
//  历史版本
// ==============================
var versionList = [];
var selectedVersion = null;
var lastSnapshotTime = 0;
var lastSnapshotContent = '';

/** 当前编辑目标（文章/章节）的信息与稳定 id */
function getCurrentChapterInfo() {
  var article = getArticleById(currentArticleId);
  if (!article) return null;
  if (article.isSeries && article.chapters && article.chapters.length > 0) {
    var idx = Math.min(currentChapterIdx, article.chapters.length - 1);
    var ch = article.chapters[idx];
    return { chapterId: ch.id || null, chapterTitle: ch.title || null };
  }
  return { chapterId: null, chapterTitle: null };
}

/** 编辑器里当前实时的富文本内容（含未保存修改） */
function getCurrentLiveContent() {
  var editor = document.getElementById('editorContent');
  return editor ? editor.innerHTML : '';
}

/** 打开历史版本弹窗 */
function openVersionHistory() {
  if (!currentArticleId) { showToast('请先选择一篇文章'); return; }
  if (!cloudReady()) { showToast('请先登录以使用历史版本'); return; }
  selectedVersion = null;
  document.getElementById('versionDiffToggle').checked = false;
  document.getElementById('versionModal').classList.remove('hidden');
  loadVersions();
}

function closeVersionHistory() {
  document.getElementById('versionModal').classList.add('hidden');
}

function loadVersions() {
  var article = getArticleById(currentArticleId);
  var info = getCurrentChapterInfo();
  Cloud.listVersions(article.id, info ? info.chapterId : null).then(function (list) {
    versionList = list || [];
    renderVersionList();
    renderVersionPreview();
  });
}

function renderVersionList() {
  var el = document.getElementById('versionList');
  if (versionList.length === 0) {
    el.innerHTML = '<p class="empty-hint">还没有历史版本，点击上方「保存当前快照」创建。</p>';
    return;
  }
  var srcLabel = { manual: '手动快照', autosave: '自动快照', restore: '恢复前快照' };
  el.innerHTML = versionList.map(function (v) {
    return '<div class="version-item' + (selectedVersion && selectedVersion.id === v.id ? ' active' : '') + '" data-vid="' + v.id + '">' +
      '<div class="vi-time">' + formatDate(v.createdAt) + '</div>' +
      '<div class="vi-source">' + (srcLabel[v.source] || v.source) + (v.chapterTitle ? ' · ' + escapeHtml(v.chapterTitle) : '') + '</div>' +
      '<div class="vi-title">' + escapeHtml(v.title || '') + '</div></div>';
  }).join('');
  el.querySelectorAll('.version-item').forEach(function (item) {
    item.addEventListener('click', function () { selectVersion(this.getAttribute('data-vid')); });
  });
}

function selectVersion(vid) {
  for (var i = 0; i < versionList.length; i++) {
    if (versionList[i].id === vid) { selectedVersion = versionList[i]; break; }
  }
  renderVersionList();
  renderVersionPreview();
}

function renderVersionPreview() {
  var contentEl = document.getElementById('versionPreviewContent');
  var titleEl = document.getElementById('versionPreviewTitle');
  if (!selectedVersion) {
    titleEl.textContent = '选择一个版本查看';
    contentEl.textContent = '';
    return;
  }
  titleEl.textContent = formatDate(selectedVersion.createdAt) + ' · ' + (selectedVersion.source || '');
  var versionText = htmlToText(selectedVersion.content || '');
  if (document.getElementById('versionDiffToggle').checked) {
    var currentText = htmlToText(getCurrentLiveContent());
    contentEl.innerHTML = renderDiffHtml(currentText, versionText);
  } else {
    contentEl.textContent = versionText;
  }
}

/** 把文本切成「句子级」片段，便于命中差异（对中文更友好） */
function sentenceTokenize(text) {
  var tokens = [];
  var parts = (text || '').split(/\n+/);
  parts.forEach(function (p) {
    p = p.trim();
    if (!p) return;
    var m = p.match(/[^。！？!?；;]+[。！？!?；;]?/g) || [p];
    m.forEach(function (s) { tokens.push(s); });
  });
  return tokens;
}

/** 句子级 LCS 差异，返回 [{t:'same'|'add'|'del', s}] */
function computeDiff(oldTokens, newTokens) {
  var n = oldTokens.length, m = newTokens.length;
  if (n === 0 && m === 0) return [];
  // 过大时退化为「整段删除 + 整段新增」，保护内存
  if (n * m > 4000000) {
    var fallback = oldTokens.map(function (s) { return { t: 'del', s: s }; });
    return fallback.concat(newTokens.map(function (s) { return { t: 'add', s: s }; }));
  }
  var dp = new Array(n + 1);
  for (var i = 0; i <= n; i++) { dp[i] = new Array(m + 1); for (var j = 0; j <= m; j++) dp[i][j] = 0; }
  for (i = 1; i <= n; i++) {
    for (j = 1; j <= m; j++) {
      if (oldTokens[i - 1] === newTokens[j - 1]) dp[i][j] = dp[i - 1][j - 1] + 1;
      else dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  var out = [];
  i = n; j = m;
  while (i > 0 && j > 0) {
    if (oldTokens[i - 1] === newTokens[j - 1]) { out.push({ t: 'same', s: oldTokens[i - 1] }); i--; j--; }
    else if (dp[i - 1][j] >= dp[i][j - 1]) { out.push({ t: 'del', s: oldTokens[i - 1] }); i--; }
    else { out.push({ t: 'add', s: newTokens[j - 1] }); j--; }
  }
  while (i > 0) { out.push({ t: 'del', s: oldTokens[i - 1] }); i--; }
  while (j > 0) { out.push({ t: 'add', s: newTokens[j - 1] }); j--; }
  out.reverse();
  return out;
}

function renderDiffHtml(oldText, newText) {
  var ops = computeDiff(sentenceTokenize(oldText), sentenceTokenize(newText));
  var html = '';
  ops.forEach(function (op) {
    var cls = op.t === 'add' ? 'diff-add' : (op.t === 'del' ? 'diff-del' : 'diff-same');
    html += '<span class="' + cls + '">' + escapeHtml(op.s) + '</span>';
  });
  return html;
}

/** 保存当前正文为一个版本快照，返回 Promise<boolean> */
function saveCurrentSnapshot(source) {
  var article = getArticleById(currentArticleId);
  if (!article) return Promise.resolve(false);
  if (!cloudReady()) { showToast('请先登录以使用历史版本'); return Promise.resolve(false); }
  var info = getCurrentChapterInfo();
  var snapshot = {
    chapterId: info ? info.chapterId : null,
    chapterTitle: info ? info.chapterTitle : null,
    title: article.title,
    content: getCurrentLiveContent(),
    source: source || 'manual'
  };
  return Cloud.createVersion(article.id, snapshot).then(function (v) {
    if (v) {
      lastSnapshotTime = Date.now();
      lastSnapshotContent = snapshot.content;
      showToast('已保存版本快照');
      return true;
    }
    showToast('版本快照保存失败');
    return false;
  });
}

/** 恢复所选版本：先快照当前，再覆盖正文并保存 */
function restoreVersion() {
  if (!selectedVersion) { showToast('请先选择一个版本'); return; }
  confirmDialog('恢复前会把当前正文先保存为一个快照，再用所选版本覆盖当前内容。确定恢复吗？').then(function (ok) {
    if (!ok) return;
    saveCurrentSnapshot('restore').then(function (success) {
      if (!success) { showToast('已取消恢复，当前内容未改动'); return; }
      document.getElementById('editorContent').innerHTML = selectedVersion.content || '';
      autoSave();
      closeVersionHistory();
      showToast('已恢复该版本');
    });
  });
}

function deleteVersion() {
  if (!selectedVersion) { showToast('请先选择一个版本'); return; }
  var article = getArticleById(currentArticleId);
  confirmDialog('确定删除此版本吗？').then(function (ok) {
    if (!ok) return;
    Cloud.deleteVersion(article.id, selectedVersion.id).then(function (okDel) {
      if (okDel) { selectedVersion = null; showToast('已删除版本'); loadVersions(); }
      else showToast('删除失败');
    });
  });
}

/** 距上次快照超过 5 分钟且内容变化时，自动存一条 autosave 快照 */
function maybeAutoSnapshot() {
  if (!cloudReady()) return;
  var article = getArticleById(currentArticleId);
  if (!article) return;
  var content = getCurrentLiveContent();
  var now = Date.now();
  if (lastSnapshotTime && content !== lastSnapshotContent && (now - lastSnapshotTime) > 5 * 60 * 1000) {
    var info = getCurrentChapterInfo();
    lastSnapshotTime = now;
    lastSnapshotContent = content;
    Cloud.createVersion(article.id, {
      chapterId: info ? info.chapterId : null,
      chapterTitle: info ? info.chapterTitle : null,
      title: article.title,
      content: content,
      source: 'autosave'
    });
  }
}

// ==============================
//  段落批注（稳定锚点定位 + 待修改清单）
// ==============================
var annotCats = { todo: '待改', idea: '灵感', logic: '逻辑', plot: '情节', wording: '用词', other: '其他' };

var annotations = [];         // 当前文章的批注（来自云端）
var annotLoadKey = null;      // 已加载批注对应的文章 id
var annotAnchors = {};        // id -> {start,end} 或 null（锚点失效）
var annotFilter = 'all';
var annotActiveId = null;
var annotPanelOpen = false;
var annotPending = null;      // 新建批注时采集好的锚点
var annotEditingId = null;    // 正在编辑的批注 id
var annotRefreshTimer = null;

function annotEl(id) { return document.getElementById(id); }

/** 编辑器当前正文元素 */
function annotEditor() { return annotEl('editorContent'); }

/** 当前编辑目标的章节 id（单篇正文为 null） */
function annotTargetChapterId() {
  var info = getCurrentChapterInfo();
  return info ? (info.chapterId || null) : null;
}

/**
 * 正文纯文本：按「所有文本节点顺序拼接」的规则（与 Range.toString 一致），
 * 保证偏移计算与锚点恢复使用同一套坐标系。
 */
function annotPlainText(root) {
  var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
  var out = '';
  var n;
  while ((n = walker.nextNode())) {
    if (n.nodeValue) out += n.nodeValue;
  }
  return out;
}

/** (node, offset) 位置 → 纯文本字符偏移；越界返回 -1 */
function annotOffsetOfPoint(root, node, offset) {
  var r = document.createRange();
  r.selectNodeContents(root);
  try { r.setEnd(node, offset); } catch (e) { return -1; }
  return r.toString().length;
}

/** 选区 → {start,end} 纯文本偏移（start 为 -1 表示选区不在正文内） */
function annotRangeOffsets(root, range) {
  return {
    start: annotOffsetOfPoint(root, range.startContainer, range.startOffset),
    end: annotOffsetOfPoint(root, range.endContainer, range.endOffset)
  };
}

/** 纯文本偏移 → DOM Range；文本为空或偏移越界时返回 null */
function annotRangeFromOffsets(root, start, end) {
  var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
  var idx = 0, node, sN = null, sO = 0, eN = null, eO = 0, last = null, lastLen = 0;
  while ((node = walker.nextNode())) {
    var len = node.nodeValue ? node.nodeValue.length : 0;
    if (len === 0) continue;
    if (sN === null && start <= idx + len) { sN = node; sO = Math.max(0, Math.min(len, start - idx)); }
    if (eN === null && end <= idx + len) { eN = node; eO = Math.max(0, Math.min(len, end - idx)); }
    last = node; lastLen = len;
    idx += len;
    if (sN && eN) break;
  }
  if (!sN) return null;
  if (!eN) { eN = last; eO = lastLen; }
  var r = document.createRange();
  try { r.setStart(sN, sO); r.setEnd(eN, eO); } catch (e) { return null; }
  return r;
}

/**
 * 锚点恢复：优先原位 → 原位置邻域 → 全文唯一匹配 → 前后文打分取最优。
 * 全部失败返回 -1（批注保留，标记为锚点失效，可手动重新关联）。
 */
function annotResolveAnchor(a, text) {
  var sel = a.selectedText || '';
  if (!sel) return -1;
  var len = sel.length;
  var off = (typeof a.offset === 'number' && a.offset >= 0) ? a.offset : -1;

  // 1) 原位置精确匹配
  if (off >= 0 && off + len <= text.length && text.substr(off, len) === sel) return off;

  // 2) 原位置邻域（±64 字）
  if (off >= 0) {
    var from = Math.max(0, off - 64);
    var seg = text.slice(from, Math.min(text.length, off + len + 64));
    var rel = seg.indexOf(sel);
    if (rel !== -1) return from + rel;
  }

  // 3) 全文唯一匹配
  var first = text.indexOf(sel);
  if (first !== -1 && text.indexOf(sel, first + 1) === -1) return first;
  if (first === -1) return -1;

  // 4) 前后文打分，取最高分
  var p = a.prefix || '', s = a.suffix || '';
  var best = -1, bestScore = 0, pos = 0;
  while (pos <= text.length) {
    pos = text.indexOf(sel, pos);
    if (pos === -1) break;
    var score = 0, k = 1;
    while (k <= p.length && pos - k >= 0 && text.charAt(pos - k) === p.charAt(p.length - k)) { score++; k++; }
    var m = 1;
    while (m <= s.length && pos + len + m - 1 < text.length && text.charAt(pos + len + m - 1) === s.charAt(m - 1)) { score++; m++; }
    if (score > bestScore) { bestScore = score; best = pos; }
    pos += 1;
  }
  return bestScore > 0 ? best : -1;
}

/** 采集当前选区的锚点信息（selectedText + 前后文 + 偏移） */
function annotSelectionInfo() {
  var editor = annotEditor();
  var sel = window.getSelection();
  if (!editor || !sel || sel.rangeCount === 0) return null;
  var range = sel.getRangeAt(0);
  if (range.collapsed) return null;
  if (!editor.contains(range.commonAncestorContainer)) return null;

  var text = annotPlainText(editor);
  var off = annotRangeOffsets(editor, range);
  if (off.start < 0 || off.end < 0 || off.end <= off.start) return null;
  var selectedText = text.slice(off.start, off.end);
  if (!selectedText.trim()) return null;
  return {
    selectedText: selectedText.slice(0, 4000),
    prefix: text.slice(Math.max(0, off.start - 32), off.start),
    suffix: text.slice(off.end, off.end + 32),
    offset: off.start
  };
}

/** 重算所有批注的锚点位置；锚点状态变化时回写服务端 */
function annotRecompute() {
  annotAnchors = {};
  var editor = annotEditor();
  if (!editor) return;
  var chapterId = annotTargetChapterId();
  var text = annotPlainText(editor);
  var changed = [];

  annotations.forEach(function (a) {
    if ((a.chapterId || null) !== chapterId) return;
    var pos = annotResolveAnchor(a, text);
    if (pos >= 0) {
      annotAnchors[a.id] = { start: pos, end: pos + (a.selectedText || '').length };
      if (a.anchorStatus === 'lost') { a.anchorStatus = 'ok'; changed.push(a); }
    } else {
      annotAnchors[a.id] = null;
      if (a.anchorStatus !== 'lost') { a.anchorStatus = 'lost'; changed.push(a); }
    }
  });

  changed.forEach(function (a) {
    if (cloudReady()) Cloud.updateAnnotation(a.articleId, a.id, { anchorStatus: a.anchorStatus });
  });
}

/** 当前章节的批注列表 */
function annotCurrentList() {
  var chapterId = annotTargetChapterId();
  return annotations.filter(function (a) { return (a.chapterId || null) === chapterId; });
}

/** 绘制正文高亮（独立 overlay，不改动 contenteditable 内容） */
function renderAnnotationMarks() {
  var layer = annotEl('annotLayer');
  var wrap = annotEl('editorContentWrap');
  var editor = annotEditor();
  if (!layer || !wrap || !editor) return;
  layer.innerHTML = '';
  if (!currentArticleId || !cloudReady()) return;

  var chapterId = annotTargetChapterId();
  var wrapRect = wrap.getBoundingClientRect();
  var scrollTop = wrap.scrollTop;
  var scrollLeft = wrap.scrollLeft;

  annotCurrentList().forEach(function (a) {
    var anchor = annotAnchors[a.id];
    if (!anchor) return;
    var range = annotRangeFromOffsets(editor, anchor.start, anchor.end);
    if (!range) return;
    var rects = range.getClientRects();
    for (var i = 0; i < rects.length; i++) {
      var rc = rects[i];
      if (!rc.width && !rc.height) continue;
      var mark = document.createElement('div');
      mark.className = 'annot-mark' +
        (a.status === 'resolved' ? ' resolved' : '') +
        (a.anchorStatus === 'lost' ? ' lost' : '') +
        (annotActiveId === a.id ? ' active' : '');
      mark.setAttribute('data-annot-id', a.id);
      mark.style.left = (rc.left - wrapRect.left + scrollLeft) + 'px';
      mark.style.top = (rc.top - wrapRect.top + scrollTop) + 'px';
      mark.style.width = rc.width + 'px';
      mark.style.height = rc.height + 'px';
      layer.appendChild(mark);
    }
  });
}

/** 滚动到指定批注并高亮 */
function annotScrollTo(id) {
  var editor = annotEditor();
  var wrap = annotEl('editorContentWrap');
  var anchor = annotAnchors[id];
  if (!editor || !wrap || !anchor) return false;
  var range = annotRangeFromOffsets(editor, anchor.start, anchor.end);
  if (!range) return false;
  var rc = range.getBoundingClientRect();
  var wrapRect = wrap.getBoundingClientRect();
  var target = wrap.scrollTop + (rc.top - wrapRect.top) - wrap.clientHeight / 2;
  wrap.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
  annotActiveId = id;
  renderAnnotationPanel();
  renderAnnotationMarks();
  return true;
}

/** 渲染批注栏（列表 + 筛选 + 待修改计数） */
function renderAnnotationPanel() {
  var panel = annotEl('annotPanel');
  var listEl = annotEl('annotList');
  var emptyEl = annotEl('annotEmpty');
  if (!panel || !listEl || !emptyEl) return;
  panel.classList.toggle('hidden', !annotPanelOpen);

  var toggle = annotEl('btnAnnotToggle');
  if (toggle) toggle.classList.toggle('active', annotPanelOpen);

  var all = annotCurrentList();
  var openCount = all.filter(function (a) { return a.status === 'open'; }).length;

  var countEl = annotEl('annotCount');
  if (countEl) countEl.textContent = openCount > 0 ? ('待修改 ' + openCount) : (all.length ? all.length + ' 条' : '');

  var badge = annotEl('annotBadge');
  if (badge) {
    if (openCount > 0) { badge.textContent = openCount; badge.classList.remove('hidden'); }
    else { badge.classList.add('hidden'); }
  }

  listEl.innerHTML = '';
  if (!currentArticleId || !cloudReady()) {
    emptyEl.classList.remove('hidden');
    emptyEl.textContent = '登录后即可为正文添加批注。';
    return;
  }

  var items = all.filter(function (a) {
    if (annotFilter === 'open') return a.status === 'open';
    if (annotFilter === 'resolved') return a.status === 'resolved';
    if (annotFilter === 'lost') return a.anchorStatus === 'lost';
    return true;
  });

  if (items.length === 0) {
    emptyEl.classList.remove('hidden');
    emptyEl.textContent = all.length === 0
      ? '选中正文文字后点击 ✎ 或按 Ctrl+Alt+M 添加批注。'
      : '当前筛选下没有批注。';
    return;
  }
  emptyEl.classList.add('hidden');
  items.forEach(function (a) { listEl.appendChild(annotCardEl(a)); });
}

/** 生成单条批注卡片 */
function annotCardEl(a) {
  var el = document.createElement('div');
  el.className = 'annot-item' + (annotActiveId === a.id ? ' active' : '');
  el.setAttribute('data-annot-id', a.id);

  var raw = a.selectedText || '';
  var quote = escapeHtml(raw.slice(0, 60)) + (raw.length > 60 ? '…' : '');
  var lost = a.anchorStatus === 'lost';
  var badgeCls = lost ? 'lost' : (a.status === 'resolved' ? 'resolved' : 'open');
  var badgeText = lost ? '锚点失效' : (a.status === 'resolved' ? '已解决' : '待修改');

  el.innerHTML =
    '<div class="ai-quote">“' + quote + '”</div>' +
    (a.content ? '<div class="ai-note">' + escapeHtml(a.content) + '</div>' : '') +
    '<div class="ai-meta">' +
    '<span class="ai-badge">' + (annotCats[a.category] || '其他') + '</span>' +
    '<span class="ai-badge ' + badgeCls + '">' + badgeText + '</span>' +
    '<span class="ai-actions">' +
    (lost
      ? '<button data-act="relink" title="重新关联">⟲</button>'
      : '<button data-act="locate" title="定位">⌖</button>') +
    '<button data-act="toggle" title="' + (a.status === 'resolved' ? '标记为待修改' : '标记为已解决') + '">' +
    (a.status === 'resolved' ? '↺' : '✓') + '</button>' +
    '<button data-act="edit" title="编辑">✎</button>' +
    '<button data-act="del" title="删除">×</button>' +
    '</span>' +
    '</div>';

  el.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-act]') : null;
    annotOnAction(btn ? btn.getAttribute('data-act') : 'locate', a);
  });
  return el;
}

function annotOnAction(act, a) {
  if (act === 'locate') { if (!annotScrollTo(a.id)) showToast('无法定位，锚点可能已失效'); return; }
  if (act === 'relink') { annotRelink(a); return; }
  if (act === 'toggle') { annotToggleStatus(a); return; }
  if (act === 'edit') { openAnnotModal(a); return; }
  if (act === 'del') { annotDelete(a); return; }
}

/** 切换待修改 / 已解决 */
function annotToggleStatus(a) {
  var next = a.status === 'resolved' ? 'open' : 'resolved';
  var prev = a.status;
  a.status = next;
  renderAnnotationPanel();
  renderAnnotationMarks();
  if (!cloudReady()) return;
  Cloud.updateAnnotation(a.articleId, a.id, { status: next }).then(function (r) {
    if (!r) { a.status = prev; renderAnnotationPanel(); renderAnnotationMarks(); showToast('更新失败'); }
  });
}

/** 删除批注 */
function annotDelete(a) {
  confirmDialog('确定删除这条批注吗？').then(function (ok) {
    if (!ok) return;
    annotations = annotations.filter(function (x) { return x.id !== a.id; });
    delete annotAnchors[a.id];
    if (annotActiveId === a.id) annotActiveId = null;
    renderAnnotationPanel();
    renderAnnotationMarks();
    if (cloudReady()) {
      Cloud.deleteAnnotation(a.articleId, a.id).then(function (okDel) {
        if (!okDel) showToast('删除失败，请稍后重试');
      });
    }
  });
}

/** 锚点失效时，用当前选区手动重新关联 */
function annotRelink(a) {
  var info = annotSelectionInfo();
  if (!info) { showToast('请先在正文中选中要关联的文字'); return; }
  a.selectedText = info.selectedText;
  a.prefix = info.prefix;
  a.suffix = info.suffix;
  a.offset = info.offset;
  a.anchorStatus = 'ok';
  annotRecompute();
  renderAnnotationPanel();
  renderAnnotationMarks();
  if (cloudReady()) {
    Cloud.updateAnnotation(a.articleId, a.id, {
      selectedText: a.selectedText, prefix: a.prefix, suffix: a.suffix,
      offset: a.offset, anchorStatus: 'ok'
    });
  }
  showToast('已重新关联');
}

/** 打开批注编辑弹窗（新建） */
function openAnnotNew() {
  var info = annotSelectionInfo();
  if (!info) { showToast('请先在正文中选中一段文字'); return; }
  annotPending = info;
  annotEditingId = null;
  annotEl('annotModalTitle').textContent = '添加批注';
  annotEl('annotQuote').textContent = info.selectedText;
  annotEl('annotContent').value = '';
  annotEl('annotCategory').value = 'todo';
  annotEl('annotModal').classList.remove('hidden');
  annotEl('annotContent').focus();
}

/** 打开批注编辑弹窗（编辑已有） */
function openAnnotModal(a) {
  annotPending = null;
  annotEditingId = a.id;
  annotEl('annotModalTitle').textContent = '编辑批注';
  annotEl('annotQuote').textContent = a.selectedText || '';
  annotEl('annotContent').value = a.content || '';
  annotEl('annotCategory').value = a.category || 'other';
  annotEl('annotModal').classList.remove('hidden');
  annotEl('annotContent').focus();
}

function closeAnnotModal() {
  annotEl('annotModal').classList.add('hidden');
  annotPending = null;
  annotEditingId = null;
}

/** 保存批注（新建或更新） */
function saveAnnot() {
  if (!currentArticleId) return;
  var content = annotEl('annotContent').value.trim();
  var category = annotEl('annotCategory').value;
  if (!content) { showToast('请填写批注内容'); return; }

  // 更新已有批注
  if (annotEditingId) {
    var target = annotations.filter(function (x) { return x.id === annotEditingId; })[0];
    if (!target) { closeAnnotModal(); return; }
    target.content = content;
    target.category = category;
    closeAnnotModal();
    renderAnnotationPanel();
    if (cloudReady()) {
      Cloud.updateAnnotation(target.articleId, target.id, { content: content, category: category })
        .then(function (r) { if (!r) showToast('保存失败'); });
    }
    return;
  }

  // 新建批注
  if (!annotPending) { closeAnnotModal(); return; }
  if (!cloudReady()) { closeAnnotModal(); showToast('请先登录以保存批注'); return; }
  var payload = {
    chapterId: annotTargetChapterId(),
    selectedText: annotPending.selectedText,
    prefix: annotPending.prefix,
    suffix: annotPending.suffix,
    offset: annotPending.offset,
    content: content,
    category: category,
    status: 'open',
    anchorStatus: 'ok'
  };
  var articleId = currentArticleId;
  closeAnnotModal();
  Cloud.createAnnotation(articleId, payload).then(function (created) {
    if (!created) { showToast('批注保存失败'); return; }
    if (currentArticleId !== articleId) return;
    annotations.push(created);
    annotRecompute();
    renderAnnotationPanel();
    renderAnnotationMarks();
    showToast('已添加批注');
  });
}

/** 展开 / 收起批注栏 */
function toggleAnnotPanel(force) {
  annotPanelOpen = (typeof force === 'boolean') ? force : !annotPanelOpen;
  renderAnnotationPanel();
  renderAnnotationMarks();
}

/** 加载当前文章的批注；同一篇文章只请求一次 */
function loadAnnotations(force) {
  if (!currentArticleId) {
    annotations = []; annotLoadKey = null;
    annotRecompute(); renderAnnotationPanel(); renderAnnotationMarks();
    return;
  }
  if (!cloudReady()) {
    annotations = []; annotLoadKey = null;
    annotRecompute(); renderAnnotationPanel(); renderAnnotationMarks();
    return;
  }
  if (!force && annotLoadKey === currentArticleId) return;
  annotLoadKey = currentArticleId;
  var articleId = currentArticleId;
  annotations = [];
  annotRecompute(); renderAnnotationPanel(); renderAnnotationMarks();
  Cloud.listAnnotations(articleId).then(function (list) {
    if (annotLoadKey !== articleId || currentArticleId !== articleId) return;
    annotations = list || [];
    annotRecompute();
    renderAnnotationPanel();
    renderAnnotationMarks();
  });
}

/** 正文变化后（防抖）重算锚点位置 */
function annotScheduleRefresh() {
  if (annotRefreshTimer) clearTimeout(annotRefreshTimer);
  annotRefreshTimer = setTimeout(function () {
    annotRecompute();
    renderAnnotationMarks();
  }, 500);
}

/** 导出「正文 + 批注」Markdown（TXT 导出保持不含批注） */
function annotChapterLabel(article, chapterId) {
  if (!chapterId || !article.chapters) return '';
  for (var i = 0; i < article.chapters.length; i++) {
    if (article.chapters[i].id === chapterId) {
      return '第' + (i + 1) + '章 ' + (article.chapters[i].title || '');
    }
  }
  return '';
}

function exportMarkdownWithAnnotations() {
  var article = getArticleById(currentArticleId);
  if (!article) { showToast('请先选择一篇文章'); return; }
  var lines = [];
  lines.push('# ' + (article.title || '未命名'));
  lines.push('');
  if (article.isSeries && article.chapters && article.chapters.length) {
    article.chapters.forEach(function (ch, i) {
      lines.push('## 第' + (i + 1) + '章 ' + (ch.title || ''));
      lines.push('');
      lines.push(htmlToText(ch.content));
      lines.push('');
    });
  } else {
    lines.push(htmlToText(article.content));
    lines.push('');
  }

  var list = annotations.slice();
  if (list.length) {
    lines.push('---');
    lines.push('');
    lines.push('## 批注（' + list.length + '）');
    lines.push('');
    list.forEach(function (a, i) {
      var chLabel = annotChapterLabel(article, a.chapterId);
      var state = a.anchorStatus === 'lost' ? '锚点失效' : (a.status === 'resolved' ? '已解决' : '待修改');
      lines.push((i + 1) + '. 【' + (annotCats[a.category] || '其他') + '·' + state + '】' +
        (chLabel ? chLabel + '　' : '') +
        '“' + (a.selectedText || '').replace(/\s+/g, ' ') + '”');
      if (a.content) {
        lines.push('   > ' + a.content.replace(/\n/g, '\n   > '));
      }
    });
    lines.push('');
  }

  var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  var url = URL.createObjectURL(blob);
  var link = document.createElement('a');
  link.href = url;
  link.download = (article.title || '导出') + '-含批注.md';
  link.click();
  URL.revokeObjectURL(url);
  showToast('已导出 Markdown（含批注）');
}

// —— 批注相关事件绑定 ——
(function bindAnnotationEvents() {
  var toggleBtn = annotEl('btnAnnotToggle');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', function () {
      var info = annotSelectionInfo();
      if (info) { openAnnotNew(); toggleAnnotPanel(true); return; }
      toggleAnnotPanel();
    });
  }
  var closeBtn = annotEl('btnAnnotClose');
  if (closeBtn) closeBtn.addEventListener('click', function () { toggleAnnotPanel(false); });

  var exportBtn = annotEl('btnAnnotExport');
  if (exportBtn) exportBtn.addEventListener('click', exportMarkdownWithAnnotations);

  var filters = annotEl('annotFilters');
  if (filters) {
    filters.addEventListener('click', function (e) {
      var chip = e.target && e.target.closest ? e.target.closest('.annot-chip') : null;
      if (!chip) return;
      annotFilter = chip.getAttribute('data-filter');
      filters.querySelectorAll('.annot-chip').forEach(function (c) {
        c.classList.toggle('active', c === chip);
      });
      renderAnnotationPanel();
    });
  }

  var saveBtn = annotEl('btnAnnotSave');
  if (saveBtn) saveBtn.addEventListener('click', saveAnnot);
  ['btnAnnotCancel', 'btnAnnotModalX'].forEach(function (id) {
    var b = annotEl(id);
    if (b) b.addEventListener('click', closeAnnotModal);
  });
  var modal = annotEl('annotModal');
  if (modal) {
    modal.addEventListener('click', function (e) { if (e.target === modal) closeAnnotModal(); });
  }
  var contentInput = annotEl('annotContent');
  if (contentInput) {
    contentInput.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); saveAnnot(); }
    });
  }

  // 快捷键 Ctrl+Alt+M：为选中文字添加批注（不干扰输入法与系统快捷键）
  document.addEventListener('keydown', function (e) {
    if (isComposing || e.isComposing) return;
    if (!(e.ctrlKey || e.metaKey) || !e.altKey) return;
    if (e.code !== 'KeyM' && e.key !== 'm' && e.key !== 'M') return;
    var view = document.getElementById('view-editor');
    if (!view || !view.classList.contains('active')) return;
    e.preventDefault();
    openAnnotNew();
  });

  window.addEventListener('resize', renderAnnotationMarks);
})();

// ==============================
//  正文 ↔ 大纲/情节 关联
// ==============================
function getStoryProjects() {
  return (typeof swData !== 'undefined' && swData && Array.isArray(swData.projects)) ? swData.projects : [];
}

function currentLinkTarget() {
  var article = getArticleById(currentArticleId);
  if (!article) return null;
  var info = getCurrentChapterInfo();
  return { articleId: article.id, chapterId: info ? info.chapterId : null };
}

/** 解析关联目标名称；目标已被删除时标记为失效而非静默消失 */
function resolveLinkLabel(link) {
  var projects = getStoryProjects();
  var proj = null;
  for (var i = 0; i < projects.length; i++) if (projects[i].id === link.projectId) { proj = projects[i]; break; }
  if (!proj) return { label: '（作品已删除）', projName: '', missing: true };
  var items, typeLabel;
  if (link.targetType === 'outline') { items = proj.outlineNodes; typeLabel = '大纲'; }
  else if (link.targetType === 'plot') { items = proj.plotCards; typeLabel = '情节'; }
  else return { label: '（未知类型）', projName: proj.name, missing: true };
  var tgt = null;
  for (var j = 0; j < items.length; j++) if (items[j].id === link.targetId) { tgt = items[j]; break; }
  if (!tgt) return { label: typeLabel + '（已删除）', projName: proj.name, missing: true };
  return { label: tgt.title || '', projName: proj.name, missing: false };
}

function openLinkModal() {
  if (!currentArticleId) { showToast('请先选择一篇文章'); return; }
  var article = getArticleById(currentArticleId);
  var info = getCurrentChapterInfo();
  var label = article.title + (info && info.chapterTitle ? ' · ' + info.chapterTitle : '');
  document.getElementById('linkCurrentInfo').textContent = '当前正文：' + label;
  document.getElementById('linkModal').classList.remove('hidden');
  populateLinkProjectSelect();
  renderLinkList();
}

function populateLinkProjectSelect() {
  var sel = document.getElementById('linkProject');
  var projects = getStoryProjects();
  if (projects.length === 0) {
    sel.innerHTML = '<option value="">（还没有作品，请先去故事工坊创建）</option>';
    document.getElementById('linkTarget').innerHTML = '<option value="">—</option>';
    return;
  }
  sel.innerHTML = projects.map(function (p) { return '<option value="' + p.id + '">' + escapeHtml(p.name) + '</option>'; }).join('');
  populateLinkTargetSelect(projects[0].id);
}

function populateLinkTargetSelect(projectId) {
  var sel = document.getElementById('linkTarget');
  var projects = getStoryProjects();
  var proj = null;
  for (var i = 0; i < projects.length; i++) if (projects[i].id === projectId) { proj = projects[i]; break; }
  if (!proj) { sel.innerHTML = '<option value="">—</option>'; return; }
  var html = '<optgroup label="大纲">';
  proj.outlineNodes.forEach(function (n) { html += '<option value="outline:' + n.id + '">' + escapeHtml(n.title || '未命名节点') + '</option>'; });
  html += '</optgroup><optgroup label="情节卡片">';
  proj.plotCards.forEach(function (c) { html += '<option value="plot:' + c.id + '">' + escapeHtml(c.title || '未命名卡片') + '</option>'; });
  html += '</optgroup>';
  sel.innerHTML = html;
}

function renderLinkList() {
  var el = document.getElementById('linkList');
  var t = currentLinkTarget();
  if (!t) return;
  var mine = contentLinks.filter(function (l) {
    return l.articleId === t.articleId && (l.chapterId || null) === (t.chapterId || null);
  });
  if (mine.length === 0) { el.innerHTML = '<p class="link-empty">还没有关联，选择作品后添加大纲或情节卡片。</p>'; return; }
  el.innerHTML = mine.map(function (l) {
    var r = resolveLinkLabel(l);
    return '<div class="link-item" data-link-id="' + l.id + '">' +
      '<span class="li-label' + (r.missing ? ' li-missing' : '') + '">' + escapeHtml(r.label) + '</span>' +
      '<span class="li-type">' + escapeHtml(r.projName || '') + '</span>' +
      '<button class="btn btn-sm btn-outline" data-action="unlink">解除</button></div>';
  }).join('');
  el.querySelectorAll('[data-action="unlink"]').forEach(function (btn) {
    btn.addEventListener('click', function () { removeLink(this.closest('.link-item').getAttribute('data-link-id')); });
  });
}

function addLink() {
  var t = currentLinkTarget();
  var projectId = document.getElementById('linkProject').value;
  var val = document.getElementById('linkTarget').value;
  if (!projectId) { showToast('请先到故事工坊创建作品'); return; }
  if (!val || val.indexOf(':') === -1) { showToast('请选择要关联的大纲或情节'); return; }
  var parts = val.split(':');
  var targetType = parts[0];
  var targetId = parts.slice(1).join(':');
  var exists = contentLinks.some(function (l) {
    return l.articleId === t.articleId && (l.chapterId || null) === (t.chapterId || null) &&
      l.targetType === targetType && l.targetId === targetId;
  });
  if (exists) { showToast('已关联过该内容'); return; }
  contentLinks.push({
    id: uid(), articleId: t.articleId, chapterId: t.chapterId,
    targetType: targetType, projectId: projectId, targetId: targetId,
    createdAt: new Date().toISOString()
  });
  saveContentLinks();
  renderLinkList();
  showToast('已添加关联');
}

function removeLink(linkId) {
  confirmDialog('解除此关联？不会删除被关联的大纲/情节本体内容。').then(function (ok) {
    if (!ok) return;
    contentLinks = contentLinks.filter(function (l) { return l.id !== linkId; });
    saveContentLinks();
    renderLinkList();
    showToast('已解除关联');
  });
}

/** 只更新侧边栏中指定文章条目，避免整体重渲染 */
function updateSidebarItem(article) {
  var items = document.querySelectorAll('.article-list li');
  items.forEach(function (li) {
    // 通过 data-id 属性匹配
    if (li.getAttribute('data-article-id') === article.id) {
      var titleEl = li.querySelector('.al-title');
      var countEl = li.querySelector('.al-count');
      if (titleEl) titleEl.textContent = article.title;
      if (countEl) countEl.textContent = getArticleWordCount(article) + '字';
    }
  });
}

function triggerAutoSave() {
  document.getElementById('editorSaveStatus').textContent = '正在保存...';
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(autoSave, 800);
}

// 编辑区输入监听
document.getElementById('editorContent').addEventListener('input', function () {
  updateEditorStatus(getArticleById(currentArticleId));
  // 中文输入法组合输入过程中不触发自动保存，避免打断选字
  if (isComposing) return;
  triggerAutoSave();
  annotScheduleRefresh();
});

// 中文/日文等组合输入（拼音选字）开始与结束
document.getElementById('editorContent').addEventListener('compositionstart', function () {
  isComposing = true;
});
document.getElementById('editorContent').addEventListener('compositionend', function () {
  isComposing = false;
  triggerAutoSave();
});

document.getElementById('editorTitle').addEventListener('input', function () {
  triggerAutoSave();
});

// 文章搜索
document.getElementById('articleSearch').addEventListener('input', function () {
  flushPendingEdit().then(function () {
    renderEditor();
  });
});

// 按钮事件
document.getElementById('btnNewArticle').addEventListener('click', createNewArticle);
document.getElementById('btnDeleteArticle').addEventListener('click', function () {
  if (currentArticleId) deleteArticle(currentArticleId);
});
document.getElementById('btnRenameArticle').addEventListener('click', function () {
  if (currentArticleId) renameArticle(currentArticleId);
});
document.getElementById('btnExport').addEventListener('click', function () {
  openExportModal(currentArticleId);
});
document.getElementById('btnAddChapter').addEventListener('click', function () {
  if (currentArticleId) addChapter(currentArticleId);
});

// 历史版本相关按钮
document.getElementById('btnVersionHistory').addEventListener('click', openVersionHistory);
document.getElementById('btnVersionClose').addEventListener('click', closeVersionHistory);
document.getElementById('btnVersionSaveSnapshot').addEventListener('click', function () { saveCurrentSnapshot('manual'); });
document.getElementById('btnVersionRestore').addEventListener('click', restoreVersion);
document.getElementById('btnVersionDelete').addEventListener('click', deleteVersion);
document.getElementById('versionDiffToggle').addEventListener('change', renderVersionPreview);

// 正文关联相关按钮
document.getElementById('btnContentLink').addEventListener('click', openLinkModal);
document.getElementById('btnLinkClose').addEventListener('click', function () { document.getElementById('linkModal').classList.add('hidden'); });
document.getElementById('btnLinkAdd').addEventListener('click', addLink);
document.getElementById('linkProject').addEventListener('change', function () { populateLinkTargetSelect(this.value); });

// ==============================
//  字体样式（作用于选中文本，避免“牵一发而动全身”）
// ==============================
function setEditorStyle(cmd, value) {
  var editor = document.getElementById('editorContent');
  if (!editor) return;
  restoreEditorRange();
  editor.focus();

  if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline') {
    document.execCommand(cmd);
  } else if (cmd === 'fontName') {
    wrapSelectionWithStyle({ fontFamily: fontFamilyCss(value) });
  } else if (cmd === 'fontSize') {
    wrapSelectionWithStyle({ fontSize: value });
  }

  syncToolbarState();
  updateEditorStatus(getArticleById(currentArticleId));
  triggerAutoSave();
}

function fontFamilyCss(value) {
  var map = {
    'serif': "'Palatino Linotype', Palatino, 'Songti SC', 'SimSun', Georgia, serif",
    'sans-serif': "'Microsoft YaHei', 'PingFang SC', 'Helvetica Neue', Arial, sans-serif",
    'monospace': "'Consolas', 'Courier New', 'SF Mono', monospace"
  };
  return map[value] || map.serif;
}

/** 用 span 包裹选中文本，实现局部字体 / 字号 */
function wrapSelectionWithStyle(styleObj) {
  var sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    showToast('请先选中要修改的文字');
    return;
  }
  var range = sel.getRangeAt(0);
  var span = document.createElement('span');
  Object.keys(styleObj).forEach(function (k) { span.style[k] = styleObj[k]; });

  try {
    range.surroundContents(span);
  } catch (e) {
    // 选区跨越多个元素时，退化为提取再包裹
    var frag = range.extractContents();
    span.appendChild(frag);
    range.insertNode(span);
  }

  // 重新选中结果，便于连续调整
  sel.removeAllRanges();
  var newRange = document.createRange();
  newRange.selectNodeContents(span);
  sel.addRange(newRange);
}

/** 根据当前光标/选区状态同步工具栏按钮高亮 */
function syncToolbarState() {
  try {
    setToolBtnActive('btnBold', document.queryCommandState('bold'));
    setToolBtnActive('btnItalic', document.queryCommandState('italic'));
    setToolBtnActive('btnUnderline', document.queryCommandState('underline'));
  } catch (e) { /* 忽略兼容性异常 */ }
}

function setToolBtnActive(id, on) {
  var el = document.getElementById(id);
  if (el) { if (on) el.classList.add('active'); else el.classList.remove('active'); }
}

function saveUserSettings() {
  saveData('pw_settings', settings);
  markStateChanged();
}

// 字体样式按钮
document.getElementById('btnBold').addEventListener('click', function () {
  setEditorStyle('bold');
});
document.getElementById('btnItalic').addEventListener('click', function () {
  setEditorStyle('italic');
});
document.getElementById('btnUnderline').addEventListener('click', function () {
  setEditorStyle('underline');
});
document.getElementById('fontFamily').addEventListener('change', function () {
  setEditorStyle('fontName', this.value);
});
document.getElementById('fontSize').addEventListener('change', function () {
  setEditorStyle('fontSize', this.value);
});

// ==============================
//  记录 / 恢复编辑器选区（点击工具栏按钮不会丢失选中文本）
// ==============================
var savedEditorRange = null;

function saveEditorRange() {
  var editor = document.getElementById('editorContent');
  var sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && editor.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    savedEditorRange = sel.getRangeAt(0).cloneRange();
  }
}

function restoreEditorRange() {
  var sel = window.getSelection();
  if (savedEditorRange) {
    sel.removeAllRanges();
    sel.addRange(savedEditorRange);
  }
}

// 光标移动时同步按钮状态，并记录选区
document.addEventListener('selectionchange', saveEditorRange);
['keyup', 'mouseup', 'click'].forEach(function (evt) {
  document.getElementById('editorContent').addEventListener(evt, syncToolbarState);
});

// 文章列表切换后刷新
var observer = new MutationObserver(function () { /* 无需额外操作 */ });

// ==============================
//  签到系统
// ==============================

function isCheckedInToday() {
  return checkInRecords[todayStr()] === true;
}

function getStreak() {
  var streak = 0;
  var d = new Date();
  // 从今天往回数
  while (true) {
    var dateStr = d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
    if (checkInRecords[dateStr]) {
      streak++;
      d.setDate(d.getDate() - 1);
    } else {
      break;
    }
    // 安全上限
    if (streak > 1000) break;
  }
  return streak;
}

function getMonthCheckInCount(year, month) {
  var prefix = year + '-' + String(month + 1).padStart(2, '0') + '-';
  var count = 0;
  Object.keys(checkInRecords).forEach(function (date) {
    if (date.startsWith(prefix) && checkInRecords[date]) count++;
  });
  return count;
}

/** 累计签到天数（不要求连续） */
function getCheckInTotal() {
  return Object.keys(checkInRecords).filter(function (date) {
    return checkInRecords[date] === true;
  }).length;
}

/** 写作天数：有字数记录或文章创建/修改记录的日期数量 */
function getWritingDays() {
  var days = {};
  Object.keys(writingRecords).forEach(function (date) {
    if ((Number(writingRecords[date]) || 0) > 0) days[date] = true;
  });
  articles.forEach(function (a) {
    [a.createdAt, a.updatedAt].forEach(function (value) {
      if (!value) return;
      var d = new Date(value);
      if (isNaN(d.getTime())) return;
      days[d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0')] = true;
    });
  });
  return Object.keys(days).length;
}

function doCheckin() {
  if (isCheckedInToday()) {
    showToast('今天已经签到过了~');
    return;
  }
  var today = todayStr();
  checkInRecords[today] = true;
  saveData('pw_checkin_records', checkInRecords);

  // 积分：基础10分 + 连续签到额外5分
  var currentStreak = getStreak();
  var bonusPoints = currentStreak > 1 ? 5 : 0;
  var earned = 10 + bonusPoints;
  pointsData.total += earned;
  savePoints();

  var msg = '签到成功！获得 ' + earned + ' 积分';
  if (currentStreak > 1) {
    msg += '（含连续签到额外 +5）';
  }
  showToast(msg);

  renderCheckin();
  renderHome();
}

function savePoints() {
  saveData('pw_points', pointsData);
  markStateChanged();
}

// ==============================
//  签到页渲染
// ==============================
function renderCheckin() {
  var now = new Date();
  document.getElementById('checkinDate').textContent =
    now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日';

  if (isCheckedInToday()) {
    document.getElementById('checkinStatus').textContent = '今天已签到，明天继续加油~';
    document.getElementById('btnCheckin').textContent = '已签到';
    document.getElementById('btnCheckin').disabled = true;
  } else {
    document.getElementById('checkinStatus').textContent = '';
    document.getElementById('btnCheckin').textContent = '签到打卡';
    document.getElementById('btnCheckin').disabled = false;
  }

  document.getElementById('checkinStreak').textContent = getStreak();
  document.getElementById('checkinMonthCount').textContent =
    getMonthCheckInCount(now.getFullYear(), now.getMonth());
  document.getElementById('checkinTotal').textContent = getCheckInTotal();
  document.getElementById('checkinPoints').textContent = pointsData.total;

  renderCalendar(calendarYear, calendarMonth);
  renderGiftList();
}

// 签到按钮
document.getElementById('btnCheckin').addEventListener('click', doCheckin);
document.getElementById('btnHomeCheckin').addEventListener('click', function () {
  doCheckin();
});

// ==============================
//  日历组件
// ==============================
var calendarYear = new Date().getFullYear();
var calendarMonth = new Date().getMonth();

function renderCalendar(year, month) {
  document.getElementById('calMonth').textContent = year + '年 ' + (month + 1) + '月';
  var grid = document.getElementById('calendarGrid');
  var today = todayStr();

  var weekHeaders = ['日', '一', '二', '三', '四', '五', '六'];
  var html = '';
  weekHeaders.forEach(function (d) {
    html += '<div class="cal-day-header">' + d + '</div>';
  });

  var firstDay = new Date(year, month, 1).getDay();
  var daysInMonth = new Date(year, month + 1, 0).getDate();
  var daysInPrevMonth = new Date(year, month, 0).getDate();

  // 上月末尾
  for (var i = firstDay - 1; i >= 0; i--) {
    var d = daysInPrevMonth - i;
    html += '<div class="cal-day empty other-month">' + d + '</div>';
  }

  // 本月
  for (var day = 1; day <= daysInMonth; day++) {
    var dateStr = year + '-' + String(month + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    var cls = 'cal-day';
    if (checkInRecords[dateStr]) cls += ' checked';
    if (dateStr === today) cls += ' today';
    html += '<div class="' + cls + '">' + day + '</div>';
  }

  // 补齐下月
  var remaining = 7 - (grid.children.length > 7 ? (firstDay + daysInMonth) % 7 : (firstDay + daysInMonth) % 7);
  if (remaining < 7 && remaining > 0) {
    for (var j = 1; j <= remaining; j++) {
      html += '<div class="cal-day empty other-month">' + j + '</div>';
    }
  }

  grid.innerHTML = html;
}

document.getElementById('calPrev').addEventListener('click', function () {
  if (calendarMonth === 0) {
    calendarMonth = 11;
    calendarYear--;
  } else {
    calendarMonth--;
  }
  renderCalendar(calendarYear, calendarMonth);
});

document.getElementById('calNext').addEventListener('click', function () {
  if (calendarMonth === 11) {
    calendarMonth = 0;
    calendarYear++;
  } else {
    calendarMonth++;
  }
  renderCalendar(calendarYear, calendarMonth);
});

// ==============================
//  积分奖励系统
// ==============================
var giftDefaults = [
  { id: uid(), name: '码字达人徽章', cost: 50, icon: '🏆', reveal: '恭喜获得「码字达人徽章」！你已把坚持练成了习惯，日复一日，笔耕不辍。' },
  { id: uid(), name: '一句喜欢的诗', cost: 100, icon: '📖', reveal: '「且将新火试新茶，诗酒趁年华。」—— 苏轼' },
  { id: uid(), name: '一片宁静的风景', cost: 200, icon: '🌿', reveal: '想象一片午后的森林，阳光穿过树叶洒在肩头。你值得这片刻的安宁。' },
  { id: uid(), name: '给自己的一封信', cost: 500, icon: '✨', reveal: '亲爱的自己：谢谢你一直以来的坚持。每一个字都没有白写，每一步都算数。' }
];
var gifts = loadData('pw_gifts', giftDefaults);

function saveGifts() {
  saveData('pw_gifts', gifts);
  markStateChanged();
}

function findGift(id) {
  return gifts.find(function (g) { return g.id === id; }) || null;
}

function renderGiftList() {
  var container = document.getElementById('giftList');
  if (!container) return;

  if (gifts.length === 0) {
    container.innerHTML = '<p class="empty-hint">还没有礼物，点「管理礼物」添加一个吧。</p>';
    return;
  }

  container.innerHTML = gifts.map(function (g) {
    var redeemed = pointsData.redeemed.indexOf(g.name) !== -1;
    var cheap = pointsData.total < g.cost;
    var btnText = redeemed ? '已兑换' : (cheap ? '积分不足' : '兑换');
    var disabled = redeemed || cheap;
    return '<div class="gift-card' + (redeemed ? ' redeemed' : '') + '" data-gift-id="' + g.id + '">' +
      '<span class="gift-icon">' + escapeHtml(g.icon) + '</span>' +
      '<span class="gift-name">' + escapeHtml(g.name) + '</span>' +
      '<span class="gift-cost">' + g.cost + ' 积分</span>' +
      '<button class="btn btn-sm btn-primary gift-btn"' + (disabled ? ' disabled' : '') + '>' + btnText + '</button>' +
      '</div>';
  }).join('');

  container.querySelectorAll('.gift-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var card = this.closest('.gift-card');
      if (card) redeemGift(card.getAttribute('data-gift-id'));
    });
  });
}

function redeemGift(id) {
  var gift = findGift(id);
  if (!gift) return;

  if (pointsData.redeemed.indexOf(gift.name) !== -1) {
    showToast('你已经兑换过这个礼物了~');
    return;
  }
  if (pointsData.total < gift.cost) {
    showToast('积分不足，继续加油写作和签到吧！');
    return;
  }

  pointsData.total -= gift.cost;
  pointsData.redeemed.push(gift.name);
  savePoints();

  document.getElementById('giftModalContent').innerHTML =
    '<div class="gift-reveal">' + escapeHtml(gift.icon) + '</div>' +
    '<div class="gift-text">' + escapeHtml(gift.reveal || gift.name) + '</div>';
  document.getElementById('giftModal').classList.remove('hidden');

  renderGiftList();
  renderCheckin();
  renderRedeemedGifts();
  showToast('兑换成功！');
}

document.getElementById('giftModalClose').addEventListener('click', function () {
  document.getElementById('giftModal').classList.add('hidden');
});

function renderRedeemedGifts() {
  var container = document.getElementById('redeemedList');
  if (pointsData.redeemed.length === 0) {
    container.innerHTML = '<p class="empty-hint">还没有兑换过礼物。</p>';
    return;
  }
  container.innerHTML = pointsData.redeemed.map(function (name) {
    var gift = gifts.find(function (g) { return g.name === name; });
    var icon = gift ? gift.icon : '🎁';
    return '<div style="display:inline-block;margin:4px 8px;font-size:0.9rem;">' + icon + ' ' + escapeHtml(name) + '</div>';
  }).join('');
}

// ==============================
//  礼物后台：自定义奖励
// ==============================
var gmEditingId = null;

function openGiftManage() {
  gmEditingId = null;
  resetGmForm();
  renderGiftManage();
  document.getElementById('giftManageModal').classList.remove('hidden');
}

function closeGiftManage() {
  document.getElementById('giftManageModal').classList.add('hidden');
  gmEditingId = null;
}

function resetGmForm() {
  document.getElementById('gmName').value = '';
  document.getElementById('gmIcon').value = '';
  document.getElementById('gmCost').value = '';
  document.getElementById('gmReveal').value = '';
  document.getElementById('gmTitle').textContent = '添加新礼物';
  document.getElementById('gmSave').textContent = '保存礼物';
}

function renderGiftManage() {
  var list = document.getElementById('gmList');
  if (gifts.length === 0) {
    list.innerHTML = '<p class="empty-hint">暂无礼物。</p>';
    return;
  }
  list.innerHTML = gifts.map(function (g) {
    return '<div class="gm-item" data-gift-id="' + g.id + '">' +
      '<span class="gm-item-icon">' + escapeHtml(g.icon) + '</span>' +
      '<span class="gm-item-info">' +
      '<strong>' + escapeHtml(g.name) + '</strong>' +
      '<em>' + g.cost + ' 积分</em>' +
      '</span>' +
      '<span class="gm-item-actions">' +
      '<button class="gm-btn gm-edit" data-id="' + g.id + '">编辑</button>' +
      '<button class="gm-btn gm-del" data-id="' + g.id + '">删除</button>' +
      '</span>' +
      '</div>';
  }).join('');

  list.querySelectorAll('.gm-edit').forEach(function (btn) {
    btn.addEventListener('click', function () { gmEdit(this.getAttribute('data-id')); });
  });
  list.querySelectorAll('.gm-del').forEach(function (btn) {
    btn.addEventListener('click', function () { gmDelete(this.getAttribute('data-id')); });
  });
}

function gmEdit(id) {
  var gift = findGift(id);
  if (!gift) return;
  gmEditingId = id;
  document.getElementById('gmName').value = gift.name;
  document.getElementById('gmIcon').value = gift.icon;
  document.getElementById('gmCost').value = gift.cost;
  document.getElementById('gmReveal').value = gift.reveal || '';
  document.getElementById('gmTitle').textContent = '编辑礼物';
  document.getElementById('gmSave').textContent = '保存修改';
}

function gmDelete(id) {
  var gift = findGift(id);
  if (!gift) return;
  confirmDialog('确定删除礼物「' + gift.name + '」吗？').then(function (ok) {
    if (!ok) return;
    gifts = gifts.filter(function (g) { return g.id !== id; });
    saveGifts();
    renderGiftManage();
    renderGiftList();
    renderRedeemedGifts();
    showToast('已删除');
  });
}

function gmSave() {
  var name = document.getElementById('gmName').value.trim();
  var icon = document.getElementById('gmIcon').value.trim() || '🎁';
  var cost = parseInt(document.getElementById('gmCost').value) || 0;
  var reveal = document.getElementById('gmReveal').value.trim();

  if (!name) { showToast('请填写礼物名称'); return; }
  if (cost <= 0) { showToast('请填写正确的积分数'); return; }

  if (gmEditingId) {
    var gift = findGift(gmEditingId);
    if (!gift) return;
    gift.name = name;
    gift.icon = icon;
    gift.cost = cost;
    gift.reveal = reveal;
    showToast('礼物已更新');
  } else {
    gifts.push({ id: uid(), name: name, icon: icon, cost: cost, reveal: reveal });
    showToast('礼物已添加');
  }

  saveGifts();
  gmEditingId = null;
  resetGmForm();
  renderGiftManage();
  renderGiftList();
  renderRedeemedGifts();
}

document.getElementById('btnManageGifts').addEventListener('click', openGiftManage);
document.getElementById('gmSave').addEventListener('click', gmSave);
document.getElementById('gmCancel').addEventListener('click', closeGiftManage);

// ==============================
//  首页渲染
// ==============================
// 文学摘录（每次进入首页随机展示一条；想加新的，照格式往数组里加即可）
var heroQuotes = [
  { text: '我们所能拥有的最美好的经验是奥秘的经验。它是坚守在真正艺术和真正科学发源地上的基本感情。', source: '今何在《未来:人类的征途》' },
  { text: '希望是本无所谓有，无所谓无的。这正如地上的路；其实地上本没有路，走的人多了，也便成了路。', source: '鲁迅《故乡》' },
  { text: '生命是一袭华美的袍，爬满了蚤子。', source: '张爱玲《天才梦》' },
  { text: '从前的日色变得慢，车、马、邮件都慢，一生只够爱一个人。', source: '木心《从前慢》' },
  { text: '这么好的妞妞，马上要走了。可爱的声音，转瞬就会沉寂，再也听不到了。最后的生命欢乐，连同那不可忍受的剧烈疼痛，都将同生命一起结束。人生真他妈的是一个梦，甚至连疼痛也是虚幻的。当生命消失之后，这曾经把人折磨得死去活来的疼痛又在哪里？既然如此，它有什么要紧，忍受它又有什么必要？磕着了，磕着了！妞妞磕着了，爸爸磕着了，妈妈磕着了，我们一家都他妈的磕着了！谁干的呀，他妈的谁干的？妞妞那么信赖地躺在我的怀里，我却不能救她，我是他妈的什么爸爸？这么好的妞妞非死不可，这是他妈的什么世界？打雷了，下雨了，天塌下来了！咪呜，汪汪，小羊儿乖乖，把门儿开开，妞妞要进来。开大点，妞妞喜欢开大点。找呀找呀找呀找，找爸爸，爸爸在这儿呢。', source: '周国平 《妞妞》' },
  { text: '从明天起，做一个幸福的人。喂马、劈柴，周游世界。', source: '海子《面朝大海，春暖花开》' },
  { text: '一个人只拥有此生此世是不够的，他还应该拥有诗意的世界。', source: '王小波' },
  { text: '女孩子男孩子们，在这阳光灿烂、万物生长的季节，也都显出了青春如池畔草木一般的生命。', source: '曹文轩 《细米》' },
  { text: '对我来说，脑力劳动是最纯粹的快乐，个人自由是这个世界上最崇高的财富。我向我所有的朋友致意！愿他们经过这漫漫长夜还能看到旭日东升！', source: '茨威格' },
  { text: '当然，我没有改变，我只是不再孤单。在布拉格的时候，我在墙壁之间喘不过气。在这里，我站在世界面前，世界在我周围上演，我的宇宙里充斥着我的同类。因为我还没有谈论过太阳。我还花了好长时间来理解自己对童年时的贫穷世界的眷恋与爱意。', source: '加缪 《我身上有个不可战胜的夏天》' },
  {
    text: '“未来……早就注定了吗？”夏远行问。\n “不，没有注定的命运。未来是由人书写的。”', source: '今何在《未来:人类的征途》'
  },
  {
    text: '“我皱起了眉头，但是……但是我的牙齿为什么咀嚼起来？这东西凶恶，讨厌，样子可怕，可是我却吃它，贪婪地吃着，不敢辨别它的滋味和气息。一只动物被我吃了，我却已经看见第二只、第三只……那发亮的眼睛。我把这些也吃了……最后我还吃了餐巾、盘子、父亲的套鞋、白色的招牌……只要眼睛看到的一切我都吃，因为我觉得只有吃东西我的疾病才会消除。牡蛎睁着一双可怕的眼睛，令人恶心，我一想到它们就会发抖，但是我仍然想吃！吃！', source: '契诃夫 《牡蛎》'
  },
  {
    text: '对于我的老师来讲我只是她教过的千百学生之中不起眼的一个，但对我来讲我的老师十分特别。我非常感谢我的老师，是她在我最低沉的时候伸出了一双善意的手，敞开胸膛保护我不值一提的自尊，使我在高中剩下的日子里还能勉强维持一点自信。她教会我太多了，从做人的道理到生活的态度，时至今日，她讲的那些知识我都已忘却，但每一次和她的谈心还记忆犹新，就像发生在昨天。她送我的这些我无以为报，我也无法为报，语言的力量有限，一句谢谢你实在是过于轻浮。我只希望她快乐安康，这是最俗套的愿望，也是我最真实的愿望。', source: '豆腐虾蟹煲'
  }

];

function renderHeroQuote() {
  var q = heroQuotes[Math.floor(Math.random() * heroQuotes.length)];
  document.getElementById('heroTitle').textContent = q.text;
  document.getElementById('heroSub').textContent = '——' + q.source;
}

document.getElementById('heroRefresh').addEventListener('click', renderHeroQuote);

function renderHome() {
  var now = new Date();
  var weekDays = ['日', '一', '二', '三', '四', '五', '六'];
  document.getElementById('heroDate').textContent =
    now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日 星期' + weekDays[now.getDay()];

  var todayWords = getTodayWordCount();
  var monthWords = getMonthWordCount();
  var goal = settings.dailyGoal || 2000;
  var progress = Math.min(100, Math.round((todayWords / goal) * 100));

  document.getElementById('homeTodayWords').textContent = todayWords;
  document.getElementById('homeGoal').textContent = todayWords + ' / ' + goal;
  document.getElementById('homeStreak').textContent = getStreak();
  document.getElementById('homeMonthWords').textContent = monthWords;
  document.getElementById('homeProgress').style.width = progress + '%';
  document.getElementById('homeProgressText').textContent = progress + '%';

  // 最近文章
  var recentList = document.getElementById('homeRecentList');
  var sorted = articles.slice().sort(function (a, b) {
    return new Date(b.updatedAt) - new Date(a.updatedAt);
  }).slice(0, 5);

  if (sorted.length === 0) {
    recentList.innerHTML = '<p class="empty-hint">还没有写过文章，去码字吧。</p>';
  } else {
    recentList.innerHTML = sorted.map(function (a) {
      var wc = getArticleWordCount(a);
      return '<div class="recent-item" data-article-id="' + a.id + '">' +
        '<span class="ri-title">' + escapeHtml(a.title) + '</span>' +
        '<span class="ri-meta">' + wc + '字 · ' + formatDate(a.updatedAt) + '</span></div>';
    }).join('');

    // 点击跳转到编辑
    recentList.querySelectorAll('.recent-item').forEach(function (item) {
      item.addEventListener('click', function () {
        selectArticle(this.getAttribute('data-article-id'));
        switchView('editor');
      });
    });
  }

  // 签到按钮状态
  var checkinBtn = document.getElementById('btnHomeCheckin');
  if (isCheckedInToday()) {
    checkinBtn.textContent = '已签到';
    checkinBtn.disabled = true;
  } else {
    checkinBtn.textContent = '今日签到';
    checkinBtn.disabled = false;
  }

  // 更新积分与礼物
  renderGiftList();
}

// ==============================
//  统计页渲染
// ==============================
function renderStats() {
  var goal = settings.dailyGoal || 2000;
  document.getElementById('dailyGoal').value = goal;

  document.getElementById('statToday').textContent = getTodayWordCount();
  document.getElementById('statMonth').textContent = getMonthWordCount();
  document.getElementById('statTotal').textContent = getTotalWordCount();
  document.getElementById('statArticles').textContent = articles.length;
  document.getElementById('statWritingDays').textContent = getWritingDays();

  drawTrendChart();
  renderWorksTable();
}

// 目标保存
document.getElementById('btnSaveGoal').addEventListener('click', function () {
  var val = parseInt(document.getElementById('dailyGoal').value) || 2000;
  settings.dailyGoal = Math.max(100, val);
  saveUserSettings();
  showToast('目标已保存');
  renderStats();
  renderHome();
});

// ==============================
//  趋势图（SVG）
// ==============================
function drawTrendChart() {
  var svg = document.getElementById('trendChart');
  var data = [];
  var d = new Date();
  for (var i = 6; i >= 0; i--) {
    var date = new Date(d);
    date.setDate(date.getDate() - i);
    var dateStr = date.getFullYear() + '-' +
      String(date.getMonth() + 1).padStart(2, '0') + '-' +
      String(date.getDate()).padStart(2, '0');
    data.push({
      date: (date.getMonth() + 1) + '/' + date.getDate(),
      words: writingRecords[dateStr] || 0
    });
  }

  var maxWords = Math.max.apply(null, data.map(function (d) { return d.words; }).concat([1]));
  var w = 600, h = 200, padL = 40, padR = 20, padT = 20, padB = 40;
  var chartW = w - padL - padR, chartH = h - padT - padB;

  // 背景网格
  var gridHtml = '';
  for (var i = 0; i <= 4; i++) {
    var y = padT + (chartH / 4) * i;
    gridHtml += '<line x1="' + padL + '" y1="' + y + '" x2="' + (w - padR) + '" y2="' + y +
      '" stroke="#f0ebe0" stroke-width="1"/>';
    var label = Math.round(maxWords * (1 - i / 4));
    gridHtml += '<text x="' + (padL - 4) + '" y="' + (y + 4) +
      '" text-anchor="end" font-size="10" fill="#a099a8">' + label + '</text>';
  }

  // 折线路径
  var points = data.map(function (d, i) {
    var x = padL + (chartW / (data.length - 1 || 1)) * i;
    var y = padT + chartH - (d.words / maxWords) * chartH;
    return { x: x, y: y };
  });

  var linePath = points.map(function (p, i) {
    return (i === 0 ? 'M' : 'L') + p.x + ',' + p.y;
  }).join(' ');

  // 填充区域
  var areaPath = linePath + ' L' + points[points.length - 1].x + ',' + (padT + chartH) +
    ' L' + points[0].x + ',' + (padT + chartH) + ' Z';

  var svgContent = gridHtml +
    '<path d="' + areaPath + '" fill="rgba(125,155,118,0.12)" stroke="none"/>' +
    '<path d="' + linePath + '" fill="none" stroke="#7d9b76" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';

  // 数据点
  points.forEach(function (p) {
    svgContent += '<circle cx="' + p.x + '" cy="' + p.y + '" r="3" fill="#7d9b76"/>';
  });

  // X 轴标签
  data.forEach(function (d, i) {
    var x = points[i].x;
    svgContent += '<text x="' + x + '" y="' + (h - 6) + '" text-anchor="middle" font-size="10" fill="#a099a8">' + d.date + '</text>';
  });

  svg.innerHTML = svgContent;
}

// ==============================
//  作品管理
// ==============================
function renderWorksTable() {
  var tbody = document.getElementById('worksTableBody');
  var sortBy = document.getElementById('worksSort').value;
  var emptyHint = document.getElementById('worksEmpty');

  if (articles.length === 0) {
    tbody.innerHTML = '';
    emptyHint.classList.remove('hidden');
    return;
  }
  emptyHint.classList.add('hidden');

  var sorted = articles.slice().sort(function (a, b) {
    if (sortBy === 'title') return a.title.localeCompare(b.title, 'zh');
    if (sortBy === 'createdAt') return new Date(b.createdAt) - new Date(a.createdAt);
    return new Date(b.updatedAt) - new Date(a.updatedAt);
  });

  tbody.innerHTML = sorted.map(function (a) {
    var wc = getArticleWordCount(a);
    var chapters = a.isSeries && a.chapters ? a.chapters.length : 1;
    var colName = (typeof collectionNameOf === 'function') ? collectionNameOf(a.id) : '';
    var selected = window.collectionWorksSelection && window.collectionWorksSelection.has(a.id);
    return '<tr>' +
      '<td class="works-check"><input type="checkbox" class="works-pick" data-id="' + a.id + '"' + (selected ? ' checked' : '') + '></td>' +
      '<td class="title-cell" title="' + escapeHtml(a.title) + '">' + escapeHtml(a.title) + '</td>' +
      '<td>' + wc + '</td>' +
      '<td>' + chapters + '</td>' +
      '<td class="col-cell">' + (colName ? escapeHtml(colName) : '<span class="col-none">未归类</span>') + '</td>' +
      '<td>' + formatDate(a.createdAt) + '</td>' +
      '<td>' + formatDate(a.updatedAt) + '</td>' +
      '<td>' +
      '<button class="btn btn-sm btn-outline export-one" data-id="' + a.id + '">导出</button> ' +
      '<button class="btn btn-sm btn-outline edit-one" data-id="' + a.id + '">编辑</button> ' +
      '<button class="btn btn-sm btn-danger del-one" data-id="' + a.id + '">删除</button>' +
      '</td>' +
      '</tr>';
  }).join('');

  // 事件绑定
  var selectAll = document.getElementById('worksSelectAll');
  if (selectAll) selectAll.checked = false;
  tbody.querySelectorAll('.works-pick').forEach(function (box) {
    box.addEventListener('change', function () {
      if (window.collectionWorksSelection) window.collectionWorksSelection.set(this.getAttribute('data-id'), this.checked);
    });
  });
  if (selectAll) {
    selectAll.onclick = function () {
      var on = this.checked;
      tbody.querySelectorAll('.works-pick').forEach(function (box) {
        box.checked = on;
        if (window.collectionWorksSelection) window.collectionWorksSelection.set(box.getAttribute('data-id'), on);
      });
    };
  }
  tbody.querySelectorAll('.export-one').forEach(function (btn) {
    btn.addEventListener('click', function () {
      openExportModal(this.getAttribute('data-id'));
    });
  });
  tbody.querySelectorAll('.edit-one').forEach(function (btn) {
    btn.addEventListener('click', function () {
      selectArticle(this.getAttribute('data-id'));
      switchView('editor');
    });
  });
  tbody.querySelectorAll('.del-one').forEach(function (btn) {
    btn.addEventListener('click', function () {
      deleteArticle(this.getAttribute('data-id'));
      renderStats();
    });
  });
}

document.getElementById('worksSort').addEventListener('change', function () {
  renderWorksTable();
});

// ==============================
//  JSON 备份 / 恢复
// ==============================
document.getElementById('btnExportAll').addEventListener('click', function () {
  var swBackup = typeof swExportAll === 'function' ? swExportAll() : null;
  var backup = {
    version: 3,
    exportedAt: new Date().toISOString(),
    articles: articles,
    writingRecords: writingRecords,
    checkInRecords: checkInRecords,
    settings: settings,
    points: pointsData,
    gifts: gifts,
    storyData: swBackup ? swBackup.projects : [],
    storyLayout: swBackup ? swBackup.layout : {}
  };
  var json = JSON.stringify(backup, null, 2);
  var blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = '写作备份_' + todayStr() + '.json';
  a.click();
  URL.revokeObjectURL(url);
  showToast('备份已导出');
});

document.getElementById('btnImportBackup').addEventListener('click', function () {
  document.getElementById('importFile').click();
});

document.getElementById('importFile').addEventListener('change', function (e) {
  var file = e.target.files[0];
  if (!file) return;

  var reader = new FileReader();
  reader.onload = function (ev) {
    try {
      var data = JSON.parse(ev.target.result);
      if (!data || typeof data !== 'object') throw new Error('格式无效');
      if (!Array.isArray(data.articles)) throw new Error('缺少文章数据');

      confirmDialog(
        '即将导入备份数据，当前所有数据将被覆盖。\n\n' +
        '备份包含：' + data.articles.length + ' 篇文章' +
        (data.storyData && data.storyData.length ? '、' + data.storyData.length + ' 个故事作品' : '') + '\n' +
        '备份时间：' + formatDate(data.exportedAt) + '\n\n' +
        '确认继续吗？'
      ).then(function (ok) {
        if (!ok) return;
        articles = data.articles || [];
        writingRecords = data.writingRecords || {};
        checkInRecords = data.checkInRecords || {};
        settings = data.settings || { dailyGoal: 2000 };
        pointsData = data.points || { total: 0, redeemed: [] };

        saveArticles();
        saveData('pw_writing_records', writingRecords);
        saveData('pw_checkin_records', checkInRecords);
        saveUserSettings();
        savePoints();

        // Restore story data if available
        if (data.storyData) {
          var storyData = { projects: data.storyData };
          if (typeof swNormalizeStoryData === 'function') storyData = swNormalizeStoryData(storyData);
          saveData('pw_story_data', storyData);
          if (typeof swData !== 'undefined') swData = storyData;
        }
        if (data.storyLayout) {
          saveData('pw_story_layout', data.storyLayout);
          if (typeof swLayout !== 'undefined') swLayout = loadData('pw_story_layout', {});
        }

        currentArticleId = null;
        currentChapterIdx = 0;

        var currentView = document.querySelector('.view.active').id.replace('view-', '');
        switchView(currentView);
        showToast('数据已恢复');
      });
    } catch (err) {
      showToast('文件格式错误，无法导入');
      console.error(err);
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

// ==============================
//  云端导入（登录后把本地备份导入到云端）
// ==============================
document.getElementById('btnImportCloud').addEventListener('click', function () {
  if (!cloudReady()) {
    showToast('请先登录，再导入到云端');
    return;
  }
  document.getElementById('importCloudFile').click();
});

document.getElementById('importCloudFile').addEventListener('change', function (e) {
  var file = e.target.files[0];
  if (!file) return;

  var reader = new FileReader();
  reader.onload = function (ev) {
    var data;
    try {
      data = JSON.parse(ev.target.result);
    } catch (err) {
      showToast('文件格式错误，无法导入');
      return;
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.articles)) {
      showToast('备份中缺少文章数据');
      return;
    }

    confirmDialog(
      '即将把 ' + data.articles.length + ' 篇文章导入到云端。\n已存在（同 id）的文章会自动跳过，不会重复。\n\n确认继续吗？'
    ).then(function (ok) {
      if (!ok) return null;
      return Cloud.importData(data);
    }).then(function (r) {
      if (!r) return;
      if (r.ok && r.data && r.data.report) {
        var rep = r.data.report;
        showToast('导入完成：新增 ' + rep.imported + ' 篇，跳过 ' + rep.skipped + ' 篇，失败 ' + rep.failed + ' 篇');
        if (rep.errors && rep.errors.length) {
          window.alert('部分数据未导入：\n\n' + rep.errors.slice(0, 10).join('\n') + (rep.errors.length > 10 ? '\n……' : ''));
        }
        if (rep.deferred && rep.deferred.length) {
          showToast('以下数据将在后续阶段迁移：' + rep.deferred.join('、'));
        }
        // 重新拉取云端数据，保持本地列表与云端一致
        syncFromCloud();
      } else {
        showToast((r.data && r.data.error) || '导入失败');
      }
    });
  };
  reader.readAsText(file);
  e.target.value = '';
});

// ==============================
//  XSS 防护
// ==============================
function escapeHtml(str) {
  var div = document.createElement('div');
  div.appendChild(document.createTextNode(str || ''));
  return div.innerHTML;
}

// ==============================
//  初始化
// ==============================
function init() {
  renderHeroQuote();   // 只在这里随机一次，避免云端同步时再刷新
  switchView('home');
  renderRedeemedGifts();
  if (window.Cloud) {
    Cloud.onAuthChange = onAuthChange;
    Cloud.init();
  }
}

// 页面加载完成后初始化
document.addEventListener('DOMContentLoaded', init);

// 页面关闭前保存
window.addEventListener('beforeunload', function () {
  if (saveTimer) {
    clearTimeout(saveTimer);
    autoSave();
  }
  flushStatePush();
});

// 页面进入后台或被关闭时，立即把待上传的签到/积分写回云端
window.addEventListener('pagehide', flushStatePush);
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden') flushStatePush();
});

// 定期自动保存（每30秒）
setInterval(function () {
  if (currentArticleId && document.getElementById('editorContent')) {
    var current = document.getElementById('editorContent').innerHTML;
    var article = getArticleById(currentArticleId);
    if (article) {
      var saved = getCurrentChapterContent(article);
      if (current !== saved) {
        autoSave();
      }
    }
  }
}, 30000);

// ==============================
//  键盘快捷键
// ==============================
document.addEventListener('keydown', function (e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    autoSave();
    showToast('已手动保存');
  }
});

// ==============================
//  专注模式：隐藏导航与文章列表，只留正文
// ==============================
var focusMode = false;

function applyFocusMode(silent) {
  var activeView = document.querySelector('.view.active');
  var inEditor = !!(activeView && activeView.id === 'view-editor');
  // 专注模式只能作用于编辑器；在首页等其它页面必须保留导航栏
  if (!inEditor) focusMode = false;

  document.body.classList.toggle('focus-mode', focusMode && inEditor);
  var btn = document.getElementById('btnFocusMode');
  if (btn) btn.classList.toggle('active', focusMode && inEditor);
  try { localStorage.setItem('pw_focus_mode', focusMode ? '1' : '0'); } catch (err) { /* 忽略 */ }
  renderAnnotationMarks();
  if (!silent && focusMode) showToast('已进入专注模式，按 Esc 退出');
}

function toggleFocusMode() {
  focusMode = !focusMode;
  applyFocusMode();
}

(function initFocusMode() {
  try { focusMode = localStorage.getItem('pw_focus_mode') === '1'; } catch (err) { focusMode = false; }
  var btn = document.getElementById('btnFocusMode');
  if (btn) btn.addEventListener('click', toggleFocusMode);
  applyFocusMode(true);
})();

// Esc：优先关闭弹窗；没有弹窗时退出专注模式
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape' && e.key !== 'Esc') return;

  // 确认框：点「取消」，保证其 Promise 正常结束
  var confirmBox = document.getElementById('modalOverlay');
  if (confirmBox && !confirmBox.classList.contains('hidden')) {
    var cancelBtn = document.getElementById('modalCancel');
    if (cancelBtn) cancelBtn.click();
    e.preventDefault();
    return;
  }

  var modals = document.querySelectorAll('.modal-overlay:not(.hidden)');
  if (modals.length) {
    modals[modals.length - 1].classList.add('hidden');
    e.preventDefault();
    return;
  }

  if (focusMode) { toggleFocusMode(); e.preventDefault(); }
});