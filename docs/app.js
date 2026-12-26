(() => {
  'use strict';

  const DATA = window.CARD_DATA;
  const CARDS = DATA.cards;
  // 大师决斗权重由卡库生成脚本按实际成员计算。
  const STORAGE_KEY = 'card-decoder-state-v4';
  const PRESET_KEY = 'card-decoder-custom-presets-v1';
  const SESSION_HISTORY_KEY = 'card-decoder-session-history-v1';
  const MODE_SESSION_HISTORY_KEY = 'card-decoder-mode-history-v1';
  const BUILTIN_PRESETS = Array.isArray(window.ACTIVITY_PRESETS) ? window.ACTIVITY_PRESETS : [];
  const WALLPAPERS = Array.isArray(window.CARD_DECODER_WALLPAPERS) ? window.CARD_DECODER_WALLPAPERS.filter(Boolean) : [];
  const FALLBACK_CONFIG = {
    puzzles: 9, totalHints: 11, totalChallenges: 36,
    premiumPuzzles: 3,
    milestones: [{ matches: 1, points: 10 }, { matches: 3, points: 10 }, { matches: 5, points: 10 }],
    solvePoints: 70,
    regularMatchPoints: 1,
    regularSolvePoints: 0,
  };
  const FIELDS = [
    { key: 'border', prop: 'b', bit: 1, icon: '框', label: '卡片边框' },
    { key: 'attribute', prop: 'a', bit: 2, icon: '属', label: '属性' },
    { key: 'race', prop: 'r', bit: 4, icon: '族', label: '种族' },
    { key: 'number', prop: 'n', bit: 8, icon: '级', label: '等级／阶级／连接' },
    { key: 'attack', prop: 'atk', bit: 16, icon: '攻', label: '攻击力' },
    { key: 'defense', prop: 'def', bit: 32, icon: '守', label: '守备力' },
  ];

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const normalizeConfig = (value = {}) => {
    const legacyDays = clampInt(value.days, 1, 99, 1);
    const legacyHints = clampInt(value.initialHints, 0, 999, FALLBACK_CONFIG.totalHints)
      + Math.max(0, legacyDays - 1) * clampInt(value.dailyHints, 0, 999, 0);
    const legacyChallenges = clampInt(value.initialChallenges, 0, 999, FALLBACK_CONFIG.totalChallenges)
      + Math.max(0, legacyDays - 1) * clampInt(value.dailyChallenges, 0, 999, 0);
    return ({
    puzzles: clampInt(value.puzzles, 1, 99, FALLBACK_CONFIG.puzzles),
    totalHints: clampInt(value.totalHints, 0, 999, legacyHints),
    totalChallenges: clampInt(value.totalChallenges, 0, 999, legacyChallenges),
    premiumPuzzles: clampInt(value.premiumPuzzles, 0, clampInt(value.puzzles, 1, 99, FALLBACK_CONFIG.puzzles), FALLBACK_CONFIG.premiumPuzzles),
    milestones: (Array.isArray(value.milestones) ? value.milestones : FALLBACK_CONFIG.milestones)
      .map((item) => ({ matches: clampInt(item.matches, 1, 5, 1), points: clampInt(item.points, 0, 99999, 0) }))
      .sort((a, b) => a.matches - b.matches)
      .filter((item, index, list) => index === 0 || item.matches !== list[index - 1].matches),
    solvePoints: clampInt(value.solvePoints, 0, 99999, FALLBACK_CONFIG.solvePoints),
    regularMatchPoints: clampInt(value.regularMatchPoints, 0, 99999, FALLBACK_CONFIG.regularMatchPoints),
    regularSolvePoints: clampInt(value.regularSolvePoints, 0, 99999, FALLBACK_CONFIG.regularSolvePoints),
  });
  };
  const defaultConfig = () => normalizeConfig(BUILTIN_PRESETS[0]?.config || FALLBACK_CONFIG);
  const freshState = (config = defaultConfig()) => ({
    config: normalizeConfig(config),
    presetId: BUILTIN_PRESETS[0]?.id || 'default',
    puzzle: 1,
    hints: normalizeConfig(config).totalHints,
    challenges: normalizeConfig(config).totalChallenges,
    totalScore: 0,
    premiumScore: 0,
    progressScore: 0,
    puzzleScore: 0,
    pool: 'md',
    known: {},
    matchedMask: 0,
    logs: [],
    activityHistory: [],
    activityId: `activity-${Date.now()}`,
    initialUsed: false,
    solved: false,
    theme: localStorage.getItem('card-decoder-theme') || 'dark',
    imageQuality: localStorage.getItem('card-decoder-image-quality') || 'off',
  });

  let state = loadState();
  let undoStack = [];
  let candidateCache = [];
  let selectedGuess = null;
  let feedbackMask = 0;
  let borderRevealValue = null;
  let lastRecommendations = [];
  let lastQuickMetrics = [];
  let lastAdvice = null;

  let calculationToken = 0;
  let toastTimer = null;
  let testSession = null;
  let pendingTestTarget = null;
  let comparisonIndices = [];
  let comparisonStrategyResults = new Map();
  let comparisonCalculationToken = 0;
  let simulationRunning = false;
  let simulationWorkers = [];
  let simulationWorkerUrl = null;
  let simulationSnapshot = null;
  let simulationStartedAt = 0;
  let wallpaperTimer = null;
  let challengeSemanticsMigrated = false;
  let manualImportLines = [];

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!saved || typeof saved !== 'object') return freshState();
      const legacyConfig = saved.config || defaultConfig();
      const base = freshState(legacyConfig);
      const merged = { ...base, ...saved, config: normalizeConfig(saved.config || defaultConfig()) };
      if (legacyConfig.totalHints == null && saved.day != null) {
        const remainingDays = Math.max(0, clampInt(legacyConfig.days, 1, 99, 1) - clampInt(saved.day, 1, 99, 1));
        merged.hints = Math.min(merged.config.totalHints, clampInt(saved.hints, 0, 999, 0) + remainingDays * clampInt(legacyConfig.dailyHints, 0, 999, 0));
        merged.challenges = Math.min(merged.config.totalChallenges, clampInt(saved.challenges, 0, 999, 0) + remainingDays * clampInt(legacyConfig.dailyChallenges, 0, 999, 0));
      }
      if (!Array.isArray(merged.activityHistory)) merged.activityHistory = [];
      if (!merged.activityId) merged.activityId = `activity-${Date.now()}`;
      if (!merged.activityHistory.length && Array.isArray(merged.logs) && merged.logs.length) {
        merged.activityHistory = merged.logs.map((log, index) => ({ ...log, id: `migrated-${index}`, activityId: merged.activityId, puzzle: merged.puzzle, mode: 'activity', timestamp: Date.now() + index }));
      }
      if (saved.premiumScore == null) merged.premiumScore = saved.totalScore || 0;
      if (saved.progressScore == null) merged.progressScore = 0;
      return merged;
    } catch {
      return freshState();
    }
  }

  function saveState() {
    if (testSession) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function historyStorageKey(mode = 'activity') {
    return mode === 'activity' ? SESSION_HISTORY_KEY : MODE_SESSION_HISTORY_KEY;
  }

  function readSessionHistory(mode = 'activity') {
    try {
      const history = JSON.parse(sessionStorage.getItem(historyStorageKey(mode)));
      return Array.isArray(history) ? history.filter((item) => item && typeof item === 'object' && (mode !== 'activity' ? item.mode === mode : item.mode !== 'test' && item.mode !== 'game')) : [];
    } catch { return []; }
  }

  function appendHistory(entry) {
    const mode = testSession?.mode || 'activity';
    const record = {
      ...clone(entry),
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      activityId: state.activityId,
      puzzle: state.puzzle,
      mode: testSession?.mode || 'activity',
      timestamp: Date.now(),
      candidates: candidateMass(),
    };
    state.activityHistory.push(record);
    if (state.activityHistory.length > 240) state.activityHistory.shift();
    const session = readSessionHistory(mode);
    session.push(record);
    const keptIds = [...new Set(session.map((item) => item.activityId).filter((id) => id != null))].slice(-2);
    sessionStorage.setItem(historyStorageKey(mode), JSON.stringify(session.filter((item) => item.activityId == null || keptIds.includes(item.activityId)).slice(-500)));
  }

  function syncCurrentActivityHistory() {
    const mode = testSession?.mode || 'activity';
    if (mode !== 'activity') {
      sessionStorage.setItem(historyStorageKey(mode), JSON.stringify((state.activityHistory || []).slice(-500)));
      return;
    }
    const unrelated = readSessionHistory('activity').filter((item) => item.activityId !== state.activityId);
    const merged = [...unrelated, ...(state.activityHistory || [])];
    const keptIds = [...new Set(merged.map((item) => item.activityId).filter((id) => id != null))].slice(-2);
    sessionStorage.setItem(SESSION_HISTORY_KEY, JSON.stringify(merged.filter((item) => item.activityId == null || keptIds.includes(item.activityId)).slice(-500)));
  }

  function removeActivityFromSession(activityId) {
    sessionStorage.setItem(SESSION_HISTORY_KEY, JSON.stringify(readSessionHistory('activity').filter((item) => item.activityId !== activityId)));
  }

  function clampInt(value, min, max, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
  }

  function allPresets() {
    let custom = [];
    try { custom = JSON.parse(localStorage.getItem(PRESET_KEY)) || []; } catch { custom = []; }
    return [...BUILTIN_PRESETS, ...custom];
  }

  function isPremiumPuzzle(puzzle = state.puzzle, config = state.config) {
    return puzzle <= config.premiumPuzzles;
  }

  function solveReward(config = state.config, puzzle = state.puzzle) {
    return isPremiumPuzzle(puzzle, config) ? config.solvePoints : config.regularSolvePoints;
  }

  function maxPuzzleScore(config = state.config, puzzle = state.puzzle) {
    if (!isPremiumPuzzle(puzzle, config)) return 6 * config.regularMatchPoints + config.regularSolvePoints;
    return config.milestones.reduce((sum, item) => sum + item.points, 0) + config.solvePoints;
  }

  function maxActivityScore(config = state.config) {
    let total = 0;
    for (let puzzle = 1; puzzle <= config.puzzles; puzzle += 1) total += maxPuzzleScore(config, puzzle);
    return total;
  }

  function simulatedCardDataUrl(card) {
    if (!card) return '';
    const xml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]));
    const shorten = (value, limit) => String(value ?? '').length > limit ? `${String(value).slice(0, limit - 1)}…` : String(value ?? '');
    const starPoints = (cx, cy, outer = 8.2, inner = 3.7) => Array.from({ length: 10 }, (_, index) => {
      const radius = index % 2 ? inner : outer;
      const angle = -Math.PI / 2 + index * Math.PI / 5;
      return `${(cx + Math.cos(angle) * radius).toFixed(1)},${(cy + Math.sin(angle) * radius).toFixed(1)}`;
    }).join(' ');
    const starRow = (count, rank = false) => {
      const total = Math.max(0, Math.min(13, Number(count) || 0));
      const gap = total > 12 ? 25 : 27;
      const start = rank ? 49 : 371 - (total - 1) * gap;
      return Array.from({ length: total }, (_, index) => {
        const cx = start + index * gap;
        return `<circle cx="${cx}" cy="112" r="11" fill="${rank ? '#111820' : '#d96c21'}" stroke="${rank ? '#8a96a3' : '#8c3617'}" stroke-width="1.4"/><polygon points="${starPoints(cx, 112)}" fill="#f6d348" stroke="#fff2a1" stroke-width=".7"/>`;
      }).join('');
    };
    const linkMarker = (count) => {
      const cx = 360, cy = 112;
      const points = Array.from({ length: 16 }, (_, index) => {
        const radius = index % 2 ? 10 : 18;
        const angle = -Math.PI / 2 + index * Math.PI / 8;
        return `${(cx + Math.cos(angle) * radius).toFixed(1)},${(cy + Math.sin(angle) * radius).toFixed(1)}`;
      }).join(' ');
      return `<polygon points="${points}" fill="#c62d35" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/><circle cx="${cx}" cy="${cy}" r="8.5" fill="#17314d"/><text x="${cx}" y="${cy + 5}" text-anchor="middle" font-family="Arial, sans-serif" font-size="13" font-weight="700" fill="#fff">${Math.max(0, Number(count) || 0)}</text>`;
    };
    const frame = formatBorder(card.b);
    const attribute = DATA.labels.attribute[card.a] || card.a;
    const race = DATA.labels.race[card.r] || card.r;
    const palette = (card.b & 32) ? ['#15528f', '#2b80bd']
      : (card.b & 16) ? ['#171b21', '#444b55']
      : (card.b & 8) ? ['#d7dce0', '#f8fafb']
      : (card.b & 4) ? ['#684487', '#a57bc3']
      : (card.b & 64) ? ['#356f9f', '#66a8c7']
      : (card.b & 1) ? ['#c3a34c', '#ead98c'] : ['#9c562d', '#dc9860'];
    const isLink = Boolean(card.b & 32), isXyz = Boolean(card.b & 16), isPendulum = Boolean(card.b & 128);
    const indicator = isLink ? linkMarker(card.n) : starRow(card.n, isXyz);
    const numberLabel = isLink ? `连接-${card.n}` : isXyz ? `阶级 ${card.n}` : `等级 ${card.n}`;
    const pendulumAccent = isPendulum ? '<path d="M18 510L18 584Q18 592 27 592H393Q402 592 402 584V510Z" fill="#3aa69a" fill-opacity=".3"/><path d="M24 518H396" stroke="#baf2dc" stroke-width="2" opacity=".75"/>' : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="610" viewBox="0 0 420 610"><defs><linearGradient id="f" x2="1" y2="1"><stop stop-color="${palette[0]}"/><stop offset="1" stop-color="${palette[1]}"/></linearGradient><linearGradient id="a" y2="1"><stop stop-color="#183049"/><stop offset="1" stop-color="#07111f"/></linearGradient></defs><rect width="420" height="610" rx="18" fill="url(#f)"/>${pendulumAccent}<rect x="15" y="15" width="390" height="580" rx="11" fill="none" stroke="#f5e8c6" stroke-width="3" opacity=".75"/><rect x="31" y="34" width="358" height="58" rx="5" fill="#f7f1df" fill-opacity=".94"/><text x="48" y="71" font-family="Microsoft YaHei, sans-serif" font-size="24" font-weight="700" fill="#172033">${xml(shorten(card.name, 18))}</text><circle cx="361" cy="63" r="20" fill="#17283a"/><text x="361" y="69" text-anchor="middle" font-family="Microsoft YaHei, sans-serif" font-size="15" font-weight="700" fill="#eef7ff">${xml(shorten(attribute, 2))}</text>${indicator}<rect x="38" y="132" width="344" height="263" rx="4" fill="url(#a)" stroke="#dfc98d" stroke-width="5"/><path d="M72 318L168 195l54 67 45-54 81 110z" fill="#6da9c8" opacity=".28"/><circle cx="128" cy="186" r="45" fill="#85d9d0" opacity=".18"/><text x="210" y="244" text-anchor="middle" font-family="Microsoft YaHei, sans-serif" font-size="28" font-weight="700" fill="#d8f5ff">卡片解码者</text><text x="210" y="281" text-anchor="middle" font-family="Microsoft YaHei, sans-serif" font-size="17" fill="#94bad1">网页版信息卡</text><rect x="30" y="414" width="360" height="151" rx="5" fill="#f8f0da" fill-opacity=".95" stroke="#6b3e25" stroke-width="3"/><text x="48" y="448" font-family="Microsoft YaHei, sans-serif" font-size="18" font-weight="700" fill="#30261d">【${xml(frame)}／${xml(race)}】</text><text x="48" y="483" font-family="Microsoft YaHei, sans-serif" font-size="17" fill="#40362c">${xml(numberLabel)}</text><line x1="48" y1="513" x2="372" y2="513" stroke="#876e52"/><text x="372" y="544" text-anchor="end" font-family="Arial, Microsoft YaHei, sans-serif" font-size="18" font-weight="700" fill="#30261d">ATK/${xml(formatStat(card.atk))}　DEF/${xml(formatStat(card.def))}</text></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  // GitHub Release 下载地址会 302 到对象存储，浏览器 fetch 会触发 CORS。
  // 这里使用可被浏览器跨域读取的静态 CDN；图片包需放在
  // gumiajer21/card-decoder-images 仓库的 v1 标签下。
  const CARD_IMAGE_RELEASE_BASE = 'https://cdn.jsdelivr.net/gh/gumiajer21/card-decoder-images@v1/';
  const CARD_IMAGE_CACHE_VERSION = '1';
  const imagePackRequests = new Map();
  let imageDbPromise = null;
  const imageLoadObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.filter((entry) => entry.isIntersecting).forEach((entry) => { imageLoadObserver.unobserve(entry.target); applyCachedCardImage(entry.target); });
  }, { rootMargin: '240px 0px' }) : null;

  function preferredCardId(card, pool = state.pool) {
    return (pool === 'md' ? card?.mdIds : null)?.[0] ?? card?.ids?.[0];
  }
  function cardNamesForPool(card, pool = state.pool) {
    if (pool === 'md' && card) return card.wm ? (card.mdNames ?? card.names) : [];
    return card?.names ?? [];
  }
  function cardImageUrl(card) { return simulatedCardDataUrl(card); }
  function cardImageKey(id) { return `${CARD_IMAGE_CACHE_VERSION}:${String(id)}`; }
  function cardImagePrefix(id) { return String(id).padStart(8, '0').slice(0, 2); }
  function openImageDb() {
    if (!('indexedDB' in window)) return Promise.reject(new Error('当前浏览器不支持卡图缓存'));
    if (imageDbPromise) return imageDbPromise;
    imageDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('card-decoder-images', 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('images')) db.createObjectStore('images');
        if (!db.objectStoreNames.contains('packs')) db.createObjectStore('packs');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('无法打开卡图缓存'));
    });
    return imageDbPromise;
  }
  async function imageDbGet(store, key) {
    const db = await openImageDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(store, 'readonly').objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function imageDbPutMany(store, entries) {
    const db = await openImageDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(store, 'readwrite');
      const objectStore = transaction.objectStore(store);
      entries.forEach(([key, value]) => objectStore.put(value, key));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('写入卡图缓存失败'));
    });
  }
  function unzipStoredImages(buffer) {
    const view = new DataView(buffer), bytes = new Uint8Array(buffer), decoder = new TextDecoder();
    let eocd = -1;
    for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset--) {
      if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
    }
    if (eocd < 0) throw new Error('资源包目录损坏');
    const count = view.getUint16(eocd + 10, true);
    let cursor = view.getUint32(eocd + 16, true);
    const images = [];
    for (let index = 0; index < count; index++) {
      if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('资源包条目损坏');
      const method = view.getUint16(cursor + 10, true);
      const size = view.getUint32(cursor + 20, true);
      const nameLength = view.getUint16(cursor + 28, true);
      const extraLength = view.getUint16(cursor + 30, true);
      const commentLength = view.getUint16(cursor + 32, true);
      const localOffset = view.getUint32(cursor + 42, true);
      const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
      if (method !== 0) throw new Error('资源包采用了不支持的压缩方式');
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      if (/^\d+\.webp$/i.test(name)) images.push([name.replace(/\.webp$/i, ''), new Blob([bytes.slice(start, start + size)], { type: 'image/webp' })]);
      cursor += 46 + nameLength + extraLength + commentLength;
    }
    return images;
  }
  async function ensureImagePack(prefix) {
    const packKey = `${CARD_IMAGE_CACHE_VERSION}:${prefix}`;
    if (await imageDbGet('packs', packKey)) return;
    if (imagePackRequests.has(prefix)) return imagePackRequests.get(prefix);
    const promise = (async () => {
      const response = await fetch(`${CARD_IMAGE_RELEASE_BASE}card-images-zh-${prefix}.zip`, { mode: 'cors' });
      if (!response.ok) throw new Error(`卡图包 ${prefix} 下载失败（${response.status}）`);
      const images = unzipStoredImages(await response.arrayBuffer());
      await imageDbPutMany('images', images.map(([id, blob]) => [cardImageKey(id), blob]));
      await imageDbPutMany('packs', [[packKey, { prefix, count: images.length, cachedAt: Date.now() }]]);
    })().finally(() => imagePackRequests.delete(prefix));
    imagePackRequests.set(prefix, promise);
    return promise;
  }
  async function cachedCardImage(id) {
    let blob = await imageDbGet('images', cardImageKey(id));
    const allowDownload = localStorage.getItem('card-decoder-image-auto-download') !== 'false';
    if (!blob && state.imageQuality === 'zh' && allowDownload) {
      await ensureImagePack(cardImagePrefix(id));
      blob = await imageDbGet('images', cardImageKey(id));
    }
    return blob || null;
  }
  async function applyCachedCardImage(element) {
    const requestedId = element.dataset.requestedCardId;
    if (!requestedId || state.imageQuality !== 'zh') return;
    try {
      const blob = await cachedCardImage(requestedId);
      if (!blob || element.dataset.requestedCardId !== requestedId || state.imageQuality !== 'zh') return;
      if (element.dataset.objectUrl) URL.revokeObjectURL(element.dataset.objectUrl);
      const objectUrl = URL.createObjectURL(blob);
      element.dataset.objectUrl = objectUrl;
      element.src = objectUrl;
      element.alt = `${element.dataset.requestedCardName || '卡片'} 中文卡图`;
      element.dataset.zoomable = 'true';
    } catch (_) {}
  }

  function clearCardImageRequest(element) {
    if (!element) return;
    if (element.dataset.objectUrl) URL.revokeObjectURL(element.dataset.objectUrl);
    delete element.dataset.objectUrl;
    delete element.dataset.requestedCardId;
    delete element.dataset.requestedCardName;
    if (imageLoadObserver) imageLoadObserver.unobserve(element);
  }

  function setCardImage(element, card, visible = true, fallback = '') {
    clearCardImageRequest(element);
    const url = cardImageUrl(card);
    element.hidden = !visible || (!url && !fallback);
    element.dataset.zoomable = url ? 'true' : 'false';
    if (!element.hidden) {
      element.src = url || fallback;
      element.alt = url ? `${card.name} 信息卡` : '未知目标卡';
      element.onerror = () => {
        if (fallback && element.getAttribute('src') !== fallback) {
          element.src = fallback;
          element.alt = '未知目标卡';
          element.dataset.zoomable = 'false';
        } else element.hidden = true;
      };
      const imageId = preferredCardId(card);
      if (state.imageQuality === 'zh' && imageId) {
        const requestedId = String(imageId);
        element.dataset.requestedCardId = requestedId;
        element.dataset.requestedCardName = card.name;
        if (imageLoadObserver && element.closest('#candidateTable, #groupDialogList, #historyList, #historyTimeline')) imageLoadObserver.observe(element);
        else applyCachedCardImage(element);
      }
    }
  }

  function rotateWallpaper(element, avoidPath = null) {
    if (!element || !WALLPAPERS.length) return null;
    const choices = WALLPAPERS.filter((path) => path !== avoidPath);
    const path = choices[Math.floor(Math.random() * choices.length)] || WALLPAPERS[0];
    const container = element.parentElement;
    let layers = [...container.querySelectorAll('img')];
    if (layers.length < 2) {
      const layer = document.createElement('img');
      layer.alt = '';
      container.appendChild(layer);
      layers = [...container.querySelectorAll('img')];
    }
    const active = layers.find((layer) => layer.classList.contains('is-visible')) || null;
    const incoming = layers.find((layer) => layer !== active) || layers[0];
    const preload = new Image();
    preload.onload = () => {
      incoming.src = path;
      incoming.classList.remove('is-fading');
      requestAnimationFrame(() => requestAnimationFrame(() => {
        incoming.classList.add('is-visible');
        if (active && active !== incoming) {
          active.classList.add('is-fading');
          active.classList.remove('is-visible');
        }
      }));
    };
    preload.onerror = () => incoming.classList.remove('is-visible');
    preload.src = path;
    return path;
  }

  function startWallpaperCycle() {
    let leftPath = rotateWallpaper($('#wallpaperLeft'));
    rotateWallpaper($('#wallpaperRight'), leftPath);
    clearInterval(wallpaperTimer);
    wallpaperTimer = setInterval(() => {
      leftPath = rotateWallpaper($('#wallpaperLeft'));
      setTimeout(() => rotateWallpaper($('#wallpaperRight'), leftPath), 1400);
    }, 45000);
  }

  function pushUndo() {
    undoStack.push({
      state: clone(state),
      selectedGuess,
      feedbackMask,
      borderRevealValue,
      testSession: testSession ? clone(testSession) : null,
    });
    if (undoStack.length > 30) undoStack.shift();
  }

  function restoreUndoSnapshot(snapshot) {
    // 兼容当前页面内由旧逻辑留下的纯 state 快照。
    if (!snapshot || !Object.prototype.hasOwnProperty.call(snapshot, 'state')) {
      state = snapshot;
      selectedGuess = null;
      feedbackMask = 0;
      borderRevealValue = null;
      return;
    }
    state = snapshot.state;
    selectedGuess = snapshot.selectedGuess ?? null;
    feedbackMask = Number(snapshot.feedbackMask || 0);
    borderRevealValue = snapshot.borderRevealValue ?? null;
    testSession = snapshot.testSession || null;
  }

  function toast(message) {
    const element = $('#toast');
    const openDialogs = [...document.querySelectorAll('dialog[open]')];
    (openDialogs.at(-1) || document.body).appendChild(element);
    element.textContent = message;
    element.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { element.hidden = true; }, 3200);
  }

  function weightOf(card, pool = state.pool) {
    return pool === 'md' ? card.wm : card.wa;
  }

  function popcount(mask) {
    let count = 0;
    for (let value = mask & 63; value; value &= value - 1) count += 1;
    return count;
  }

  function formatBorder(mask) {
    return Object.entries(DATA.labels.frame)
      .filter(([bit]) => mask & Number(bit))
      .map(([, label]) => label)
      .join('／');
  }

  function formatStat(value) {
    if (value === -3) return '无';
    if (value === -2) return '?';
    return String(value);
  }

  function formatValue(field, value) {
    if (field === 'border') return formatBorder(Number(value));
    if (field === 'attribute') return DATA.labels.attribute[value] || String(value);
    if (field === 'race') return DATA.labels.race[value] || String(value);
    if (field === 'attack' || field === 'defense') return formatStat(Number(value));
    return String(value);
  }

  function fieldValue(card, key) {
    const field = FIELDS.find((item) => item.key === key);
    return card[field.prop];
  }

  function cardStats(card) {
    return `${formatBorder(card.b)} · ${DATA.labels.attribute[card.a] || card.a} · ${DATA.labels.race[card.r] || card.r} · ${card.n} · ${formatStat(card.atk)}／${formatStat(card.def)}`;
  }

  function matchMask(target, guess) {
    let mask = 0;
    // A Pendulum target shares either component, including Pendulum itself.
    if ((target.b & 128) ? (target.b & guess.b) : target.b === guess.b) mask |= 1;
    if (target.a === guess.a) mask |= 2;
    if (target.r === guess.r) mask |= 4;
    if (target.nm & guess.nm) mask |= 8;
    if (target.atk === guess.atk) mask |= 16;
    if (target.def === guess.def) mask |= 32;
    return mask;
  }

  function strictMatchMask(target, guess) {
    return matchMask(target, guess);
  }

  function isExactAnswer(target, guess) {
    return matchMask(target, guess) === 63 && target.b === guess.b;
  }

  async function copyCardName(card) {
    if (!card) return;
    try {
      await navigator.clipboard.writeText(card.name);
      toast(`已复制卡名：${card.name}`);
    } catch {
      const input = document.createElement('textarea');
      input.value = card.name;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      const copied = document.execCommand('copy');
      input.remove();
      toast(copied ? `已复制卡名：${card.name}` : '复制失败，请手动选择卡名。');
    }
  }

  function migrateChallengeSemantics() {
    if (challengeSemanticsMigrated) return;
    const migrateLog = (log) => {
      if (log.type !== 'challenge') return;
      log.strictMask = log.mask;
      delete log.borderUnknown;
    };
    (state.activityHistory || []).forEach(migrateLog);
    let matchedMask = 0;
    let migratedPuzzleScore = 0;
    let solved = false;
    for (const log of state.logs || []) {
      migrateLog(log);
      if (log.type !== 'challenge') continue;
      const before = matchedMask;
      matchedMask |= log.strictMask;
      const guess = CARDS[log.guess];
      solved = log.strictMask === 63 && (!guess || log.borderReveal == null || Number(log.borderReveal) === guess.b);
      log.delta = thresholdGain(before, matchedMask, state.config, state.puzzle) + (solved ? solveReward(state.config, state.puzzle) : 0);
      migratedPuzzleScore += log.delta;
    }
    const scoreDifference = migratedPuzzleScore - Number(state.puzzleScore || 0);
    state.matchedMask = matchedMask;
    state.puzzleScore = migratedPuzzleScore;
    state.totalScore = Math.max(0, Number(state.totalScore || 0) + scoreDifference);
    if (isPremiumPuzzle()) state.premiumScore = Math.max(0, Number(state.premiumScore || 0) + scoreDifference);
    else state.progressScore = Math.max(0, Number(state.progressScore || 0) + scoreDifference);
    state.solved = solved;
    challengeSemanticsMigrated = true;
  }

  function candidateIndices(testState = state) {
    const result = [];
    outer: for (let index = 0; index < CARDS.length; index += 1) {
      const card = CARDS[index];
      if (weightOf(card, testState.pool) <= 0) continue;
      for (const [key, entry] of Object.entries(testState.known || {})) {
        if (fieldValue(card, key) !== Number(entry.value)) continue outer;
      }
      for (const log of testState.logs || []) {
        if (log.type !== 'challenge') continue;
        const guess = CARDS[log.guess];
        if (!guess || matchMask(card, guess) !== log.mask) continue outer;
        if ((log.mask & 1) && log.borderReveal != null && card.b !== Number(log.borderReveal)) continue outer;
        if ((log.mask & 8) && log.numberReveal != null && card.n !== Number(log.numberReveal)) continue outer;
      }
      result.push(index);
    }
    return result;
  }

  function candidateMass(indices = candidateCache) {
    return indices.reduce((sum, index) => sum + weightOf(CARDS[index]), 0);
  }

  function poolTotals(pool = state.pool) {
    return {
      cards: CARDS.reduce((sum, card) => sum + weightOf(card, pool), 0),
      groups: CARDS.reduce((sum, card) => sum + (weightOf(card, pool) > 0 ? 1 : 0), 0),
    };
  }

  function thresholdGain(beforeMask, afterMask, config = state.config, puzzle = state.puzzle) {
    const before = popcount(beforeMask);
    const after = popcount(afterMask);
    if (!isPremiumPuzzle(puzzle, config)) return Math.max(0, after - before) * config.regularMatchPoints;
    return config.milestones.reduce((points, item) => points + (before < item.matches && after >= item.matches ? item.points : 0), 0);
  }

  function sourceLabel(source) {
    return ({ initial: '初始揭示', hint: '提示揭示', challenge: '挑战相符' })[source] || source;
  }

  function render() {
    migrateChallengeSemantics();
    candidateCache = candidateIndices();
    const config = state.config;
    $('#puzzleNumber').value = state.puzzle;
    $('#puzzleNumber').max = config.puzzles;
    $('#puzzleTotal').textContent = `/ ${config.puzzles}`;
    $('#hintStock').value = state.hints;
    $('#challengeStock').value = state.challenges;
    $('#premiumScore').textContent = state.premiumScore;
    $('#progressScore').textContent = state.progressScore;
    $('#puzzleScore').textContent = state.puzzleScore;
    $('#poolMode').value = state.pool;
    const dataDate = DATA.generatedAt ? new Date(DATA.generatedAt).toLocaleDateString('zh-CN') : '未知日期';
    $('#poolCaveat').textContent = state.pool === 'md'
      ? `数据版本 ${dataDate}：按 Master Duel 格式名单筛选，但“卡片解码者”活动可能另行排除少量卡片。若某个候选确定未出现在活动中，请忽略该候选；由此造成的概率误差通常很小。`
      : `完整官方怪兽仅用于候选归零时排查漏卡，不代表这些卡都已收录于 Master Duel 或本次活动。数据版本 ${dataDate}。`;
    const totals = poolTotals();
    $('#candidateCount').textContent = `${candidateMass().toLocaleString('zh-CN')} / ${totals.cards.toLocaleString('zh-CN')}`;
    $('#candidateMass').textContent = `${candidateCache.length.toLocaleString('zh-CN')} / ${totals.groups.toLocaleString('zh-CN')} 个判定组`;
    const poolSource = DATA.source?.masterDuelPool ? `；筛选源：${DATA.source.masterDuelPool}` : '';
    $('#dataStats').textContent = `本地卡库：大师决斗怪兽 ${DATA.stats.masterDuelMonsterRecords.toLocaleString('zh-CN')} 张，${DATA.stats.masterDuelGroups.toLocaleString('zh-CN')} 个判定组；完整官方怪兽 ${DATA.stats.allMonsterRecords.toLocaleString('zh-CN')} 张${poolSource}。`;
    $('#rewardHelp').textContent = isPremiumPuzzle() ? `揭示只缩小候选集，不计入${config.milestones.map((item) => item.matches).join('／')}项高价值奖励。` : `本题每新增1个累计相符项记 ${config.regularMatchPoints} 点后段进度；揭示不计入。`;
    document.documentElement.dataset.theme = state.theme || 'dark';
    $('#themeSelect').value = state.theme || 'dark';
    state.imageQuality = ['off', 'zh'].includes(state.imageQuality) ? state.imageQuality : 'off';
    $('#imageQualitySelect').value = state.imageQuality;
    $('#undoBtn').disabled = undoStack.length === 0;
    $('#solvedBanner').hidden = !state.solved;
    $('#nextPuzzleBtn').textContent = state.puzzle >= config.puzzles ? '完成活动' : '进入下一题';
    $('#solvedRewardText').textContent = isPremiumPuzzle() ? `六项全部相符，本题获得 ${state.puzzleScore} 高价值收益` : `六项全部相符，本题累计 ${state.puzzleScore} 后段匹配收益`;
    renderTestMode();
    renderFields();
    renderRewards();
    renderRevealControls();
    renderCandidates();
    renderHistory();

    clearRecommendation();
    saveState();
  }

  function renderFields() {
    const displayOrder = ['border', 'attribute', 'number', 'race', 'attack', 'defense'];
    $('#fieldGrid').innerHTML = displayOrder.map((key) => FIELDS.find((field) => field.key === key)).map((field) => {
      const known = state.known[field.key];
      const matched = Boolean(state.matchedMask & field.bit);
      return `<article class="field-card${known ? ' is-known' : ''}${matched ? ' is-matched' : ''}" data-field="${field.key}">
        <div class="field-lead">${fieldLeadHtml(field)}${field.key === 'attribute' || field.key === 'race' ? `<span>${field.label}</span>` : ''}</div>
        <div class="field-rule"></div>
        <div class="field-result${known ? '' : ' is-unknown'}">${fieldResultHtml(field, known)}</div>
      </article>`;
    }).join('');
    renderClueCards();
  }

  const ELEMENT_ASSET_ROOT = 'ui-assets/card-elements/';
  const ATTRIBUTE_ASSETS = { 1: 'attribute-earth.png', 2: 'attribute-water.png', 4: 'attribute-fire.png', 8: 'attribute-wind.png', 16: 'attribute-light.png', 32: 'attribute-dark.png', 64: 'attribute-divine.png' };
  const RACE_ASSETS = { 1: '战士族.png', 2: '魔法师族.png', 4: '天使族.png', 8: '恶魔族.png', 16: '不死族.png', 32: '机械族.png', 64: '水族.png', 128: '炎族.png', 256: '岩石族.png', 512: '鸟兽族.png', 1024: '植物族.png', 2048: '昆虫族.png', 4096: '雷族.png', 8192: '龙族.png', 16384: '兽族.png', 32768: '兽战士族.png', 65536: '恐龙组.png', 131072: '鱼族.png', 262144: '海龙族.png', 1048576: '念动力族.png', 2097152: '幻神兽族.png', 8388608: '幻龙族.png', 16777216: '电子界族.png', 33554432: '幻想魔族.png' };
  const BORDER_ASSETS = { 1: '通常normal.png', 2: '效果effect.png', 4: '融合fusion.png', 8: '同调synchro.png', 16: '超量xyz.png', 32: '连接link-已合并.png', 64: '仪式ritual.png', 129: '通常灵摆.png', 130: '效果灵摆.png', 132: '融合灵摆.png', 136: '同调灵摆.png', 144: '超量灵摆.png', 192: '仪式灵摆.png' };
  function elementAsset(name) { return `${ELEMENT_ASSET_ROOT}${encodeURIComponent(name)}`; }
  function elementImage(name, className, alt = '') { return `<img class="${className}" src="${elementAsset(name)}" alt="${escapeHtml(alt)}">`; }
  function fieldLeadHtml(field) {
    if (field.key === 'border') return elementImage('衍生物token.png', 'field-material frame-material', '卡片边框');
    if (field.key === 'number') return `<span class="number-materials">${elementImage('等级level.png', 'number-symbol level-symbol', '等级')}${elementImage('阶级rank.png', 'number-symbol rank-symbol', '阶级')}${elementImage('连接标识.png', 'number-symbol link-symbol', '连接')}</span>`;
    if (field.key === 'attack') return elementImage('攻击力.png', 'field-material stat-material', '攻击力');
    if (field.key === 'defense') return elementImage('守备力.png', 'field-material stat-material', '守备力');
    return '';
  }
  function fieldResultHtml(field, known) {
    if (!known) return '<span class="unknown-dash">—</span>';
    const value = Number(known.value);
    if (field.key === 'border') {
      const asset = BORDER_ASSETS[value];
      return asset ? `${elementImage(asset, 'result-material result-frame', formatValue(field.key, value))}<span>${escapeHtml(formatValue(field.key, value))}</span>` : `<span>${escapeHtml(formatValue(field.key, value))}</span>`;
    }
    if (field.key === 'attribute' && ATTRIBUTE_ASSETS[value]) return elementImage(ATTRIBUTE_ASSETS[value], 'result-material', formatValue(field.key, value));
    if (field.key === 'race' && RACE_ASSETS[value]) return elementImage(RACE_ASSETS[value], 'result-material race-material', formatValue(field.key, value));
    return `<strong>${escapeHtml(formatValue(field.key, known.value))}</strong>`;
  }
  function renderClueCards() {
    const targetImage = $('#clueTargetImage');
    const target = testSession ? CARDS[testSession.targetIndex] : null;
    const targetVisible = Boolean(target && (testSession.mode === 'test' || testSession.revealed || state.solved));
    if (targetVisible) { setCardImage(targetImage, target, true, elementAsset('未知.png')); $('#clueTargetName').textContent = target.name; }
    else { clearCardImageRequest(targetImage); targetImage.hidden = false; targetImage.src = elementAsset('未知.png'); targetImage.alt = '未知目标卡'; targetImage.dataset.zoomable = 'false'; $('#clueTargetName').textContent = '未知'; }
    const guessSlot = $('#clueGuessSlot'), guessImage = $('#clueGuessImage');
    const hasGuess = selectedGuess != null && CARDS[selectedGuess];
    guessSlot.classList.toggle('is-empty', !hasGuess); $('#clueGuessEmpty').hidden = Boolean(hasGuess);
    if (hasGuess) { const guess = CARDS[selectedGuess]; setCardImage(guessImage, guess, true, elementAsset('未知.png')); $('#clueGuessName').textContent = guess.name; }
    else { clearCardImageRequest(guessImage); guessImage.hidden = true; $('#clueGuessName').textContent = ''; }
  }

  function renderRewards() {
    const matched = popcount(state.matchedMask);
    const premium = isPremiumPuzzle();
    $('#matchedSummary').textContent = `挑战累计相符 ${matched} / 6 · ${premium ? '高价值题' : '后段进度题'}${state.solved ? ' · 本题已通过' : ''}`;
    const nodes = premium
      ? [...state.config.milestones.map((item) => ({ threshold: item.matches, points: item.points, final: false, solveOnly: false })), { threshold: 6, points: state.config.solvePoints, final: true, solveOnly: true }]
      : Array.from({ length: 6 }, (_, index) => ({ threshold: index + 1, points: state.config.regularMatchPoints, final: index === 5, solveOnly: false }));
    const progress = state.solved ? 100 : Math.min(94, matched / 6 * 100);
    $('#rewardTrack').style.gridTemplateColumns = `repeat(${Math.max(1, nodes.length)}, 1fr)`;
    $('#rewardTrack').innerHTML = `<div class="track-line"><span id="rewardProgress" style="width:${progress}%"></span></div>` + nodes.map((item) => `<div class="reward-node${item.final ? ' final' : ''}" data-threshold="${item.threshold}" data-solve-only="${item.solveOnly}"><b>${item.solveOnly ? '全中' : item.threshold}</b><span>+${item.points}</span></div>`).join('');
    $$('.reward-node').forEach((node) => {
      const threshold = Number(node.dataset.threshold);
      const earned = node.dataset.solveOnly === 'true' ? state.solved : matched >= threshold;
      node.classList.toggle('is-earned', earned);
    });
  }

  function renderTestMode() {
    const active = Boolean(testSession);
    $('#testBanner').hidden = !active;
    $('#testModeBtn').textContent = active ? '正在演练' : '演练模式';
    $('#testModeBtn').disabled = active;
    $('#gameModeBtn').textContent = active && testSession.mode === 'game' ? '正在游戏' : '小游戏模式';
    $('#gameModeBtn').disabled = active;
    if (!active) {
      $('#recordChallengeBtn').textContent = '使用这张卡挑战';
      $('#recordChallengeBtn').disabled = selectedGuess == null || state.solved;
      return;
    }
    const target = CARDS[testSession.targetIndex];
    const visible = testSession.mode === 'test' || testSession.revealed || state.solved;
    $('#sessionModeLabel').textContent = testSession.mode === 'test' ? '演练模式 · 目标卡公开' : visible ? '演练模式 · 答案已揭晓' : '演练模式 · 目标卡隐藏';
    $('#testTargetName').textContent = visible ? target.name : '？？？';
    $('#testTargetStats').textContent = visible ? cardStats(target) : `根据反馈筛选候选并猜中目标；当前剩余 ${candidateMass().toLocaleString('zh-CN')} 张。`;
    if (visible) setCardImage($('#testTargetImage'), target, true, 'card-back.png');
    else {
      const image = $('#testTargetImage');
      clearCardImageRequest(image);
      image.hidden = false;
      image.src = 'card-back.png';
      image.alt = '未知目标卡';
      image.dataset.zoomable = 'false';
    }
    $('#revealTargetBtn').hidden = testSession.mode !== 'game' || visible;
    $('#recordChallengeBtn').textContent = testSession.mode === 'game' ? '提交当前挑战' : '自动判定当前挑战';
    $('#recordChallengeBtn').disabled = selectedGuess == null || state.solved;
    $('#autoJudgeBtn').textContent = testSession.mode === 'game' ? '提交当前挑战' : '自动判定当前挑战';
    $('#autoJudgeBtn').disabled = selectedGuess == null || state.solved;
  }

  function renderRevealControls() {
    const unknownFields = FIELDS.filter((field) => !state.known[field.key]);
    const fieldSelect = $('#revealField');
    const previous = fieldSelect.value;
    fieldSelect.innerHTML = unknownFields.map((field) => `<option value="${field.key}">${field.label}</option>`).join('');
    if (unknownFields.some((field) => field.key === previous)) fieldSelect.value = previous;
    $('#addRevealBtn').disabled = unknownFields.length === 0 || state.solved;
    $('#randomHintBtn').disabled = unknownFields.length === 0 || state.solved || state.hints <= 0 || !state.initialUsed;
    $('#randomHintBtn').title = !state.initialUsed ? '请先录入本题的初始揭示' : '';
    const source = $('#revealSource');
    [...source.options].forEach((option) => {
      option.disabled = option.value === 'initial' ? state.initialUsed : state.hints <= 0 || !state.initialUsed;
    });
    if (source.selectedOptions[0]?.disabled) source.value = state.initialUsed ? 'hint' : 'initial';
    populateRevealValues();
  }

  function populateRevealValues() {
    const key = $('#revealField').value;
    if (!key) { $('#revealValue').innerHTML = ''; return; }
    const values = new Map();
    const source = candidateCache.length ? candidateCache : CARDS.map((_, index) => index);
    for (const index of source) {
      const value = fieldValue(CARDS[index], key);
      values.set(value, (values.get(value) || 0) + weightOf(CARDS[index]));
    }
    const sorted = [...values.entries()].sort((left, right) => {
      if (key === 'attack' || key === 'defense' || key === 'number') return Number(left[0]) - Number(right[0]);
      return formatValue(key, left[0]).localeCompare(formatValue(key, right[0]), 'zh-CN');
    });
    $('#revealValue').innerHTML = sorted.map(([value, count]) => `<option value="${value}">${escapeHtml(formatValue(key, value))} · ${count.toLocaleString('zh-CN')}张</option>`).join('');
  }

  function renderCandidates() {
    const container = $('#candidateTable');
    const poolIndices = CARDS.map((_, index) => index).filter((index) => weightOf(CARDS[index]) > 0);
    const knownOnly = $('#candidateKnownOnly').checked;
    const source = knownOnly ? candidateCache : poolIndices;
    const total = candidateMass(source);
    refreshDatabaseFilterValues(poolIndices);
    const query = normalizeSearch($('#candidateSearch').value || '');
    const sort = $('#candidateSort').value;
    const selected = (id) => new Set([...$(id).querySelectorAll('input[type="checkbox"]:checked')].map((input) => Number(input.value)));
    const border = selected('#dbBorder'), attribute = selected('#dbAttribute'), race = selected('#dbRace');
    const numbers = selected('#dbNumber'), attacks = selected('#dbAttack'), defenses = selected('#dbDefense');
    const filtered = source.filter((index) => {
      const card = CARDS[index];
      if (query && !cardNamesForPool(card).some((name) => normalizeSearch(name).includes(query))) return false;
      if (border.size && !border.has(card.b)) return false;
      if (attribute.size && !attribute.has(card.a)) return false;
      if (race.size && !race.has(card.r)) return false;
      if (numbers.size && !numbers.has(card.n)) return false;
      if (attacks.size && !attacks.has(card.atk)) return false;
      if (defenses.size && !defenses.has(card.def)) return false;
      return true;
    });
    const comparators = {
      probability: (left, right) => weightOf(CARDS[right]) - weightOf(CARDS[left]) || CARDS[left].name.localeCompare(CARDS[right].name, 'zh-CN'),
      name: (left, right) => CARDS[left].name.localeCompare(CARDS[right].name, 'zh-CN'),
      numberAsc: (left, right) => CARDS[left].n - CARDS[right].n || CARDS[left].name.localeCompare(CARDS[right].name, 'zh-CN'),
      numberDesc: (left, right) => CARDS[right].n - CARDS[left].n || CARDS[left].name.localeCompare(CARDS[right].name, 'zh-CN'),
      attackAsc: (left, right) => CARDS[left].atk - CARDS[right].atk || CARDS[left].name.localeCompare(CARDS[right].name, 'zh-CN'),
      attackDesc: (left, right) => CARDS[right].atk - CARDS[left].atk || CARDS[left].name.localeCompare(CARDS[right].name, 'zh-CN'),
      defenseAsc: (left, right) => CARDS[left].def - CARDS[right].def || CARDS[left].name.localeCompare(CARDS[right].name, 'zh-CN'),
      defenseDesc: (left, right) => CARDS[right].def - CARDS[left].def || CARDS[left].name.localeCompare(CARDS[right].name, 'zh-CN'),
    };
    const top = [...filtered].sort(comparators[sort] || comparators.probability).slice(0, 240);
    const totals = poolTotals();
    const filteredCards = candidateMass(filtered);
    $('#candidateMass').textContent = `显示 ${filteredCards.toLocaleString('zh-CN')} / ${totals.cards.toLocaleString('zh-CN')} 张 · ${filtered.length.toLocaleString('zh-CN')} / ${totals.groups.toLocaleString('zh-CN')} 组${top.length < filtered.length ? ` · 首 ${top.length} 组` : ''}`;
    if (!top.length) { container.innerHTML = `<div class="empty-inline">没有符合当前搜索或筛选条件的卡片。</div>`; return; }
    const grid = container.dataset.view === 'grid';
    container.classList.toggle('candidate-grid', grid);
    container.innerHTML = (grid ? '' : `<div class="candidate-row header"><span>卡图</span><span>代表卡</span><span>边框</span><span>属性</span><span>种族</span><span>数值</span><span>攻／守</span><span>卡数／占当前范围</span></div>`) + top.map((index) => {
      const card = CARDS[index];
      const probability = total ? weightOf(card) / total : 0;
      if (grid) return `<article class="database-card"><img data-card-index="${index}" alt="${escapeAttr(card.name)}卡图"><strong title="${escapeAttr(cardNamesForPool(card).join('、'))}">${escapeHtml(card.name)}</strong><small>${escapeHtml(formatBorder(card.b))} · ${escapeHtml(DATA.labels.attribute[card.a] || card.a)} · ${escapeHtml(DATA.labels.race[card.r] || card.r)}</small><span>${card.n} · ${formatStat(card.atk)}／${formatStat(card.def)}</span><button class="group-open-btn" type="button" data-group-index="${index}">查看同组 ${weightOf(card)} 张</button></article>`;
      return `<div class="candidate-row"><img class="candidate-thumb" data-card-index="${index}" alt="${escapeAttr(card.name)}卡图"><strong title="${escapeAttr(cardNamesForPool(card).join('、'))}">${escapeHtml(card.name)}</strong><span>${escapeHtml(formatBorder(card.b))}</span><span>${escapeHtml(DATA.labels.attribute[card.a] || card.a)}</span><span>${escapeHtml(DATA.labels.race[card.r] || card.r)}</span><span>${card.n}</span><span>${formatStat(card.atk)}／${formatStat(card.def)}</span><button class="group-open-btn" type="button" data-group-index="${index}">${weightOf(card).toLocaleString('zh-CN')}张 · ${formatPercent(probability)}</button></div>`;
    }).join('');
    hydrateCardImages(container);
  }

  function refreshDatabaseFilterValues(source) {
    for (const [id, field, label] of [['#dbBorder','border','边框'],['#dbAttribute','attribute','属性'],['#dbRace','race','种族'],['#dbNumber','number','等级／阶级／连接'],['#dbAttack','attack','攻击力'],['#dbDefense','defense','守备力']]) {
      const container = $(id);
      if (container.dataset.ready) continue;
      const values = [...new Set(source.map((index) => fieldValue(CARDS[index], field)))].sort((a,b)=>['number','attack','defense'].includes(field)?Number(a)-Number(b):formatValue(field,a).localeCompare(formatValue(field,b),'zh-CN'));
      container.innerHTML = `<details class="filter-picker"><summary><span>${label}</span><b data-filter-count>全部</b></summary><div class="filter-picker-body"><input type="search" placeholder="搜索${label}" aria-label="搜索${label}"><div class="filter-actions"><button type="button" data-filter-action="all">全选</button><button type="button" data-filter-action="invert">反选</button><button type="button" data-filter-action="none">清空</button></div><div class="filter-options">${values.map((value)=>`<label data-filter-label="${escapeAttr(normalizeSearch(formatValue(field,value)))}"><input type="checkbox" value="${value}"><span>${escapeHtml(formatValue(field,value))}</span></label>`).join('')}</div></div></details>`;
      container.dataset.ready='true';
    }
    updateFilterCounts();
  }

  function updateFilterCounts() {
    $$('.filter-picker').forEach((picker)=>{const count=picker.querySelectorAll('input[type="checkbox"]:checked').length;picker.querySelector('[data-filter-count]').textContent=count?`已选 ${count}`:'全部';});
  }

  function groupRepresentativeNames(card) {
    return card.ids.map((id,index) => ({id,name:card.memberNames?.[index] ?? card.name}))
      .filter(({id}) => state.pool !== 'md' || (card.wm && (!card.mdIds || card.mdIds.includes(id))));
  }

  function openGroupDialog(index) {
    const card = CARDS[Number(index)];
    if (!card) return;
    $('#groupDialogTitle').textContent = card.name;
    $('#groupDialogSummary').textContent = `该判定组在当前卡池包含 ${weightOf(card).toLocaleString('zh-CN')} 张记录；以下按卡片列出。它们的六项判定完全相同，猜中其中任意一张均算正确。`;
    const members = groupRepresentativeNames(card);
    $('#groupDialogList').innerHTML = members.map((member) => `<article class="group-card-entry"><img data-group-card-id="${member.id}" alt="${escapeAttr(member.name)} 卡图"><div><span>${escapeHtml(member.name)}</span><small>${escapeHtml(cardStats(card))}</small></div><button type="button" data-copy-name="${escapeAttr(member.name)}">复制卡名</button></article>`).join('');
    $$('#groupDialogList img[data-group-card-id]').forEach((image, memberIndex) => setCardImage(image, { ...card, name: members[memberIndex].name, mdIds: undefined, ids: [members[memberIndex].id] }));
    if (!$('#groupDialog').open) $('#groupDialog').showModal();
  }

  function historyFeedbackBars(log, guess) {
    const historyFields = [FIELDS[0], FIELDS[1], FIELDS[3], FIELDS[2], FIELDS[4], FIELDS[5]];
    return historyFields.map((field) => {
      const on = Boolean((log.strictMask == null ? log.mask : log.strictMask) & field.bit);
      const value = field.key === 'border' && log.borderReveal != null ? log.borderReveal : (guess ? fieldValue(guess, field.key) : '');
      const text = field.key === 'attribute' || field.key === 'race' ? `<span class="history-field-text">${field.key === 'attribute' ? '属性' : '种族'}</span>` : '';
      return `<span class="history-feedback-bar${on ? ' is-on' : ''}">${fieldLeadHtml(field)}${text}<b>${escapeHtml(formatValue(field.key, value))}</b></span>`;
    }).join('');
  }

  function historyRevealBars(field, value) {
    const historyFields = [FIELDS[0], FIELDS[1], FIELDS[3], FIELDS[2], FIELDS[4], FIELDS[5]];
    return historyFields.map((item) => item.key === field.key
      ? `<span class="history-feedback-bar is-on">${fieldLeadHtml(item)}${item.key === 'attribute' || item.key === 'race' ? `<span class="history-field-text">${item.key === 'attribute' ? '属性' : '种族'}</span>` : ''}<b>${escapeHtml(formatValue(item.key, value))}</b></span>`
      : '<span class="history-feedback-bar is-empty"></span>').join('');
  }

  function historyItemHtml(log, expanded = false) {
    const puzzle = log.puzzle || state.puzzle;
    if (log.type === 'reveal') {
      const field = FIELDS.find((item) => item.key === log.field) || FIELDS[0];
      return `<article class="history-item history-reveal"><div class="history-challenge-card"><div class="history-lightbulb">💡</div><strong>${sourceLabel(log.source)}</strong></div><div class="history-challenge-body"><div class="history-feedback-bars history-reveal-bars">${historyRevealBars(field, log.value)}</div>${expanded && log.candidates != null ? `<small>操作时约 ${Number(log.candidates).toLocaleString('zh-CN')} 张候选</small>` : ''}</div></article>`;
    }
    const guess = CARDS[log.guess];
    const strictMask = log.strictMask == null ? log.mask : log.strictMask;
    const matchedFields = FIELDS.filter((field) => strictMask & field.bit);
    const borderStatus = (log.mask & 1) && log.borderReveal != null ? ` · 揭示${formatBorder(Number(log.borderReveal))}` : '';
    return `<article class="history-item history-challenge"><div class="history-challenge-card">${guess ? `<img data-card-index="${log.guess}" alt="${escapeAttr(guess.name)}卡图">` : '<div class="history-symbol">?</div>'}<strong>${escapeHtml(guess?.name || '未知卡')}</strong></div><div class="history-challenge-body"><div class="history-feedback-bars">${guess ? historyFeedbackBars(log, guess) : ''}</div>${log.delta ? `<p><b>+${log.delta}</b></p>` : ''}${expanded && log.candidates != null ? `<small>操作前约 ${Number(log.candidates).toLocaleString('zh-CN')} 张候选</small>` : ''}</div></article>`;
  }

  function hydrateCardImages(root) {
    root.querySelectorAll('img[data-card-index]').forEach((image) => {
      setCardImage(image, CARDS[Number(image.dataset.cardIndex)]);
    });
  }

  function historyGroups(history, expanded = false, singleActivity = false) {
    const activities = new Map();
    const activityOrder = new Map();
    for (const log of history) {
      const activityId = log.activityId ?? 'unknown';
      if (!activityOrder.has(activityId)) activityOrder.set(activityId, activityOrder.size + 1);
      if (!activities.has(activityId)) activities.set(activityId, { activity: activityOrder.get(activityId), puzzles: new Map() });
      const activity = activities.get(activityId), puzzle = log.puzzle ?? 1;
      if (!activity.puzzles.has(puzzle)) activity.puzzles.set(puzzle, []);
      activity.puzzles.get(puzzle).push(log);
    }
    const groups = [...activities.values()].reverse();
    if (singleActivity) {
      const activity = groups[0];
      if (!activity) return '';
      return `<div class="history-single-title">当前活动</div><div class="history-puzzles">${[...activity.puzzles.entries()].map(([puzzle, logs]) => `<details class="history-puzzle" open><summary><span>第${puzzle}题</span><small>${logs.length} 条行动</small></summary><div class="history-group-body">${logs.map((log) => historyItemHtml(log, expanded)).join('')}</div></details>`).join('')}</div>`;
    }
    return groups.map((activity) => `<details class="history-group"><summary><span>第${activity.activity}次活动</span><small>${[...activity.puzzles.values()].reduce((sum, logs) => sum + logs.length, 0)} 条行动</small></summary><div class="history-puzzles">${[...activity.puzzles.entries()].map(([puzzle, logs]) => `<details class="history-puzzle"><summary><span>第${puzzle}题</span><small>${logs.length} 条行动</small></summary><div class="history-group-body">${logs.map((log) => historyItemHtml(log, expanded)).join('')}</div></details>`).join('')}</div></details>`).join('');
  }

  function renderHistory() {
    const container = $('#historyList');
    const allHistory = Array.isArray(state.activityHistory) ? state.activityHistory : [];
    const history = allHistory.filter((item) => item.activityId == null || item.activityId === state.activityId);
    $('#historyCount').textContent = `${history.length} 条`;
    if (!container) return;
    if (!history.length) {
      container.innerHTML = `<div class="empty-inline">当前活动还没有记录。</div>`;
      return;
    }
    container.innerHTML = historyGroups(history);
    hydrateCardImages(container);
  }

  function openHistoryArchive(showAll = false) {
    const mode = testSession?.mode || 'activity';
    if (mode === 'activity') syncCurrentActivityHistory();
    const allHistory = readSessionHistory(mode);
    let history = allHistory;
    const currentId = state.activityId;
    if (!showAll) history = allHistory.filter((item) => item.activityId == null || item.activityId === currentId);
    else {
      const previousIds = [...new Set(allHistory.map((item) => item.activityId).filter((id) => id != null && id !== currentId))];
      const previousId = previousIds.at(-1);
      history = previousId == null ? [] : allHistory.filter((item) => item.activityId === previousId);
    }
    const challenges = history.filter((item) => item.type === 'challenge').length;
    const activities = new Set(history.map((item) => item.activityId)).size;
    $('#historySummary').innerHTML = `<div><span>本窗口活动</span><strong>${activities}</strong></div><div><span>挑战记录</span><strong>${challenges}</strong></div><div><span>全部操作</span><strong>${history.length}</strong></div>`;
    $('#historyDialog .eyebrow').textContent = showAll ? '上一次活动' : '当前活动';
    $('#openHistoryArchiveBtn').textContent = showAll ? '当前活动' : '上一次活动';
    $('#historyTimeline').innerHTML = history.length ? historyGroups(history, true, true) : `<div class="empty-inline">${showAll ? '没有上一次活动记录。' : '当前活动还没有记录。'}</div>`;
    hydrateCardImages($('#historyTimeline'));
    if (!$('#historyDialog').open) $('#historyDialog').showModal();
  }

  function exportActivity() {
    const payload = { format: 'card-decoder-activity', version: 1, exportedAt: new Date().toISOString(), state };
    const text = JSON.stringify(payload, null, 2);
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `卡片解码者-活动记录-${new Date().toISOString().slice(0,10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    navigator.clipboard?.writeText(text).catch(() => {});
    toast('活动记录已下载，并尝试复制到剪贴板。');
  }

  function parseImportedValue(field, raw) {
    const text = String(raw).trim();
    if (field === 'attack' || field === 'defense') {
      if (text === '无') return -3;
      if (text === '?') return -2;
    }
    if (['number','attack','defense'].includes(field) && Number.isFinite(Number(text))) return Number(text);
    if (field === 'border') {
      const value = [...new Set(CARDS.map((card)=>card.b))].find((item)=>formatBorder(item)===text);
      if (value != null) return value;
    }
    if (field === 'attribute' || field === 'race') {
      const entry = Object.entries(DATA.labels[field]).find(([,label])=>label===text);
      if (entry) return Number(entry[0]);
    }
    throw new Error(`无法识别“${text}”作为${FIELDS.find((item)=>item.key===field)?.label || field}。`);
  }

  function importActionLines(text) {
    const fieldAliases = new Map(FIELDS.flatMap((field)=>[[field.key,field],[field.label,field],[field.icon,field]]));
    const next = freshState(state.config); next.pool=state.pool; next.theme=state.theme; next.imageQuality=state.imageQuality;
    const lines=text.split(/\r?\n/).map((line)=>line.trim()).filter((line)=>line&&!line.startsWith('#'));
    if (!lines.length) throw new Error('没有可导入的行动。');
    for (let lineNumber=0;lineNumber<lines.length;lineNumber+=1) {
      const parts=lines[lineNumber].split('|').map((part)=>part.trim());
      const puzzle=clampInt(parts[0].replace(/^题/,''),1,next.config.puzzles,NaN),type=parts[1];
      if (!Number.isFinite(puzzle)||!type) throw new Error(`第 ${lineNumber+1} 行格式不正确。`);
      if (puzzle<next.puzzle||puzzle>next.puzzle+1) throw new Error(`第 ${lineNumber+1} 行题号不连续。`);
      if (puzzle>next.puzzle) { next.puzzle=puzzle;next.known={};next.matchedMask=0;next.logs=[];next.initialUsed=false;next.solved=false;next.puzzleScore=0; }
      if (type==='初始'||type==='提示') {
        const field=fieldAliases.get(parts[2]); if(!field)throw new Error(`第 ${lineNumber+1} 行字段无效。`);
        const source=type==='初始'?'initial':'hint',value=parseImportedValue(field.key,parts[3]);
        if(next.known[field.key])throw new Error(`第 ${lineNumber+1} 行重复揭示了${field.label}。`);
        if(source==='hint'){if(!next.initialUsed)throw new Error(`第 ${lineNumber+1} 行不能在初始揭示之前使用提示。`);if(next.hints<=0)throw new Error(`第 ${lineNumber+1} 行提示库存不足。`);next.hints-=1;}else{if(next.initialUsed)throw new Error(`第 ${lineNumber+1} 行重复录入初始揭示。`);next.initialUsed=true;}
        next.known[field.key]={value,source};
        const log={type:'reveal',field:field.key,value,source,time:'导入',puzzle,activityId:next.activityId};next.logs.push(log);next.activityHistory.push(log);
      } else if(type==='挑战') {
        if(next.challenges<=0)throw new Error(`第 ${lineNumber+1} 行挑战库存不足。`);
        const name=normalizeSearch(parts[2]),guess=CARDS.findIndex((card)=>cardNamesForPool(card).some((item)=>normalizeSearch(item)===name));
        if(guess<0)throw new Error(`第 ${lineNumber+1} 行找不到挑战卡“${parts[2]}”。`);
        let mask=0;for(const token of (parts[3]||'').split(/[,，/／]+/).map((item)=>item.trim()).filter(Boolean)){const field=fieldAliases.get(token);if(!field)throw new Error(`第 ${lineNumber+1} 行无法识别点亮字段“${token}”。`);mask|=field.bit;}
        const borderReveal=mask&1?parseImportedValue('border',parts[4]):null,numberReveal=mask&8?parseImportedValue('number',parts[5]):null;
        const strictMask=mask,before=next.matchedMask,after=before|strictMask,solved=strictMask===63&&borderReveal===CARDS[guess].b;
        let delta=thresholdGain(before,after,next.config,puzzle);if(solved)delta+=solveReward(next.config,puzzle);
        next.matchedMask=after;next.challenges-=1;next.puzzleScore+=delta;next.totalScore+=delta;if(isPremiumPuzzle(puzzle,next.config))next.premiumScore+=delta;else next.progressScore+=delta;next.solved=solved;
        for(const field of FIELDS)if(mask&field.bit)next.known[field.key]={value:field.key==='border'?borderReveal:field.key==='number'?numberReveal:fieldValue(CARDS[guess],field.key),source:'challenge'};
        const log={type:'challenge',guess,mask,strictMask,borderReveal,numberReveal,delta,time:'导入',puzzle,activityId:next.activityId};next.logs.push(log);next.activityHistory.push(log);
      } else throw new Error(`第 ${lineNumber+1} 行行动只能是“初始”“提示”或“挑战”。`);
      if(!candidateIndices(next).length&&!next.solved)throw new Error(`第 ${lineNumber+1} 行与当前卡库冲突，候选归零。`);
    }
    return next;
  }

  function importActivity() {
    try {
      const raw=$('#activityImportText').value.trim();
      let next;
      if(raw.startsWith('{')){
        const payload = JSON.parse(raw);
        if (payload?.format !== 'card-decoder-activity' || payload.version !== 1 || !payload.state) throw new Error('不是有效的卡片解码者活动记录。');
        const incoming = payload.state;
        if (!Array.isArray(incoming.logs) || !incoming.known || !incoming.config) throw new Error('记录缺少必要的活动状态。');
        next = { ...freshState(incoming.config), ...incoming, config: normalizeConfig(incoming.config) };
      }else next=importActionLines(raw);
      next.puzzle = clampInt(next.puzzle, 1, next.config.puzzles, 1);
      next.hints = clampInt(next.hints, 0, 999, 0);
      next.challenges = clampInt(next.challenges, 0, 999, 0);
      next.matchedMask = clampInt(next.matchedMask, 0, 63, 0);
      if ((!Array.isArray(next.activityHistory) || !next.activityHistory.length) && Array.isArray(next.logs) && next.logs.length) {
        next.activityHistory = next.logs.map((log, index) => ({ ...log, id: log.id || `imported-${index}`, activityId: log.activityId || next.activityId, puzzle: log.puzzle || next.puzzle, mode: 'activity', timestamp: log.timestamp || Date.now() + index }));
      }
      for (const log of next.logs) if (log.type === 'challenge' && (!Number.isInteger(log.guess) || !CARDS[log.guess])) throw new Error('记录引用了当前数据库中不存在的卡片。');
      if (!candidateIndices(next).length && !next.solved) throw new Error('记录与当前卡库冲突，导入后候选会归零。');
      pushUndo();
      state = next;
      challengeSemanticsMigrated = false;
      testSession = null;
      clearGuess();
      syncCurrentActivityHistory();
      $('#importDialog').close();
      $('#historyDialog').close();
      render();
      toast('活动记录已导入，可以从当前进度继续。');
    } catch (error) { toast(`导入失败：${error.message}`); }
  }

  function populateManualValue() {
    const field=$('#manualField').value;
    const values=[...new Set(CARDS.filter((card)=>weightOf(card)>0).map((card)=>fieldValue(card,field)))].sort((a,b)=>['number','attack','defense'].includes(field)?a-b:formatValue(field,a).localeCompare(formatValue(field,b),'zh-CN'));
    $('#manualValue').innerHTML=values.map((value)=>`<option value="${value}">${escapeHtml(formatValue(field,value))}</option>`).join('');
  }

  function renderManualImport() {
    const challenge=$('#manualAction').value==='挑战';
    $('#manualRevealFields').hidden=challenge;$('#manualChallengeFields').hidden=!challenge;
    $('#manualMatchFields').innerHTML=FIELDS.map((field)=>`<label><input type="checkbox" value="${field.key}"><span>${field.label}</span></label>`).join('');
    $('#manualRecordCount').textContent=`${manualImportLines.length} 条`;
    $('#manualRecordList').innerHTML=manualImportLines.length?manualImportLines.map((line,index)=>`<div class="manual-record-row"><span>${escapeHtml(line)}</span><button type="button" data-remove-manual="${index}" aria-label="删除">×</button></div>`).join(''):'<div class="empty-inline">尚未添加行动。</div>';
  }

  function resolveManualCard() {
    const name=normalizeSearch($('#manualCardName').value);
    const index=CARDS.findIndex((card)=>cardNamesForPool(card).some((item)=>normalizeSearch(item)===name));
    return index;
  }

  function updateManualChallengeSpecials() {
    const selected=new Set([...$('#manualMatchFields').querySelectorAll('input:checked')].map((input)=>input.value));
    const index=resolveManualCard();
    const wrap=$('#manualPendulumExactWrap');
    wrap.hidden=!selected.has('border')||index<0;
    if(!wrap.hidden){
      if(!$('#manualBorderReveal')) wrap.innerHTML='<span><b>游戏揭示的完整目标边框</b><small>目标为灵摆卡时，游戏会揭示其完整组合边框。</small></span><select id="manualBorderReveal"></select>';
      const guess=CARDS[index];
      const values=[...new Set(CARDS.filter((card)=>weightOf(card)>0&&(matchMask(card,guess)&1)).map((card)=>card.b))].sort((a,b)=>a-b);
      $('#manualBorderReveal').innerHTML='<option value="">请选择游戏揭示的完整边框</option>'+values.map((value)=>`<option value="${value}">${escapeHtml(formatBorder(value))}</option>`).join('');
    }
    $('#manualNumberWrap').hidden=!selected.has('number');
  }

  function addManualRecord() {
    const puzzle=clampInt($('#manualPuzzle').value,1,state.config.puzzles,1),action=$('#manualAction').value;
    if(action!=='挑战'){
      const field=$('#manualField').value,value=formatValue(field,Number($('#manualValue').value));
      manualImportLines.push(`${puzzle}|${action}|${FIELDS.find((item)=>item.key===field).label}|${value}`);
    }else{
      const index=resolveManualCard();if(index<0){toast('请填写数据库中完整的挑战卡名。');return;}
      const card=CARDS[index],selected=[...$('#manualMatchFields').querySelectorAll('input:checked')].map((input)=>input.value),labels=selected.map((key)=>FIELDS.find((field)=>field.key===key).label);
      if(selected.includes('border')&&!$('#manualBorderReveal').value){toast('请选择游戏揭示的完整目标边框。');return;}
      const border=selected.includes('border')?formatBorder(Number($('#manualBorderReveal').value)):'-';
      const number=selected.includes('number')?String(clampInt($('#manualNumberValue').value,0,13,card.n)):'-';
      manualImportLines.push(`${puzzle}|挑战|${card.name}|${labels.join(',')}|${border}|${number}`);
    }
    renderManualImport();
  }

  function applyManualRecords() {
    if(!manualImportLines.length){toast('请至少添加一条行动记录。');return;}
    $('#activityImportText').value=manualImportLines.join('\n');
    importActivity();
    $('#manualImportDialog').close();$('#activityDataDialog').close();
  }

  function openImageViewer(source) {
    if (!source || source.hidden || source.dataset.zoomable !== 'true') return;
    const dialog = $('#imageViewerDialog');
    $('#imageViewerImage').src = source.currentSrc || source.src;
    $('#imageViewerImage').alt = source.alt || '卡图';
    $('#imageViewerCaption').textContent = (source.alt || '卡图').replace(/\s*卡图$/, '');
    if (!dialog.open) dialog.showModal();
  }

  function refreshImageQuality() {
    if (selectedGuess != null) setCardImage($('#selectedCardImage'), CARDS[selectedGuess]);
    renderTestMode();
    if (lastRecommendations[0] && !lastAdvice?.recommendHint) setCardImage($('#recommendImage'), CARDS[lastRecommendations[0].index]);
    renderHistory();
    if ($('#historyDialog').open) openHistoryArchive();
    startWallpaperCycle();
  }

  function clearRecommendation() {
    // Discard in-flight results if clues change before the calculation finishes.
    calculationToken++;
    $('#calcProgress').hidden = true;
    $('#calculateBtn').textContent = '计算最佳挑战';
    $('#calculateBtn').disabled = state.solved || state.challenges <= 0 || candidateCache.length === 0;
    lastRecommendations = [];
    lastQuickMetrics = [];
    lastAdvice = null;
    $('#recommendNotice').hidden = true;
    $('#recommendationCard').classList.add('empty-state');
    $('#recommendTitle').textContent = state.known && Object.keys(state.known).length ? '等待计算' : '录入初始揭示';
    $('#recommendTitle').disabled = true;
    $('#recommendTitle').dataset.cardIndex = '';
    $('#copyRecommendCard').hidden = true;
    $('#copyRecommendCard').dataset.cardIndex = '';
    $('#recommendImage').hidden = true;
    $('#recommendReason').hidden = false;
    $('#recommendReason').textContent = state.known && Object.keys(state.known).length ? '点击下方按钮，比较当前卡池中的合法挑战。' : '加入本题已经显示的字段，求解器会筛选候选并计算推荐挑战。';
    $('#recommendCardStats').hidden = true;
    $('#metricRemaining').textContent = '—';
    $('#metricSolve').textContent = '—';
    $('#metricInfo').textContent = '—';
    $('#alternatives').innerHTML = '';
  }

  function addReveal() {
    const field = $('#revealField').value;
    const value = Number($('#revealValue').value);
    const source = $('#revealSource').value;
    try {
      applyReveal(field, value, source);
    } catch (error) {
      toast(error.message);
    }
  }

  function randomHint() {
    const unknown = FIELDS.filter((field) => !state.known[field.key]);
    if (!unknown.length) { toast('六个字段都已经揭示。'); return; }
    if (!state.initialUsed) { toast('请先录入本题的初始揭示，再使用提示。'); return; }
    if (state.hints <= 0) { toast('提示库存不足。'); return; }
    const field = unknown[Math.floor(Math.random() * unknown.length)];
    $('#revealField').value = field.key;
    populateRevealValues();
    $('#revealSource').value = 'hint';
    if (!testSession) { toast(`已随机选中“${field.label}”，请录入游戏实际显示的值。`); return; }
    const target = CARDS[testSession.targetIndex];
    applyReveal(field.key, fieldValue(target, field.key), 'hint');
    toast(`提示随机揭示：${field.label}。`);
  }

  function applyReveal(field, value, source) {
    if (!FIELDS.some((item) => item.key === field) || Number.isNaN(Number(value))) throw new Error('字段或揭示值无效。');
    if (state.known[field]) throw new Error('这个字段已经揭示。');
    if (source !== 'initial' && source !== 'hint') throw new Error('揭示来源无效。');
    if (source === 'initial' && state.initialUsed) throw new Error('本题的初始揭示已经录入。');
    if (source === 'hint' && !state.initialUsed) throw new Error('请先录入本题的初始揭示，再使用提示。');
    if (source === 'hint' && state.hints <= 0) throw new Error('提示库存不足。');
    const trial = clone(state);
    trial.known[field] = { value: Number(value), source };
    if (!candidateIndices(trial).length) throw new Error('这条揭示会使候选归零，请检查数值或切换卡池。');
    pushUndo();
    state.known[field] = { value: Number(value), source };
    if (source === 'initial') state.initialUsed = true;
    if (source === 'hint') state.hints -= 1;
    const log = { type: 'reveal', field, value: Number(value), source, time: timeLabel() };
    state.logs.push(log);
    appendHistory(log);
    render();
    return solverSummary();
  }

  function normalizeSearch(value) {
    return value.toLocaleLowerCase().replace(/[\s·・\-—_\/／「」『』]/g, '');
  }

  function searchCards(query) {
    const normalized = normalizeSearch(query);
    if (!normalized) return [];
    const results = [];
    for (let index = 0; index < CARDS.length; index += 1) {
      const card = CARDS[index];
      if (weightOf(card) <= 0) continue;
      let best = 99;
      for (const name of cardNamesForPool(card)) {
        const candidate = normalizeSearch(name);
        const position = candidate.indexOf(normalized);
        if (position >= 0) best = Math.min(best, position === 0 ? 0 : 1);
      }
      if (best < 99) results.push({ index, best });
    }
    return results.sort((left, right) => left.best - right.best || CARDS[left.index].name.length - CARDS[right.index].name.length).slice(0, 24).map((item) => item.index);
  }

  function showSearchResults() {
    const query = $('#cardSearch').value.trim();
    const container = $('#searchResults');
    const results = searchCards(query);
    if (!query) { container.hidden = true; return; }
    container.hidden = false;
    container.innerHTML = results.length ? results.map((index) => `<button class="search-result" type="button" data-card-index="${index}"><span><strong>${escapeHtml(CARDS[index].name)}</strong><small>${escapeHtml(cardStats(CARDS[index]))}</small></span><small>${weightOf(CARDS[index])}张同组</small></button>`).join('') : `<div class="empty-inline">没有找到卡名</div>`;
  }

  function selectGuess(index) {
    selectedGuess = Number(index);
    feedbackMask = 0;
    const card = CARDS[selectedGuess];
    $('#cardSearch').value = card.name;
    $('#searchResults').hidden = true;
    $('#selectedCard').hidden = false;
    $('#selectedCardName').textContent = card.name;
    $('#copySelectedCard').dataset.cardIndex = String(selectedGuess);
    $('#selectedCardFacts').innerHTML = FIELDS.map((field) => `<div><span>${escapeHtml(field.label)}</span><strong>${escapeHtml(formatValue(field.key, fieldValue(card, field.key)))}</strong></div>`).join('');
    $('#challengeEvaluation').hidden = true;
    $('#challengeEvaluation').innerHTML = '';
    setCardImage($('#selectedCardImage'), card);
    renderTestMode();
    renderClueCards();
  }

  function clearGuess() {
    selectedGuess = null;
    feedbackMask = 0;
    borderRevealValue = null;
    $('#cardSearch').value = '';
    $('#selectedCard').hidden = true;
    $('#selectedCardImage').hidden = true;
    $('#challengeEvaluation').hidden = true;
    $('#challengeEvaluation').innerHTML = '';
    renderClueCards();
    $('#feedbackGrid').innerHTML = '';
    $('#specialReveals').hidden = true;
    renderTestMode();
  }

  function renderFeedback() {
    if (selectedGuess == null) return;
    const guess = CARDS[selectedGuess];
    const feedbackFields = ['border', 'attribute', 'number', 'race', 'attack', 'defense'].map((key) => FIELDS.find((field) => field.key === key));
    $('#feedbackGrid').innerHTML = feedbackFields.map((field) => {
      const active = Boolean(feedbackMask & field.bit);
      const value = field.key === 'border' && active && borderRevealValue != null ? borderRevealValue : fieldValue(guess, field.key);
      const lead = `${fieldLeadHtml(field)}${field.key === 'attribute' || field.key === 'race' ? `<b>${field.label}</b>` : ''}`;
      return `<button class="feedback-toggle${active ? ' is-on' : ''}" type="button" data-feedback-bit="${field.bit}" aria-pressed="${active}"><span class="feedback-lead">${lead}</span><span class="feedback-rule"></span><span class="feedback-value">${fieldResultHtml(field, { value })}</span></button>`;
    }).join('');
    const borderOn = Boolean(feedbackMask & 1);
    const numberOn = Boolean(feedbackMask & 8);
    $('#feedbackConflict').hidden = true;
    $('#specialReveals').hidden = !(borderOn || numberOn);
    $('#borderRevealWrap').hidden = !borderOn;
    $('#numberRevealWrap').hidden = !numberOn;
    if (borderOn) {
      populateBorderRevealChoices();
      $('#feedbackNote').textContent = '目标为灵摆卡时，命中任一组成边框即算相符。请点击游戏画面实际揭示的完整目标边框。';
    } else $('#feedbackNote').textContent = '勾选游戏中亮起的项目；测试和小游戏模式会自动生成判定。';
    if (numberOn) populateSpecialReveal('number');
  }

  function evaluateChallengeAction(guessIndex, candidates = candidateCache) {
    const guess = CARDS[Number(guessIndex)];
    const total = candidateMass(candidates);
    if (!guess || total <= 0) return null;
    const oldMask = state.matchedMask;
    const oldCount = popcount(oldMask);
    let immediateSum = 0, solveMass = 0, newMatchesSum = 0;
    const outcomes = new Map();
    for (const targetIndex of candidates) {
      const target = CARDS[targetIndex];
      const weight = weightOf(target);
      const mask = matchMask(target, guess);
      const strictMask = strictMatchMask(target, guess);
      const newMask = oldMask | strictMask;
      let gain = thresholdGain(oldMask, newMask);
      if (isExactAnswer(target, guess)) { gain += solveReward(); solveMass += weight; }
      immediateSum += gain * weight;
      newMatchesSum += (popcount(newMask) - oldCount) * weight;
      const borderPart = mask & 1 ? target.b : 0;
      const numberPart = mask & 8 ? target.n + 1 : 0;
      const key = mask | (borderPart << 6) | (numberPart << 14);
      outcomes.set(key, (outcomes.get(key) || 0) + weight);
    }
    let info = 0, expectedRemaining = 0;
    for (const mass of outcomes.values()) { const probability = mass / total; info -= probability * Math.log2(probability); expectedRemaining += probability * mass; }
    return { index:Number(guessIndex), points:immediateSum/total, solve:solveMass/total, newMatches:newMatchesSum/total, info, remaining:expectedRemaining, outcomes:outcomes.size, total };
  }

  async function calculateSelectedChallenge() {
    if (selectedGuess == null) { toast('请先选择一张挑战卡。'); return; }
    if (!candidateCache.length) { toast('当前没有可分析的候选卡。'); return; }
    const button = $('#evaluateChallengeBtn'); button.disabled = true; button.textContent = '计算中…'; await nextFrame();
    const result = evaluateChallengeAction(selectedGuess); button.disabled = false; button.textContent = '重新计算收益';
    if (!result) return;
    const element = $('#challengeEvaluation'); element.hidden = false;
    element.innerHTML = `<div><span>期望即时得分</span><strong>${result.points.toFixed(2)}</strong></div><div><span>直接通关概率</span><strong>${formatPercent(result.solve)}</strong></div><div><span>信息增益</span><strong>${result.info.toFixed(2)} bit</strong></div><div><span>期望新增相符项</span><strong>${result.newMatches.toFixed(2)}</strong></div><div><span>反馈后平均剩余</span><strong>${result.remaining.toFixed(result.remaining < 10 ? 2 : 1)} 张</strong></div><div><span>可能反馈分支</span><strong>${result.outcomes}</strong></div>`;
  }

  function addComparisonCard(index, { quiet = false } = {}) {
    const value = Number(index);
    if (!Number.isInteger(value) || !CARDS[value]) return;
    if (comparisonIndices.includes(value)) { if (!quiet) toast('这张卡已经在策略对比中。'); return; }
    if (comparisonIndices.length >= 8) { toast('一次最多对比 8 张卡，请先移除一张。'); return; }
    comparisonIndices.push(value); comparisonStrategyResults.delete(value); renderComparisonList();
  }

  function renderComparisonList() {
    const container = $('#comparisonList');
    if (!comparisonIndices.length) { container.innerHTML = '<div class="empty-inline">从挑战区、推荐结果或上方搜索中加入卡片。</div>'; return; }
    const rows = comparisonIndices.map((index) => evaluateChallengeAction(index)).filter(Boolean);
    const completed = rows.map((item) => comparisonStrategyResults.get(item.index)).filter((item) => item?.value);
    let bestStrategy = null;
    for (const result of completed) if (!bestStrategy || compareObjectiveVectors(result.value, bestStrategy.value) > 0) bestStrategy = result;
    container.innerHTML = rows.map((item) => {
      const card = CARDS[item.index], strategy = comparisonStrategyResults.get(item.index);
      const strategyHtml = strategy?.error ? `<div class="strategy-summary is-error"><strong>策略计算未完成</strong><span>${escapeHtml(strategy.error)}</span></div>` : strategy?.value ? `<div class="strategy-summary${strategy === bestStrategy ? ' is-best' : ''}"><strong>${strategy === bestStrategy ? '当前策略价值最高' : '强制首步策略价值'}</strong><div><span><small>预期完成题数</small><b>${strategy.value[0].toFixed(4)}</b></span><span><small>预期新增相符</small><b>${strategy.value[1].toFixed(3)}</b></span><span><small>预期行动数</small><b>${(-strategy.value[2]).toFixed(3)}</b></span><span><small>计算方法</small><b>${strategy.proven ? '精确 Bellman' : `深度 ${strategy.depth} 近似`}</b></span></div><em>${strategy.proven ? '该状态下已精确求解' : `受限策略树，展开 ${Number(strategy.expandedStates || 0).toLocaleString('zh-CN')} 个状态，不宣称全局最优`}</em></div>` : '<div class="strategy-summary is-pending"><strong>尚未计算策略价值</strong><span>点击下方“计算策略价值”。</span></div>';
      return `<article class="comparison-card"><img data-compare-image="${item.index}" alt=""><div class="comparison-main"><div class="comparison-title"><strong>${escapeHtml(card.name)}</strong><button type="button" data-remove-comparison="${item.index}" aria-label="移除">×</button></div><small>${escapeHtml(cardStats(card))}</small>${strategyHtml}<div class="comparison-metrics"><span><small>单步期望得分</small><b>${item.points.toFixed(2)}</b></span><span><small>直接通关概率</small><b>${formatPercent(item.solve)}</b></span><span><small>单步信息增益</small><b>${item.info.toFixed(2)} bit</b></span><span><small>单步新增相符</small><b>${item.newMatches.toFixed(2)}</b></span><span><small>反馈后平均剩余</small><b>${item.remaining.toFixed(item.remaining < 10 ? 2 : 1)} 张</b></span><span><small>反馈分支</small><b>${item.outcomes}</b></span></div></div></article>`;
    }).join('');
    $$('[data-compare-image]').forEach((image) => setCardImage(image, CARDS[Number(image.dataset.compareImage)], true, 'card-back.png'));
  }

  async function openChallengeComparison(seed = []) {
    seed.forEach((index) => addComparisonCard(index, { quiet:true })); $('#compareCardSearch').value = ''; $('#compareCardResults').hidden = true; renderComparisonList(); $('#challengeCompareDialog').showModal(); await runStrategyComparison();
  }

  function showComparisonSearchResults() {
    const query = $('#compareCardSearch').value.trim(), container = $('#compareCardResults');
    if (!query) { container.hidden = true; return; }
    const results = searchCards(query); container.hidden = false;
    container.innerHTML = results.length ? results.map((index) => `<button class="search-result" type="button" data-compare-card-index="${index}"><span><strong>${escapeHtml(CARDS[index].name)}</strong><small>${escapeHtml(cardStats(CARDS[index]))}</small></span><small>${comparisonIndices.includes(index) ? '已加入' : '加入'}</small></button>`).join('') : '<div class="empty-inline">没有找到卡名</div>';
  }

  function populateBorderRevealChoices() {
    const guess = CARDS[selectedGuess];
    const values = [...new Set(CARDS.filter((card) => weightOf(card) > 0 && (matchMask(card, guess) & 1)).map((card) => card.b))].sort((a,b)=>a-b);
    if (!values.includes(borderRevealValue)) borderRevealValue = null;
    $('#borderRevealChoices').innerHTML = values.map((value) => `<button class="border-choice${value === borderRevealValue ? ' is-on' : ''}" type="button" data-border-reveal="${value}">${escapeHtml(formatBorder(value))}</button>`).join('');
  }

  function populateSpecialReveal(field) {
    const guess = CARDS[selectedGuess];
    const values = new Set();
    for (const index of candidateCache) {
      const target = CARDS[index];
      const matches = Boolean(target.nm & guess.nm);
      if (matches) values.add(target.n);
    }
    const select = $('#numberReveal');
    const currentKnown = state.known[field]?.value;
    select.innerHTML = [...values].sort((a, b) => a - b).map((value) => `<option value="${value}">${escapeHtml(formatValue(field, value))}</option>`).join('');
    if (currentKnown != null && values.has(Number(currentKnown))) select.value = String(currentKnown);
    else {
      const guessed = guess.n;
      if (values.has(guessed)) select.value = String(guessed);
    }
  }

  function beginChallenge() {
    if (selectedGuess == null) { toast('请先选择挑战卡。'); return; }
    if (state.challenges <= 0) { toast('挑战库存不足。'); return; }
    if (testSession) { autoJudgeChallenge(); return; }
    feedbackMask = 0;
    borderRevealValue = null;
    renderFeedback();
    $('#feedbackDialog').showModal();
  }

  function recordChallenge() {
    if (selectedGuess == null) { toast('请先选择挑战卡。'); return; }
    if (state.challenges <= 0) { toast('挑战库存不足。'); return; }
    if (state.logs.some((log) => log.type === 'challenge' && log.guess === selectedGuess)) { toast('同题重复挑战这张卡不会扣次数，也不会留下记录。'); return; }
    const guess = CARDS[selectedGuess];
    const borderReveal = feedbackMask & 1 ? borderRevealValue : null;
    if ((feedbackMask & 1) && borderReveal == null) { toast('请选择游戏揭示的完整目标边框。'); return; }
    const numberReveal = feedbackMask & 8 ? Number($('#numberReveal').value) : null;
    if ((feedbackMask & 8) && Number.isNaN(numberReveal)) { toast('请录入目标显示的等级／阶级／连接值。'); return; }
    const trial = clone(state);
    trial.logs.push({ type: 'challenge', guess: selectedGuess, mask: feedbackMask, borderReveal, numberReveal });
    if (!candidateIndices(trial).length) {
      const alert = $('#feedbackConflict');
      alert.textContent = '这组反馈与当前卡池矛盾：请检查点亮项目、等级／阶级／连接值，以及灵摆边框是否真正相符。';
      alert.hidden = false;
      alert.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }

    pushUndo();
    const strictMask = feedbackMask;
    const newMask = state.matchedMask | strictMask;
    let delta = thresholdGain(state.matchedMask, newMask);
    const solvedNow = strictMask === 63 && borderReveal === guess.b;
    if (solvedNow) delta += solveReward();
    state.matchedMask = newMask;
    state.challenges -= 1;
    state.puzzleScore += delta;
    state.totalScore += delta;
    if (isPremiumPuzzle()) state.premiumScore += delta;
    else state.progressScore += delta;
    if (solvedNow) state.solved = true;
    for (const field of FIELDS) {
      if (!(feedbackMask & field.bit)) continue;
      let value = fieldValue(guess, field.key);
      if (field.key === 'border') value = borderReveal;
      if (field.key === 'number') value = numberReveal;
      state.known[field.key] = { value, source: 'challenge' };
    }
    const log = { type: 'challenge', guess: selectedGuess, mask: feedbackMask, strictMask, borderReveal, numberReveal, delta, time: timeLabel() };
    state.logs.push(log);
    appendHistory(log);
    if ($('#feedbackDialog').open) $('#feedbackDialog').close();
    clearGuess();
    render();
    const partialSix = strictMask === 63 && !solvedNow;
    toast(solvedNow ? `本题完成，获得 ${delta} 分。` : partialSix ? '六项均点亮，但完整边框不同，因此本题尚未通过。' : delta ? `记录成功，本次获得 ${delta} 分。` : '记录成功，候选集已更新。');
  }

  function poolId(cards){
   let h=2166136261;
   for(const c of cards)for(const x of [c.b,c.a,c.r,c.n,c.nm,c.atk,c.def,c.wm])h=Math.imul(h^(x|0),16777619);
   return h>>>0;
  }

  function openingRow(cards,ids,mask,guessed,alpha,book) {
    if(!book || !alpha || guessed.size || ids.length<2 || !mask || (mask & (mask-1)))return null;
    const field=['b','a','r','n','atk','def'][Math.log2(mask)];
    const row=book.rows[mask+':'+cards[ids[0]][field]];
    if(!row?.[alpha] || !Number.isFinite(row.h))return null;
    return {indices:row[alpha][0],hint:row.h,challenge:row[alpha][1]};
  }
  const openingBook = window.DECODER_OPENINGS?.id===poolId(CARDS) ? window.DECODER_OPENINGS : null;

  // Exact candidate-list lookup avoids false matches after undo, import or manual guesses.
  function decodeResourcePolicy(raw, cards) {
    if (raw?.version !== 1 || raw.id !== poolId(cards)) return null;
    try {
      function decode(text, Type) {
        const bytes = atob(text);
        const view = new Uint8Array(bytes.length);
        for (let i=0; i<bytes.length; i++) view[i]=bytes.charCodeAt(i);
        return new Type(view.buffer);
      }
      const offset=decode(raw.offset,Uint32Array), index=decode(raw.index,Uint16Array);
      const node=decode(raw.node,Uint32Array), edge=decode(raw.edge,Uint16Array);
      const tie=decode(raw.tie,Float64Array), value=decode(raw.value,Float64Array);
      if (offset.at(-1)!==index.length || node.at(-1)!==edge.length ||
          node.length!==tie.length*4 || value.length!==10*28*19) return null;
      const mass=new Uint32Array(node.length/8);
      for(let i=1;i<mass.length;i++){
        const p=8*i;
        mass[i]=node[p]+node[p+1];
        for(let k=node[p+5];k<node[p+6];k+=2)mass[i]+=mass[edge[k]]*edge[k+1];
      }
      return {offset,index,node,edge,tie,value,mass};
    } catch { return null; }
  }
  // Load separately so the card database and controls work on slow connections.
  let resourcePolicy = null;
  let resourceLoading = null;
  function loadResourcePolicy() {
    if (resourceLoading) return resourceLoading;
    resourceLoading = new Promise(resolve => {
      const script = document.createElement('script');
      script.src = 'resource-policy.js?v=20261226-1';
      script.async = true;
      script.onload = () => {
        resourcePolicy = decodeResourcePolicy(window.DECODER_RESOURCE_POLICY, CARDS);
        delete window.DECODER_RESOURCE_POLICY;
        script.remove();
        resolve();
      };
      script.onerror = () => { script.remove(); resolve(); };
      document.head.append(script);
    });
    return resourceLoading;
  }

  async function waitForPolicy() {
    let timeout;
    await Promise.race([loadResourcePolicy(), new Promise(resolve => { timeout = setTimeout(resolve, 12000); })]);
    clearTimeout(timeout);
    if (!resourcePolicy) toast('动态资源数据暂不可用，本次采用备用策略。');
    return resourcePolicy;
  }

  function resourceState(book,ids,mask,used,hints,challenges,remaining) {
    const s=challenges-remaining;
    if (!book || !mask || ids.length<2 || remaining<1 || remaining>9 ||
        s<0 || s>27 || hints<0 || hints>18 || ![s,hints,remaining].every(Number.isInteger)) return null;
    const {index,offset}=book;
    let lo=0,hi=offset.length-1;
    while(lo<hi){
      const mid=(lo+hi)>>>1, p=offset[mid];
      let diff=index[p]-mask || (offset[mid+1]-p-3)-ids.length;
      for(let j=0;!diff && j<ids.length;j++)diff=index[p+3+j]-ids[j];
      if(diff<0)lo=mid+1;
      else if(diff>0)hi=mid;
      else return used.has(index[p+2])?null:{node:index[p+1],index:index[p+2]};
    }
    return null;
  }

  // V stores the probability of completing future puzzles. Intermediate values
  // include the target mass of this node, so child sums need no normalization.
  function resourceHint(book,root,hints,challenges,remaining) {
    if (!hints) return false;
    const {node,edge,tie,value}=book, memo=new Map();
    let use=false;
    function visit(i,s,h){
      const j=((remaining-1)*28+s)*19+h,key=i*532+s*19+h;
      if(memo.has(key))return memo.get(key);
      const p=i*8,m=node[p+3];
      let c=(s?node[p]:node[p+4])*value[j],t=0;
      if(s){
        c+=node[p+1]*value[j-19];
        for(let k=node[p+5];k<node[p+6];k+=2)c+=edge[k+1]*visit(edge[k],s-1,h);
      }
      if(h&&m){
        t=node[p+2]*value[j-1];
        for(let k=node[p+6];k<node[p+7];k+=2)t+=edge[k+1]*visit(edge[k],s,h-1);
        t/=m;
      }
      const eps=1e-14*book.mass[i];
      const hint=h&&m&&(t>c+eps || (Math.abs(t-c)<=eps && (!s||tie[i*2]<.75*Math.sqrt(h/s)*tie[i*2+1])));
      if(i===root)use=!!hint;
      const best=hint?t:c;memo.set(key,best);return best;
    }
    visit(root,challenges-remaining,hints);
    return use;
  }

  // With no spare challenges, a miss makes full completion impossible.
  // Include equivalent answers under the special number rule.
  function directAnswer(cards,weights,ids,used,match) {
    let best=null,score=0;
    const bins=new Map();
    for(const i of ids){
      const t=cards[i],key=[t.b,t.a,t.r,t.atk,t.def].join(',');
      if(!bins.has(key))bins.set(key,[]);
      bins.get(key).push(i);
    }
    for(const group of bins.values())for(const i of group){
      if(used.has(i))continue;
      let w=0;
      for(const j of group)if(match(cards[j],cards[i])===63)w+=weights[j];
      if(w>score || (w===score&&i<best)){score=w;best=i}
    }
    return best;
  }

  function feedbackScorer(alpha) {
    const masses = new Float64Array(1 << 19);
    const keys = [];
    return {
      add(mask, target, weight) {
        const key = mask | ((mask & 1 ? target.b : 0) << 6) | ((mask & 8 ? target.n : 0) << 14);
        if (!masses[key]) keys.push(key);
        masses[key] += weight;
      },
      finish() {
        let cost = 0;
        for (const key of keys) {
          const n = masses[key];
          // Shannon limit: minimizing Σ n log₂ n maximizes feedback entropy.
          cost += alpha === 1 ? n * Math.log2(n) : alpha === 1.5 ? n * Math.sqrt(n) : n * n;
          masses[key] = 0;
        }
        keys.length = 0;
        return cost;
      }
    };
  }

  function compareFeedback(a, b) {
    const delta = a.cost - b.cost;
    return Math.abs(delta) > 1e-7 ? delta : b.solve - a.solve || a.index - b.index;
  }

  function feedbackPick(cards, weights, universe, candidates, guessed, scorer, match) {
    const eligible = new Set(candidates);
    let best;
    for (const index of universe) {
      if (guessed.has(index)) continue;
      for (const t of candidates) scorer.add(match(cards[t], cards[index]), cards[t], weights[t]);
      const item = { index, cost: scorer.finish(), solve: eligible.has(index) ? weights[index] : 0 };
      if (!best || compareFeedback(item, best) < 0) best = item;
    }
    return best.index;
  }

  function treeChallenge(result, compare) {
    if (result?.action?.type === 'challenge') return result.action.index;
    let best;
    for (const row of result?.rootActionValues || []) {
      if (row.action.type === 'challenge' && (!best || compare(row.value, best.value) > 0)) best = row;
    }
    return best?.action.index;
  }

  // E2 uses order 1.5 to compare the selected challenge with a random hint,
  // regardless of the ranking used to select that card.
  function e2Hint(cards, weights, ids, mask, hints, challenges, remaining, index, match, opening, lambda=1) {
    if (ids.length <= 1 || mask === 63 || hints <= 0 || challenges <= 0) return false;
    const free = challenges - remaining;
    if (free <= 0) return true;
    if (opening) return opening.hint + 1e-9 < lambda*Math.sqrt(hints/free)*opening.challenge;
    const unknown = ['b','a','r','n','atk','def'].filter((_,i)=>!(mask & (1<<i)));
    const guess = cards[index];
    const total = ids.reduce((s,i)=>s+weights[i],0);
    function power(field) {
      const bins = new Map();
      for (const i of ids) {
        const t = cards[i];
        const m = field ? 0 : match(t,guess);
        const key = field ? t[field] : m | ((m&1?t.b:0)<<6) | ((m&8?t.n:0)<<14);
        bins.set(key,(bins.get(key)||0)+weights[i]);
      }
      let sum=0;
      for (const n of bins.values()) sum+=n*Math.sqrt(n);
      return sum/total;
    }
    const h = unknown.reduce((s,f)=>s+power(f),0)/unknown.length;
    return h*h + 1e-9 < lambda*Math.sqrt(hints/free)*power(null)**2;
  }

  function workerDecision(cards,weights,universe,candidates,knownMask,matchedMask,guessed,hints,challenges,puzzle,config,diagnostics,cache,strategy) {
    const alpha=Number(strategy);
    const remaining=config.puzzles-puzzle+1;
    const policy=alpha===1.5?resourceState(workerPolicy,candidates,knownMask,guessed,hints,challenges,remaining):null;
    const forced=alpha===1.5&&challenges===remaining&&candidates.length>1;
    const opening=openingRow(cards,candidates,knownMask,guessed,alpha,workerBook);
    let index=candidates[0];
    if(forced)index=directAnswer(cards,weights,candidates,guessed,matchMask)??index;
    else if(policy){index=policy.index;diagnostics.cacheHits++;}
    else if(opening) {index=opening.indices[0];diagnostics.cacheHits++;}
    else if (candidates.length>1 && alpha) {
      const key=alpha+'|'+candidates.join(',')+'|'+[...guessed].join(',');
      if (cache.has(key)) { index=cache.get(key); diagnostics.cacheHits++; }
      else {
        diagnostics.solverCalls++;
        index=feedbackPick(cards,weights,universe,candidates,guessed,workerScorer??=feedbackScorer(alpha),matchMask);
        cache.set(key,index);
        if(cache.size>4000) cache.delete(cache.keys().next().value);
      }
    } else if (candidates.length>1) {
      const tree=decision(cards,weights,universe,candidates,knownMask,matchedMask,guessed,hints,challenges,puzzle,config,diagnostics,cache);
      index=treeChallenge(tree,compare)??index;
    }
    const use=policy?resourceHint(workerPolicy,policy.node,hints,challenges,remaining):
      e2Hint(cards,weights,candidates,knownMask,hints,challenges,remaining,index,matchMask,opening,alpha===1.5 ? .75 : 1);
    return {action:use?{type:'hint'}:{type:'challenge',index}};
  }

  async function calculateRecommendations(fullScan = false) {
    if (!candidateCache.length || state.challenges <= 0 || state.solved) return null;
    if (!testSession && !state.initialUsed && !confirm('尚未录入初始揭示，是否继续计算？')) return null;
    const token = ++calculationToken;
    const button = $('#calculateBtn');
    button.disabled = true;
    button.textContent = '计算中…';
    $('#calcProgress').hidden = false;
    $('#alternatives').innerHTML = '';
    const alpha = Number($('#recommendMode').value) || 0;
    if (alpha === 1.5 && state.pool === 'md' && !resourcePolicy && candidateCache.length > 1 && state.hints && Object.keys(state.known).length) {
      $('#calcProgress em').textContent = '正在加载动态资源数据…';
      await waitForPolicy();
      if (token !== calculationToken) return;
    }
    const candidates = [...candidateCache];
    const scorer = alpha && candidates.length > 1 ? feedbackScorer(alpha) : null;
    const total = candidateMass(candidates);
    const alreadyGuessed = new Set(state.logs.filter((log) => log.type === 'challenge').map((log) => log.guess));
    const knownMask=FIELDS.reduce((m,f)=>state.known[f.key]?m|f.bit:m,0);
    const opening=fullScan===true || state.pool!=='md' ? null : openingRow(CARDS,candidates,knownMask,alreadyGuessed,alpha,openingBook);
    const remaining=state.config.puzzles-state.puzzle+1;
    const weights=CARDS.map(c=>weightOf(c));
    const policy=alpha===1.5&&state.pool==='md'?resourceState(resourcePolicy,candidates,knownMask,alreadyGuessed,state.hints,state.challenges,remaining):null;
    const forced=alpha===1.5&&state.challenges===remaining&&candidates.length>1
      ? directAnswer(CARDS,weights,candidates,alreadyGuessed,matchMask) : null;
    const actions = opening ? [...opening.indices] : [];
    if(opening&&forced!=null&&!actions.includes(forced))actions.push(forced);
    if (!opening) for (let i = 0; i < CARDS.length; i += 1) if (weightOf(CARDS[i]) > 0 && !alreadyGuessed.has(i)) actions.push(i);
    const oldMask = state.matchedMask;
    const oldCount = popcount(oldMask);
    const quick = [];

    for (let actionPos = 0; actionPos < actions.length; actionPos += 1) {
      if (token !== calculationToken) return;
      const guessIndex = actions[actionPos];
      const guess = CARDS[guessIndex];
      let immediateSum = 0;
      let solveMass = 0;
      let newMatchesSum = 0;
      const bitMass = [0, 0, 0, 0, 0, 0];
      for (const targetIndex of candidates) {
        const target = CARDS[targetIndex];
        const weight = weightOf(target);
        const mask = matchMask(target, guess);
        scorer?.add(mask, target, weight);
        const strictMask = strictMatchMask(target, guess);
        const newMask = oldMask | strictMask;
        let gain = thresholdGain(oldMask, newMask);
        if (isExactAnswer(target, guess)) { gain += solveReward(); solveMass += weight; }
        immediateSum += gain * weight;
        newMatchesSum += (popcount(newMask) - oldCount) * weight;
        if (mask & 1) bitMass[0] += weight;
        if (mask & 2) bitMass[1] += weight;
        if (mask & 4) bitMass[2] += weight;
        if (mask & 8) bitMass[3] += weight;
        if (mask & 16) bitMass[4] += weight;
        if (mask & 32) bitMass[5] += weight;
      }
      const points = immediateSum / total;
      const solve = solveMass / total;
      const newMatches = newMatchesSum / total;
      const infoApprox = bitMass.reduce((sum, mass) => sum + binaryEntropy(mass / total), 0);
      quick.push({ index: guessIndex, points, solve, newMatches, infoApprox, cost: scorer?.finish() });
      if (actionPos % 80 === 0) {
        $('#calcProgress em').textContent = `正在比较合法挑战… ${Math.round(actionPos / actions.length * 70)}%`;
        await nextFrame();
      }
    }

    quick.sort((a, b) => compareObjectiveVectors(actionObjectiveVector(b), actionObjectiveVector(a)));
    lastQuickMetrics = opening ? [] : quick;
    // Always refine the most likely direct candidate guesses. In the old version, a certain
    // answer could fall outside the 300-card information shortlist when all remaining rewards
    // were already earned, which caused the reported one-candidate failure.
    const finalists = scorer ? [...quick].sort(compareFeedback).slice(0, 6) : quick.slice(0, 300);
    const finalistIds = new Set(finalists.map((item) => item.index));
    const directCandidates = [...candidates]
      .sort((left, right) => weightOf(CARDS[right]) - weightOf(CARDS[left]))
      .slice(0, 40);
    const quickByIndex = new Map(quick.map((item) => [item.index, item]));
    for (const index of scorer ? [] : directCandidates) {
      if (finalistIds.has(index)) continue;
      const item = quickByIndex.get(index);
      if (item) { finalists.push(item); finalistIds.add(index); }
    }
    for (let position = 0; position < finalists.length; position += 1) {
      const item = finalists[position];
      const guess = CARDS[item.index];
      const outcomes = new Map();
      for (const targetIndex of candidates) {
        const target = CARDS[targetIndex];
        const mask = matchMask(target, guess);
        const borderPart = mask & 1 ? target.b : 0;
        const numberPart = mask & 8 ? target.n + 1 : 0;
        const key = mask | (borderPart << 6) | (numberPart << 14);
        outcomes.set(key, (outcomes.get(key) || 0) + weightOf(target));
      }
      let entropy = 0;
      let expectedRemaining = 0;
      for (const mass of outcomes.values()) {
        const probability = mass / total;
        entropy -= probability * Math.log2(probability);
        expectedRemaining += probability * mass;
      }
      item.info = entropy;
      item.remaining = expectedRemaining;
      if (token !== calculationToken) return;
      if (position % 30 === 0) {
        $('#calcProgress em').textContent = `正在计算推荐… ${70 + Math.round(position / finalists.length * 30)}%`;
        await nextFrame();
      }
    }
    if (token !== calculationToken) return;
    const policyDecision = !alpha && candidates.length>1
      ? tryExactBellman(candidates, alreadyGuessed) || tryRestrictedPolicy(candidates, alreadyGuessed, quick)
      : null;
    const treeIndex=forced ?? treeChallenge(policyDecision,compareObjectiveVectors);
    if (treeIndex != null) {
      let exactItem = finalists.find((item) => item.index === treeIndex);
      if (!exactItem) {
        exactItem = quickByIndex.get(treeIndex);
        if (exactItem) { Object.assign(exactItem, evaluateChallengeAction(exactItem.index, candidates)); finalists.push(exactItem); }
      }
      if (exactItem) {
        finalists.splice(finalists.indexOf(exactItem), 1);
        finalists.unshift(exactItem);
      }
    }
    lastRecommendations = finalists.slice(0, 6);
    if (token !== calculationToken) return;
    const use=policy&&(forced!=null||policy.index===lastRecommendations[0].index)
      ? resourceHint(resourcePolicy,policy.node,state.hints,state.challenges,remaining)
      : e2Hint(CARDS,weights,candidates,knownMask,state.hints,state.challenges,remaining,
          lastRecommendations[0].index,matchMask,opening,alpha===1.5 ? .75 : 1);
    const advice = { use, ...expectedHintMetrics(candidates, total) };
    renderRecommendation(lastRecommendations, advice);
    $('#calcProgress').hidden = true;
    button.disabled = false;
    button.textContent = '重新计算';
    return recommendationSummary();
  }

  function actionObjectiveVector(item) {
    return [item.solve, item.newMatches || 0, -1];
  }

  function compareObjectiveVectors(left, right) {
    if (window.DecoderSolver) return window.DecoderSolver.compare(left, right);
    for (let index = 0; index < left.length; index += 1) {
      if (Math.abs(left[index] - right[index]) > 1e-11) return left[index] > right[index] ? 1 : -1;
    }
    return 0;
  }

  function expectedHintMetrics(candidates, total) {
    const unknown = FIELDS.filter((field) => !state.known[field.key]);
    if (!unknown.length || total <= 0) return { entropy: 0, remaining: total };
    let entropySum = 0, remainingSum = 0;
    for (const field of unknown) {
      const outcomes = new Map();
      for (const index of candidates) {
        const value = fieldValue(CARDS[index], field.key);
        outcomes.set(value, (outcomes.get(value) || 0) + weightOf(CARDS[index]));
      }
      for (const outcomeMass of outcomes.values()) {
        const probability = outcomeMass / total;
        entropySum -= probability * Math.log2(probability);
        remainingSum += probability * outcomeMass;
      }
    }
    return { entropy: entropySum / unknown.length, remaining: remainingSum / unknown.length };
  }

  function exactActionRepresentatives(candidates, alreadyGuessed) {
    const signatures = new Map();
    for (let guessIndex = 0; guessIndex < CARDS.length; guessIndex += 1) {
      if (weightOf(CARDS[guessIndex]) <= 0 || alreadyGuessed.has(guessIndex)) continue;
      const guess = CARDS[guessIndex];
      const signature = candidates.map((targetIndex) => {
        const target = CARDS[targetIndex];
        const mask = matchMask(target, guess);
        return `${mask}:${strictMatchMask(target, guess)}:${isExactAnswer(target, guess) ? 1 : 0}:${mask & 1 ? target.b : ''}:${mask & 8 ? target.n : ''}`;
      }).join('|');
      if (!signatures.has(signature)) signatures.set(signature, guessIndex);
    }
    return [...signatures.values()];
  }

  function tryExactBellman(candidates, alreadyGuessed) {
    if (!window.DecoderSolver) return null;
    const finalPuzzle = state.puzzle === state.config.puzzles;
    if (!finalPuzzle || candidates.length > 7 || state.hints > 4 || state.challenges > 6) return null;
    const knownMask = FIELDS.reduce((mask, field) => mask | (state.known[field.key] ? field.bit : 0), 0);
    const actions = exactActionRepresentatives(candidates, alreadyGuessed);
    try {
      const result = window.DecoderSolver.solveExact({
        cards: CARDS,
        weights: CARDS.map((card) => weightOf(card)),
        universe: candidates,
        actions,
        config: { ...state.config, puzzles: state.puzzle },
        puzzle: state.puzzle,
        hints: state.hints,
        challenges: state.challenges,
        candidates,
        knownMask,
        matchedMask: state.matchedMask,
        guessed: [...alreadyGuessed],
        maxStates: 160000,
      });
      return { ...result, method: 'exact-bellman', lower: result.value, upper: result.value, proven: true };
    } catch (error) {
      if (!String(error.message).startsWith('EXACT_STATE_LIMIT:')) console.error(error);
      return null;
    }
  }

  function restrictedActionSet(candidates, quick, extras = []) {
    const selected = new Set(extras);
    [...quick].sort((a, b) => compareObjectiveVectors(actionObjectiveVector(b), actionObjectiveVector(a))).slice(0, 18).forEach((item) => selected.add(item.index));
    [...quick].sort((a, b) => b.infoApprox - a.infoApprox).slice(0, 8).forEach((item) => selected.add(item.index));
    [...candidates].sort((a, b) => weightOf(CARDS[b]) - weightOf(CARDS[a])).slice(0, 8).forEach((index) => selected.add(index));
    return [...selected];
  }

  function tryRestrictedPolicy(candidates, alreadyGuessed, quick) {
    if (!window.DecoderSolver?.solveRestrictedHorizon || !quick.length) return null;
    const selected = restrictedActionSet(candidates, quick);
    const knownMask = FIELDS.reduce((mask, field) => mask | (state.known[field.key] ? field.bit : 0), 0);
    const base = { cards: CARDS, weights: CARDS.map((card) => weightOf(card)), actions: selected,
      hints: state.hints, challenges: state.challenges, candidates, knownMask, matchedMask: state.matchedMask,
      guessed: [...alreadyGuessed], maxStates: 24000, remainingPuzzles: state.config.puzzles - state.puzzle + 1,
      resourceModel: { hintChallengeRatio: .61, equivalentCostPerSolve: 3.9 } };
    for (const depth of [3, 2]) {
      try {
        const result = window.DecoderSolver.solveRestrictedHorizon({ ...base, depth });
        return { ...result, proven: false, lower: result.value, upper: window.DecoderSolver.stateUpperBound({ config: state.config, puzzle: state.puzzle, challenges: state.challenges }) };
      } catch (error) {
        if (!String(error.message).startsWith('HORIZON_STATE_LIMIT:')) console.error(error);
      }
    }
    return null;
  }

  function forcedStrategyValue(index, alreadyGuessed) {
    if (alreadyGuessed.has(index)) return { error:'同一题重复挑战不会消耗次数或产生新反馈。' };
    const knownMask = FIELDS.reduce((mask, field) => mask | (state.known[field.key] ? field.bit : 0), 0);
    const weights = CARDS.map((card) => weightOf(card));
    const forcedAction = { type:'challenge', index };
    const finalPuzzle = state.puzzle === state.config.puzzles;
    if (finalPuzzle && candidateCache.length <= 7 && state.hints <= 4 && state.challenges <= 6) {
      const actions = [...new Set([index, ...exactActionRepresentatives(candidateCache, alreadyGuessed)])];
      try {
        const result = window.DecoderSolver.solveExact({ cards:CARDS, weights, universe:candidateCache, actions, forcedAction, config:{...state.config,puzzles:state.puzzle}, puzzle:state.puzzle, hints:state.hints, challenges:state.challenges, candidates:candidateCache, knownMask, matchedMask:state.matchedMask, guessed:[...alreadyGuessed], maxStates:160000 });
        return { ...result, proven:true, depth:'完整', method:'exact-bellman' };
      } catch (error) { if (!String(error.message).startsWith('EXACT_STATE_LIMIT:')) console.error(error); }
    }
    if (!lastQuickMetrics.length) return { error:'请先完成一次推荐计算，以建立一致的后续行动集合。' };
    const actions = restrictedActionSet(candidateCache, lastQuickMetrics, comparisonIndices);
    const base = { cards:CARDS, weights, actions, forcedAction, hints:state.hints, challenges:state.challenges, candidates:candidateCache, knownMask, matchedMask:state.matchedMask, guessed:[...alreadyGuessed], maxStates:30000, remainingPuzzles:state.config.puzzles-state.puzzle+1, resourceModel:{hintChallengeRatio:.61,equivalentCostPerSolve:3.9} };
    for (const depth of [3,2]) {
      try { return { ...window.DecoderSolver.solveRestrictedHorizon({...base,depth}), proven:false }; }
      catch (error) { if (!String(error.message).startsWith('HORIZON_STATE_LIMIT:')) return { error:error.message }; }
    }
    return { error:'策略树超过计算预算，请减少对比卡或在候选更少时重试。' };
  }

  async function runStrategyComparison() {
    if (!comparisonIndices.length || state.challenges <= 0 || !candidateCache.length) return;
    const token = ++comparisonCalculationToken, progress = $('#comparisonProgress'), button = $('#runStrategyComparisonBtn');
    progress.hidden = false; button.disabled = true;
    if (!lastQuickMetrics.length) { progress.textContent = '正在准备与严格推荐一致的后续行动集合…'; await calculateRecommendations(true); if (token !== comparisonCalculationToken) return; }
    const alreadyGuessed = new Set(state.logs.filter((log) => log.type === 'challenge').map((log) => log.guess));
    comparisonStrategyResults = new Map();
    for (let position = 0; position < comparisonIndices.length; position += 1) {
      const index = comparisonIndices[position]; progress.textContent = `正在计算 ${position + 1} / ${comparisonIndices.length}：${CARDS[index].name}`; await nextFrame();
      if (token !== comparisonCalculationToken) return;
      comparisonStrategyResults.set(index, forcedStrategyValue(index, alreadyGuessed)); renderComparisonList();
    }
    progress.hidden = true; button.disabled = false; button.textContent = '重新计算策略价值';
  }

  function renderRecommendation(recommendations, hint) {
    const best = recommendations[0];
    if (!best) return;
    const card = CARDS[best.index];
    const recommendHint = hint.use;
    const equivalentChoices = hint.equivalentChoices || [];
    const chooseAny = !recommendHint && equivalentChoices.length > 1;
    lastAdvice = { ...hint, recommendHint };
    // Search filters use the specific revealed values, not partial challenge matches.
    $('#recommendNotice').hidden = recommendHint || chooseAny || !FIELDS.some(({key, prop}) =>
      state.known[key] && card[prop] !== Number(state.known[key].value));
    $('#recommendationCard').classList.remove('empty-state');
    $('#recommendTitle').textContent = recommendHint ? '先使用1次提示' : chooseAny ? `以下 ${equivalentChoices.length} 张任选其一` : card.name;
    $('#recommendTitle').disabled = recommendHint || chooseAny;
    $('#recommendTitle').dataset.cardIndex = recommendHint || chooseAny ? '' : String(best.index);
    $('#copyRecommendCard').hidden = recommendHint || chooseAny;
    $('#copyRecommendCard').dataset.cardIndex = recommendHint || chooseAny ? '' : String(best.index);
    if (chooseAny) { const image=$('#recommendImage'); image.hidden=false; image.src='card-back.png'; image.dataset.zoomable='false'; }
    else setCardImage($('#recommendImage'), card, !recommendHint);
    $('#recommendReason').hidden = true;
    const stats = $('#recommendCardStats');
    stats.hidden = recommendHint || chooseAny;
    stats.innerHTML = stats.hidden ? '' : `<span>候选组 ${candidateCache.length}</span><span>预计新增相符 ${best.newMatches.toFixed(2)} 项</span>`;
    $('#metricRemaining').textContent = formatRemaining(recommendHint ? hint.remaining : best.remaining);
    $('#metricSolve').textContent = recommendHint ? '0%' : formatPercent(best.solve);
    $('#metricInfo').textContent = `${(recommendHint ? hint.entropy : best.info).toFixed(2)} bit`;
    $('#alternatives').innerHTML = chooseAny
      ? equivalentChoices.slice(0,8).map((index)=>`<div class="alternative"><img class="alternative-thumb" data-card-index="${index}" alt="${escapeAttr(CARDS[index].name)}"><button class="alternative-body" type="button" data-recommend-index="${index}"><div class="alternative-title"><b>=</b><span>${escapeHtml(CARDS[index].name)}</span></div><div class="alternative-metrics"><span><small>关系</small>并列最优</span><span><small>操作</small>点击选择</span></div></button><button class="quiet-btn alternative-copy" type="button" data-copy-card-index="${index}">复制卡名</button></div>`).join('')
      : recommendations.slice(recommendHint ? 0 : 1, recommendHint ? 3 : 4).map((item, offset) => `<div class="alternative"><img class="alternative-thumb" data-card-index="${item.index}" alt="${escapeAttr(CARDS[item.index].name)}"><button class="alternative-body" type="button" data-recommend-index="${item.index}"><div class="alternative-title"><b>${recommendHint ? `挑战 ${offset + 1}` : offset + 2}</b><span>${escapeHtml(CARDS[item.index].name)}</span></div><div class="alternative-metrics"><span><small>期望剩余</small>${formatRemaining(item.remaining)}</span><span><small>通关</small>${formatPercent(item.solve)}</span><span><small>信息</small>${item.info.toFixed(2)} bit</span></div></button><button class="quiet-btn alternative-copy" type="button" data-copy-card-index="${item.index}">复制卡名</button></div>`).join('');
    hydrateCardImages($('#alternatives'));
  }

  function formatRemaining(value) {
    return value.toFixed(value < 10 ? 2 : 1) + ' 张';
  }

  function binaryEntropy(probability) {
    if (probability <= 0 || probability >= 1) return 0;
    return -probability * Math.log2(probability) - (1 - probability) * Math.log2(1 - probability);
  }

  function nextFrame() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function formatPercent(value) {
    if (value > 0 && value < .0005) return '<0.05%';
    return `${(value * 100).toFixed(value < .1 ? 2 : 1)}%`;
  }

  function timeLabel() {
    return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date());
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, '&#96;');
  }

  function switchTab(name) {
    $$('.tab').forEach((tab) => {
      const active = tab.dataset.tab === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    $('#revealPane').hidden = name !== 'reveal';
    $('#challengePane').hidden = name !== 'challenge';
  }

  function configFromForm() {
    const milestones = $$('#milestoneRows .milestone-row').map((row) => ({
      matches: Number(row.querySelector('[data-role="matches"]').value),
      points: Number(row.querySelector('[data-role="points"]').value),
    }));
    return normalizeConfig({
      puzzles: $('#cfgPuzzles').value,
      totalHints: $('#cfgTotalHints').value,
      totalChallenges: $('#cfgTotalChallenges').value,
      premiumPuzzles: $('#cfgPremiumPuzzles').value,
      solvePoints: $('#cfgSolvePoints').value,
      regularMatchPoints: $('#cfgRegularMatchPoints').value,
      regularSolvePoints: $('#cfgRegularSolvePoints').value,
      milestones,
    });
  }

  function fillSettingsForm(config) {
    const value = normalizeConfig(config);
    $('#cfgPuzzles').value = value.puzzles;
    $('#cfgTotalHints').value = value.totalHints;
    $('#cfgTotalChallenges').value = value.totalChallenges;
    $('#cfgPremiumPuzzles').value = value.premiumPuzzles;
    $('#cfgSolvePoints').value = value.solvePoints;
    $('#cfgRegularMatchPoints').value = value.regularMatchPoints;
    $('#cfgRegularSolvePoints').value = value.regularSolvePoints;
    $('#milestoneRows').innerHTML = '';
    value.milestones.forEach((item) => addMilestoneRow(item));
  }

  function addMilestoneRow(item = { matches: 1, points: 10 }) {
    const row = document.createElement('div');
    row.className = 'milestone-row';
    row.innerHTML = `<label><span>相符项数</span><input data-role="matches" type="number" min="1" max="5" value="${clampInt(item.matches, 1, 5, 1)}"></label><label><span>奖励分数</span><input data-role="points" type="number" min="0" max="99999" value="${clampInt(item.points, 0, 99999, 0)}"></label><button class="icon-btn" data-remove-milestone type="button" aria-label="删除门槛">×</button>`;
    $('#milestoneRows').append(row);
  }

  function renderPresetOptions(selectedId = state.presetId) {
    const presets = allPresets();
    $('#presetSelect').innerHTML = presets.map((preset) => `<option value="${escapeAttr(preset.id)}">${escapeHtml(preset.name)}</option>`).join('') + '<option value="custom">自定义当前设置</option>';
    $('#presetSelect').value = presets.some((item) => item.id === selectedId) ? selectedId : 'custom';
  }

  function openSettings() {
    renderPresetOptions();
    fillSettingsForm(state.config);
    $('#customPresetName').value = '';
    $('#settingsDialog').showModal();
  }

  function applySettings() {
    const config = configFromForm();
    if (!config.milestones.length) { toast('请至少保留一个累计相符奖励门槛。'); return; }
    if (!confirm('应用新设置会清除当前活动进度，是否继续？')) return;
    const selected = $('#presetSelect').value;
    state = freshState(config);
    state.presetId = selected;
    undoStack = [];
    selectedGuess = null;
    feedbackMask = 0;
    $('#settingsRulesDialog').close();
    $('#settingsDialog').close();
    render();
    toast('新活动设置已应用。');
  }

  function saveCustomPreset() {
    const name = $('#customPresetName').value.trim();
    if (!name) { toast('请先填写预设名称。'); return; }
    const preset = { id: `local-${Date.now()}`, name, config: configFromForm() };
    let custom = [];
    try { custom = JSON.parse(localStorage.getItem(PRESET_KEY)) || []; } catch { custom = []; }
    custom.push(preset);
    localStorage.setItem(PRESET_KEY, JSON.stringify(custom));
    renderPresetOptions(preset.id);
    $('#presetSelect').value = preset.id;
    toast('预设已保存在本机浏览器。');
  }

  function randomWeightedIndex(pool = state.pool) {
    let total = 0;
    for (const card of CARDS) total += pool === 'md' ? card.wm : card.wa;
    let pick = Math.random() * total;
    for (let index = 0; index < CARDS.length; index += 1) {
      pick -= pool === 'md' ? CARDS[index].wm : CARDS[index].wa;
      if (pick < 0) return index;
    }
    return CARDS.length - 1;
  }

  function startSession(mode, options = {}) {
    if (testSession) return;
    sessionStorage.removeItem(MODE_SESSION_HISTORY_KEY);
    const requestedTarget = Number(options.targetIndex);
    const targetIndex = Number.isInteger(requestedTarget) && requestedTarget >= 0 && requestedTarget < CARDS.length && weightOf(CARDS[requestedTarget]) > 0 ? requestedTarget : randomWeightedIndex(state.pool);
    testSession = { realState:clone(state), targetIndex, mode, revealed:false, initialField:options.initialField || 'random' };
    const pool = state.pool;
    state = freshState(state.config);
    state.pool = pool;
    state.presetId = testSession.realState.presetId;
    seedTestInitialReveal(testSession.initialField);
    undoStack = [];
    render();
    toast(`演练模式已开始（${mode === 'game' ? '目标卡隐藏' : '目标卡公开'}）；退出后会恢复原活动进度。`);
  }

  function openTestSetup() {
    if (!$('#testTargetVisibility')) {
      const label = document.createElement('label');
      label.innerHTML = '<span>目标卡显示</span><select id="testTargetVisibility"><option value="known">公开目标卡</option><option value="hidden">隐藏目标卡</option></select>';
      $('#testTargetMode').parentElement.parentElement.insertBefore(label, $('#testTargetMode').parentElement);
      $('#testTargetVisibility').addEventListener('change', syncTestTargetModeAvailability);
    }
    pendingTestTarget = testSession ? testSession.targetIndex : null;
    $('#testTargetVisibility').value = testSession?.mode === 'game' ? 'hidden' : 'known';
    $('#testTargetMode').value = pendingTestTarget == null ? 'random' : 'specific';
    syncTestTargetModeAvailability();
    $('#testInitialField').value = testSession?.initialField || 'random';
    $('#testTargetSearch').value = pendingTestTarget == null ? '' : CARDS[pendingTestTarget].name;
    renderTestTargetPicker(); $('#testSetupDialog').showModal();
  }
  function renderTestTargetPicker() {
    const specific = $('#testTargetMode').value === 'specific'; $('#testTargetPicker').hidden = !specific;
    const selected = $('#testTargetSelected'); selected.hidden = !specific || pendingTestTarget == null;
    selected.innerHTML = pendingTestTarget == null ? '' : `<span>已选择目标</span><strong>${escapeHtml(CARDS[pendingTestTarget].name)}</strong><small>${escapeHtml(cardStats(CARDS[pendingTestTarget]))}</small>`;
    if (!specific) $('#testTargetResults').innerHTML = '';
  }
  function syncTestTargetModeAvailability() {
    const hiddenTarget = $('#testTargetVisibility').value === 'hidden';
    const specificOption = $('#testTargetMode').querySelector('option[value="specific"]');
    if (specificOption) specificOption.hidden = hiddenTarget;
    if (hiddenTarget) { pendingTestTarget = null; $('#testTargetMode').value = 'random'; }
    renderTestTargetPicker();
  }
  function showTestTargetResults() {
    const query = $('#testTargetSearch').value.trim(), container = $('#testTargetResults'); if (!query) { container.innerHTML=''; return; }
    const results = searchCards(query); container.innerHTML = results.length ? results.slice(0,12).map((index)=>`<button class="search-result" type="button" data-test-target-index="${index}"><span><strong>${escapeHtml(CARDS[index].name)}</strong><small>${escapeHtml(cardStats(CARDS[index]))}</small></span><small>${weightOf(CARDS[index])}张同组</small></button>`).join('') : '<div class="empty-inline">没有找到卡名</div>';
  }
  function applyTestSetup() {
    const specific = $('#testTargetMode').value === 'specific'; if (specific && pendingTestTarget == null) throw new Error('请先搜索并选择一张目标卡。');
    const options = { targetIndex:specific ? pendingTestTarget : undefined, initialField:$('#testInitialField').value }; $('#testSetupDialog').close();
    const mode = $('#testTargetVisibility').value === 'hidden' ? 'game' : 'test';
    if (testSession) {
      sessionStorage.removeItem(MODE_SESSION_HISTORY_KEY);
      const pool=state.pool, config=state.config, presetId=state.presetId; testSession.targetIndex=specific?pendingTestTarget:randomWeightedIndex(pool); testSession.initialField=options.initialField; testSession.revealed=false; testSession.mode=mode;
      state=freshState(config); state.pool=pool; state.presetId=presetId; seedTestInitialReveal(testSession.initialField); undoStack=[]; clearGuess(); render(); toast('已按指定设置更换测试目标。'); return;
    }
    startSession(mode, options);
  }
  function startTestMode() { openTestSetup(); }
  function startGameMode() { openTestSetup(); }

  function seedTestInitialReveal(fieldKey = 'random') {
    const target = CARDS[testSession.targetIndex];
    const field = FIELDS.find((item) => item.key === fieldKey) || FIELDS[Math.floor(Math.random() * FIELDS.length)];
    const value = fieldValue(target, field.key);
    state.known[field.key] = { value, source: 'initial' };
    state.initialUsed = true;
    const log = { type: 'reveal', field: field.key, value, source: 'initial', time: timeLabel() };
    state.logs.push(log);
    appendHistory(log);
  }

  function newTestTarget() {
    if (!testSession) return;
    if (testSession.mode === 'test') { openTestSetup(); return; }
    const pool = state.pool;
    const config = state.config;
    const presetId = state.presetId;
    testSession.targetIndex = randomWeightedIndex(pool);
    testSession.revealed = false;
    state = freshState(config);
    state.pool = pool;
    state.presetId = presetId;
    seedTestInitialReveal('random');
    undoStack = [];
    clearGuess();
    render();
  }

  function exitTestMode() {
    if (!testSession) return;
    const theme = localStorage.getItem('card-decoder-theme') || state.theme;
    const imageQuality = localStorage.getItem('card-decoder-image-quality') || state.imageQuality;
    state = testSession.realState;
    state.theme = theme;
    state.imageQuality = imageQuality;
    sessionStorage.removeItem(MODE_SESSION_HISTORY_KEY);
    testSession = null;
    undoStack = [];
    clearGuess();
    render();
    toast('已退出演练模式，真实活动进度已恢复。');
  }

  function revealSessionTarget() {
    if (!testSession) return;
    testSession.revealed = true;
    renderTestMode();
  }

  function autoJudgeChallenge() {
    if (!testSession || selectedGuess == null) { toast('请先选择一张挑战卡。'); return; }
    const target = CARDS[testSession.targetIndex];
    feedbackMask = matchMask(target, CARDS[selectedGuess]);
    renderFeedback();
    if (feedbackMask & 1) { borderRevealValue = target.b; renderFeedback(); }
    if (feedbackMask & 8) $('#numberReveal').value = String(target.n);
    recordChallenge();
  }

  function openSimulation() {
    $('#simulationPool').value = state.pool;
    const config = state.config;
    const hardwareCap = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    [...$('#simulationParallel').options].forEach((option)=>{option.disabled=Number(option.value)>hardwareCap;});
    if (Number($('#simulationParallel').value) > hardwareCap) $('#simulationParallel').value=String([8,4,2,1].find((value)=>value<=hardwareCap));
    $('#simulationConfigSummary').textContent = `${config.puzzles} 题；全活动提示 ${config.totalHints} 次、挑战 ${config.totalChallenges} 次。采用主界面选中的推荐策略。当前设备最多开放 ${hardwareCap} 路并行，推荐 4 路以平衡速度和内存。`;
    if (simulationSnapshot) { renderSimulationSnapshot(simulationSnapshot); renderSimulationWorkers(simulationSnapshot); }
    $('#runSimulationBtn').textContent = simulationRunning ? '停止后台测试' : '开始模拟';
    $('#simulationDialog').showModal();
  }

  function weightedSample(items, pool) {
    let total = 0;
    for (const index of items) total += pool === 'md' ? CARDS[index].wm : CARDS[index].wa;
    let pick = Math.random() * total;
    for (const index of items) {
      pick -= pool === 'md' ? CARDS[index].wm : CARDS[index].wa;
      if (pick < 0) return index;
    }
    return items[items.length - 1];
  }

  function simulationWeight(card, pool) {
    return pool === 'md' ? card.wm : card.wa;
  }

  function filterSimCandidates(candidates, guess, mask, target) {
    return candidates.filter((index) => {
      const card = CARDS[index];
      if (matchMask(card, guess) !== mask) return false;
      if ((mask & 1) && card.b !== target.b) return false;
      if ((mask & 8) && card.n !== target.n) return false;
      return true;
    });
  }

  function simulationHintEntropy(candidates, known, pool) {
    const unknown = FIELDS.filter((field) => !known.has(field.key));
    if (!unknown.length) return 0;
    const total = candidates.reduce((sum, index) => sum + simulationWeight(CARDS[index], pool), 0);
    let entropySum = 0;
    for (const field of unknown) {
      const outcomes = new Map();
      for (const index of candidates) {
        const value = fieldValue(CARDS[index], field.key);
        outcomes.set(value, (outcomes.get(value) || 0) + simulationWeight(CARDS[index], pool));
      }
      let entropy = 0;
      for (const mass of outcomes.values()) { const probability = mass / total; entropy -= probability * Math.log2(probability); }
      entropySum += entropy;
    }
    return entropySum / unknown.length;
  }

  function pickSimulationChallenge(candidates, pool, matchedMask, config, puzzle, guessed, resources) {
    if (candidates.length === 1 && !guessed.has(candidates[0])) return { index: candidates[0], solve: 1, info: 0 };
    // Large pools are sampled in proportion to their card multiplicity. Sampled observations
    // carry unit weight; multiplying them by the group weight again would square the prior.
    const sample = candidates.length <= 220
      ? candidates.map((index) => ({ index, weight: simulationWeight(CARDS[index], pool) }))
      : Array.from({ length: 220 }, () => ({ index: weightedSample(candidates, pool), weight: 1 }));
    const actions = [];
    const addAction = (index) => {
      if (index == null || guessed.has(index) || actions.includes(index) || simulationWeight(CARDS[index], pool) <= 0) return;
      actions.push(index);
    };
    const top = [...candidates].sort((a, b) => simulationWeight(CARDS[b], pool) - simulationWeight(CARDS[a], pool)).slice(0, 16);
    for (const index of top) addAction(index);
    if (candidates.length <= 24) for (const index of candidates) addAction(index);
    let candidateAttempts = 0;
    while (actions.length < 32 && actions.length < candidates.length && candidateAttempts < 400) {
      addAction(weightedSample(candidates, pool));
      candidateAttempts += 1;
    }
    let attempts = 0;
    while (actions.length < 48 && attempts < 500) {
      addAction(Math.floor(Math.random() * CARDS.length));
      attempts += 1;
    }
    let best = actions[0] == null ? null : { index: actions[0], solve: 0, info: 0 };
    let bestScore = -Infinity;
    const remainingPuzzles = Math.max(0, config.puzzles - puzzle);
    let futureValue = 0;
    for (let future = puzzle + 1; future <= config.puzzles; future += 1) futureValue += maxPuzzleScore(config, future);
    const capacity = Math.min(1, (Math.max(0, resources.challenges - 1) + resources.hints * .75) / Math.max(2, remainingPuzzles * 3.5 + 2));
    const completionValue = futureValue * capacity + Math.max(8, maxPuzzleScore(config, puzzle) * .35);
    const infoPointValue = resources.challenges <= 1 ? 0 : Math.min(5.5, 1.8 + resources.challenges / Math.max(1, config.puzzles + 1 - puzzle) * .75);
    const oldCount = popcount(matchedMask);
    for (const action of actions) {
      const guess = CARDS[action];
      let total = 0;
      let points = 0;
      let solve = 0;
      let newMatches = 0;
      const outcomes = new Map();
      for (const observation of sample) {
        const targetIndex = observation.index;
        const target = CARDS[targetIndex];
        const weight = observation.weight;
        const mask = matchMask(target, guess);
        let gain = thresholdGain(matchedMask, matchedMask | mask, config, puzzle);
        if (isExactAnswer(target, guess)) { gain += solveReward(config, puzzle); solve += weight; }
        const key = mask | ((mask & 1 ? target.b : 0) << 6) | ((mask & 8 ? target.n + 1 : 0) << 14);
        outcomes.set(key, (outcomes.get(key) || 0) + weight);
        points += gain * weight;
        newMatches += (popcount(matchedMask | mask) - oldCount) * weight;
        total += weight;
      }
      let entropy = 0;
      for (const mass of outcomes.values()) { const p = mass / total; entropy -= p * Math.log2(p); }
      const solveProbability = solve / total;
      const score = points / total + solveProbability * completionValue + entropy * infoPointValue + newMatches / total * .2;
      if (score > bestScore) { bestScore = score; best = { index: action, solve: solveProbability, info: entropy }; }
    }
    return best;
  }

  function simulationStateKey(candidates, known, matchedMask, guessed, hints, challenges, puzzle, pool) {
    const knownMask = FIELDS.reduce((mask, field) => mask | (known.has(field.key) ? field.bit : 0), 0);
    return `${pool}|${puzzle}|${hints}|${challenges}|${knownMask}|${matchedMask}|${candidates.join(',')}|${[...guessed].sort((a,b)=>a-b).join(',')}`;
  }

  function simulationPolicyDecision(candidates, known, matchedMask, guessed, hints, challenges, puzzle, config, pool, universe, diagnostics, cache) {
    const cacheKey = simulationStateKey(candidates, known, matchedMask, guessed, hints, challenges, puzzle, pool);
    if (cache.has(cacheKey)) { diagnostics.cacheHits += 1; return cache.get(cacheKey); }
    diagnostics.solverCalls += 1;
    const total = candidates.reduce((sum, index) => sum + simulationWeight(CARDS[index], pool), 0);
    const oldCount = popcount(matchedMask);
    const quick = [];
    for (const action of universe) {
      if (guessed.has(action)) continue;
      const guess = CARDS[action];
      let solveMass = 0, newMatches = 0;
      const bitMass = [0,0,0,0,0,0];
      for (const targetIndex of candidates) {
        const target = CARDS[targetIndex], weight = simulationWeight(target, pool), mask = matchMask(target, guess), strictMask = strictMatchMask(target, guess);
        if (isExactAnswer(target, guess)) solveMass += weight;
        newMatches += (popcount(matchedMask | strictMask) - oldCount) * weight;
        for (let bit = 0; bit < 6; bit += 1) if (mask & (1 << bit)) bitMass[bit] += weight;
      }
      let infoApprox = 0;
      for (const value of bitMass) infoApprox += binaryEntropy(value / total);
      quick.push({ index: action, solve: solveMass / total, newMatches: newMatches / total, infoApprox });
    }
    quick.sort((a,b)=>compareObjectiveVectors(actionObjectiveVector(b),actionObjectiveVector(a)));
    let result = null;
    const knownMask = FIELDS.reduce((mask, field) => mask | (known.has(field.key) ? field.bit : 0), 0);
    if (puzzle === config.puzzles && candidates.length <= 7 && hints <= 4 && challenges <= 6) {
      const signatures = new Map();
      for (const action of universe) {
        if (guessed.has(action)) continue;
        const signature = candidates.map((targetIndex) => { const target=CARDS[targetIndex],guess=CARDS[action],mask=matchMask(target,guess); return `${mask}:${strictMatchMask(target,guess)}:${isExactAnswer(target,guess)?1:0}:${mask&1?target.b:''}:${mask&8?target.n:''}`; }).join('|');
        if (!signatures.has(signature)) signatures.set(signature, action);
      }
      try {
        result = window.DecoderSolver.solveExact({ cards:CARDS, weights:CARDS.map(card=>simulationWeight(card,pool)), universe:candidates, actions:[...signatures.values()],
          config:{...config,puzzles:puzzle}, puzzle, hints, challenges, candidates, knownMask, matchedMask, guessed:[...guessed], maxStates:160000 });
        diagnostics.exactCalls += 1;
      } catch (error) { if (!String(error.message).startsWith('EXACT_STATE_LIMIT:')) console.error(error); }
    }
    if (!result) {
      const selected = new Set();
      quick.slice(0,18).forEach(item=>selected.add(item.index));
      [...quick].sort((a,b)=>b.infoApprox-a.infoApprox).slice(0,8).forEach(item=>selected.add(item.index));
      [...candidates].sort((a,b)=>simulationWeight(CARDS[b],pool)-simulationWeight(CARDS[a],pool)).slice(0,8).forEach(index=>selected.add(index));
      const base={cards:CARDS,weights:CARDS.map(card=>simulationWeight(card,pool)),actions:[...selected],hints,challenges,candidates,knownMask,matchedMask,guessed:[...guessed],maxStates:24000,remainingPuzzles:config.puzzles-puzzle+1,resourceModel:{hintChallengeRatio:.61,equivalentCostPerSolve:3.9}};
      for (const depth of [3,2]) {
        try { result=window.DecoderSolver.solveRestrictedHorizon({...base,depth}); diagnostics[`depth${depth}Calls`]+=1; break; }
        catch(error){if(!String(error.message).startsWith('HORIZON_STATE_LIMIT:'))console.error(error);}
      }
    }
    if (!result) { result={action:{type:'challenge',index:quick[0].index},method:'fallback'}; diagnostics.fallbackCalls += 1; }
    cache.set(cacheKey,result);
    if (cache.size > 4000) cache.delete(cache.keys().next().value);
    return result;
  }

  async function simulateOneActivity(config, pool, diagnostics, cache) {
    let hints = config.totalHints;
    let challenges = config.totalChallenges;
    let premiumScore = 0;
    let progressScore = 0;
    let solved = 0;
    let hintsUsed = 0;
    let challengesUsed = 0;
    let matchedItems = 0;
    const universe = CARDS.map((_, index) => index).filter((index) => simulationWeight(CARDS[index], pool) > 0);
    let reachedPuzzle = 0;
    for (let puzzle = 1; puzzle <= config.puzzles && challenges > 0; puzzle += 1) {
      reachedPuzzle = puzzle;
      const targetIndex = weightedSample(universe, pool);
      const target = CARDS[targetIndex];
      const known = new Set();
      const initial = FIELDS[Math.floor(Math.random() * FIELDS.length)];
      known.add(initial.key);
      let candidates = universe.filter((index) => fieldValue(CARDS[index], initial.key) === fieldValue(target, initial.key));
      let matchedMask = 0;
      const guessed = new Set();
      let puzzleSolved = false;
      let hintsUsedThisPuzzle = 0;
      const remainingPuzzles = config.puzzles - puzzle + 1;
      while (challenges > 0 && !puzzleSolved) {
        const recommendation = simulationPolicyDecision(candidates, known, matchedMask, guessed, hints, challenges, puzzle, config, pool, universe, diagnostics, cache);
        if (!recommendation?.action || recommendation.action.type === 'stop') break;
        if (hints > 0 && known.size < 6 && recommendation.action.type === 'hint') {
          const unknown = FIELDS.filter((field) => !known.has(field.key));
          const field = unknown[Math.floor(Math.random() * unknown.length)];
          known.add(field.key);
          candidates = candidates.filter((index) => fieldValue(CARDS[index], field.key) === fieldValue(target, field.key));
          hints -= 1;
          hintsUsed += 1;
          hintsUsedThisPuzzle += 1;
          diagnostics.hintDecisions += 1;
          continue;
        }
        const guessIndex = recommendation.action.index;
        diagnostics.challengeDecisions += 1;
        guessed.add(guessIndex);
        const guess = CARDS[guessIndex];
        const mask = matchMask(target, guess);
        const strictMask = strictMatchMask(target, guess);
        matchedItems += popcount(matchedMask | strictMask) - popcount(matchedMask);
        const gain = thresholdGain(matchedMask, matchedMask | strictMask, config, puzzle);
        if (isPremiumPuzzle(puzzle, config)) premiumScore += gain;
        else progressScore += gain;
        matchedMask |= strictMask;
        // Matching challenge fields are revealed by the real game and therefore cannot be
        // selected by a later random hint. Omitting this made simulations waste hints on
        // already-known fields and systematically understated the policy's performance.
        for (const field of FIELDS) if (mask & field.bit) known.add(field.key);
        challenges -= 1;
        challengesUsed += 1;
        if (isExactAnswer(target, guess)) {
          const bonus = solveReward(config, puzzle);
          if (isPremiumPuzzle(puzzle, config)) premiumScore += bonus; else progressScore += bonus;
          solved += 1; puzzleSolved = true; break;
        }
        candidates = filterSimCandidates(candidates, guess, mask, target);
      }
      if (!puzzleSolved) break;
    }
    return { premiumScore, progressScore, solved, reachedPuzzle, premiumComplete: solved >= config.premiumPuzzles, hintsUsed, challengesUsed, matchedItems };
  }

  function percentile(sorted, fraction) {
    if (!sorted.length) return 0;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * fraction)))];
  }

  function combinedSimulationSnapshot(parts, total, config) {
    const results = parts.flatMap((part) => part?.results || []);
    const diagnosticKeys = ['solverCalls','cacheHits','exactCalls','depth3Calls','depth2Calls','fallbackCalls','hintDecisions','challengeDecisions'];
    const diagnostics = Object.fromEntries(diagnosticKeys.map((key) => [key, parts.reduce((sum, part) => sum + Number(part?.diagnostics?.[key] || 0), 0)]));
    const average = (key) => results.length ? results.reduce((sum,item)=>sum+item[key],0)/results.length : 0;
    const solvedValues = results.map((item)=>item.solved).sort((a,b)=>a-b), meanSolved=average('solved');
    const variance=results.length>1?results.reduce((sum,item)=>sum+(item.solved-meanSolved)**2,0)/(results.length-1):0;
    const margin=1.96*Math.sqrt(variance/Math.max(1,results.length));
    const complete=results.filter((item)=>item.solved===config.puzzles).length,p=complete/Math.max(1,results.length),z=1.96,n=Math.max(1,results.length);
    const center=(p+z*z/(2*n))/(1+z*z/n),wm=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/(1+z*z/n);
    const finished=parts.length>0&&parts.every((part)=>['complete','cancelled','error'].includes(part?.type));
    const cancelled=parts.some((part)=>part?.type==='cancelled');
    const workers=parts.map((part,index)=>({index:index+1,status:part?.type||'ready',completed:part?.results?.length||0,current:part?.current||null}));
    const hintByPuzzle=Array.from({length:config.puzzles},(_,puzzle)=>results.reduce((sum,item)=>sum+Number(item.hintByPuzzle?.[puzzle]||0),0));
    return {type:finished?(cancelled?'cancelled':'complete'):'progress',completed:results.length,total,current:parts.find((part)=>part?.current&&part.type==='progress')?.current,workers,summary:{count:results.length,meanSolved,solvedLow:Math.max(0,meanSolved-margin),solvedHigh:Math.min(config.puzzles,meanSolved+margin),p10:percentile(solvedValues,.1),p50:percentile(solvedValues,.5),p90:percentile(solvedValues,.9),completion:p,completionLow:Math.max(0,center-wm),completionHigh:Math.min(1,center+wm),matchedItems:average('matchedItems'),hintsUsed:average('hintsUsed'),challengesUsed:average('challengesUsed'),hintByPuzzle,distribution:Array.from({length:config.puzzles+1},(_,solved)=>({solved,count:results.filter((item)=>item.solved===solved).length})).filter((item)=>item.count),diagnostics,elapsed:(performance.now()-simulationStartedAt)/1000}};
  }

  function renderHintStatistics(snapshot = simulationSnapshot) {
    const summary = snapshot?.summary;
    const counts = summary?.hintByPuzzle || [];
    const total = counts.reduce((sum, count) => sum + count, 0);
    $('#hintStatisticsBtn').disabled = !summary?.count;
    $('#hintStatisticsSummary').textContent = summary?.count
      ? `已完成 ${summary.count} 轮活动，累计使用 ${total} 次提示。柱长表示各题占全部提示使用的相对次数。`
      : '等待规模测试产生已完成活动的数据。';
    $('#hintStatisticsChart').innerHTML = summary?.count
      ? counts.map((count, index) => `<div class="hint-statistics-row"><span>第 ${index + 1} 题</span><i><b style="width:${total ? count / total * 100 : 0}%"></b></i><strong>${count} 次</strong></div>`).join('')
      : '<div class="empty-inline">暂无提示使用数据。</div>';
  }

  function instrumentSimulationWorkerSource(source) {
    const instrumented = source
      .replace('let hints=config.totalHints,challenges=config.totalChallenges,solved=0,hintsUsed=0,challengesUsed=0,matchedItems=0;', 'let hints=config.totalHints,challenges=config.totalChallenges,solved=0,hintsUsed=0,challengesUsed=0,matchedItems=0,hintByPuzzle=Array(config.puzzles).fill(0);')
      .replace('hints--;hintsUsed++;diagnostics.hintDecisions++;continue', 'hints--;hintsUsed++;hintByPuzzle[puzzle-1]++;diagnostics.hintDecisions++;continue')
      .replace('}return{solved,hintsUsed,challengesUsed,matchedItems};}', '}return{solved,hintsUsed,challengesUsed,matchedItems,hintByPuzzle};}');
    if (!instrumented.includes('hintByPuzzle[puzzle-1]') || !instrumented.includes('matchedItems,hintByPuzzle')) throw new Error('规模测试提示统计脚本未能加载。');
    const program=instrumented.replace('const rec=decision(cards,weights,universe,candidates,knownMask,matchedMask,guessed,hints,challenges,puzzle,config,diagnostics,cache)', 'const rec=workerDecision(cards,weights,universe,candidates,knownMask,matchedMask,guessed,hints,challenges,puzzle,config,diagnostics,cache,strategy)')
      .replace('const {cards,config,pool,rounds}=data,',"const {cards,config,pool,rounds}=data;strategy=data.strategy;workerBook=pool==='md'?data.book:null;workerPolicy=pool==='md'?data.policy:null;const ");
    if(!program.includes('const rec=workerDecision('))throw Error('挑战策略加载失败');
    return program+'\nlet workerScorer,workerBook,workerPolicy,strategy;\n'+[resourceState,resourceHint,directAnswer,openingRow,feedbackScorer,compareFeedback,feedbackPick,treeChallenge,e2Hint,workerDecision].join('\n');
  }

  function renderSimulationSnapshot(snapshot) {
    const { summary, current, completed = 0, total = 1, type } = snapshot;
    if (!summary) return;
    const ratio=Math.min(1,(completed+(current?Math.max(0,current.puzzle-1)/Math.max(1,state.config.puzzles):0))/Math.max(1,total));
    $('#simulationProgress').hidden=false;
    $('#simulationProgress span').style.width=`${ratio*100}%`;
    const runningText=current?`并行任务进行中 · 已完成 ${completed}/${total} · 当前第 ${current.puzzle} 题 · 候选 ${current.candidates.toLocaleString('zh-CN')} · 库存 ${current.hints}提示/${current.challenges}挑战`:`已完成 ${completed}/${total}`;
    $('#simulationProgress strong').textContent=type==='complete'?`已完成 ${completed}/${total}`:type==='cancelled'?`已停止，完成 ${completed}/${total}`:runningText;
    const d=summary.diagnostics,distribution=summary.distribution||[];
    renderHintStatistics(snapshot);
    $('#simulationResults').innerHTML=`<div class="simulation-live"><strong>${type==='complete'?'测试完成':type==='cancelled'?'测试已停止':'后台计算中'}</strong><span>已完成 ${summary.count} / ${total} 个活动</span>${current?`<small>正在进行：第 ${current.round} 个活动，第 ${current.puzzle} 题；本轮已用 ${current.hintsUsed} 提示、${current.challengesUsed} 挑战</small>`:''}</div><div class="result-grid"><article><span>实时平均解题数</span><strong>${summary.meanSolved.toFixed(2)} / ${state.config.puzzles}</strong><small>95%区间 ${summary.solvedLow.toFixed(2)}–${summary.solvedHigh.toFixed(2)} · P10 ${summary.p10} · P50 ${summary.p50} · P90 ${summary.p90}</small></article><article><span>实时全题完成率</span><strong>${formatPercent(summary.completion)}</strong><small>Wilson 95%区间 ${formatPercent(summary.completionLow)}–${formatPercent(summary.completionHigh)}</small></article><article><span>平均首次相符项</span><strong>${summary.matchedItems.toFixed(2)}</strong><small>只统计挑战首次猜中的项目</small></article><article><span>平均资源消耗</span><strong>${summary.challengesUsed.toFixed(2)} 挑战</strong><small>${summary.hintsUsed.toFixed(2)} 提示</small></article>${snapshot.strategy==='balanced'?`<article><span>求解层级</span><strong>深度3：${d.depth3Calls}</strong><small>精确 ${d.exactCalls} · 深度2 ${d.depth2Calls} · 降级 ${d.fallbackCalls}</small></article>`:`<article><span>行动统计</span><strong>${d.challengeDecisions} 次挑战</strong><small>${d.hintDecisions} 次提示</small></article>`}<article><span>运行统计</span><strong>${summary.elapsed.toFixed(1)} 秒</strong><small>${d.challengeDecisions+d.hintDecisions} 次决策 · ${d.cacheHits} 次缓存命中</small></article></div><div class="histogram">${distribution.map(item=>`<div><span>解出${item.solved}题</span><i><b style="width:${item.count/Math.max(1,summary.count)*100}%"></b></i><strong>${item.count}</strong></div>`).join('')}</div><p class="simulation-disclaimer">测试在独立后台线程运行，关闭窗口不会中断；重新打开“规模测试”可查看最新进度。测试使用开始时选中的推荐策略，结果仅供参考。</p>`;
  }

  function renderSimulationWorkers(snapshot) {
    if (snapshot.workers?.length) {
      const cards = snapshot.workers.map((item) => {
        const currentState = item.current;
        const status = item.status === 'complete' ? '已完成' : item.status === 'error' ? '失败' : currentState ? `第 ${currentState.puzzle} 题 · 候选 ${currentState.candidates.toLocaleString('zh-CN')} · ${currentState.hints}提示/${currentState.challenges}挑战` : '准备中';
        return `<article><b>并行 ${item.index}</b><span>${status}</span><small>已完成 ${item.completed} 个活动${currentState ? ` · 本轮已用 ${currentState.hintsUsed}提示/${currentState.challengesUsed}挑战` : ''}</small></article>`;
      }).join('');
      $('#simulationResults .simulation-live').insertAdjacentHTML('afterend', `<div class="simulation-workers">${cards}</div>`);
    }
  }

  async function runSimulation() {
    if (simulationRunning) { simulationWorkers.forEach(({worker})=>worker.postMessage({type:'cancel'})); $('#runSimulationBtn').textContent='正在停止…'; return; }
    const rounds = clampInt($('#simulationRounds').value, 1, 500, 50);
    const pool = $('#simulationPool').value;
    const config = normalizeConfig(state.config);
    const strategy = $('#recommendMode').value;
    const dynamic = pool === 'md' && Number(strategy) === 1.5;
    const runButton = $('#runSimulationBtn');
    if (runButton.disabled) return;
    if (dynamic && !resourcePolicy) {
      runButton.disabled = true;
      runButton.textContent = '正在加载动态资源数据…';
      await waitForPolicy();
      runButton.disabled = false;
      if (!$('#simulationDialog').open) { runButton.textContent = '开始模拟'; return; }
    }
    const hardwareCap = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    const parallel = Math.min(rounds, hardwareCap, clampInt($('#simulationParallel').value, 1, 8, 4));
    simulationRunning = true;
    simulationStartedAt = performance.now();
    simulationSnapshot = null;
    renderHintStatistics(null);
    $('#runSimulationBtn').textContent = '停止后台测试';
    $('#simulationProgress').hidden = false;
    $('#simulationResults').innerHTML = '';
    if (!window.SIMULATION_WORKER_SOURCE) {
      simulationRunning=false;
      $('#runSimulationBtn').textContent='重新开始';
      $('#simulationResults').innerHTML='<div class="empty-inline">后台线程资源没有加载，请重新解压完整程序后再试。</div>';
      return;
    }
    simulationWorkerUrl=URL.createObjectURL(new Blob([instrumentSimulationWorkerSource(window.SIMULATION_WORKER_SOURCE)],{type:'text/javascript'}));
    const compactCards=CARDS.map(({b,a,r,n,nm,atk,def,wm,wa})=>({b,a,r,n,nm,atk,def,wm,wa}));
    const parts=Array.from({length:parallel},()=>null);
    simulationWorkers=Array.from({length:parallel},(_,index)=>{
      const worker=new Worker(simulationWorkerUrl);
      const workerRounds=Math.floor(rounds/parallel)+(index<rounds%parallel?1:0);
      worker.onmessage=({data})=>{
        parts[index]=data;
        const combined=combinedSimulationSnapshot(parts,rounds,config);
        combined.strategy = strategy;
        simulationSnapshot=combined;renderSimulationSnapshot(combined);renderSimulationWorkers(combined);
        if(parts.every((part)=>part&&['complete','cancelled','error'].includes(part.type))){
          simulationRunning=false;$('#runSimulationBtn').textContent='重新开始';simulationWorkers.forEach((item)=>item.worker.terminate());simulationWorkers=[];URL.revokeObjectURL(simulationWorkerUrl);simulationWorkerUrl=null;
          const failure=parts.find((part)=>part.type==='error');if(failure)toast(`部分并行任务失败：${failure.message}`);
        }
      };
      worker.onerror=(event)=>{parts[index]={type:'error',results:parts[index]?.results||[],diagnostics:parts[index]?.diagnostics||{},message:event.message};worker.terminate();};
      worker.postMessage({type:'start',strategy,book:openingBook,policy:dynamic?resourcePolicy:null,cards:compactCards,config,pool,rounds:workerRounds});
      return {worker,rounds:workerRounds};
    });
  }

  async function updateImageCacheStatus() {
    const status = $('#imageCacheStatus'), usage = $('#imageCacheUsage'), list = $('#imagePackList');
    try {
      const db = await openImageDb();
      const packs = await new Promise((resolve, reject) => {
        const request = db.transaction('packs', 'readonly').objectStore('packs').getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
      });
      const totalCards = packs.reduce((sum, pack) => sum + Number(pack.count || 0), 0);
      status.textContent = `已缓存 ${packs.length} / 100 个资源包，共 ${totalCards.toLocaleString('zh-CN')} 张卡图`;
      list.innerHTML = packs.length ? packs.sort((a, b) => a.prefix.localeCompare(b.prefix)).map((pack) => `<span>${escapeHtml(pack.prefix)}</span>`).join('') : '<div class="empty-inline">尚未缓存任何高清卡图。</div>';
      if (navigator.storage?.estimate) {
        const estimate = await navigator.storage.estimate();
        usage.textContent = `浏览器存储约 ${(Number(estimate.usage || 0) / 1048576).toFixed(1)} MB${estimate.quota ? ` / ${(estimate.quota / 1073741824).toFixed(1)} GB` : ''}`;
      } else usage.textContent = '';
    } catch (error) {
      status.textContent = error.message || '无法读取卡图缓存';
      usage.textContent = '';
      list.innerHTML = '';
    }
  }
  async function clearImageCache() {
    if (imageDbPromise) { try { (await imageDbPromise).close(); } catch (_) {} }
    imageDbPromise = null;
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase('card-decoder-images');
      request.onsuccess = () => resolve(); request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error('缓存正在被其他页面使用'));
    });
    await updateImageCacheStatus();
    refreshImageQuality();
    toast('高清卡图缓存已清空。');
  }

  function bindEvents() {
    $$('.tab').forEach((tab) => tab.addEventListener('click', () => switchTab(tab.dataset.tab)));
    $('#revealField').addEventListener('change', populateRevealValues);
    $('#addRevealBtn').addEventListener('click', addReveal);
    $('#randomHintBtn').addEventListener('click', randomHint);
    $('#cardSearch').addEventListener('input', showSearchResults);
    $('#searchResults').addEventListener('click', (event) => {
      const button = event.target.closest('[data-card-index]');
      if (button) selectGuess(Number(button.dataset.cardIndex));
    });
    $('#clearSelectedCard').addEventListener('click', clearGuess);
    $('#copySelectedCard').addEventListener('click', () => copyCardName(CARDS[Number($('#copySelectedCard').dataset.cardIndex)]));
    $('#evaluateChallengeBtn').addEventListener('click', calculateSelectedChallenge);
    $('#compareSelectedCardBtn').addEventListener('click', () => { if (selectedGuess == null) { toast('请先选择一张挑战卡。'); return; } openChallengeComparison([selectedGuess]); });
    $('#feedbackGrid').addEventListener('click', (event) => {
      const button = event.target.closest('[data-feedback-bit]');
      if (!button) return;
      const bit = Number(button.dataset.feedbackBit);
      feedbackMask ^= bit;
      if (bit === 1) borderRevealValue = null;
      renderFeedback();
    });
    $('#borderRevealChoices').addEventListener('click', (event) => { const button=event.target.closest('[data-border-reveal]'); if(!button)return; borderRevealValue=Number(button.dataset.borderReveal); renderFeedback(); });
    $('#recordChallengeBtn').addEventListener('click', beginChallenge);
    $('#feedbackForm').addEventListener('submit', (event) => { event.preventDefault(); recordChallenge(); });
    $('#feedbackCloseBtn').addEventListener('click', () => $('#feedbackDialog').close());
    $('#feedbackCancelBtn').addEventListener('click', () => $('#feedbackDialog').close());
    $('#calculateBtn').addEventListener('click', calculateRecommendations);
    $('#compareRecommendationsBtn').addEventListener('click', () => { const seeds=lastRecommendations.slice(0,4).map((item)=>item.index); if(!seeds.length&&selectedGuess==null){toast('请先计算推荐，或在挑战区选择一张卡。');return;} openChallengeComparison(seeds.length?seeds:[selectedGuess]); });
    const infoButton = $('#rateInfoBtn'), info = $('#rateInfo');
    let pinned = false;
    function showRateInfo(open) {
      info.hidden = !open;
      infoButton.setAttribute('aria-expanded', String(open));
      if (!open) pinned = false;
    }
    infoButton.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') showRateInfo(true);
    });
    infoButton.parentElement.addEventListener('pointerleave', () => {
      if (!pinned) showRateInfo(false);
    });
    infoButton.addEventListener('click', () => { pinned = !pinned; showRateInfo(pinned); });
    document.addEventListener('pointerdown', event => {
      if (!info.hidden && !info.contains(event.target) && !infoButton.contains(event.target)) showRateInfo(false);
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !info.hidden) showRateInfo(false);
    });
    infoButton.addEventListener('blur', event => { if (!info.contains(event.relatedTarget)) showRateInfo(false); });
    $('#recommendMode').addEventListener('change', () => {  clearRecommendation(); calculateRecommendations(); });
    $('#recommendTitle').addEventListener('click', () => {
      const index = Number($('#recommendTitle').dataset.cardIndex);
      if (!Number.isInteger(index)) return;
      switchTab('challenge'); selectGuess(index); window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('#copyRecommendCard').addEventListener('click', () => copyCardName(CARDS[Number($('#copyRecommendCard').dataset.cardIndex)]));
    $('#alternatives').addEventListener('click', (event) => {
      const copyButton = event.target.closest('[data-copy-card-index]');
      if (copyButton) { copyCardName(CARDS[Number(copyButton.dataset.copyCardIndex)]); return; }
      const button = event.target.closest('[data-recommend-index]');
      if (!button) return;
      switchTab('challenge');
      selectGuess(Number(button.dataset.recommendIndex));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    [['puzzleNumber', 'puzzle'], ['hintStock', 'hints'], ['challengeStock', 'challenges']].forEach(([id, key]) => {
      $(`#${id}`).addEventListener('change', (event) => {
        const value = Math.max(Number(event.target.min || 0), Number(event.target.value) || 0);
        pushUndo(); state[key] = Math.min(Number(event.target.max || Infinity), value); render();
      });
    });
    $('#poolMode').addEventListener('change', (event) => {
      pushUndo(); state.pool = event.target.value; render();
    });
    $('#candidateSearch').addEventListener('input', renderCandidates);
    $('#candidateKnownOnly').addEventListener('change', renderCandidates);
    $('.database-filters').addEventListener('change',(event)=>{if(event.target.matches('input[type="checkbox"]')){updateFilterCounts();renderCandidates();}});
    $('.database-filters').addEventListener('input',(event)=>{if(!event.target.matches('.filter-picker input[type="search"]'))return;const query=normalizeSearch(event.target.value);event.target.closest('.filter-picker').querySelectorAll('[data-filter-label]').forEach((label)=>{label.hidden=query&&!label.dataset.filterLabel.includes(query);});});
    $('.database-filters').addEventListener('click',(event)=>{const action=event.target.closest('[data-filter-action]');if(!action)return;const picker=action.closest('.filter-picker');const boxes=[...picker.querySelectorAll('[data-filter-label]:not([hidden]) input[type="checkbox"]')];boxes.forEach((box)=>{box.checked=action.dataset.filterAction==='all'?true:action.dataset.filterAction==='none'?false:!box.checked;});updateFilterCounts();renderCandidates();});
    $('#candidateSort').addEventListener('change', renderCandidates);
    $('#candidateTableView').addEventListener('click',()=>{$('#candidateTable').dataset.view='table';$('#candidateTableView').classList.add('is-active');$('#candidateGridView').classList.remove('is-active');renderCandidates();});
    $('#candidateGridView').addEventListener('click',()=>{$('#candidateTable').dataset.view='grid';$('#candidateGridView').classList.add('is-active');$('#candidateTableView').classList.remove('is-active');renderCandidates();});
    $('#candidateTable').addEventListener('click',(event)=>{const groupButton=event.target.closest('[data-group-index]');if(groupButton)openGroupDialog(Number(groupButton.dataset.groupIndex));});
    $('#clearDbFilters').addEventListener('click',()=>{$('#candidateSearch').value='';$('.database-filters').querySelectorAll('input[type="checkbox"]').forEach((input)=>{input.checked=false;});$('.database-filters').querySelectorAll('input[type="search"]').forEach((input)=>{input.value='';});updateFilterCounts();renderCandidates();});
    $('#openHistoryBtn').addEventListener('click', () => openHistoryArchive(false));
    $('#openHistoryArchiveBtn').addEventListener('click', () => openHistoryArchive(!$('#historyDialog .eyebrow').textContent.includes('上一次')));
    $('#historyCloseBtn').addEventListener('click', () => $('#historyDialog').close());
    $('#historyDoneBtn').addEventListener('click', () => $('#historyDialog').close());
    $('#groupDialogClose').addEventListener('click', () => $('#groupDialog').close());
    $('#groupDialogDone').addEventListener('click', () => $('#groupDialog').close());
    $('#groupDialogList').addEventListener('click', (event) => { const button=event.target.closest('[data-copy-name]'); if(button) copyCardName({name:button.dataset.copyName}); });
    $('#exportActivityBtn').addEventListener('click', exportActivity);
    $('#importActivityBtn').addEventListener('click', () => { $('#activityImportText').value=''; $('#importDialog').showModal(); });
    $('#importCloseBtn').addEventListener('click',()=>$('#importDialog').close());
    $('#importCancelBtn').addEventListener('click',()=>$('#importDialog').close());
    $('#activityImportFile').addEventListener('change',async(event)=>{const file=event.target.files?.[0];if(!file)return;try{$('#activityImportText').value=await file.text();toast(`已读取 ${file.name}，请点击“检查并导入”。`);}catch{toast('无法读取这个记录文件。');}});
    $('#importForm').addEventListener('submit',(event)=>{event.preventDefault();importActivity();});
    $('#clearArchiveBtn').addEventListener('click', () => {
      if (!confirm('清除当前窗口中保存的旧活动档案？当前活动记录仍会保留。')) return;
      const mode = testSession?.mode || 'activity';
      if (mode === 'activity') sessionStorage.setItem(SESSION_HISTORY_KEY, JSON.stringify(state.activityHistory || []));
      else sessionStorage.removeItem(MODE_SESSION_HISTORY_KEY);
      openHistoryArchive();
    });
    $('#themeSelect').addEventListener('change', (event) => {
      state.theme = event.target.value;
      localStorage.setItem('card-decoder-theme', state.theme);
      render();
    });
    $('#imageQualitySelect').addEventListener('change', (event) => {
      state.imageQuality = ['off', 'zh'].includes(event.target.value) ? event.target.value : 'off';
      localStorage.setItem('card-decoder-image-quality', state.imageQuality);
      saveState();
      refreshImageQuality();
      toast(state.imageQuality === 'zh' ? '已启用中文高清卡图；未缓存的资源包会按需下载。' : '已切换为轻量仿卡面信息卡。');
    });
    $('#undoBtn').addEventListener('click', () => {
      if (!undoStack.length) return;
      const historyWasOpen = $('#historyDialog').open;
      const showingPrevious = historyWasOpen && $('#historyDialog .eyebrow').textContent.includes('上一次');
      restoreUndoSnapshot(undoStack.pop());
      syncCurrentActivityHistory();
      render();
      if (historyWasOpen) openHistoryArchive(showingPrevious);
      toast('已撤销上一步。');
    });
    $('#resetPuzzleBtn').addEventListener('click', () => {
      if (!confirm('重置本题会清除本题线索、记录和得分，并返还本题消耗的提示和挑战次数。是否继续？')) return;
      pushUndo();
      // Only a reset refunds paid actions. Advancing also clears logs, but keeps the deductions.
      for (const log of state.logs) {
        if (log.type === 'challenge') state.challenges++;
        if (log.type === 'reveal' && log.source === 'hint') state.hints++;
      }
      state.totalScore = Math.max(0, state.totalScore - state.puzzleScore);
      if (isPremiumPuzzle()) state.premiumScore = Math.max(0, state.premiumScore - state.puzzleScore);
      else state.progressScore = Math.max(0, state.progressScore - state.puzzleScore);
      state.activityHistory = (state.activityHistory || []).filter((item) => item.puzzle !== state.puzzle || item.activityId !== state.activityId);
      clearPuzzle();
      syncCurrentActivityHistory();
      if (testSession) seedTestInitialReveal(testSession.initialField || 'random');
      render();
    });
    $('#resetEventBtn').addEventListener('click', () => {
      if (!confirm(`确定清除整个 ${state.config.puzzles} 题活动的本地记录吗？`)) return;
      pushUndo();
      removeActivityFromSession(state.activityId);
      const presetId = state.presetId;
      state = freshState(state.config);
      state.presetId = presetId;
      render();
    });
    $('#nextPuzzleBtn').addEventListener('click', () => {
      if (state.puzzle >= state.config.puzzles) { $('#solvedBanner').hidden = true; toast(`活动完成：高价值 ${state.premiumScore}，后段匹配 ${state.progressScore}。`); return; }
      pushUndo(); state.puzzle += 1; clearPuzzle();
      if (testSession) { testSession.targetIndex = randomWeightedIndex(state.pool); testSession.revealed = false; seedTestInitialReveal(testSession.initialField || 'random'); }
      render();
    });
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#activitySettingsBtn').addEventListener('click', () => { $('#settingsDialog').close(); $('#settingsRulesDialog').showModal(); });
    $('#imageCacheBtn').addEventListener('click', () => { $('#imageAutoDownload').checked = localStorage.getItem('card-decoder-image-auto-download') !== 'false'; $('#imageCacheDialog').showModal(); updateImageCacheStatus(); });
    $('#imageCacheCloseBtn').addEventListener('click', () => $('#imageCacheDialog').close());
    $('#imageCacheDoneBtn').addEventListener('click', () => $('#imageCacheDialog').close());
    $('#imageAutoDownload').addEventListener('change', (event) => { localStorage.setItem('card-decoder-image-auto-download', event.target.checked ? 'true' : 'false'); });
    $('#clearImageCacheBtn').addEventListener('click', clearImageCache);
    $('#activityDataBtn').addEventListener('click',()=>$('#activityDataDialog').showModal());
    $('#activityDataCloseBtn').addEventListener('click',()=>$('#activityDataDialog').close());
    $('#prominentExportBtn').addEventListener('click',exportActivity);
    $('#prominentImportBtn').addEventListener('click',()=>{$('#activityDataDialog').close();$('#activityImportText').value='';$('#importDialog').showModal();});
    $('#manualImportBtn').addEventListener('click',()=>{manualImportLines=[];$('#manualField').innerHTML=FIELDS.map((field)=>`<option value="${field.key}">${field.label}</option>`).join('');$('#manualPuzzle').max=state.config.puzzles;populateManualValue();renderManualImport();$('#manualImportDialog').showModal();});
    $('#manualImportCloseBtn').addEventListener('click',()=>$('#manualImportDialog').close());
    $('#manualImportCancelBtn').addEventListener('click',()=>$('#manualImportDialog').close());
    $('#manualAction').addEventListener('change',renderManualImport);
    $('#manualField').addEventListener('change',populateManualValue);
    $('#manualMatchFields').addEventListener('change',updateManualChallengeSpecials);
    $('#manualCardName').addEventListener('change',updateManualChallengeSpecials);
    $('#manualAddBtn').addEventListener('click',addManualRecord);
    $('#manualRecordList').addEventListener('click',(event)=>{const button=event.target.closest('[data-remove-manual]');if(!button)return;manualImportLines.splice(Number(button.dataset.removeManual),1);renderManualImport();});
    $('#manualImportForm').addEventListener('submit',(event)=>{event.preventDefault();applyManualRecords();});
    $('#settingsCloseBtn').addEventListener('click', () => $('#settingsDialog').close());
    $('#settingsRulesCloseBtn').addEventListener('click', () => $('#settingsRulesDialog').close());
    $('#settingsCancelBtn').addEventListener('click', () => $('#settingsRulesDialog').close());
    $('#presetSelect').addEventListener('change', () => {
      const preset = allPresets().find((item) => item.id === $('#presetSelect').value);
      if (preset) fillSettingsForm(preset.config);
    });
    $('#addMilestoneBtn').addEventListener('click', () => addMilestoneRow());
    $('#milestoneRows').addEventListener('click', (event) => {
      const button = event.target.closest('[data-remove-milestone]');
      if (button) button.closest('.milestone-row').remove();
    });
    $('#savePresetBtn').addEventListener('click', saveCustomPreset);
    $('#settingsForm').addEventListener('submit', (event) => { event.preventDefault(); applySettings(); });
    $('#testModeBtn').addEventListener('click', startTestMode);
    $('#gameModeBtn').addEventListener('click', startGameMode);
    $('#testSetupCloseBtn').addEventListener('click', () => $('#testSetupDialog').close());
    $('#testSetupCancelBtn').addEventListener('click', () => $('#testSetupDialog').close());
    $('#testTargetMode').addEventListener('change', () => { if ($('#testTargetMode').value === 'random') pendingTestTarget=null; renderTestTargetPicker(); });
    $('#testTargetSearch').addEventListener('input', () => { pendingTestTarget=null; renderTestTargetPicker(); showTestTargetResults(); });
    $('#testTargetResults').addEventListener('click', (event) => { const button=event.target.closest('[data-test-target-index]'); if(!button)return; pendingTestTarget=Number(button.dataset.testTargetIndex); $('#testTargetSearch').value=CARDS[pendingTestTarget].name; $('#testTargetResults').innerHTML=''; renderTestTargetPicker(); });
    $('#testSetupForm').addEventListener('submit', (event) => { event.preventDefault(); try{applyTestSetup();}catch(error){toast(error.message);} });
    $('#challengeCompareCloseBtn').addEventListener('click', () => $('#challengeCompareDialog').close());
    $('#challengeCompareDoneBtn').addEventListener('click', () => $('#challengeCompareDialog').close());
    $('#clearComparisonBtn').addEventListener('click', () => { comparisonCalculationToken+=1; comparisonIndices=[]; comparisonStrategyResults=new Map(); $('#comparisonProgress').hidden=true; $('#runStrategyComparisonBtn').disabled=false; renderComparisonList(); });
    $('#runStrategyComparisonBtn').addEventListener('click', runStrategyComparison);
    $('#compareCardSearch').addEventListener('input', showComparisonSearchResults);
    $('#compareCardResults').addEventListener('click', (event) => { const button=event.target.closest('[data-compare-card-index]'); if(!button)return; addComparisonCard(Number(button.dataset.compareCardIndex)); $('#compareCardSearch').value=''; $('#compareCardResults').hidden=true; runStrategyComparison(); });
    $('#comparisonList').addEventListener('click', (event) => { const button=event.target.closest('[data-remove-comparison]'); if(!button)return; comparisonCalculationToken+=1; const removed=Number(button.dataset.removeComparison); comparisonIndices=comparisonIndices.filter((index)=>index!==removed); comparisonStrategyResults.delete(removed); $('#comparisonProgress').hidden=true; $('#runStrategyComparisonBtn').disabled=false; renderComparisonList(); });
    $('#newTestTargetBtn').addEventListener('click', newTestTarget);
    $('#exitTestBtn').addEventListener('click', exitTestMode);
    $('#revealTargetBtn').addEventListener('click', revealSessionTarget);
    $('#autoJudgeBtn').addEventListener('click', autoJudgeChallenge);
    $('#simulationBtn').addEventListener('click', openSimulation);
    $('#faqBtn').addEventListener('click', () => $('#faqDialog').showModal());
    $('#faqCloseBtn').addEventListener('click', () => $('#faqDialog').close());
    $('#faqDoneBtn').addEventListener('click', () => $('#faqDialog').close());
    $('#changelogBtn').addEventListener('click', () => $('#changelogDialog').showModal());
    $('#changelogCloseBtn').addEventListener('click', () => $('#changelogDialog').close());
    $('#changelogDoneBtn').addEventListener('click', () => $('#changelogDialog').close());
    $('#simulationCloseBtn').addEventListener('click', () => $('#simulationDialog').close());
    $('#simulationCancelBtn').addEventListener('click', () => $('#simulationDialog').close());
    $('#hintStatisticsBtn').addEventListener('click', () => { renderHintStatistics(); $('#hintStatisticsDialog').showModal(); });
    $('#hintStatisticsCloseBtn').addEventListener('click', () => $('#hintStatisticsDialog').close());
    $('#hintStatisticsDoneBtn').addEventListener('click', () => $('#hintStatisticsDialog').close());
    $('#simulationForm').addEventListener('submit', (event) => { event.preventDefault(); runSimulation(); });
    $('#imageViewerClose').addEventListener('click', () => $('#imageViewerDialog').close());
    $('#imageViewerDialog').addEventListener('click', (event) => {
      if (event.target === $('#imageViewerDialog')) $('#imageViewerDialog').close();
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.search-block')) $('#searchResults').hidden = true;
      const image = event.target.closest('img[data-zoomable="true"]');
      if (image && !image.closest('#imageViewerDialog')) openImageViewer(image);
    });
  }

  function clearPuzzle() {
    state.puzzleScore = 0;
    state.known = {};
    state.matchedMask = 0;
    state.logs = [];
    state.initialUsed = false;
    state.solved = false;
    clearGuess();
  }

  function solverSummary() {
    return {
      puzzle: state.puzzle,
      hints: state.hints,
      challenges: state.challenges,
      totalScore: state.totalScore,
      premiumScore: state.premiumScore,
      progressScore: state.progressScore,
      premiumPuzzle: isPremiumPuzzle(),
      puzzleScore: state.puzzleScore,
      matchedFields: popcount(state.matchedMask),
      solved: state.solved,
      candidateCards: candidateMass(),
      candidateGroups: candidateCache.length,
      known: Object.fromEntries(Object.entries(state.known).map(([key, entry]) => [key, formatValue(key, entry.value)])),
    };
  }

  function recommendationSummary() {
    const best = lastRecommendations[0];
    if (!best) return null;
    return {
      action: lastAdvice?.recommendHint ? 'use_hint' : 'challenge',
      card: CARDS[best.index].name,
      expectedImmediatePoints: Number(best.points.toFixed(3)),
      solveProbability: Number(best.solve.toFixed(6)),
      informationBits: Number(best.info.toFixed(3)),
      hintInformationBits: lastAdvice ? Number(lastAdvice.entropy.toFixed(3)) : null,
    };
  }

  function registerWebMcpTools() {
    const context = document.modelContext;
    if (!context?.registerTool) return;
    const register = (tool) => Promise.resolve(context.registerTool(tool)).catch(() => {});
    void register({
      name: 'read_solver_state',
      title: '读取求解器状态',
      description: '读取当前题号、资源、得分、已知字段和候选数量，不修改页面状态。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, untrustedContentHint: false },
      execute() { return solverSummary(); },
    });
    void register({
      name: 'add_revealed_clue',
      title: '录入揭示字段',
      description: '把游戏中的初始揭示或提示结果录入当前题，并同步更新可见候选集。value 使用卡库中的数字编码。',
      inputSchema: {
        type: 'object',
        properties: {
          field: { type: 'string', enum: FIELDS.map((field) => field.key) },
          value: { type: 'number' },
          source: { type: 'string', enum: ['initial', 'hint'] },
        },
        required: ['field', 'value', 'source'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, untrustedContentHint: false },
      execute(input) { return applyReveal(input.field, input.value, input.source); },
    });
    void register({
      name: 'calculate_best_challenge',
      title: '计算最佳挑战',
      description: '按当前可见状态运行推荐算法，并返回建议先提示还是挑战，以及最佳挑战卡和期望指标。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, untrustedContentHint: false },
      async execute() {
        const result = await calculateRecommendations();
        if (!result) throw new Error('当前状态无法计算推荐。');
        return result;
      },
    });
  }

  bindEvents();
  render();
  if (state.pool === 'md') loadResourcePolicy();
  startWallpaperCycle();
  registerWebMcpTools();
})();
