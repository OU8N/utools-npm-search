const https = require('https');

// ===== 网络请求 =====

/** 发起 HTTPS GET 请求，自动跟随重定向 */
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return httpsGet(res.headers.location).then(resolve, reject);
      }
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

// ===== npm API =====

// 国内镜像源，延迟远低于 registry.npmjs.org
const SEARCH_BASE = 'https://registry.npmmirror.com/-/v1/search';
const DOWNLOADS_BASE = 'https://api.npmjs.org/downloads/point/last-week';

/** 搜索 npm 包，返回基本信息（不含下载量） */
async function searchPackages(keyword) {
  const url = `${SEARCH_BASE}?text=${encodeURIComponent(keyword.trim())}&size=10`;
  console.log(`[npm-search] 搜索请求: ${url}`);
  const t0 = Date.now();
  const json = JSON.parse(await httpsGet(url));
  console.log(`[npm-search] 搜索完成 (${Date.now() - t0}ms)，来源: ${SEARCH_BASE}，结果数: ${(json.objects || []).length}`);
  return (json.objects || []).map(({ package: pkg }) => ({
    name: pkg.name,
    version: pkg.version || '',
    description: pkg.description || '',
    npmUrl: pkg.links?.npm || `https://www.npmjs.com/package/${encodeURIComponent(pkg.name)}`,
  }));
}

/** 获取单个包的周下载量，失败返回 null */
async function getSingleWeeklyDownloads(name) {
  try {
    const json = JSON.parse(await httpsGet(`${DOWNLOADS_BASE}/${encodeURIComponent(name)}`));
    return typeof json.downloads === 'number' ? json.downloads : null;
  } catch {
    return null;
  }
}

/** 批量获取多个包的周下载量，返回 { pkgName: downloads }
 *  scoped 包（@scope/name）不支持批量，单独并发请求
 */
async function getBulkWeeklyDownloads(names) {
  const t0 = Date.now();
  const result = {};

  const scoped = names.filter((n) => n.startsWith('@'));
  const normal = names.filter((n) => !n.startsWith('@'));

  // 非 scoped 包：单次批量请求
  if (normal.length > 0) {
    const url = `${DOWNLOADS_BASE}/${normal.map(encodeURIComponent).join(',')}`;
    console.log(`[npm-search] 下载量批量请求 (${normal.length} 个): ${url}`);
    try {
      const json = JSON.parse(await httpsGet(url));
      // 单包时响应直接是 { downloads: N }，多包时是 { pkgName: { downloads: N } }
      if (normal.length === 1 && typeof json.downloads === 'number') {
        result[normal[0]] = json.downloads;
      } else {
        for (const name of normal) {
          const val = json[name]?.downloads;
          if (typeof val === 'number') result[name] = val;
        }
      }
    } catch (err) {
      console.warn('[npm-search] 批量下载量请求失败:', err.message);
    }
  }

  // scoped 包：并发单独请求
  if (scoped.length > 0) {
    console.log(`[npm-search] 下载量单独请求 scoped 包 (${scoped.length} 个):`, scoped.join(', '));
    await Promise.all(scoped.map(async (name) => {
      const dl = await getSingleWeeklyDownloads(name);
      if (dl != null) result[name] = dl;
    }));
  }

  console.log(`[npm-search] 下载量完成 (${Date.now() - t0}ms)，成功 ${Object.keys(result).length}/${names.length} 个包:`,
    Object.entries(result).map(([n, d]) => `${n}=${d.toLocaleString('en-US')}`).join(', ') || '（无）');
  return result;
}

// ===== 缓存 =====

// Stale-While-Revalidate 缓存：{ keyword → { ts, packages, downloads } }
const CACHE_TTL = 5 * 60 * 1000; // 5 分钟
const CACHE_MAX = 20;
const searchCache = new Map();

function cacheGet(keyword) {
  const entry = searchCache.get(keyword);
  if (!entry) return null;
  return entry; // 过期数据依然返回（SWR：先用旧的，后台刷新）
}

function cacheSet(keyword, packages, downloads) {
  // 超出容量时删掉最早的条目
  if (searchCache.size >= CACHE_MAX && !searchCache.has(keyword)) {
    searchCache.delete(searchCache.keys().next().value);
  }
  searchCache.set(keyword, { ts: Date.now(), packages, downloads });
}

