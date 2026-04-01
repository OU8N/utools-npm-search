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

/** 搜索 npm 包，返回基本信息（不含下载量） */
async function searchPackages(keyword) {
  const url = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(keyword.trim())}&size=10`;
  const json = JSON.parse(await httpsGet(url));
  return (json.objects || []).map(({ package: pkg }) => ({
    name: pkg.name,
    version: pkg.version || '',
    description: pkg.description || '',
    npmUrl: pkg.links?.npm || `https://www.npmjs.com/package/${encodeURIComponent(pkg.name)}`,
  }));
}

/** 获取单个包的周下载量，失败返回 null */
async function getWeeklyDownloads(name) {
  try {
    const json = JSON.parse(await httpsGet(
      `https://api.npmjs.org/downloads/point/last-week/${encodeURIComponent(name)}`
    ));
    return typeof json.downloads === 'number' ? json.downloads : null;
  } catch {
    return null;
  }
}

// ===== 列表项构造 =====

function buildListItem(pkg, downloads) {
  const dlText = downloads != null ? `  ↓ ${downloads.toLocaleString('en-US')}/周` : '';
  return {
    title: `${pkg.name}  v${pkg.version}${dlText}`,
    description: pkg.description || '暂无描述',
    data: pkg,
  };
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

        // 300ms 防抖，避免输入过程中频繁请求
        debounceTimer = setTimeout(async () => {
          const seq = ++searchSeq;

          try {
            const packages = await searchPackages(searchWord);
            if (seq !== searchSeq) return;

            if (packages.length === 0) {
              return callbackSetList([{
                title: '无搜索结果',
                description: `未找到与 "${searchWord}" 相关的 npm 包`,
              }]);
            }

            // 第一阶段：立即展示基本信息
            callbackSetList(packages.map((pkg) => buildListItem(pkg, null)));

            // 第二阶段：并发获取下载量后刷新列表
            const downloads = {};
            await Promise.allSettled(packages.map(async (pkg) => {
              const dl = await getWeeklyDownloads(pkg.name);
              if (dl != null) downloads[pkg.name] = dl;
            }));
            if (seq !== searchSeq) return;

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
