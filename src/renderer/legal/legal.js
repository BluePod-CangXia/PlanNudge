'use strict';

// 法律信息阅读窗口：把随包附带的 Markdown 渲染成一页可读的文档。
//
// 这里的 markdown 解析是「够用就好」的最小实现：先整体转义 HTML，再按行套标题 / 列表 / 表格 /
// 引用 / 代码块，最后处理行内语法。文档是我们自己写的固定文件，不需要通用 markdown 解析器，
// 也就不引入任何第三方依赖（与整个项目的零依赖风格一致）。
// 链接不会真的导航：一律交给主进程用 shell.openExternal 打开，且主进程只放行官网 / GitHub。

(function () {
  const bridge = window.plannudgeLegal || {};
  const payload = bridge.i18n || { locale: 'zh', strings: {} };
  const locale = payload.locale === 'zh' ? 'zh' : 'en';
  const strings = payload.strings || {};

  // 关于里只有三个入口，阅读窗口的页签与之对应；licenses 由主进程把
  // LICENSE / THIRD-PARTY-NOTICES.md / TRADEMARK.md 三份原文拼成一页
  const DOCS = ['privacy', 'eula', 'licenses'];

  // 「在线查看」指向官方仓库里的同一份文件（主进程侧做了域名白名单）
  const REPO = 'https://github.com/BluePod-CangXia/PlanNudge/blob/main/';
  const ONLINE = {
    privacy: locale === 'zh' ? REPO + 'docs/PRIVACY.zh-CN.md' : REPO + 'docs/PRIVACY.md',
    eula: locale === 'zh' ? REPO + 'docs/EULA.zh-CN.md' : REPO + 'docs/EULA.md',
    licenses: REPO + 'THIRD-PARTY-NOTICES.md'
  };

  const tabs = document.getElementById('legalTabs');
  const titleEl = document.getElementById('legalDocTitle');
  const metaEl = document.getElementById('legalDocMeta');
  const bodyEl = document.getElementById('legalBody');
  const footNoteEl = document.getElementById('legalFootNote');
  const revealBtn = document.getElementById('btnReveal');
  const onlineBtn = document.getElementById('btnOnline');
  const closeBtn = document.getElementById('btnCloseLegal');

  let current = 'privacy';

  function fill(template, params) {
    if (typeof template !== 'string' || !params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name) =>
      params[name] === undefined || params[name] === null ? match : String(params[name])
    );
  }

  function t(key, params) {
    return fill(strings[key] === undefined ? key : strings[key], params);
  }

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (ch) => {
      if (ch === '&') return '&amp;';
      if (ch === '<') return '&lt;';
      if (ch === '>') return '&gt;';
      if (ch === '"') return '&quot;';
      return '&#39;';
    });
  }

  function linkTag(url, label) {
    return '<a class="doc-link" href="#" data-url="' + url + '">' + label + '</a>';
  }

  function renderInline(text) {
    let out = escapeHtml(text);
    // 行内代码先处理：里面的 * 和 _ 不该被当成强调
    out = out.replace(/`([^`]+)`/g, (match, code) => '<code>' + code + '</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (match, label, url) => linkTag(url, label));
    // 自动链接：源码里的 <https://…> 已被转义成 &lt;https://…&gt;
    out = out.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, (match, url) => linkTag(url, url));
    return out;
  }

  function splitRow(line) {
    return line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  }

  function tableHtml(rows) {
    const body = rows.filter((cells) => !cells.every((cell) => /^:?-{2,}:?$/.test(cell)));
    if (!body.length) return '';
    const cellsOf = (tag, row) =>
      '<tr>' + row.map((cell) => '<' + tag + '>' + renderInline(cell) + '</' + tag + '>').join('') + '</tr>';
    const head = body[0];
    const rest = body.slice(1);
    return (
      '<table><thead>' + cellsOf('th', head) + '</thead><tbody>' +
      rest.map((row) => cellsOf('td', row)).join('') +
      '</tbody></table>'
    );
  }

  function renderMarkdown(source) {
    const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let listType = null;
    let tableRows = null;
    let inFence = false;
    let fenceLines = [];
    let paragraph = [];

    const flushParagraph = () => {
      if (!paragraph.length) return;
      out.push('<p>' + renderInline(paragraph.join(' ')) + '</p>');
      paragraph = [];
    };
    const closeList = () => {
      if (!listType) return;
      out.push('</' + listType + '>');
      listType = null;
    };
    const flushTable = () => {
      if (!tableRows) return;
      const html = tableHtml(tableRows);
      if (html) out.push(html);
      tableRows = null;
    };
    const flushAll = () => {
      flushParagraph();
      closeList();
      flushTable();
    };

    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];
      const line = raw.replace(/\s+$/, '');

      if (inFence) {
        if (/^```/.test(line)) {
          out.push('<pre><code>' + escapeHtml(fenceLines.join('\n')) + '</code></pre>');
          inFence = false;
          fenceLines = [];
        } else {
          fenceLines.push(raw);
        }
        continue;
      }

      if (/^```/.test(line)) {
        flushAll();
        inFence = true;
        continue;
      }

      if (!line.trim()) {
        flushAll();
        continue;
      }

      // 表格：连续的以 | 开头的行
      if (/^\s*\|/.test(line)) {
        flushParagraph();
        closeList();
        if (!tableRows) tableRows = [];
        tableRows.push(splitRow(line));
        continue;
      }
      flushTable();

      // 标题：# → h2（窗口标题本身已经是 h1）
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        flushAll();
        const level = Math.min(4, heading[1].length + 1);
        out.push('<h' + level + '>' + renderInline(heading[2].trim()) + '</h' + level + '>');
        continue;
      }

      // 分隔线
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flushAll();
        out.push('<hr />');
        continue;
      }

      // 引用
      if (/^>\s?/.test(line)) {
        flushAll();
        const quote = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        i -= 1;
        out.push('<blockquote>' + renderInline(quote.join(' ')) + '</blockquote>');
        continue;
      }

      // 有序 / 无序列表
      const bullet = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
      const numbered = /^\s{0,3}\d+[.)]\s+(.*)$/.exec(line);
      if (bullet || numbered) {
        flushParagraph();
        flushTable();
        const wanted = bullet ? 'ul' : 'ol';
        if (listType !== wanted) {
          closeList();
          out.push('<' + wanted + '>');
          listType = wanted;
        }
        out.push('<li>' + renderInline((bullet || numbered)[1].trim()) + '</li>');
        continue;
      }

      // 普通段落：源码里的软换行合并到同一段
      closeList();
      flushTable();
      paragraph.push(line.trim());
    }

    if (inFence) out.push('<pre><code>' + escapeHtml(fenceLines.join('\n')) + '</code></pre>');
    flushAll();
    return out.join('\n');
  }

  function markActiveTab() {
    Array.prototype.slice.call(tabs.querySelectorAll('button')).forEach((button) => {
      button.setAttribute('aria-selected', button.dataset.doc === current ? 'true' : 'false');
    });
  }

  function showState(text, isError) {
    bodyEl.innerHTML =
      '<div class="doc"><p class="legal-state' + (isError ? ' is-error' : '') + '">' +
      escapeHtml(text) +
      '</p></div>';
  }

  async function loadDoc(key) {
    current = DOCS.indexOf(key) >= 0 ? key : 'privacy';
    titleEl.textContent = t('legal.' + current);
    metaEl.textContent = '';
    markActiveTab();
    showState(t('legal.loading'), false);
    try {
      const doc = await bridge.read(current);
      if (!doc || typeof doc.text !== 'string' || !doc.text.trim()) throw new Error('empty document');
      bodyEl.innerHTML = '<div class="doc">' + renderMarkdown(doc.text) + '</div>';
      metaEl.textContent = doc.file ? doc.file + ' · ' + (doc.text.length / 1024).toFixed(1) + ' KB' : '';
    } catch (error) {
      showState(t('legal.error', { error: (error && error.message) || String(error) }), true);
    }
    bodyEl.scrollTop = 0;
  }

  function applyStaticText() {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    document.title = t('legal.windowTitle');
    tabs.setAttribute('aria-label', t('legal.tabsAria'));
    Array.prototype.slice.call(tabs.querySelectorAll('button')).forEach((button) => {
      button.textContent = t('legal.' + button.dataset.doc);
    });
    revealBtn.textContent = t('legal.reveal');
    onlineBtn.textContent = t('legal.online');
    closeBtn.textContent = t('legal.close');
    footNoteEl.textContent = t('legal.footNote');
  }

  tabs.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-doc]');
    if (!button || button.dataset.doc === current) return;
    loadDoc(button.dataset.doc);
  });

  // 文档里的链接统一交给主进程打开（渲染层不做任何导航）
  bodyEl.addEventListener('click', (event) => {
    const link = event.target.closest('a.doc-link');
    if (!link) return;
    event.preventDefault();
    if (bridge.openSite) bridge.openSite(link.dataset.url);
  });

  revealBtn.addEventListener('click', () => {
    if (!bridge.reveal) return;
    Promise.resolve(bridge.reveal(current)).catch(() => undefined);
  });

  onlineBtn.addEventListener('click', () => {
    if (bridge.openSite) bridge.openSite(ONLINE[current]);
  });

  closeBtn.addEventListener('click', () => {
    if (bridge.close) bridge.close();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (bridge.close) bridge.close();
  });

  applyStaticText();
  if (bridge.onShow) bridge.onShow((key) => loadDoc(key));
  loadDoc(new URLSearchParams(window.location.search).get('doc') || 'privacy');
})();