function cacheIsStale(entry) {
  return Date.now() - entry.ts > CACHE_TTL;
}

// ===== 列表项构造 =====

// 下载量缩写：数字长度稳定在 3-5 字符，比例字体下天然近似对齐
function abbreviateDownloads(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

function buildListItem(pkg, downloads) {
  const dlText = downloads != null ? `↓ ${abbreviateDownloads(downloads)}/wk` : '↓ ...';
  const desc = pkg.description || 'No description';
  return {
    // 包名 + 版本号放 title 行（更大更粗），一眼识别
    title: pkg.version ? `${pkg.name}   v${pkg.version}` : pkg.name,
    // description 只放下载量 + 简介，下载量缩写后长度稳定，自然近似对齐
    description: `${dlText}   ${desc}`,
    data: pkg,
  };
}

/** 从缓存数据中做前缀过滤，返回列表项（用于输入过程中的即时反馈） */
function buildItemsFromCache(entry, keyword) {
  const kw = keyword.trim().toLowerCase();
  const filtered = entry.packages.filter(
    (pkg) => pkg.name.toLowerCase().includes(kw) || pkg.description.toLowerCase().includes(kw)
  );
  return filtered.map((pkg) => buildListItem(pkg, entry.downloads[pkg.name]));
}

// ===== 模板插件：uTools 原生列表模式 =====

let debounceTimer = null;
let searchSeq = 0;

window.exports = {
  'npm-search': {
    mode: 'list',
    args: {
      placeholder: '搜索 npm 包...',

      enter: (_action, callbackSetList) => {
        callbackSetList([]);
      },

      search: (_action, searchWord, callbackSetList) => {
        clearTimeout(debounceTimer);

        if (!searchWord || !searchWord.trim()) {
          ++searchSeq;
          return callbackSetList([]);
        }

        const keyword = searchWord.trim();

        // 前缀缓存复用：在发请求前先用已有缓存即时响应
        // 遍历缓存，找到 keyword 是某个已缓存关键词的扩展（前缀匹配）
        for (const [cachedKw, entry] of searchCache) {
          if (keyword.startsWith(cachedKw) || cachedKw.startsWith(keyword)) {
            const items = buildItemsFromCache(entry, keyword);
            if (items.length > 0) {
              callbackSetList(items);
              break;
            }
          }
        }

        // 300ms 防抖，避免输入过程中频繁请求
        debounceTimer = setTimeout(async () => {
          const seq = ++searchSeq;

          // 精确缓存命中：SWR 模式——先展示缓存，后台刷新
          const cached = cacheGet(keyword);
          if (cached) {
            const age = Math.round((Date.now() - cached.ts) / 1000);
            const stale = cacheIsStale(cached);
            console.log(`[npm-search] 缓存命中 "${keyword}"，age=${age}s，${stale ? '已过期将刷新' : '未过期直接返回'}`);
            const items = buildItemsFromCache(cached, keyword);
            if (items.length > 0 && seq === searchSeq) {
              callbackSetList(items);
            }
            // 缓存未过期则直接返回，不发请求
            if (!stale) return;
          }

          try {
            const packages = await searchPackages(keyword);
            if (seq !== searchSeq) return;

            if (packages.length === 0) {
              cacheSet(keyword, [], {});
              return callbackSetList([{
                title: '无搜索结果',
                description: `未找到与 "${keyword}" 相关的 npm 包`,
              }]);
            }

            // 第一阶段：立即展示基本信息
            callbackSetList(packages.map((pkg) => buildListItem(pkg, null)));

            // 第二阶段：批量获取下载量后刷新列表（1 个请求替代原来 10 个）
            const downloads = await getBulkWeeklyDownloads(packages.map((p) => p.name));
            if (seq !== searchSeq) return;

            cacheSet(keyword, packages, downloads);
            callbackSetList(packages.map((pkg) => buildListItem(pkg, downloads[pkg.name])));
          } catch (err) {
            if (seq !== searchSeq) return;
            callbackSetList([{
              title: '搜索失败',
              description: err.message || '请检查网络连接',
            }]);
          }
        }, 300);
      },

      select: (_action, itemData) => {
        if (!itemData.data) return;
        utools.shellOpenExternal(itemData.data.npmUrl);
        utools.hideMainWindow();
      },
    },
  },
};
