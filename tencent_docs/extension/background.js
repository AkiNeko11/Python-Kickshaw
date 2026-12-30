const FOLDER = "腾讯文档CSV";
const TIMEOUT = 30000;

function isDocs(url) {
  try {
    const origin = new URL(new URL(url).origin); // 也支持 blob:https://… 下载
    return origin.protocol === "https:" && /(^|\.)docs\.qq\.com$/i.test(origin.hostname);
  } catch {
    return false;
  }
}

chrome.action.onClicked.addListener(async ({ id: tabId, url }) => {
  try {
    if (!isDocs(url)) throw new Error("请在腾讯文档列表页使用此按钮");
    await chrome.action.setBadgeText({ tabId, text: "" });
    await chrome.action.setTitle({ tabId, title: "下载当前文件夹或选中的 CSV" });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["list.js"] });
  } catch (error) {
    await chrome.action.setBadgeText({ tabId, text: "!" });
    await chrome.action.setTitle({ tabId, title: error.message });
  }
});

// 一次只接收一个文件。页面定期查询进度，关闭页面或长时间失联后不再分流下载。
let active;
chrome.tabs.onRemoved.addListener(tabId => {
  if (active?.tabId === tabId) active = null;
});

function basename(path) {
  return path.split(/[\\/]/).pop().normalize("NFC").toLowerCase();
}

// 断点只记在扩展自己的数据库里。重启时按下载 ID 核对，避免跳过其他目录的同名文件。
async function checkpoint(folder, key, id) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open("csv-progress", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("files");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("files", key ? "readwrite" : "readonly");
      const files = tx.objectStore("files");
      const request = key ? files.put({ key, id }, [folder, key]) :
        files.getAll(IDBKeyRange.bound([folder], [folder, []]));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const task = active;
  if (!task?.name || task.id != null || Date.now() > task.expires ||
      item.byExtensionId || !/\.csv$/i.test(item.filename) ||
      basename(item.filename) !== task.name) {
    suggest();
    return;
  }

  // 不能仅凭扩展名接管浏览器内其他标签页的下载。
  const fromDocs = item.referrer ? isDocs(item.referrer) :
    isDocs(item.url) || isDocs(item.finalUrl);
  if (!fromDocs || (item.tabId >= 0 && item.tabId !== task.tabId)) {
    suggest();
    return;
  }
  task.id = item.id;
  const file = item.filename.split(/[\\/]/).pop();
  suggest({ filename: FOLDER + "/" + file, conflictAction: "uniquify" });
});

async function handle(message, sender) {
  const { documentId, tab } = sender;
  if (!tab || !documentId || !isDocs(sender.url)) throw new Error("请在腾讯文档列表页运行");
  if (message.type === "show") {
    return chrome.downloads.show(message.id);
  }
  if (message.type === "start") {
    if (active && Date.now() < active.expires) throw new Error("已有下载任务正在运行");
    active = { documentId, tabId: tab.id, token: message.token };
  }
  if (!active || active.documentId !== documentId || active.token !== message.token) {
    throw new Error("任务已结束，请重新勾选剩余的文件");
  }
  const task = active;
  task.expires = Date.now() + TIMEOUT;
  switch (message.type) {
    case "resume": {
      const url = new URL(sender.url);
      task.folder = url.origin + url.pathname + url.hash;
      if (!message.skip) return [];
      const records = await checkpoint(task.folder);
      if (!records.length) return [];
      const saved = await chrome.downloads.search({
        state: "complete", exists: true, filenameRegex: FOLDER + ".*[.][cC][sS][vV]$", limit: 0
      });
      const ids = new Set(saved.filter(f => f.filename.split(/[\\/]/).at(-2) === FOLDER).map(f => f.id));
      return records.filter(r => ids.has(r.id)).map(r => r.key);
    }
    case "start":
    case "ping":
      break;
    case "watch":
      task.name = basename(message.name);
      task.key = message.key;
      task.id = null;
      break;
    case "status": {
      if (task.id == null) return { state: "waiting" };
      const [file] = await chrome.downloads.search({ id: task.id });
      if (!file || file.state === "interrupted") throw new Error("下载中断，请检查 Edge 下载记录");
      if (file.state === "complete") {
        const parts = file.filename.split(/[\\/]/);
        if (parts.at(-2) !== FOLDER || !/\.csv$/i.test(parts.at(-1))) {
          throw new Error("保存位置与预期不符，请在 Edge 下载记录中查看");
        }
        task.name = null;
        if (task.folder && task.key) await checkpoint(task.folder, task.key, file.id);
      }
      return { state: file.state, id: file.id };
    }
    case "stop":
      active = null;
      break;
    default:
      throw new Error("未知任务");
  }
  return {};
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  handle(message, sender).then(reply, error => reply({ error: error.message }));
  return true;
});
