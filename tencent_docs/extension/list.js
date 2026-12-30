// 仅在点击扩展按钮时注入当前页。所有文件名和进度都只在本机使用。
(() => {
  const PANEL = "tencent-docs-csv-queue";
  const previous = document.getElementById(PANEL);
  if (previous?.dataset.running) return;
  previous?.remove();

  const host = document.createElement("div");
  host.id = PANEL;
  document.body.append(host);
  const panel = host.attachShadow({ mode: "open" });
  function add(tag, text, parent = panel) {
    const element = document.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
  }
  add("style", `
    :host { all:initial; position:fixed; z-index:2147483647; bottom:22px; right:22px;
      width:320px; padding:18px; border:1px solid #d6dfea; border-radius:14px;
      background:white; color:#152b46; font:14px/1.55 "Microsoft YaHei",sans-serif;
      box-shadow:0 5px 25px #102e5526 }
    strong { font-size:16px } p { margin:9px 0; overflow-wrap:anywhere }
    small { color:#526780 } progress:not([hidden]) { display:block; width:100%; accent-color:#03685e }
    button { margin:12px 8px 0 0; padding:6px 13px; cursor:pointer; border:0;
      background:#e8f0f6; color:#15324b; border-radius:6px; font:inherit }
    button.primary { background:#03685e; color:#fff }
    section { max-height:34vh; overflow:auto } label { display:block; overflow-wrap:anywhere }
  `);
  const title = add("strong", "逐个下载 CSV");
  const info = add("p", "");
  const progress = add("progress", "");
  progress.hidden = true;
  const folderOptions = add("div", "");
  const choices = add("section", "");
  add("small", "保存到 Edge 下载目录下的「腾讯文档CSV」");
  const controls = add("div", "");
  const stop = add("button", "关闭", controls);
  stop.onclick = () => host.remove();
  const token = crypto.randomUUID();
  let stopped = false;
  let lastId;

  async function send(type, data = {}) {
    const result = await chrome.runtime.sendMessage({ type, token, ...data });
    if (result?.error) throw new Error(result.error);
    return result;
  }

  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const boxes = 'input[type="checkbox"],[role="checkbox"],[class*="checkbox" i],[class*="check-box" i]';
  const rowSelector = 'tr,[role="row"],[role="listitem"],[aria-selected],[data-file-id],[data-doc-id]';
  function isSelected(row) {
    const checkbox = row.querySelector('input[type="checkbox"],[aria-checked]');
    if (checkbox) return checkbox.matches(':checked,[aria-checked="true"]');
    if (row.hasAttribute("aria-selected")) return row.getAttribute("aria-selected") === "true";
    return [row, ...row.querySelectorAll(boxes)].some(el => el.matches('[data-state="checked"]') ||
      /(?:^|[\s_-])(?:selected|checked)(?:$|\s)/i.test(el.getAttribute("class") || ""));
  }

  function verifySelection(selected) {
    const count = document.body.innerText.match(/已(?:选择|选中|选)\s*[（(]?(\d+)\s*(?:项|个|[)）])/);
    const marked = document.querySelectorAll('input[type="checkbox"]:checked,[role="checkbox"][aria-checked="true"]');
    const other = [...marked].some(el =>
      !el.closest('thead,[role="columnheader"],[class*="header" i],[aria-label="全选"],[title="全选"]') &&
      !selected.some(item => item.row.contains(el)));
    if (other || (count && Number(count[1]) !== selected.length)) {
      throw new Error("网页选中数量与可识别的 CSV 不符。请只勾选当前列表中已加载的 CSV，或取消勾选后在面板内选择");
    }
  }

  // 有的文件名会省略中间部分，优先读 title。只沿文件名向上找单行，排除表头和全选框。
  function scan(root = document.body) {
    const rows = new Map();
    const labels = root.querySelectorAll('[title$=".csv" i],[data-filename$=".csv" i],[aria-label$=".csv" i]');
    function collect(label, name) {
      if (!label || !visible(label) || !/^[^\\/:*?"<>|\r\n]+\.csv$/i.test(name)) return;
      let row = label.closest(rowSelector);
      // 不能把 file-item-name 之类的文件名子元素误当成整行。
      if (!row) {
        for (let el = label.parentElement; el && el !== document.body; el = el.parentElement) {
          if (el.getBoundingClientRect().height > 160) break;
          if (el.querySelector(boxes) || el.matches("li") ||
              /(?:file|doc|list|table)[-_]?(?:item|row)(?:\s|$|--)/i.test(el.className)) {
            row = el;
            break;
          }
        }
      }
      // 纯文本文件行没有标准选择控件时，保留右键定位点，交给面板手选。
      row ||= label;
      if (rows.has(row) || row.closest("thead,[role=columnheader],script,style") ||
          row.querySelectorAll('input[type="checkbox"]').length > 1 ||
          row.getBoundingClientRect().height > 160) return;
      const link = row.querySelector('a[href*="/document/"]') || label.closest('a[href*="/document/"]');
      const identity = link?.pathname || row.dataset.fileId || row.dataset.docId || row.id;
      rows.set(row, { row, label, name, key: JSON.stringify([identity, name]) });
    }
    for (const label of labels) {
      for (const attr of ["data-filename", "title", "aria-label"]) {
        const name = label.getAttribute(attr)?.trim();
        if (name && /\.csv$/i.test(name)) collect(label, name);
      }
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const name = walker.currentNode.nodeValue.trim();
      if (/\.csv$/i.test(name)) collect(walker.currentNode.parentElement, name);
    }
    return [...rows.values()].sort((a, b) =>
      a.row.compareDocumentPosition(b.row) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }

  function current(name, key) {
    const matches = scan().filter(item => key ? item.key === key : item.name === name);
    if (matches.length !== 1) throw new Error("文件已移出列表或存在同名行，请分开处理");
    return matches[0];
  }

  const startUrl = location.href;
  function checkPage() {
    if (stopped || location.href !== startUrl) throw new Error("已停止");
    const dialogs = document.querySelectorAll('[role="dialog"],[aria-modal="true"],[class*="modal"],[class*="toast"]');
    for (const dialog of dialogs) {
      if (visible(dialog) && /会员|无权|没有权限|禁止下载|无法下载|下载受限|下载失败/.test(dialog.innerText)) {
        throw new Error("页面提示会员、权限或下载限制，请检查当前文件");
      }
    }
  }

  async function wait(ms) {
    await new Promise(resolve => setTimeout(resolve, ms));
    checkPage();
  }

  // 右键多选行有可能弹出批量菜单。先记住队列，再逐个取消勾选。
  async function clearSelection() {
    let lastPing = Date.now();
    for (const item of scan().filter(item => isSelected(item.row))) {
      if (Date.now() - lastPing > 10000) {
        await send("ping");
        lastPing = Date.now();
      }
      const { row } = current(item.name);
      if (!isSelected(row)) continue;
      const checkbox = row.querySelector('input[type="checkbox"],[role="checkbox"]') || row.querySelector(boxes);
      if (!checkbox) throw new Error("无法取消多选，请清空勾选后，点击扩展在面板内选文件");
      checkbox.click();
      await wait(90);
      if (isSelected(current(item.name).row)) throw new Error("仍处于多选状态，请取消勾选后在面板内选文件");
    }
  }

  function downloadButtons() {
    // 只匹配新出现的单文件下载项，不点击「批量下载」、开通会员或其他操作。
    const nodes = document.querySelectorAll('button,a,li,span,div,[role="menuitem"]');
    return [...nodes].filter(el => el.childElementCount < 4 &&
      /^(下载|下载文件|下载到本地)$/.test(el.textContent.trim()) && visible(el));
  }

  async function openMenu(name, key) {
    if (!key) {
      current(name).row.scrollIntoView({ block: "nearest", behavior: "instant" });
      await wait(40);
    }
    const { row, label } = current(name, key);
    const before = new Set(downloadButtons());
    const rect = label.getBoundingClientRect();
    const mouse = { bubbles: true, cancelable: true, view: window,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    label.dispatchEvent(new MouseEvent("mouseover", mouse));
    label.dispatchEvent(new MouseEvent("contextmenu", { ...mouse, button: 2, buttons: 2 }));
    for (let i = 0; i < 24; i++) {
      await wait(i === 0 ? 25 : 100);
      const found = downloadButtons().filter(el => !before.has(el));
      const leaves = found.filter(el => !found.some(child => child !== el && el.contains(child)));
      // 企业版右键菜单与底栏按钮共用 DownloadMenuItem，优先按菜单角色区分。
      const explicit = leaves.filter(el => el.closest('[role="menuitem"],[role="menu"]'));
      const menuItems = explicit.length ? explicit : leaves.filter(el => el.closest(
        '[class*="menu" i],[class*="dropdown" i]'));
      const buttons = menuItems.length ? menuItems : leaves.filter(el =>
        !el.closest('[role="toolbar"],[class*="toolbar" i],[class*="batch" i]'));
      if (buttons.length > 1) throw new Error("出现多个下载入口，已停止以防误点");
      if (buttons.length === 1) {
        const button = buttons[0];
        if (button.closest('[disabled],[aria-disabled="true"],[class*="disabled" i]')) {
          throw new Error("此文件的下载按钮不可用");
        }
        const selected = scan().filter(item => isSelected(item.row));
        verifySelection(selected);
        if (selected.some(item => key ? item.key !== key : item.name !== name)) {
          throw new Error("还有其他文件处于选中状态，请先清空勾选");
        }
        return button;
      }
      if (i === 6) {
        const more = row.querySelector('[title="更多"],[title="更多操作"],[aria-label="更多"],' +
          '[aria-label="更多操作"],[class*="more-btn"],[class*="more-icon"],[class*="icon-more"]');
        if (more) more.dispatchEvent(new MouseEvent("click", mouse));
      }
    }
    throw new Error("没有找到可用的单文件「下载」菜单");
  }

  async function download(name, key) {
    const button = await openMenu(name, key);
    await send("watch", { name, key });
    checkPage();
    if (!visible(button)) throw new Error("菜单已关闭");
    button.click();
    const start = Date.now();
    while (true) {
      await wait(Date.now() - start < 1000 ? 100 : 450);
      const { state, id } = await send("status");
      if (state === "complete") {
        lastId = id;
        return;
      }
      if (state === "waiting" && Date.now() - start > 30000) {
        throw new Error("未识别到对应下载，请检查 Edge 多文件下载提示和下载记录，避免重复下载");
      }
      if (Date.now() - start > 600000) throw new Error("等待下载完成超时");
    }
  }

  // 腾讯列表会复用行节点。只在当前视口处理文件，向下滚动约 2/3 屏再重新读取。
  function findScroller(row) {
    for (let p = row.parentElement; p && p !== document.body; p = p.parentElement) {
      if (p.clientHeight && /auto|scroll|overlay/.test(getComputedStyle(p).overflowY) &&
          p.scrollHeight > p.clientHeight + 1) return p;
    }
    return document.scrollingElement;
  }

  async function* folderFiles(anchor, skip) {
    const saved = new Set(await send("resume", { skip }));
    const seen = new Set();
    if (!anchor.isConnected) anchor = scan()[0]?.row || document.querySelector('a[href*="/document/"]');
    if (!anchor) throw new Error("文件列表尚未加载，请稍后重试");
    const view = findScroller(anchor);
    const page = view === document.scrollingElement;
    const root = page ? anchor.closest('[role="list"],ul,table,main') || document.body : view;
    let top = 0, stableSince = 0, skipped = 0, lastPing = Date.now();
    while (true) {
      checkPage();
      if (!view.isConnected || !root.isConnected) throw new Error("文件列表已替换，请重新开始");
      if (Date.now() - lastPing > 10000) {
        await send("ping");
        lastPing = Date.now();
      }
      view.scrollTo({ top, behavior: "instant" });
      await wait(180);
      const y = page ? 0 : view.getBoundingClientRect().top;
      const height = view.clientHeight;
      const items = scan(root).filter(({ row }) => {
        const rect = row.getBoundingClientRect();
        const middle = rect.top + rect.height / 2;
        return middle >= y && middle < y + height;
      });
      if (!items.length && !root.querySelector('a[href*="/document/"],[role="listitem"],tr,li')) {
        stableSince ||= Date.now();
        if (Date.now() - stableSince > 8000) throw new Error("等待列表加载超时，请重新开始");
        continue;
      }
      for (const item of items) {
        if (seen.has(item.key)) continue;
        seen.add(item.key);
        stableSince = 0;
        if (saved.has(item.key)) skipped++;
        else yield item;
      }
      if (Math.abs(view.scrollTop - top) > 3) throw new Error("滚动位置发生变化，请重新开始");
      const end = Math.max(0, view.scrollHeight - height);
      progress.max = Math.max(1, end);
      progress.value = top;
      title.textContent = "已保存 " + completed + " 份 · 已跳过 " + skipped + " 份";
      if (end > top + 1) {
        top = Math.min(end, top + Math.max(1, Math.floor(height * 0.65)));
        stableSince = 0;
        info.textContent = "正在继续向下查找 CSV…";
      } else {
        info.textContent = "已到列表底部，等待更多文件加载…";
        stableSince ||= Date.now();
        if (Date.now() - stableSince >= 4000) break;
      }
    }
    info.textContent = "已扫描到列表底部。本次保存 " + completed + " 份，跳过 " + skipped + " 份。";
  }

  let completed = 0;
  async function run(names, anchor, skip) {
    if (host.dataset.running || (!anchor && !names.length)) return;
    host.dataset.running = "yes";
    folderOptions.replaceChildren();
    controls.replaceChildren(stop);
    choices.replaceChildren();
    stop.textContent = "停止";
    stop.onclick = () => { stopped = true; };
    progress.hidden = false;
    progress.max = names.length || 1;
    progress.value = 0;
    let name = "";
    try {
      await send("start");
      checkPage();
      const selected = scan().filter(item => isSelected(item.row));
      verifySelection(selected);
      if (selected.length > 1 || selected.some(item => item.name !== names[0])) {
        info.textContent = "已记录文件名，正在取消网页多选…";
        await clearSelection();
      }
      const queue = anchor ? folderFiles(anchor, skip) : names.map(name => ({ name }));
      for await (const item of queue) {
        name = item.name;
        checkPage();
        title.textContent = "正在下载第 " + (completed + 1) + " 份" + (anchor ? "" : " / " + names.length);
        info.textContent = name;
        await download(name, item.key);
        completed++;
        if (!anchor) progress.value = completed;
        name = "";
      }
      title.textContent = anchor ? "文件夹扫描结束" : "下载完成";
      if (!anchor) info.textContent = "已保存 " + completed + " 个 CSV 文件";
    } catch (error) {
      title.textContent = "已停止 · 已完成 " + completed + (anchor ? " 份" : " / " + names.length);
      info.textContent = (name ? name + " · " : "") + error.message;
    } finally {
      await send("stop").catch(() => {});
      delete host.dataset.running;
      stop.textContent = "关闭";
      stop.onclick = () => host.remove();
      if (lastId != null) {
        const show = add("button", "打开所在文件夹", controls);
        show.className = "primary";
        show.onclick = () => send("show", { id: lastId });
      }
    }
  }

  const rows = scan();
  const selected = rows.filter(item => isSelected(item.row));
  const anchor = rows[0]?.row || document.querySelector('a[href*="/document/"]');
  if (!selected.length && anchor && location.pathname.includes("/folder/")) {
    const folder = add("button", "下载当前文件夹全部 CSV", folderOptions);
    folder.className = "primary";
    folder.style.cssText = "width:100%;margin:0 0 8px";
    const resume = add("label", "", folderOptions);
    const skip = add("input", "", resume);
    skip.type = "checkbox";
    skip.checked = true;
    resume.append("跳过本扩展在此文件夹已完成的整夹下载");
    folder.onclick = () => run([], anchor, skip.checked);
  }
  if (selected.length) {
    run(selected.map(item => item.name));
  } else if (rows.length) {
    info.textContent = folderOptions.childElementCount ? "自动从顶部滚动到末尾，不进入子文件夹。也可在下方手选本屏文件。" : "在下方选择要下载的 CSV";
    const inputs = rows.map(({ name }) => {
      const label = add("label", "", choices);
      const input = add("input", "", label);
      input.type = "checkbox";
      input.value = name;
      label.append(name);
      return input;
    });
    const all = add("button", "全选本屏", controls);
    all.onclick = () => {
      const checked = !inputs.every(el => el.checked);
      inputs.forEach(el => { el.checked = checked; });
      all.textContent = checked ? "取消全选" : "全选本屏";
    };
    const start = add("button", "下载所选", controls);
    start.className = "primary";
    start.onclick = () => {
      const names = inputs.filter(el => el.checked).map(el => el.value);
      if (!names.length) return;
      start.remove();
      all.remove();
      run(names);
    };
  } else {
    info.textContent = "当前列表未找到 CSV。请切换到列表视图，确保文件名显示 .csv 后缀。";
  }
})();
