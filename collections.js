// ============================================================
// collections.js — 合集管理前端
//   合集列表 / 合集详情 / 文章归类 / 批量归类 / 合集合并导出
// 依赖 script.js 的全局：articles、cloudReady、showToast、escapeHtml、
//   formatDate、getArticleWordCount、confirmDialog、triggerBlobDownload、
//   renderEditor、renderWorksTable、selectArticle、switchView、currentArticleId
// 说明：合集只维护「归属关系」，不触碰文章正文 / 版本 / 批注 / 大纲
// ============================================================
(function () {
  var S = {
    list: [],           // 合集（含 articleCount / wordCount）
    membership: {},     // { articleId: collectionId }
    uncategorized: [],  // 未归类文章
    activeId: null,
    detail: null,       // { collection, articles }
    sort: 'updatedAt',
    q: '',
    uq: '',
    cdSort: 'sort',
    cdQ: '',
    editingId: null,
    uncatSelected: {},
    cdSelected: {},
    addTarget: null,    // 正在往哪个合集添加文章
    addSelected: {},
    addQ: '',
    exportFormat: 'docx'
  };

  function $(id) { return document.getElementById(id); }

  function escapeAttr(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function loggedIn() {
    return typeof cloudReady === 'function' && cloudReady();
  }

  function collectionName(id) {
    var found = S.list.filter(function (c) { return c.id === id; })[0];
    return found ? found.name : '';
  }

  // ==============================
  //  数据加载
  // ==============================
  function refreshCollections() {
    if (!loggedIn() || !window.Cloud) {
      S.list = []; S.membership = {}; S.uncategorized = [];
      renderCollections();
      return Promise.resolve();
    }
    return Cloud.listCollections(S.sort, S.q).then(function (data) {
      if (data) {
        S.list = data.collections || [];
        S.membership = data.membership || {};
      }
      return Cloud.listUncategorized();
    }).then(function (uncat) {
      S.uncategorized = uncat || [];
      syncCollectionSelects();
      renderCollections();
      if (typeof renderEditor === 'function') renderEditor();
      if (typeof renderWorksTable === 'function') renderWorksTable();
    });
  }

  // 详情打开时用的合集数据（走详情接口，取回文章列表与排序位）
  function openCollection(id) {
    if (!loggedIn()) { showToast('登录后即可使用合集'); return; }
    S.activeId = id;
    Cloud.getCollection(id).then(function (data) {
      if (!data) { showToast('合集读取失败，请稍后再试'); return; }
      S.detail = data;
      $('collectionListPanel').classList.add('hidden');
      $('collectionDetailPanel').classList.remove('hidden');
      $('cdSearch').value = '';
      S.cdQ = '';
      $('cdSort').value = 'sort';
      S.cdSort = 'sort';
      renderCollectionDetail();
    });
  }

  function closeCollectionDetail() {
    S.activeId = null;
    S.detail = null;
    $('collectionDetailPanel').classList.add('hidden');
    $('collectionListPanel').classList.remove('hidden');
    renderCollections();
  }

  // ==============================
  //  列表页渲染
  // ==============================
  function renderCollections() {
    var hint = $('collectionsHint');
    if (!hint) return;
    if (!loggedIn()) {
      hint.classList.remove('hidden');
      $('collectionCards').innerHTML = '';
      $('collectionsEmpty').classList.add('hidden');
      $('uncatList').innerHTML = '';
      $('uncatCount').textContent = '';
      $('uncatEmpty').classList.add('hidden');
      return;
    }
    hint.classList.add('hidden');
    renderCollectionCards();
    renderUncategorized();
    syncCollectionSelects();
  }

  function renderCollectionCards() {
    var wrap = $('collectionCards');
    var empty = $('collectionsEmpty');
    if (!S.list.length) {
      wrap.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    wrap.innerHTML = S.list.map(function (c) {
      var initial = escapeAttr((c.name || '?').slice(0, 1));
      var cover = c.cover
        ? '<img class="cc-img" src="' + escapeAttr(c.cover) + '" alt="" data-initial="' + initial + '">'
        : '<span class="cc-initial">' + escapeHtml((c.name || '').slice(0, 1)) + '</span>';
      return '<div class="collection-card" data-id="' + c.id + '" role="button" tabindex="0">' +
        '<div class="cc-cover">' + cover + '</div>' +
        '<div class="cc-body">' +
          '<span class="cc-name">' + escapeHtml(c.name) + '</span>' +
          '<span class="cc-meta">' + c.articleCount + ' 篇 · ' + c.wordCount + ' 字</span>' +
          (c.description ? '<span class="cc-desc">' + escapeHtml(c.description) + '</span>' : '') +
        '</div>' +
        '<div class="cc-actions">' +
          '<button class="cd-icon cc-edit" data-id="' + c.id + '" title="编辑">✎</button>' +
          '<button class="cd-icon cc-del" data-id="' + c.id + '" title="删除合集">×</button>' +
        '</div>' +
      '</div>';
    }).join('');

    wrap.querySelectorAll('.collection-card').forEach(function (card) {
      card.addEventListener('click', function (e) {
        if (e.target.closest('.cc-actions')) return;
        openCollection(this.getAttribute('data-id'));
      });
    });
    // 封面链接失效时退回首字，避免卡片出现破图
    wrap.querySelectorAll('.cc-img').forEach(function (img) {
      img.addEventListener('error', function () {
        var fallback = document.createElement('span');
        fallback.className = 'cc-initial';
        fallback.textContent = (this.getAttribute('data-initial') || '?');
        this.parentNode.replaceChild(fallback, this);
      });
    });
    wrap.querySelectorAll('.cc-edit').forEach(function (btn) {
      btn.addEventListener('click', function () { openCollectionModal(this.getAttribute('data-id')); });
    });
    wrap.querySelectorAll('.cc-del').forEach(function (btn) {
      btn.addEventListener('click', function () { deleteCollection(this.getAttribute('data-id')); });
    });
  }

  function uncategorizedFiltered() {
    var q = S.uq;
    return S.uncategorized.filter(function (a) {
      return !q || (a.title || '').toLowerCase().indexOf(q) !== -1;
    });
  }

  function renderUncategorized() {
    var listEl = $('uncatList');
    var emptyHint = $('uncatEmpty');
    var items = uncategorizedFiltered();
    $('uncatCount').textContent = ' · ' + S.uncategorized.length;

    if (!items.length) {
      listEl.innerHTML = '';
      emptyHint.classList.remove('hidden');
      syncUncatButton();
      return;
    }
    emptyHint.classList.add('hidden');

    listEl.innerHTML = items.map(function (a) {
      return '<li class="cd-item" data-id="' + a.id + '">' +
        '<label class="cd-check"><input type="checkbox" class="cd-pick" data-id="' + a.id + '"' +
          (S.uncatSelected[a.id] ? ' checked' : '') + '></label>' +
        '<span class="cd-title" title="' + escapeAttr(a.title) + '">' + escapeHtml(a.title || '未命名文章') + '</span>' +
        '<span class="cd-words">' + a.wordCount + ' 字</span>' +
        '<span class="cd-date">' + formatDate(a.updatedAt) + '</span>' +
        '<span class="cd-actions">' +
          '<button class="cd-icon cd-open" data-id="' + a.id + '" title="打开">打开</button>' +
          '<button class="cd-icon cd-assign" data-id="' + a.id + '" title="归类到所选合集">归类</button>' +
        '</span>' +
      '</li>';
    }).join('');

    listEl.querySelectorAll('.cd-pick').forEach(function (box) {
      box.checked = !!S.uncatSelected[box.getAttribute('data-id')];
      box.addEventListener('change', function () {
        var id = this.getAttribute('data-id');
        if (this.checked) S.uncatSelected[id] = true; else delete S.uncatSelected[id];
        syncUncatButton();
      });
    });
    listEl.querySelectorAll('.cd-open').forEach(function (btn) {
      btn.addEventListener('click', function () {
        selectArticle(this.getAttribute('data-id'));
        switchView('editor');
      });
    });
    listEl.querySelectorAll('.cd-assign').forEach(function (btn) {
      btn.addEventListener('click', function () { assignUncategorized([this.getAttribute('data-id')]); });
    });
    syncUncatButton();
  }

  function syncUncatButton() {
    var n = Object.keys(S.uncatSelected || {}).length;
    var btn = $('btnUncatAssign');
    btn.disabled = n === 0 || !$('uncatTarget').value;
  }

  // ==============================
  //  详情页渲染
  // ==============================
  function detailOrdered() {
    var arr = (S.detail && S.detail.articles) ? S.detail.articles.slice() : [];
    if (S.cdSort === 'updatedAt') arr.sort(function (a, b) { return new Date(b.updatedAt) - new Date(a.updatedAt); });
    else if (S.cdSort === 'createdAt') arr.sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
    else if (S.cdSort === 'title') arr.sort(function (a, b) { return (a.title || '').localeCompare(b.title || '', 'zh'); });
    return arr;
  }

  function renderCollectionDetail() {
    if (!S.detail) return;
    var c = S.detail.collection;
    $('cdName').textContent = c.name;
    $('cdMeta').textContent = c.articleCount + ' 篇 · ' + c.wordCount + ' 字 · 创建于 ' + formatDate(c.createdAt);
    $('cdDesc').textContent = c.description || '';
    $('cdDesc').classList.toggle('hidden', !c.description);
    var coverEl = $('cdCover');
    if (c.cover) {
      coverEl.innerHTML = '<img src="' + escapeAttr(c.cover) + '" alt="">';
      coverEl.classList.remove('hidden');
      var broken = coverEl.querySelector('img');
      var hideCover = function () { coverEl.innerHTML = ''; coverEl.classList.add('hidden'); };
      broken.addEventListener('error', hideCover);
      if (broken.complete && broken.naturalWidth === 0) hideCover();
    } else {
      coverEl.innerHTML = '';
      coverEl.classList.add('hidden');
    }

    var q = S.cdQ;
    var items = detailOrdered().filter(function (a) {
      return !q || (a.title || '').toLowerCase().indexOf(q) !== -1;
    });
    var listEl = $('cdList');
    var emptyHint = $('cdEmpty');

    if (!items.length) {
      listEl.innerHTML = '';
      emptyHint.classList.remove('hidden');
      emptyHint.textContent = S.detail.articles.length
        ? '没有符合搜索条件的文章。'
        : '这个合集还没有文章。点击「添加文章」把短篇放进来。';
      syncCdButton();
      return;
    }
    emptyHint.classList.add('hidden');

    var canOrder = S.cdSort === 'sort' && !q;
    $('cdOrderHint').classList.toggle('hidden', !canOrder);

    listEl.innerHTML = items.map(function (a) {
      var pos = (S.detail.articles.map(function (x) { return x.id; }).indexOf(a.id)) + 1;
      return '<li class="cd-item" data-id="' + a.id + '">' +
        '<label class="cd-check"><input type="checkbox" class="cd-pick" data-id="' + a.id + '"></label>' +
        '<span class="cd-pos">' + (S.cdSort === 'sort' ? pos : '·') + '</span>' +
        '<span class="cd-title" title="' + escapeAttr(a.title) + '">' + escapeHtml(a.title || '未命名文章') + '</span>' +
        '<span class="cd-words">' + a.wordCount + ' 字</span>' +
        '<span class="cd-date">' + formatDate(a.updatedAt) + '</span>' +
        '<span class="cd-actions">' +
          (canOrder ? '<button class="cd-icon cd-up" data-id="' + a.id + '" title="上移">↑</button>' +
                      '<button class="cd-icon cd-down" data-id="' + a.id + '" title="下移">↓</button>' : '') +
          '<button class="cd-icon cd-open" data-id="' + a.id + '" title="打开">打开</button>' +
        '</span>' +
      '</li>';
    }).join('');

    listEl.querySelectorAll('.cd-pick').forEach(function (box) {
      box.checked = !!S.cdSelected[box.getAttribute('data-id')];
      box.addEventListener('change', function () {
        var id = this.getAttribute('data-id');
        if (this.checked) S.cdSelected[id] = true; else delete S.cdSelected[id];
        syncCdButton();
      });
    });
    listEl.querySelectorAll('.cd-open').forEach(function (btn) {
      btn.addEventListener('click', function () {
        selectArticle(this.getAttribute('data-id'));
        switchView('editor');
      });
    });
    listEl.querySelectorAll('.cd-up').forEach(function (btn) {
      btn.addEventListener('click', function () { moveInCollection(this.getAttribute('data-id'), -1); });
    });
    listEl.querySelectorAll('.cd-down').forEach(function (btn) {
      btn.addEventListener('click', function () { moveInCollection(this.getAttribute('data-id'), 1); });
    });
    syncCdButton();
  }

  function syncCdButton() {
    var n = Object.keys(S.cdSelected || {}).length;
    $('btnCdRemove').disabled = n === 0;
    $('btnCdRemove').textContent = n ? '移出合集（' + n + '）' : '移出合集';
  }

  // ==============================
  //  合集内排序
  // ==============================
  function moveInCollection(articleId, delta) {
    if (!S.detail) return;
    var ids = S.detail.articles.map(function (a) { return a.id; });
    var i = ids.indexOf(articleId);
    var j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    var tmp = ids[i]; ids[i] = ids[j]; ids[j] = tmp;

    Cloud.reorderCollection(S.activeId, ids).then(function (res) {
      if (!res.ok) { showToast('顺序保存失败，请稍后再试'); return; }
      // 本地同步顺序
      var map = {};
      S.detail.articles.forEach(function (a) { map[a.id] = a; });
      S.detail.articles = ids.map(function (id) { return map[id]; });
      S.detail.articles.forEach(function (a, idx) { a.sortOrder = idx; });
      renderCollectionDetail();
    });
  }

  // ==============================
  //  合集 CRUD
  // ==============================
  function openCollectionModal(id) {
    if (!loggedIn()) { showToast('登录后即可使用合集'); return; }
    S.editingId = id || null;
    var c = id ? S.list.filter(function (x) { return x.id === id; })[0] : null;
    $('collectionModalTitle').textContent = c ? '编辑合集' : '新建合集';
    $('collectionName').value = c ? c.name : '';
    $('collectionDesc').value = c ? (c.description || '') : '';
    $('collectionCover').value = c ? (c.cover || '') : '';
    $('collectionModalNotes').textContent = '';
    updateCoverPreview();
    $('collectionModal').classList.remove('hidden');
    setTimeout(function () { $('collectionName').focus(); }, 30);
  }

  function closeCollectionModal() { $('collectionModal').classList.add('hidden'); }

  /** 封面预览：本地链接与上传得到的地址都走这里，链接失效时给出明确提示 */
  function updateCoverPreview() {
    var box = $('collectionCoverPreview');
    if (!box) return;
    var url = ($('collectionCover').value || '').trim();
    if (!url) {
      box.innerHTML = '<span class="cover-preview-empty">未设置</span>';
      return;
    }
    box.innerHTML = '';
    var img = document.createElement('img');
    img.alt = '封面预览';
    img.onerror = function () {
      box.innerHTML = '<span class="cover-preview-broken">图片无法显示<br>请检查链接或重新上传</span>';
    };
    img.src = url;
    box.appendChild(img);
  }

  function pickCoverFile() { $('collectionCoverFile').click(); }

  function clearCover() {
    $('collectionCover').value = '';
    $('collectionCoverFile').value = '';
    $('collectionModalNotes').textContent = '';
    updateCoverPreview();
  }

  /** 选择本地图片后上传到服务端，把返回的同源地址填进封面 */
  var coverUploading = false;
  function handleCoverFile() {
    var input = $('collectionCoverFile');
    var file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      $('collectionModalNotes').textContent = '图片不能超过 2MB。';
      input.value = '';
      return;
    }
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      $('collectionModalNotes').textContent = '只支持 png / jpg / webp / gif 图片。';
      input.value = '';
      return;
    }
    if (!window.Cloud || !Cloud.uploadCollectionCover) {
      $('collectionModalNotes').textContent = '离线模式无法上传图片。';
      input.value = '';
      return;
    }
    if (coverUploading) return; // 避免重复触发导致同一张图被上传多次
    coverUploading = true;
    var btn = $('btnCollectionCoverPick');
    btn.disabled = true;
    btn.textContent = '上传中…';
    $('collectionModalNotes').textContent = '';
    Cloud.uploadCollectionCover(file).then(function (url) {
      coverUploading = false;
      btn.disabled = false;
      btn.textContent = '上传图片';
      input.value = '';
      if (!url) { $('collectionModalNotes').textContent = '上传失败，请稍后再试。'; return; }
      $('collectionCover').value = url;
      updateCoverPreview();
    });
  }

  function saveCollectionModal() {
    var name = $('collectionName').value.trim();
    if (!name) { $('collectionModalNotes').textContent = '请填写合集名称。'; return; }
    var payload = {
      name: name,
      description: $('collectionDesc').value.trim(),
      cover: $('collectionCover').value.trim()
    };
    var btn = $('btnCollectionModalSave');
    btn.disabled = true;
    var task = S.editingId ? Cloud.updateCollection(S.editingId, payload) : Cloud.createCollection(payload);

    task.then(function (saved) {
      btn.disabled = false;
      if (!saved) { $('collectionModalNotes').textContent = '保存失败，请稍后再试。'; return; }
      closeCollectionModal();
      showToast(S.editingId ? '合集已更新' : '合集已创建');
      var wasEditing = S.editingId;
      S.editingId = null;
      return refreshCollections().then(function () {
        if (wasEditing && S.activeId === saved.id) {
          S.detail && (S.detail.collection = saved);
          renderCollectionDetail();
        }
      });
    });
  }

  function deleteCollection(id) {
    var c = S.list.filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    var msg = '删除合集「' + c.name + '」？\n\n合集内的 ' + c.articleCount +
      ' 篇文章不会被删除，只会解除归属关系。';
    confirmDialog(msg).then(function (ok) {
      if (!ok) return;
      Cloud.deleteCollection(id).then(function (done) {
        if (!done) { showToast('删除失败，请稍后再试'); return; }
        showToast('合集已删除，文章已保留');
        if (S.activeId === id) closeCollectionDetail();
        refreshCollections();
      });
    });
  }

  // ==============================
  //  归类 / 移出
  // ==============================
  /** 把文章加入（或移动）到指定合集；collectionId 为空表示移出到未归类 */
  function assignArticles(collectionId, articleIds, opts) {
    opts = opts || {};
    if (!loggedIn()) { showToast('登录后即可整理合集'); return Promise.resolve(false); }
    if (!articleIds || !articleIds.length) return Promise.resolve(false);

    var run = function () {
      if (!collectionId) {
        // 移出：先按当前归属分组
        var groups = {};
        articleIds.forEach(function (id) {
          var cur = S.membership[id];
          if (!cur) return;
          (groups[cur] = groups[cur] || []).push(id);
        });
        var keys = Object.keys(groups);
        if (!keys.length) return Promise.resolve(true);
        return Promise.all(keys.map(function (cid) {
          return Cloud.removeArticlesFromCollection(cid, groups[cid]).then(function (r) { return r.ok; });
        })).then(function (results) {
          if (results.some(function (x) { return !x; })) { showToast('移出失败，请稍后再试'); return false; }
          articleIds.forEach(function (id) { delete S.membership[id]; });
          return true;
        });
      }
      return Cloud.addArticlesToCollection(collectionId, articleIds).then(function (res) {
        if (!res.ok) {
          showToast((res.data && res.data.error) || '归类失败，请稍后再试');
          return false;
        }
        if (!res.data.moved) {
          showToast('这些文章还没同步到云端，请先让文章同步后再归类');
          return false;
        }
        articleIds.forEach(function (id) { S.membership[id] = collectionId; });
        var n = res.data.moved;
        showToast(collectionId ? '已将 ' + n + ' 篇归入合集' : '已移出合集');
        return true;
      });
    };

    if (opts.confirm) {
      return confirmDialog(opts.confirm).then(function (ok) { return ok ? run() : false; });
    }
    return run();
  }

  /** 操作完成后统一刷新（列表统计 + 详情 + 编辑器 / 作品表） */
  function afterAssign() {
    return refreshCollections().then(function () {
      if (S.activeId) {
        return Cloud.getCollection(S.activeId).then(function (data) {
          if (data) { S.detail = data; renderCollectionDetail(); }
        });
      }
    });
  }

  function assignUncategorized(articleIds) {
    var target = $('uncatTarget').value;
    if (!target) { showToast('请先选择要归入的合集'); return; }
    var name = collectionName(target);
    var msg = articleIds.length > 1
      ? '将选中的 ' + articleIds.length + ' 篇文章归入「' + name + '」？'
      : '将这篇文章归入「' + name + '」？';
    assignArticles(target, articleIds, { confirm: msg }).then(function (ok) {
      if (!ok) return;
      S.uncatSelected = {};
      afterAssign();
    });
  }

  function removeSelectedFromDetail() {
    var ids = Object.keys(S.cdSelected || {});
    if (!ids.length) return;
    var msg = '从合集移出选中的 ' + ids.length + ' 篇文章？文章本身和正文都会保留。';
    confirmDialog(msg).then(function (ok) {
      if (!ok) return;
      assignArticles(null, ids).then(function (done) {
        if (!done) return;
        S.cdSelected = {};
        afterAssign();
      });
    });
  }

  // ==============================
  //  添加文章弹窗
  // ==============================
  function openAddModal(collectionId) {
    S.addTarget = collectionId;
    S.addSelected = {};
    S.addQ = '';
    $('collectionAddSearch').value = '';
    $('collectionAddTitle').textContent = '添加文章到「' + (collectionName(collectionId) || '合集') + '」';
    $('collectionAddModal').classList.remove('hidden');
    renderAddList();
  }

  function renderAddList() {
    var box = $('collectionAddList');
    var emptyHint = $('collectionAddEmpty');
    var q = S.addQ;
    var items = (articles || []).filter(function (a) {
      return !q || (a.title || '').toLowerCase().indexOf(q) !== -1;
    }).sort(function (a, b) { return new Date(b.updatedAt) - new Date(a.updatedAt); });

    if (!items.length) {
      box.innerHTML = '';
      emptyHint.classList.remove('hidden');
      updateAddButton();
      return;
    }
    emptyHint.classList.add('hidden');

    box.innerHTML = items.map(function (a) {
      var cur = S.membership[a.id];
      var tag = '';
      if (cur === S.addTarget) tag = '<span class="ca-tag">已在合集</span>';
      else if (cur) tag = '<span class="ca-tag">将移动自「' + escapeHtml(collectionName(cur) || '其他合集') + '」</span>';
      return '<label class="ca-item">' +
        '<input type="checkbox" class="ca-pick" data-id="' + a.id + '"' + (cur === S.addTarget ? ' checked disabled' : '') + '>' +
        '<span class="ca-title">' + escapeHtml(a.title || '未命名文章') + '</span>' +
        '<span class="ca-words">' + getArticleWordCount(a) + ' 字</span>' + tag +
      '</label>';
    }).join('');

    box.querySelectorAll('.ca-pick').forEach(function (box2) {
      box2.addEventListener('change', function () {
        var id = this.getAttribute('data-id');
        if (this.checked) S.addSelected[id] = true; else delete S.addSelected[id];
        updateAddButton();
      });
    });
    updateAddButton();
  }

  function updateAddButton() {
    var n = Object.keys(S.addSelected).length;
    var btn = $('btnCollectionAddConfirm');
    btn.disabled = n === 0;
    btn.textContent = n ? '添加所选（' + n + '）' : '添加所选';
  }

  function confirmAdd() {
    var ids = Object.keys(S.addSelected);
    if (!ids.length) return;
    var moving = ids.filter(function (id) { return S.membership[id] && S.membership[id] !== S.addTarget; });
    var msg = moving.length
      ? '将 ' + ids.length + ' 篇文章加入合集，其中 ' + moving.length + ' 篇会从原合集移动过来。'
      : '将 ' + ids.length + ' 篇文章加入合集？';
    assignArticles(S.addTarget, ids, { confirm: msg }).then(function (ok) {
      if (!ok) return;
      $('collectionAddModal').classList.add('hidden');
      S.addSelected = {};
      afterAssign();
    });
  }

  // ==============================
  //  合集导出
  // ==============================
  function syncCollectionExportRows() {
    var isEpub = S.exportFormat === 'epub';
    ['cdExportBreak', 'cdExportPageNumbers'].forEach(function (id) {
      var input = $(id);
      if (!input) return;
      var label = input.closest ? input.closest('.doc-check') : input.parentNode;
      if (label) label.classList.toggle('hidden', isEpub);
    });
    $('cdExportNotes').textContent = isEpub
      ? 'EPUB 会按合集当前顺序生成电子书，适合手机、iPad 和电子书阅读器。'
      : '按合集当前顺序合并导出。';
  }

  function openExportModal() {
    if (!S.detail) return;
    if (!S.detail.articles.length) { showToast('这个合集还没有文章，无法导出'); return; }
    syncCollectionExportRows();
    $('collectionExportModal').classList.remove('hidden');
  }

  function doExport() {
    if (!S.detail) return;
    var btn = $('btnCollectionExportConfirm');
    var format = S.exportFormat;
    var params = {
      paper: 'A4', marginMm: 25, fontSizePt: 12, lineSpacing: 1.5,
      includeTitle: $('cdExportTitle').checked ? 1 : 0,
      includeChapterTitles: $('cdExportArticleTitles').checked ? 1 : 0,
      chapterPageBreak: $('cdExportBreak').checked ? 1 : 0,
      includeCover: $('cdExportCover').checked ? 1 : 0,
      includeDescription: $('cdExportDesc').checked ? 1 : 0,
      includeToc: $('cdExportToc').checked ? 1 : 0,
      pageNumbers: $('cdExportPageNumbers').checked ? 1 : 0,
      includeAnnotations: $('cdExportAnnotations').checked ? 1 : 0,
      headerTitle: '', author: ''
    };
    btn.disabled = true;
    btn.textContent = '导出中…';

    var flush = (typeof flushPendingEdit === 'function') ? flushPendingEdit() : Promise.resolve();
    flush.then(function () {
      return Cloud.exportCollection(S.activeId, format, params);
    }).then(function (res) {
      btn.disabled = false;
      btn.textContent = '导出';
      if (!res || !res.ok) {
        showToast((res && res.error) || '导出失败，请稍后再试');
        return;
      }
      var ext = format === 'pdf' ? '.pdf' : (format === 'epub' ? '.epub' : '.docx');
      var name = res.filename || ((S.detail.collection.name || '合集') + ext);
      triggerBlobDownload(res.blob, name);
      showToast('已导出 ' + name);
      $('collectionExportModal').classList.add('hidden');
    });
  }

  // ==============================
  //  下拉框同步（编辑器 / 侧边栏 / 作品表 / 未归类）
  // ==============================
  function syncCollectionSelects() {
    // 编辑器「所属合集」
    var ed = $('editorCollection');
    if (ed) {
      var cur = (typeof currentArticleId !== 'undefined' && currentArticleId) ? (S.membership[currentArticleId] || '') : '';
      ed.innerHTML = '<option value="">未归类</option>' + S.list.map(function (c) {
        return '<option value="' + c.id + '">' + escapeHtml(c.name) + '</option>';
      }).join('');
      ed.value = cur;
      ed.disabled = !loggedIn();
    }
    // 侧边栏筛选
    var flt = $('articleCollectionFilter');
    if (flt) {
      var keep = flt.value;
      flt.innerHTML = '<option value="">全部文章</option><option value="__none__">未归类</option>' +
        S.list.map(function (c) { return '<option value="' + c.id + '">' + escapeHtml(c.name) + '</option>'; }).join('');
      flt.value = keep;
      if (!flt.value) flt.value = '';
    }
    // 未归类 → 目标合集
    var ut = $('uncatTarget');
    if (ut) {
      ut.innerHTML = '<option value="">归入合集…</option>' + S.list.map(function (c) {
        return '<option value="' + c.id + '">' + escapeHtml(c.name) + '</option>';
      }).join('');
      syncUncatButton();
    }
    // 作品表批量归类
    var wt = $('worksBatchTarget');
    if (wt) {
      wt.innerHTML = '<option value="">批量归类到…</option>' + S.list.map(function (c) {
        return '<option value="' + c.id + '">' + escapeHtml(c.name) + '</option>';
      }).join('');
    }
  }

  /** 供 script.js 侧边栏筛选使用：返回 '' | '__none__' | collectionId */
  function getCollectionFilter() {
    var flt = $('articleCollectionFilter');
    return flt ? flt.value : '';
  }

  /** 供 script.js 作品表使用：合集名称 */
  function collectionNameOf(articleId) {
    var cid = S.membership[articleId];
    return cid ? (collectionName(cid) || '') : '';
  }

  /** 供 script.js 侧边栏筛选使用：文章所属合集 id（未归类返回 ''） */
  function collectionIdOfArticle(articleId) {
    return S.membership[articleId] || '';
  }

  /** 供 script.js 作品表使用：把文章从合集中移出（单篇） */
  function removeArticleFromCollection(articleId) {
    return assignArticles(null, [articleId]).then(function (ok) { if (ok) afterAssign(); return ok; });
  }

  // ==============================
  //  点击文章选择变化时刷新编辑器下拉
  // ==============================
  function syncEditorSelect() {
    var ed = $('editorCollection');
    if (!ed) return;
    var cur = (typeof currentArticleId !== 'undefined' && currentArticleId) ? (S.membership[currentArticleId] || '') : '';
    if (ed.value !== cur) ed.value = cur;
    ed.disabled = !loggedIn() || !currentArticleId;
  }

  // ==============================
  //  事件绑定
  // ==============================
  function bind() {
    // 列表工具栏
    $('btnNewCollection').addEventListener('click', function () { openCollectionModal(null); });
    $('collectionSort').addEventListener('change', function () {
      S.sort = this.value; refreshCollections();
    });
    var searchTimer = null;
    $('collectionSearch').addEventListener('input', function () {
      var v = this.value.trim();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { S.q = v.toLowerCase(); refreshCollections(); }, 250);
    });
    $('uncatSearch').addEventListener('input', function () {
      S.uq = this.value.trim().toLowerCase();
      renderUncategorized();
    });
    $('uncatTarget').addEventListener('change', syncUncatButton);
    $('btnUncatAssign').addEventListener('click', function () {
      assignUncategorized(Object.keys(S.uncatSelected || {}));
    });

    // 详情工具栏
    $('btnCollectionBack').addEventListener('click', closeCollectionDetail);
    $('btnCdEdit').addEventListener('click', function () { openCollectionModal(S.activeId); });
    $('btnCdDelete').addEventListener('click', function () { deleteCollection(S.activeId); });
    $('btnCdExport').addEventListener('click', openExportModal);
    $('btnCdAdd').addEventListener('click', function () { openAddModal(S.activeId); });
    $('btnCdRemove').addEventListener('click', removeSelectedFromDetail);
    var cdSearchTimer = null;
    $('cdSearch').addEventListener('input', function () {
      var v = this.value.trim();
      clearTimeout(cdSearchTimer);
      cdSearchTimer = setTimeout(function () { S.cdQ = v.toLowerCase(); renderCollectionDetail(); }, 200);
    });
    $('cdSort').addEventListener('change', function () {
      S.cdSort = this.value; renderCollectionDetail();
    });

    // 合集编辑弹窗
    $('btnCollectionModalX').addEventListener('click', closeCollectionModal);
    $('btnCollectionModalCancel').addEventListener('click', closeCollectionModal);
    $('btnCollectionModalSave').addEventListener('click', saveCollectionModal);
    $('collectionModal').addEventListener('click', function (e) {
      if (e.target === this) closeCollectionModal();
    });
    $('collectionName').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveCollectionModal(); }
    });
    // 封面：上传 / 链接预览 / 移除
    $('btnCollectionCoverPick').addEventListener('click', pickCoverFile);
    $('collectionCoverFile').addEventListener('change', handleCoverFile);
    $('collectionCover').addEventListener('input', updateCoverPreview);
    $('btnCollectionCoverClear').addEventListener('click', clearCover);

    // 添加文章弹窗
    $('btnCollectionAddX').addEventListener('click', function () { $('collectionAddModal').classList.add('hidden'); });
    $('btnCollectionAddCancel').addEventListener('click', function () { $('collectionAddModal').classList.add('hidden'); });
    $('btnCollectionAddConfirm').addEventListener('click', confirmAdd);
    $('collectionAddModal').addEventListener('click', function (e) {
      if (e.target === this) this.classList.add('hidden');
    });
    $('collectionAddSearch').addEventListener('input', function () {
      S.addQ = this.value.trim().toLowerCase();
      renderAddList();
    });

    // 导出弹窗
    $('btnCollectionExportX').addEventListener('click', function () { $('collectionExportModal').classList.add('hidden'); });
    $('btnCollectionExportCancel').addEventListener('click', function () { $('collectionExportModal').classList.add('hidden'); });
    $('btnCollectionExportConfirm').addEventListener('click', doExport);
    $('cdExportFormat').addEventListener('click', function (e) {
      var chip = e.target.closest('.annot-chip');
      if (!chip) return;
      this.querySelectorAll('.annot-chip').forEach(function (x) { x.classList.remove('active'); });
      chip.classList.add('active');
      S.exportFormat = chip.getAttribute('data-format');
      syncCollectionExportRows();
    });

    // 侧边栏「按合集筛选」：切换后重新渲染文章列表（先落盘，避免未保存内容被重渲染覆盖）
    $('articleCollectionFilter').addEventListener('change', function () {
      var flush = (typeof flushPendingEdit === 'function') ? flushPendingEdit() : Promise.resolve();
      flush.then(function () {
        if (typeof renderEditor === 'function') renderEditor();
      });
    });

    // 编辑器「所属合集」（先落盘同步，保证新建文章也能立刻归类）
    $('editorCollection').addEventListener('change', function () {
      if (typeof currentArticleId === 'undefined' || !currentArticleId) return;
      var val = this.value;
      var id = currentArticleId;
      var flush = (typeof flushPendingEdit === 'function') ? flushPendingEdit() : Promise.resolve();
      flush.then(function () {
        return assignArticles(val || null, [id]);
      }).then(function (ok) {
        if (!ok) { syncEditorSelect(); return; }
        afterAssign();
      });
    });

    // 作品表批量归类
    $('worksBatchTarget').addEventListener('change', updateWorksAssignButton);
    $('btnWorksAssign').addEventListener('click', function () {
      var target = $('worksBatchTarget').value;
      if (!target) { showToast('请先选择要归入的合集'); return; }
      var ids = Object.keys(worksSelection || {});
      if (!ids.length) { showToast('请先勾选要归类的文章'); return; }
      var moving = ids.filter(function (id) { return S.membership[id] && S.membership[id] !== target; });
      var msg = '将选中的 ' + ids.length + ' 篇文章归入「' + collectionName(target) + '」？' +
        (moving.length ? '\n\n其中 ' + moving.length + ' 篇会从原合集移动过来。' : '');
      assignArticles(target, ids, { confirm: msg }).then(function (ok) {
        if (!ok) return;
        worksSelection = {};
        afterAssign();
      });
    });
  }

  // 作品表勾选状态（供 script.js 渲染时读取 / 写入）
  var worksSelection = {};

  function setWorksSelection(id, on) {
    if (on) worksSelection[id] = true; else delete worksSelection[id];
    updateWorksAssignButton();
  }
  function getWorksSelection() { return Object.keys(worksSelection); }
  function clearWorksSelection() { worksSelection = {}; updateWorksAssignButton(); }
  function updateWorksAssignButton() {
    var btn = $('btnWorksAssign');
    if (!btn) return;
    var n = Object.keys(worksSelection).length;
    btn.disabled = n === 0 || !$('worksBatchTarget').value;
    btn.textContent = n ? '归类所选（' + n + '）' : '归类所选';
  }

  // ==============================
  //  初始化
  // ==============================
  document.addEventListener('DOMContentLoaded', function () {
    bind();
    S.uncatSelected = {};
    S.cdSelected = {};
    if (window.Cloud) {
      var prevAuth = Cloud.onAuthChange;
      Cloud.onAuthChange = function (user) {
        if (typeof prevAuth === 'function') prevAuth(user);
        if (user) refreshCollections();
        else { S.list = []; S.membership = {}; S.uncategorized = []; renderCollections(); syncCollectionSelects(); }
      };
    }
  });

  // 暴露给 script.js / 其它脚本使用的入口
  window.renderCollections = renderCollections;
  window.refreshCollections = refreshCollections;
  window.getCollectionFilter = getCollectionFilter;
  window.collectionNameOf = collectionNameOf;
  window.collectionIdOfArticle = collectionIdOfArticle;
  window.syncEditorCollectionSelect = syncEditorSelect;
  window.collectionWorksSelection = {
    has: function (id) { return !!worksSelection[id]; },
    set: setWorksSelection,
    list: getWorksSelection,
    clear: clearWorksSelection,
    refreshButton: updateWorksAssignButton
  };
  window.removeArticleFromCollection = removeArticleFromCollection;
})();
