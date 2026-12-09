const PREFIX = 'stockdiv:';

// 非扩展环境（直接用浏览器打开页面调试）没有 chrome.storage，退回 localStorage
function localArea() {
  return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local ? chrome.storage.local : null;
}

function syncArea() {
  return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync ? chrome.storage.sync : null;
}

// 需要跨设备同步的键：自选股、自选基金、股票分组、基金分组、设置。缓存类数据（行情/分红/持仓）只留在本机
const SYNC_KEYS = new Set(['stocks', 'funds', 'groups', 'fundGroups', 'settings']);

function canSync(key) {
  return SYNC_KEYS.has(key) && !!syncArea();
}

async function readArea(area, key, fallback) {
  const result = await area.get(key);
  return result[key] === undefined ? fallback : result[key];
}

async function readLocalRaw(key) {
  const local = localArea();
  if (local) return readArea(local, key, undefined);
  const raw = localStorage.getItem(PREFIX + key);
  return raw === null ? undefined : JSON.parse(raw);
}

async function writeLocal(key, value) {
  const local = localArea();
  if (local) {
    await local.set({ [key]: value });
    return;
  }
  const raw = JSON.stringify(value);
  try {
    localStorage.setItem(PREFIX + key, raw);
  } catch (e) {
    // H5 的 localStorage 只有约 5MB：配额满时先丢缓存（历史净值/分红/持仓），保住自选本身
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(PREFIX + 'fundhist:') || k.startsWith(PREFIX + 'div:') || k.startsWith(PREFIX + 'fundpos')) {
        localStorage.removeItem(k);
      }
    }
    localStorage.setItem(PREFIX + key, raw);
  }
}

// 同步区写入失败（配额 / 频率限制）时记下该键，下次读取优先用本机镜像并重试上传，
// 避免重新打开弹窗时被尚未更新的同步副本覆盖掉刚添加的自选
const PENDING_KEY = 'pendingSync';

async function readPending() {
  const value = await readLocalRaw(PENDING_KEY);
  return Array.isArray(value) ? value : [];
}

async function markPending(key) {
  const cur = await readPending();
  if (!cur.includes(key)) await writeLocal(PENDING_KEY, cur.concat(key));
}

async function clearPending(key) {
  const cur = await readPending();
  if (cur.includes(key)) await writeLocal(PENDING_KEY, cur.filter(k => k !== key));
}

async function pushLocal(key) {
  const value = await readLocalRaw(key);
  if (value === undefined) return;
  try {
    await syncArea().set({ [key]: value });
    await clearPending(key);
  } catch (e) {
    // 仍然失败：保留标记，下次再试
  }
}

export const store = {
  async get(key, fallback) {
    // 同步区是跨设备的主副本；但如果本机有尚未上传成功的写入，本机副本更新
    if (canSync(key)) {
      try {
        if ((await readPending()).includes(key)) {
          const localValue = await readLocalRaw(key);
          if (localValue !== undefined) {
            await pushLocal(key);
            return localValue;
          }
        }
        const synced = await readArea(syncArea(), key, undefined);
        if (synced !== undefined) {
          await writeLocal(key, synced);
          return synced;
        }
        const localValue = await readLocalRaw(key);
        if (localValue !== undefined) {
          // 首次启用同步：把本机已有自选/分组/设置上传到账号
          try {
            await syncArea().set({ [key]: localValue });
          } catch (e) {
            await markPending(key);
          }
          return localValue;
        }
        return fallback;
      } catch (e) {
        // 同步区不可用（未登录/配额超限）时静默降级为本机存储
      }
    }
    const value = await readLocalRaw(key);
    return value === undefined ? fallback : value;
  },

  async set(key, value) {
    await writeLocal(key, value);
    if (canSync(key)) {
      try {
        await syncArea().set({ [key]: value });
        await clearPending(key);
      } catch (e) {
        // 同步失败不影响本机使用，标记后下次保存/读取会重试
        await markPending(key);
      }
    }
  },

  // 从同步区读取并覆盖本机（用于处理其它设备的变更，不回写同步区避免回声）
  async pull(key) {
    if (!canSync(key)) return undefined;
    try {
      if ((await readPending()).includes(key)) return undefined;
      const value = await readArea(syncArea(), key, undefined);
      if (value === undefined) return undefined;
      await writeLocal(key, value);
      return value;
    } catch (e) {
      return undefined;
    }
  },

  // 监听其它设备/窗口写入同步区的变更
  onSyncChanged(handler) {
    const sync = syncArea();
    if (!sync || !sync.onChanged || !sync.onChanged.addListener) return;
    sync.onChanged.addListener(changes => {
      const keys = Object.keys(changes || {}).filter(k => SYNC_KEYS.has(k));
      if (keys.length) handler(keys);
    });
  }
};

// 同步状态：浏览器账号是否可同步（跨设备同步是否生效）
export async function syncStatus() {
  const sync = syncArea();
  if (!sync) return { ok: false, reason: '当前环境不支持同步存储' };
  try {
    const quota = sync.QUOTA_BYTES ? sync.QUOTA_BYTES : 102400;
    const used = await sync.getBytesInUse(null);
    let account = null;
    if (typeof chrome !== 'undefined' && chrome.identity && chrome.identity.getProfileUserInfo) {
      account = await new Promise((resolve) => chrome.identity.getProfileUserInfo(resolve));
    }
    return {
      ok: true,
      used,
      quota,
      email: account && account.email ? account.email : ''
    };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || '同步不可用' };
  }
}
