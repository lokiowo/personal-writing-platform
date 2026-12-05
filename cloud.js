// ============================================================
// cloud.js — 云端数据访问层
// 封装登录态 + 文章（后续其它数据）对后端 /api 的读写
// 通过设置 Cloud.onAuthChange 回调，让主脚本在登录态变化时响应
// ============================================================
(function () {
  // GitHub Pages 部署时由 index.html 注入 PW_API_BASE，指向本机隧道后端
  var API = (window.PW_API_BASE ? String(window.PW_API_BASE).replace(/\/+$/, '') : '') + '/api';
  // 通过 file:// 直接打开时没有后端，进入离线模式，避免向 file:///api 发起无效请求
  var offline = (window.location.protocol === 'file:');

  // 统一请求封装：任何网络错误都归一化为 { ok:false, status, data }
  function request(path, options) {
    if (offline) {
      return Promise.resolve({ ok: false, status: 0, data: null, offline: true });
    }
    var opts = options || {};
    opts.credentials = 'include'; // 跨域访问隧道后端时也要带上会话 Cookie
    var headers = opts.headers || {};
    headers['ngrok-skip-browser-warning'] = '1'; // 跳过 ngrok 免费版浏览器提示页
    if (opts.body) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    opts.headers = headers;
    return fetch(API + path, opts)
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .catch(function (err) {
        return { ok: false, status: 0, data: null, error: err && err.message };
      });
  }

  // 上传表单（multipart）请求封装
  function requestForm(path, formData) {
    if (offline) {
      return Promise.resolve({ ok: false, status: 0, data: null, offline: true });
    }
    return fetch(API + path, {
      method: 'POST',
      body: formData,
      credentials: 'include',
      headers: { 'ngrok-skip-browser-warning': '1' }
    })
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .catch(function (err) {
        return { ok: false, status: 0, data: null, error: err && err.message };
      });
  }

  /** 从 Content-Disposition 里取出文件名（优先 RFC 5987 的 filename*） */
  function filenameFromDisposition(header) {
    if (!header) return '';
    var star = /filename\*=UTF-8''([^;]+)/i.exec(header);
    if (star) {
      try { return decodeURIComponent(star[1].trim()); } catch (e) { /* 落回下方 */ }
    }
    var plain = /filename="?([^";]+)"?/i.exec(header);
    return plain ? plain[1].trim() : '';
  }

  /** 下载导出的二进制文件（文章导出 / 合集导出共用） */
  function exportBinary(url, params) {
    if (offline) return Promise.resolve({ ok: false, offline: true, error: '离线模式无法导出该格式' });
    var qs = Object.keys(params || {})
      .filter(function (k) { return params[k] !== '' && params[k] !== undefined && params[k] !== null; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); })
      .join('&');
    return fetch(url + (qs ? '?' + qs : ''), {
      credentials: 'include',
      headers: { 'ngrok-skip-browser-warning': '1' }
    })
      .then(function (res) {
        if (!res.ok) {
          return res.json().catch(function () { return null; }).then(function (data) {
            return { ok: false, status: res.status, error: (data && data.error) || '导出失败，请稍后再试' };
          });
        }
        return res.blob().then(function (blob) {
          return { ok: true, blob: blob, filename: filenameFromDisposition(res.headers.get('Content-Disposition')) };
        });
      })
      .catch(function () {
        return { ok: false, status: 0, error: '网络异常，导出失败' };
      });
  }

  var Cloud = {
    user: null,
    offline: offline,
    onAuthChange: null,

    isOnline: function () { return !offline; },
    isLoggedIn: function () { return !!Cloud.user; },

    // 检测当前会话是否已登录
    init: function () {
      if (offline) {
        Cloud.user = null;
        renderAuthBar();
        if (Cloud.onAuthChange) Cloud.onAuthChange(null);
        return Promise.resolve(null);
      }
      return request('/auth/me').then(function (r) {
        Cloud.user = (r.ok && r.data && r.data.user) ? r.data.user : null;
        renderAuthBar();
        if (Cloud.onAuthChange) Cloud.onAuthChange(Cloud.user);
        return Cloud.user;
      });
    },

    login: function (username, password) {
      return request('/auth/login', { method: 'POST', body: { username: username, password: password } })
        .then(function (r) {
          if (r.ok && r.data && r.data.user) Cloud.user = r.data.user;
          return r;
        });
    },

    register: function (username, email, password) {
      return request('/auth/register', { method: 'POST', body: { username: username, email: email, password: password } })
        .then(function (r) {
          if (r.ok && r.data && r.data.user) Cloud.user = r.data.user;
          return r;
        });
    },

    logout: function () {
      return request('/auth/logout', { method: 'POST' }).then(function (r) {
        Cloud.user = null;
        renderAuthBar();
        return r;
      });
    },

    // —— 文章 CRUD ——
    listArticles: function () {
      return request('/articles').then(function (r) {
        return (r.ok && r.data && r.data.articles) ? r.data.articles : null;
      });
    },
    createArticle: function (article) {
      return request('/articles', { method: 'POST', body: article }).then(function (r) {
        return (r.ok && r.data && r.data.article) ? r.data.article : null;
      });
    },
    updateArticle: function (id, article) {
      return request('/articles/' + encodeURIComponent(id), { method: 'PUT', body: article }).then(function (r) {
        if (r.ok && r.data && r.data.article) return { ok: true, article: r.data.article };
        return { ok: false };
      });
    },
    deleteArticle: function (id) {
      return request('/articles/' + encodeURIComponent(id), { method: 'DELETE' }).then(function (r) {
        return r.ok;
      });
    },

    // —— 历史版本 ——
    listVersions: function (articleId, chapterId) {
      var q = chapterId ? '?chapterId=' + encodeURIComponent(chapterId) : '';
      return request('/articles/' + encodeURIComponent(articleId) + '/versions' + q).then(function (r) {
        return (r.ok && r.data && r.data.versions) ? r.data.versions : null;
      });
    },
    createVersion: function (articleId, snapshot) {
      return request('/articles/' + encodeURIComponent(articleId) + '/versions', { method: 'POST', body: snapshot }).then(function (r) {
        return (r.ok && r.data && r.data.version) ? r.data.version : null;
      });
    },
    getVersion: function (articleId, vid) {
      return request('/articles/' + encodeURIComponent(articleId) + '/versions/' + encodeURIComponent(vid)).then(function (r) {
        return (r.ok && r.data && r.data.version) ? r.data.version : null;
      });
    },
    deleteVersion: function (articleId, vid) {
      return request('/articles/' + encodeURIComponent(articleId) + '/versions/' + encodeURIComponent(vid), { method: 'DELETE' }).then(function (r) {
        return r.ok;
      });
    },

    // —— 段落批注 ——
    listAnnotations: function (articleId, chapterId) {
      var q = chapterId ? '?chapterId=' + encodeURIComponent(chapterId) : '';
      return request('/articles/' + encodeURIComponent(articleId) + '/annotations' + q).then(function (r) {
        return (r.ok && r.data && r.data.annotations) ? r.data.annotations : null;
      });
    },
    createAnnotation: function (articleId, annotation) {
      return request('/articles/' + encodeURIComponent(articleId) + '/annotations', { method: 'POST', body: annotation }).then(function (r) {
        return (r.ok && r.data && r.data.annotation) ? r.data.annotation : null;
      });
    },
    updateAnnotation: function (articleId, annotationId, patch) {
      return request('/articles/' + encodeURIComponent(articleId) + '/annotations/' + encodeURIComponent(annotationId), { method: 'PATCH', body: patch }).then(function (r) {
        return (r.ok && r.data && r.data.annotation) ? r.data.annotation : null;
      });
    },
    deleteAnnotation: function (articleId, annotationId) {
      return request('/articles/' + encodeURIComponent(articleId) + '/annotations/' + encodeURIComponent(annotationId), { method: 'DELETE' }).then(function (r) {
        return r.ok;
      });
    },

    // —— Word / PDF / TXT 导入（两段式：先预览，确认后再写库） ——
    previewDocx: function (file) {
      var fd = new FormData();
      fd.append('file', file);
      return requestForm('/import/docx/preview', fd);
    },
    commitDocx: function (payload) {
      return request('/import/docx/commit', { method: 'POST', body: payload });
    },
    previewPdf: function (file) {
      var fd = new FormData();
      fd.append('file', file);
      return requestForm('/import/pdf/preview', fd);
    },
    commitPdf: function (payload) {
      return request('/import/pdf/commit', { method: 'POST', body: payload });
    },
    previewTxt: function (file) {
      var fd = new FormData();
      fd.append('file', file);
      return requestForm('/import/txt/preview', fd);
    },
    commitTxt: function (payload) {
      return request('/import/txt/commit', { method: 'POST', body: payload });
    },

    // —— Word / PDF 导出（返回二进制，由调用方触发下载） ——
    exportDocument: function (articleId, format, params) {
      return exportBinary(API + '/articles/' + encodeURIComponent(articleId) + '/export/' + format, params);
    },
    exportCollection: function (collectionId, format, params) {
      return exportBinary(API + '/collections/' + encodeURIComponent(collectionId) + '/export/' + format, params);
    },

    // —— 合集 ——
    listCollections: function (sort, q) {
      var qs = [];
      if (sort) qs.push('sort=' + encodeURIComponent(sort));
      if (q) qs.push('q=' + encodeURIComponent(q));
      return request('/collections' + (qs.length ? '?' + qs.join('&') : '')).then(function (r) {
        return (r.ok && r.data) ? r.data : null; // { collections, membership }
      });
    },
    createCollection: function (data) {
      return request('/collections', { method: 'POST', body: data }).then(function (r) {
        return (r.ok && r.data && r.data.collection) ? r.data.collection : null;
      });
    },
    updateCollection: function (id, data) {
      return request('/collections/' + encodeURIComponent(id), { method: 'PUT', body: data }).then(function (r) {
        return (r.ok && r.data && r.data.collection) ? r.data.collection : null;
      });
    },
    deleteCollection: function (id) {
      return request('/collections/' + encodeURIComponent(id), { method: 'DELETE' }).then(function (r) {
        return r.ok;
      });
    },
    getCollection: function (id) {
      return request('/collections/' + encodeURIComponent(id)).then(function (r) {
        return (r.ok && r.data) ? r.data : null; // { collection, articles }
      });
    },
    listUncategorized: function () {
      return request('/collections/uncategorized').then(function (r) {
        return (r.ok && r.data && r.data.articles) ? r.data.articles : null;
      });
    },
    /** 上传合集封面图片，返回同源可用的 url（失败返回 null） */
    uploadCollectionCover: function (file) {
      var fd = new FormData();
      fd.append('cover', file);
      return requestForm('/collections/cover', fd).then(function (r) {
        return (r.ok && r.data && r.data.url) ? r.data.url : null;
      });
    },
    addArticlesToCollection: function (id, articleIds) {
      return request('/collections/' + encodeURIComponent(id) + '/articles', {
        method: 'POST', body: { articleIds: articleIds }
      }).then(function (r) {
        return (r.ok && r.data) ? { ok: true, data: r.data } : { ok: false, data: r.data };
      });
    },
    removeArticlesFromCollection: function (id, articleIds) {
      return request('/collections/' + encodeURIComponent(id) + '/articles/remove', {
        method: 'POST', body: { articleIds: articleIds }
      }).then(function (r) {
        return (r.ok && r.data) ? { ok: true, data: r.data } : { ok: false, data: r.data };
      });
    },
    reorderCollection: function (id, articleIds) {
      return request('/collections/' + encodeURIComponent(id) + '/order', {
        method: 'PUT', body: { articleIds: articleIds }
      }).then(function (r) {
        return (r.ok && r.data) ? { ok: true, data: r.data } : { ok: false, data: r.data };
      });
    },

    // 导入本地 JSON 备份到云端
    importData: function (payload) {
      return request('/import', { method: 'POST', body: payload });
    },

    // 读取 / 保存附加状态（签到、统计、设置、积分、故事工坊等）
    fetchState: function () {
      return request('/state').then(function (r) {
        return (r.ok && r.data && r.data.state) ? r.data.state : null;
      });
    },
    saveState: function (state, options) {
      var opts = { method: 'PUT', body: { state: state } };
      // 页面关闭时使用 keepalive，尽量把最后一次改动送达服务端
      if (options && options.keepalive) opts.keepalive = true;
      return request('/state', opts);
    }
  };

  // —— 认证 UI ——
  function el(id) { return document.getElementById(id); }

  var authMode = 'login';

  function renderAuthBar() {
    var box = el('navAuth');
    if (!box) return;
    box.innerHTML = '';
    if (Cloud.user) {
      var name = document.createElement('span');
      name.className = 'nav-user';
      name.textContent = Cloud.user.username;
      var btnOut = document.createElement('button');
      btnOut.className = 'btn btn-sm btn-outline';
      btnOut.textContent = '退出';
      btnOut.addEventListener('click', function () {
        Cloud.logout().then(function () {
          if (Cloud.onAuthChange) Cloud.onAuthChange(null);
          if (typeof showToast === 'function') showToast('已退出登录');
        });
      });
      box.appendChild(name);
      box.appendChild(btnOut);
    } else if (offline) {
      var hint = document.createElement('span');
      hint.className = 'nav-user';
      hint.textContent = '离线模式（请用 http 地址访问）';
      box.appendChild(hint);
    } else {
      var btnIn = document.createElement('button');
      btnIn.className = 'btn btn-sm btn-primary';
      btnIn.textContent = '登录 / 注册';
      btnIn.addEventListener('click', openAuthModal);
      box.appendChild(btnIn);
    }
  }

  function openAuthModal() {
    authMode = 'login';
    updateAuthModal();
    el('authModal').classList.remove('hidden');
  }

  function updateAuthModal() {
    el('authTitle').textContent = authMode === 'login' ? '登录' : '注册';
    el('btnAuthSubmit').textContent = authMode === 'login' ? '登录' : '注册';
    el('btnAuthSwitch').textContent = authMode === 'login' ? '没有账号？去注册' : '已有账号？去登录';
    el('authEmail').style.display = authMode === 'register' ? '' : 'none';
    hideAuthError();
  }

  function showAuthError(msg) {
    el('authError').textContent = msg;
    el('authError').style.display = 'block';
  }

  function hideAuthError() {
    el('authError').textContent = '';
    el('authError').style.display = 'none';
  }

  function submitAuth() {
    var username = el('authUsername').value.trim();
    var email = el('authEmail').value.trim();
    var password = el('authPassword').value;
    hideAuthError();
    if (!username || !password) {
      showAuthError('请输入用户名和密码');
      return;
    }
    var p = authMode === 'login'
      ? Cloud.login(username, password)
      : Cloud.register(username, email || null, password);
    p.then(function (r) {
      if (r.ok) {
        el('authModal').classList.add('hidden');
        renderAuthBar();
        if (Cloud.onAuthChange) Cloud.onAuthChange(Cloud.user);
        if (typeof showToast === 'function') showToast(authMode === 'login' ? '登录成功' : '注册成功');
      } else {
        showAuthError((r.data && r.data.error) || '操作失败，请检查网络或稍后再试');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    el('btnAuthSubmit').addEventListener('click', submitAuth);
    el('btnAuthSwitch').addEventListener('click', function () {
      authMode = authMode === 'login' ? 'register' : 'login';
      updateAuthModal();
    });
    el('btnAuthClose').addEventListener('click', function () {
      el('authModal').classList.add('hidden');
    });
    el('authModal').addEventListener('click', function (e) {
      if (e.target === el('authModal')) el('authModal').classList.add('hidden');
    });
    el('authPassword').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') submitAuth();
    });
    renderAuthBar();
  });

  window.Cloud = Cloud;
})();