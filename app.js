/**
 * GIFs Q-App — community library of searchable GIFs for Qortal chat.
 *
 * Each GIF is an IMAGE published under the uploader's own name, identifier
 * `gif-<id>`, with the search words in the QDN description. The official
 * name "GIFs" only holds the app itself and the moderation list.
 */
(function () {
  const APP_NAME = 'GIFs';
  const GIF_PREFIX = 'gif-';
  const REMOVED_ID = 'gifs_removed';
  const MOD_ID = 'gifs_moderation';
  const LIKES_ID = 'gifs_likes';
  const MAX_BYTES = 2 * 1024 * 1024;
  const BATCH_MAX = 20;
  const MIN_WORDS = 1;
  const MAX_WORDS = 8;
  const WORD_MAX = 20;
  const JUNK_WORDS = new Set([
    'a',
    'an',
    'the',
    'of',
    'and',
    'or',
    'to',
    'in',
    'on',
    'at',
    'for',
    'with',
    'from',
    'by',
    'is',
    'it',
    'this',
    'that',
    'img',
    'image',
    'images',
    'gif',
    'gifs',
    'video',
    'pic',
    'picture',
    'photo',
    'download',
    'untitled',
    'screenshot',
    'screen',
    'shot',
    'file',
    'new',
    'copy',
    'final',
    'edited',
    'export',
    'sticker',
    'media',
    'www',
    'http',
    'https',
    'com',
    'net',
    'org',
    'src',
    'dsc',
    'dcim',
    'whatsapp',
    'telegram',
    'tenor',
    'giphy',
    'imgur',
  ]);
  const KNOWN_WORDS = new Set([
    'happy',
    'sad',
    'angry',
    'love',
    'laugh',
    'laughing',
    'lol',
    'cry',
    'crying',
    'smile',
    'smiling',
    'dance',
    'dancing',
    'birthday',
    'party',
    'congrats',
    'congratulations',
    'yes',
    'no',
    'wow',
    'wait',
    'hello',
    'hi',
    'bye',
    'thanks',
    'thank',
    'sorry',
    'shocked',
    'surprised',
    'confused',
    'tired',
    'sleep',
    'sleeping',
    'wave',
    'waving',
    'clap',
    'clapping',
    'ok',
    'cool',
    'fire',
    'heart',
    'kiss',
    'hug',
    'wink',
    'funny',
    'cute',
    'cat',
    'dog',
    'react',
    'vibe',
    'mood',
    'celebrate',
    'win',
    'lose',
    'fail',
    'success',
    'omg',
    'bruh',
    'dead',
    'thinking',
    'working',
    'typing',
    'nod',
    'nodding',
    'nope',
    'yep',
    'please',
    'help',
    'wow',
    'excited',
    'scared',
    'nervous',
    'awkward',
    'cringe',
    'based',
    'rage',
    'mad',
    'joy',
    'pride',
    'proud',
    'facepalm',
    'eyeroll',
    'shrug',
    'thumbs',
    'thumbsup',
    'thumbsdown',
    'good',
    'bad',
    'great',
    'nice',
    'perfect',
    'done',
    'later',
    'soon',
    'now',
    'run',
    'running',
    'walk',
    'eat',
    'drink',
    'coffee',
    'tea',
    'work',
    'office',
    'meeting',
    'zoom',
    'chat',
    'text',
    'phone',
    'call',
    'money',
    'rich',
    'broke',
    'food',
    'hungry',
    'christmas',
    'halloween',
    'easter',
    'wedding',
    'baby',
    'kid',
    'friend',
    'family',
    'morning',
    'night',
    'weekend',
    'monday',
    'friday',
  ]);

  const state = {
    tab: 'library',
    query: '',
    catalog: [],
    items: [],
    activeTag: '',
    mine: [],
    editing: null,
    loading: false,
    error: '',
    notice: '',
    account: null,
    names: [],
    publishName: '',
    batch: [],
    preparing: false,
    publishing: false,
    selected: null,
    moderation: { blockedNames: [], blockedAddresses: [], hidden: [] },
    removedByName: {},
    likes: {},
    likeBusy: '',
    blockName: '',
    layout: 'mobile',
    theme: 'dark',
    whichUi: '',
  };

  const $app = document.getElementById('app');
  let batchSeq = 0;

  /**
   * Official Q-App API (Qortal/qortal Q-Apps.md + q-apps.js):
   * Core injects `qortalRequest` into the rendered page. Call that name
   * directly. Do not read `parent.qortalRequest` — the iframe origin is
   * the node (https://127.0.0.1:12391) and that property access is blocked.
   *
   * The inject is a script-scope `const`, so `window.qortalRequest` is often
   * undefined even when the function exists. If the inject is late/missing,
   * fall back to the same parent postMessage q-apps.js uses (requestedHandler: UI).
   */
  function injectedRequest() {
    try {
      if (typeof qortalRequest === 'function') return qortalRequest;
    } catch {
      /* TDZ / not injected yet */
    }
    if (typeof window.qortalRequest === 'function') return window.qortalRequest;
    return null;
  }

  function qr(request) {
    const fn = injectedRequest();
    if (fn) {
      return Promise.resolve(fn(request)).catch((error) => {
        throw wrapRequestError(error);
      });
    }

    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = ({ data }) => {
        channel.port1.close();
        if (data?.error) {
          reject(wrapRequestError(data.error));
          return;
        }
        resolve(data?.result);
      };
      try {
        window.parent.postMessage(
          Object.assign({}, request, { requestedHandler: 'UI' }),
          '*',
          [channel.port2]
        );
      } catch (error) {
        reject(error);
      }
    });
  }

  function waitForBridge() {
    if (injectedRequest()) return Promise.resolve();
    return new Promise((resolve) => {
      const start = Date.now();
      const tick = () => {
        if (injectedRequest() || Date.now() - start > 4000) {
          resolve();
          return;
        }
        window.setTimeout(tick, 50);
      };
      tick();
    });
  }

  function readTheme() {
    try {
      if (typeof _qdnTheme === 'string' && _qdnTheme) return _qdnTheme;
    } catch {
      /* not injected */
    }
    const q = new URLSearchParams(location.search).get('theme');
    return q === 'light' ? 'light' : 'dark';
  }

  function detectLayout() {
    const ua = navigator.userAgent || '';
    if (state.whichUi === 'HUB_ELECTRON' || /Electron/i.test(ua)) return 'hub';
    if (/Android|iPhone|iPad/i.test(ua) && /wv|Version\/\d+\.\d+ Mobile/i.test(ua)) {
      return 'mobile';
    }
    if (window.matchMedia('(max-width: 800px)').matches) return 'mobile';
    if (
      window.matchMedia('(pointer: coarse)').matches &&
      window.matchMedia('(max-width: 980px)').matches
    ) {
      return 'mobile';
    }
    return 'hub';
  }

  function applyChrome() {
    state.theme = readTheme();
    state.layout = detectLayout();
    document.documentElement.dataset.theme = state.theme;
    document.body.classList.toggle('ui-mobile', state.layout === 'mobile');
    document.body.classList.toggle('ui-hub', state.layout === 'hub');
  }

  function isHub() {
    return state.layout === 'hub';
  }

  function encodeSeg(value) {
    return encodeURIComponent(String(value || ''));
  }

  function gifUrl(name, identifier) {
    return `/arbitrary/IMAGE/${encodeSeg(name)}/${encodeSeg(identifier)}`;
  }

  function avatarUrl(name) {
    return `/arbitrary/THUMBNAIL/${encodeSeg(name)}/qortal_avatar?async=true`;
  }

  function itemKey(name, identifier) {
    return `${name}::${identifier}`;
  }

  function likeAsName() {
    return (
      state.names.find((name) => name.toLowerCase() !== APP_NAME.toLowerCase()) ||
      state.names[0] ||
      ''
    );
  }

  function likesFor(item) {
    return (
      state.likes[itemKey(item.name, item.identifier)] || {
        count: 0,
        names: [],
      }
    );
  }

  function iLiked(item) {
    const names = likesFor(item).names;
    return state.names.some((mine) =>
      names.some((name) => name.toLowerCase() === mine.toLowerCase())
    );
  }

  function sortByHearts(items) {
    return items.slice().sort((a, b) => {
      const diff = likesFor(b).count - likesFor(a).count;
      if (diff) return diff;
      return (b.created || 0) - (a.created || 0);
    });
  }

  function randomId() {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    return (
      GIF_PREFIX +
      Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    );
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function wrapRequestError(err) {
    if (err instanceof Error) {
      const nested = err.error?.unsuccessfulPublishes || err.unsuccessfulPublishes;
      if (!err.unsuccessfulPublishes && Array.isArray(nested)) {
        err.unsuccessfulPublishes = nested;
      }
      return err;
    }
    const nested = err && typeof err === 'object' ? err.error : null;
    const message =
      (typeof err?.message === 'string' && err.message) ||
      (typeof nested === 'string' && nested) ||
      (typeof err?.error === 'string' && err.error) ||
      'Request failed';
    const wrapped = new Error(message);
    const unsuccessful =
      err?.unsuccessfulPublishes ||
      nested?.unsuccessfulPublishes ||
      err?.failedPublishes;
    if (Array.isArray(unsuccessful)) {
      wrapped.unsuccessfulPublishes = unsuccessful;
    }
    return wrapped;
  }

  function formatError(error) {
    return error?.message || String(error || 'Something went wrong');
  }

  function unsuccessfulPublishes(error) {
    const list =
      error?.unsuccessfulPublishes ||
      error?.error?.unsuccessfulPublishes ||
      error?.failedPublishes;
    return Array.isArray(list) ? list : [];
  }

  function isUserDeclined(error) {
    return /declin/i.test(formatError(error));
  }

  function isUnsupportedMultiple(error) {
    return /unknown action|not supported|unrecognised action|unrecognized action|invalid action/i.test(
      formatError(error)
    );
  }

  function formatBytes(n) {
    if (typeof window.formatGifBytes === 'function') return window.formatGifBytes(n);
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function isGifFile(file) {
    if (!file) return false;
    const type = String(file.type || '').toLowerCase();
    const name = String(file.name || '').toLowerCase();
    return type === 'image/gif' || name.endsWith('.gif');
  }

  function isVideoFile(file) {
    if (!file) return false;
    const type = String(file.type || '').toLowerCase();
    const name = String(file.name || '').toLowerCase();
    return (
      type === 'video/mp4' ||
      type === 'video/quicktime' ||
      type === 'video/webm' ||
      name.endsWith('.mp4') ||
      name.endsWith('.m4v') ||
      name.endsWith('.mov') ||
      name.endsWith('.webm')
    );
  }

  function isGifOrVideo(file) {
    return isGifFile(file) || isVideoFile(file);
  }

  function cleanWord(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, WORD_MAX);
  }

  function isUsefulWord(word) {
    if (!word || word.length < 2) return false;
    if (/^\d+$/.test(word)) return false;
    if (JUNK_WORDS.has(word)) return false;
    return true;
  }

  function wordsFromText(text) {
    return String(text || '')
      .split(/[\s,;|/]+/)
      .map(cleanWord)
      .filter(isUsefulWord);
  }

  function wordsFromFilename(name) {
    let base = String(name || '').replace(/\.[a-z0-9]+$/i, '');
    base = base.replace(/([a-z])([A-Z])/g, '$1 $2');
    base = base.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
    const raw = base
      .split(/[^a-zA-Z0-9]+/)
      .map(cleanWord)
      .filter(isUsefulWord);
    const known = [];
    const extra = [];
    raw.forEach((word) => {
      if (KNOWN_WORDS.has(word)) known.push(word);
      else extra.push(word);
    });
    return [...new Set(known.concat(extra))].slice(0, MAX_WORDS);
  }

  function mergeWords(current, incoming) {
    return [...new Set([].concat(incoming || [], current || []))]
      .map(cleanWord)
      .filter(isUsefulWord)
      .slice(0, MAX_WORDS);
  }

  function addWordTo(item, value) {
    const word = cleanWord(value);
    if (!item || !isUsefulWord(word)) return false;
    if (item.words.includes(word)) {
      item.wordDraft = '';
      return true;
    }
    if (item.words.length >= MAX_WORDS) return false;
    item.words.push(word);
    item.wordDraft = '';
    return true;
  }

  function findBatch(id) {
    return state.batch.find((item) => item.id === id);
  }

  function revokeBatch(item) {
    if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
    item.previewUrl = '';
  }

  function readyBatchItems() {
    return state.batch.filter(
      (item) =>
        item.status === 'ready' &&
        item.file &&
        item.words.map(cleanWord).filter(isUsefulWord).length >= MIN_WORDS
    );
  }

  function isModerator() {
    return state.names.some(
      (name) => name.toLowerCase() === APP_NAME.toLowerCase()
    );
  }

  function isOwner(item) {
    const name = String(item?.name || '').toLowerCase();
    return state.names.some((mine) => mine.toLowerCase() === name);
  }

  function embedLink(item) {
    const name = encodeURIComponent(item.name || '');
    const identifier = encodeURIComponent(item.identifier || '');
    const ts = item.created || Date.now();
    return `qortal://use-embed/IMAGE?name=${name}&identifier=${identifier}&service=IMAGE&mimeType=image%2Fgif&timestamp=${ts}`;
  }

  function gridColumnCount() {
    const width = window.innerWidth || 400;
    if (isHub()) {
      if (width >= 1100) return 5;
      if (width >= 860) return 4;
      return 3;
    }
    return 3;
  }

  function filterCatalog(items, query, tag) {
    const words = String(query || '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const needle = String(tag || '').toLowerCase();
    return items.filter((item) => {
      const tags = wordsFromText(item.description);
      if (needle && !tags.includes(needle)) return false;
      if (!words.length) return true;
      const hay = `${item.description || ''} ${item.name} ${tags.join(' ')}`.toLowerCase();
      return words.every((word) => hay.includes(word));
    });
  }

  function gifTagCounts(items, limit) {
    const counts = new Map();
    (items || []).forEach((item) => {
      wordsFromText(item.description).forEach((tag) => {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      });
    });
    return [...counts.entries()]
      .map(([tag, count]) => ({ count, tag }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, limit || 16);
  }

  function applyLibraryFilter() {
    state.items = sortByHearts(
      filterCatalog(state.catalog, state.query, state.activeTag)
    );
    const host = $app.querySelector('#library-results');
    if (!host) {
      render();
      return;
    }
    host.innerHTML = renderLibraryResults();
    bindLibraryResults(host);
    syncCategoryChips();
  }

  function isHidden(item) {
    const name = String(item.name || '').toLowerCase();
    if (state.moderation.blockedNames.some((n) => n.toLowerCase() === name)) {
      return true;
    }
    if (
      item.address &&
      state.moderation.blockedAddresses.includes(item.address)
    ) {
      return true;
    }
    if (
      state.moderation.hidden.some(
        (row) =>
          row.name === item.name && row.identifier === item.identifier
      )
    ) {
      return true;
    }
    const removed = state.removedByName[item.name] || [];
    return removed.includes(item.identifier);
  }

  function descriptionOf(row) {
    return (
      row?.metadata?.description ||
      row?.description ||
      row?.metadata?.title ||
      row?.title ||
      row?.filename ||
      ''
    );
  }

  function renderAvatar(name) {
    const letter = String(name || '?').trim().charAt(0).toUpperCase() || '?';
    return `
      <div class="tile-avatar" title="${escapeHtml(name)}">
        <span class="tile-letter">${escapeHtml(letter)}</span>
        <img class="avatar-img" alt="" src="${avatarUrl(name)}" />
        <span class="who-tip">${escapeHtml(name)}</span>
      </div>
    `;
  }

  function renderHeart(item) {
    const info = likesFor(item);
    const liked = iLiked(item);
    const count = info.count;
    const who =
      info.names.length > 0
        ? info.names.slice(0, 8).join(', ') +
          (info.names.length > 8 ? ` +${info.names.length - 8}` : '')
        : 'No likes yet';
    return `
      <button type="button" class="heart ${liked ? 'on' : ''}" data-like="${escapeHtml(item.name)}::${escapeHtml(item.identifier)}" aria-label="${liked ? 'Unlike' : 'Like'}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.72-4.2-9.4-8.35C.4 9.1 1.7 5.2 5.35 4.15 7.4 3.55 9.35 4.4 12 7.15 14.65 4.4 16.6 3.55 18.65 4.15 22.3 5.2 23.6 9.1 21.4 12.65 18.72 16.8 12 21 12 21z"/></svg>
        <span class="heart-count">${count}</span>
        <span class="likers-tip">${escapeHtml(who)}</span>
      </button>
    `;
  }

  function renderWordChips(text) {
    const words = wordsFromText(text);
    if (!words.length) return `<div class="tile-desc">GIF</div>`;
    return `<div class="chips">${words
      .map((word) => `<span class="chip">${escapeHtml(word)}</span>`)
      .join('')}</div>`;
  }

  async function ensureAccount() {
    if (state.account && state.names.length) return;
    const account = await qr({ action: 'GET_USER_ACCOUNT' });
    state.account = account || null;
    const address = account?.address;
    if (!address) throw new Error('Could not read your account.');

    let names = [];
    try {
      const rows = await qr({
        action: 'GET_ACCOUNT_NAMES',
        address,
      });
      names = (rows || [])
        .map((row) => row?.name)
        .filter(Boolean);
    } catch {
      names = [];
    }
    if (!names.length) {
      try {
        const primary = await qr({
          action: 'GET_PRIMARY_NAME',
          address,
        });
        if (typeof primary === 'string' && primary) names = [primary];
        else if (primary?.name) names = [primary.name];
      } catch {
        /* no name */
      }
    }
    state.names = names;
    if (!state.publishName) {
      state.publishName =
        names.find((name) => name.toLowerCase() === APP_NAME.toLowerCase()) ||
        names[0] ||
        '';
    }
  }

  async function searchGifs() {
    const rows = await qr({
      action: 'SEARCH_QDN_RESOURCES',
      service: 'IMAGE',
      identifier: GIF_PREFIX,
      prefix: true,
      mode: 'ALL',
      includeMetadata: true,
      limit: 100,
      reverse: true,
      excludeBlocked: true,
    });
    return (Array.isArray(rows) ? rows : [])
      .filter((row) => String(row?.identifier || '').startsWith(GIF_PREFIX))
      .map((row) => ({
        name: row.name,
        identifier: row.identifier,
        service: row.service || 'IMAGE',
        description: descriptionOf(row),
        size: row.size || 0,
        created: row.created || 0,
      }));
  }

  async function fetchJson(service, name, identifier) {
    try {
      const data = await qr({
        action: 'FETCH_QDN_RESOURCE',
        service,
        name,
        identifier,
      });
      if (data == null) return null;
      if (typeof data === 'string') return JSON.parse(data);
      if (typeof data === 'object') return data;
    } catch {
      /* fall through to the node */
    }
    try {
      const response = await fetch(
        `/arbitrary/${service}/${encodeSeg(name)}/${encodeSeg(identifier)}`
      );
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  async function loadModeration() {
    const data = await fetchJson('DOCUMENT', APP_NAME, MOD_ID);
    state.moderation = {
      blockedNames: data?.blockedNames || [],
      blockedAddresses: data?.blockedAddresses || [],
      hidden: data?.hidden || [],
    };
  }

  async function loadRemovedLists(items) {
    const names = [...new Set(items.map((item) => item.name).filter(Boolean))];
    const map = {};
    await Promise.all(
      names.map(async (name) => {
        const data = await fetchJson('DOCUMENT', name, REMOVED_ID);
        map[name] = Array.isArray(data?.identifiers) ? data.identifiers : [];
      })
    );
    state.removedByName = map;
  }

  function emptyLikes() {
    return { count: 0, names: [] };
  }

  async function loadLikes() {
    const map = {};
    let rows = [];
    try {
      rows = await qr({
        action: 'SEARCH_QDN_RESOURCES',
        service: 'DOCUMENT',
        identifier: LIKES_ID,
        mode: 'ALL',
        limit: 80,
        reverse: true,
      });
    } catch {
      rows = [];
    }
    const docs = Array.isArray(rows) ? rows : [];
    await Promise.all(
      docs.map(async (row) => {
        const liker = row?.name;
        if (!liker) return;
        const data = await fetchJson('DOCUMENT', liker, LIKES_ID);
        const likes = Array.isArray(data?.likes) ? data.likes : [];
        likes.forEach((like) => {
          if (!like?.name || !like?.identifier) return;
          const key = itemKey(like.name, like.identifier);
          if (!map[key]) map[key] = emptyLikes();
          if (
            !map[key].names.some(
              (name) => name.toLowerCase() === liker.toLowerCase()
            )
          ) {
            map[key].names.push(liker);
            map[key].count += 1;
          }
        });
      })
    );
    state.likes = map;
  }

  function setLikeLocal(item, liked, liker) {
    const key = itemKey(item.name, item.identifier);
    const current = state.likes[key] || emptyLikes();
    const names = current.names.filter(
      (name) => name.toLowerCase() !== liker.toLowerCase()
    );
    if (liked) names.push(liker);
    state.likes[key] = { names, count: names.length };
  }

  async function toggleLike(item) {
    const key = itemKey(item.name, item.identifier);
    if (state.likeBusy === key) return;
    state.likeBusy = key;
    try {
      await ensureAccount();
      const liker = likeAsName();
      if (!liker) throw new Error('You need a Qortal name to like GIFs.');
      const liked = !iLiked(item);
      setLikeLocal(item, liked, liker);
      state.items = sortByHearts(state.items);
      render();
      const current = (await fetchJson('DOCUMENT', liker, LIKES_ID)) || {};
      let likes = Array.isArray(current.likes) ? current.likes.slice() : [];
      likes = likes.filter(
        (row) =>
          !(row.name === item.name && row.identifier === item.identifier)
      );
      if (liked) {
        likes.push({ name: item.name, identifier: item.identifier });
      }
      await publishJson(
        LIKES_ID,
        { likes, updatedAt: Date.now() },
        liker
      );
    } catch (error) {
      state.error = formatError(error);
      await loadLikes().catch(() => {});
      state.items = sortByHearts(state.items);
      render();
    } finally {
      state.likeBusy = '';
    }
  }

  async function refreshLibrary() {
    const hadCatalog = state.catalog.length > 0;
    const searchFocused = document.activeElement?.id === 'search';
    const caret = searchFocused
      ? document.activeElement.selectionStart
      : null;
    if (!hadCatalog) {
      state.loading = true;
      state.error = '';
      render();
    }
    try {
      await loadModeration().catch(() => {});
      const items = await searchGifs();
      await Promise.all([
        loadRemovedLists(items).catch(() => {}),
        loadLikes().catch(() => {}),
      ]);
      state.catalog = items.filter((item) => !isHidden(item));
      state.items = sortByHearts(
        filterCatalog(state.catalog, state.query, state.activeTag)
      );
      await ensureAccount().catch(() => {});
    } catch (error) {
      state.error = formatError(error);
      if (!hadCatalog) {
        state.catalog = [];
        state.items = [];
      }
    } finally {
      state.loading = false;
      if (hadCatalog && $app.querySelector('#library-results')) {
        applyLibraryFilter();
      } else {
        render();
      }
      if (searchFocused) {
        const next = document.getElementById('search');
        if (next) {
          next.focus();
          if (caret != null) {
            try {
              next.setSelectionRange(caret, caret);
            } catch {
              /* ignore */
            }
          }
        }
      }
    }
  }

  async function refreshMine() {
    state.loading = true;
    state.error = '';
    render();
    try {
      await ensureAccount();
      if (!state.publishName) {
        state.mine = [];
        state.error = 'You need a Qortal name to publish GIFs.';
        return;
      }
      const rows = await qr({
        action: 'SEARCH_QDN_RESOURCES',
        service: 'IMAGE',
        name: state.publishName,
        identifier: GIF_PREFIX,
        prefix: true,
        exactMatchNames: true,
        mode: 'ALL',
        includeMetadata: true,
        limit: 80,
        reverse: true,
      });
      const mine = (Array.isArray(rows) ? rows : []).map((row) => ({
        name: row.name,
        identifier: row.identifier,
        description: descriptionOf(row),
      }));
      await loadRemovedLists(mine).catch(() => {});
      state.mine = mine.filter((item) => !isHidden(item));
    } catch (error) {
      state.error = formatError(error);
      state.mine = [];
    } finally {
      state.loading = false;
      render();
    }
  }

  async function publishJson(identifier, payload, name) {
    const json = JSON.stringify(payload);
    const data64 = btoa(unescape(encodeURIComponent(json)));
    await qr({
      action: 'PUBLISH_QDN_RESOURCE',
      service: 'DOCUMENT',
      identifier,
      name: name || undefined,
      data64,
      title: identifier,
      filename: `${identifier}.json`,
    });
  }

  function handleChosenFiles(fileList) {
    if (state.publishing) return;
    const files = Array.from(fileList || []).filter(isGifOrVideo);
    if (!files.length) {
      state.error = 'Please choose GIF or short MP4 files.';
      render();
      return;
    }
    const room = BATCH_MAX - state.batch.length;
    if (room <= 0) {
      state.error = 'You can add up to ' + BATCH_MAX + ' files at a time.';
      render();
      return;
    }
    const take = files.slice(0, room);
    if (take.length < files.length) {
      state.error = 'Added ' + take.length + ' files. Max is ' + BATCH_MAX + '.';
    } else {
      state.error = '';
    }
    state.notice = '';
    take.forEach((file) => {
      batchSeq += 1;
      state.batch.push({
        id: 'b' + batchSeq,
        sourceName: file.name,
        source: file,
        file: null,
        previewUrl: '',
        words: wordsFromFilename(file.name),
        wordDraft: '',
        status: 'queued',
        progress: 0,
        note: 'Waiting…',
        error: '',
      });
    });
    render();
    prepareNext();
  }

  async function prepareNext() {
    if (state.preparing) return;
    const next = state.batch.find((item) => item.status === 'queued');
    if (!next) return;
    if (typeof window.compressGifFile !== 'function') {
      next.status = 'error';
      next.error = 'Compressor failed to load.';
      render();
      return;
    }
    state.preparing = true;
    next.status = 'working';
    next.progress = 0.04;
    next.note = isVideoFile(next.source) ? 'Reading clip…' : 'Reading GIF…';
    render();
    try {
      const result = await window.compressGifFile(next.source, {
        maxBytes: MAX_BYTES,
        onProgress: (p, note) => {
          next.progress = p;
          next.note = note || '';
          const bar = document.querySelector(
            '[data-prep-bar="' + next.id + '"]'
          );
          const label = document.querySelector(
            '[data-prep-note="' + next.id + '"]'
          );
          if (bar) bar.style.width = Math.round(p * 100) + '%';
          if (label) label.textContent = note || '';
        },
      });
      if (!state.batch.includes(next)) return;
      next.file = result.file;
      next.previewUrl = URL.createObjectURL(result.file);
      next.note = result.note;
      next.progress = 1;
      next.status = 'ready';
    } catch (error) {
      if (!state.batch.includes(next)) return;
      next.status = 'error';
      next.error = formatError(error);
      next.note = '';
    } finally {
      state.preparing = false;
      render();
      prepareNext();
    }
  }

  function dropBatchItem(id) {
    const index = state.batch.findIndex((item) => item.id === id);
    if (index < 0) return;
    revokeBatch(state.batch[index]);
    state.batch.splice(index, 1);
    render();
  }

  function resourceFromItem(item) {
    const words = item.words.map(cleanWord).filter(isUsefulWord);
    const description = words.join(' ');
    const identifier = item.publishId || randomId();
    item.publishId = identifier;
    return {
      service: 'IMAGE',
      name: state.publishName,
      identifier,
      file: item.file,
      filename: item.file.name || `${identifier}.gif`,
      title: description.slice(0, 80),
      description,
    };
  }

  function markBatchPublishResult(ready, failedRows) {
    const failedIds = new Set(
      (failedRows || []).map((row) => String(row?.identifier || ''))
    );
    ready.forEach((item) => {
      if (!state.batch.includes(item)) return;
      const row = (failedRows || []).find(
        (entry) => String(entry?.identifier || '') === item.publishId
      );
      if (failedIds.has(item.publishId)) {
        item.status = 'error';
        item.error = row?.reason || 'Publish failed';
        item.note = '';
      } else {
        item.status = 'done';
        item.note = 'Published';
      }
    });
  }

  function resetPublishingItems(ready, error) {
    ready.forEach((item) => {
      if (item.status !== 'publishing') return;
      item.status = 'ready';
      item.error = '';
      item.note = error ? '' : item.note;
    });
  }

  async function publishBatchSequential(ready) {
    for (let i = 0; i < ready.length; i++) {
      const item = ready[i];
      if (!state.batch.includes(item) || item.status === 'done') continue;
      item.status = 'publishing';
      item.note = 'Publishing ' + (i + 1) + ' of ' + ready.length + '…';
      render();
      try {
        await qr({
          action: 'PUBLISH_QDN_RESOURCE',
          ...resourceFromItem(item),
        });
        item.status = 'done';
        item.note = 'Published';
      } catch (error) {
        if (isUserDeclined(error)) {
          resetPublishingItems(ready, error);
          throw error;
        }
        item.status = 'error';
        item.error = formatError(error);
        item.note = '';
      }
    }
  }

  async function publishBatch() {
    if (state.publishing) return;
    const ready = readyBatchItems();
    const missingWords = state.batch.filter(
      (item) =>
        item.status === 'ready' &&
        item.words.map(cleanWord).filter(isUsefulWord).length < MIN_WORDS
    );
    if (!ready.length) {
      state.error = missingWords.length
        ? 'Add at least one word to each GIF before publishing.'
        : 'Nothing ready to publish yet.';
      render();
      return;
    }
    try {
      await ensureAccount();
    } catch (error) {
      state.error = formatError(error);
      render();
      return;
    }
    if (!state.publishName) {
      state.error = 'You need a Qortal name to add GIFs.';
      render();
      return;
    }

    state.publishing = true;
    state.error = '';
    state.notice = '';
    ready.forEach((item) => {
      item.status = 'publishing';
      item.error = '';
      item.note =
        ready.length > 1 ? 'Waiting for batch approval…' : 'Publishing…';
    });
    render();

    try {
      if (ready.length === 1) {
        await qr({
          action: 'PUBLISH_QDN_RESOURCE',
          ...resourceFromItem(ready[0]),
        });
        ready[0].status = 'done';
        ready[0].note = 'Published';
      } else {
        const resources = ready.map(resourceFromItem);
        try {
          const result = await qr({
            action: 'PUBLISH_MULTIPLE_QDN_RESOURCES',
            resources,
          });
          markBatchPublishResult(ready, unsuccessfulPublishes(result));
        } catch (error) {
          const failed = unsuccessfulPublishes(error);
          if (failed.length) {
            markBatchPublishResult(ready, failed);
          } else if (isUnsupportedMultiple(error)) {
            await publishBatchSequential(ready);
          } else {
            resetPublishingItems(ready, error);
            throw error;
          }
        }
      }
    } catch (error) {
      state.error = formatError(error);
    } finally {
      const ok = ready.filter((item) => item.status === 'done').length;
      const fail = ready.filter((item) => item.status === 'error').length;
      state.batch.forEach((item) => {
        if (item.status === 'done') revokeBatch(item);
      });
      state.batch = state.batch.filter((item) => item.status !== 'done');
      state.publishing = false;
      if (ok || fail) {
        state.notice =
          ok +
          (ok === 1 ? ' GIF published' : ' GIFs published') +
          (fail ? ', ' + fail + ' failed' : '') +
          (state.batch.length
            ? '. Finish the rest and publish again.'
            : '. They will show in the library once QDN has them.');
      }
      render();
    }
  }

  async function removeMine(item) {
    try {
      await ensureAccount();
      const current = state.removedByName[item.name] || [];
      const identifiers = [...new Set([...current, item.identifier])];
      await publishJson(
        REMOVED_ID,
        { identifiers, updatedAt: Date.now() },
        item.name
      );
      state.removedByName[item.name] = identifiers;
      state.mine = state.mine.filter(
        (row) => row.identifier !== item.identifier
      );
      state.notice = 'Removed from the library.';
      state.catalog = state.catalog.filter(
        (row) =>
          !(row.name === item.name && row.identifier === item.identifier)
      );
      state.items = state.items.filter(
        (row) =>
          !(row.name === item.name && row.identifier === item.identifier)
      );
      if (
        state.editing &&
        state.editing.name === item.name &&
        state.editing.identifier === item.identifier
      ) {
        closeEdit();
        return;
      }
    } catch (error) {
      state.error = formatError(error);
    }
    render();
  }

  function findAnyItem(name, identifier) {
    const match = (row) =>
      row && row.name === name && row.identifier === identifier;
    return (
      state.items.find(match) ||
      state.catalog.find(match) ||
      state.mine.find(match) ||
      (match(state.selected) ? state.selected : null)
    );
  }

  async function copyEmbed(item, button) {
    const link = embedLink(item);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(link);
      } else {
        const ta = document.createElement('textarea');
        ta.value = link;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      if (button) {
        button.classList.add('is-copied');
        button.setAttribute('aria-label', 'Copied');
        button.innerHTML = icon('check');
        window.setTimeout(() => {
          button.classList.remove('is-copied');
          button.setAttribute('aria-label', 'Copy embed link');
          button.innerHTML = icon('copy');
        }, 1600);
      }
    } catch {
      state.error = 'Could not copy the embed link.';
      render();
    }
  }

  function closeEdit() {
    if (state.editing?.localPreview && state.editing.previewUrl) {
      URL.revokeObjectURL(state.editing.previewUrl);
    }
    state.editing = null;
    render();
  }

  function openEdit(item) {
    if (!item || !isOwner(item)) return;
    if (state.editing?.localPreview && state.editing.previewUrl) {
      URL.revokeObjectURL(state.editing.previewUrl);
    }
    state.selected = null;
    state.editing = {
      name: item.name,
      identifier: item.identifier,
      created: item.created || 0,
      words: wordsFromText(item.description),
      wordDraft: '',
      file: null,
      previewUrl: gifUrl(item.name, item.identifier),
      localPreview: false,
      status: 'idle',
      progress: 0,
      note: '',
      error: '',
      saving: false,
    };
    render();
  }

  async function replaceEditFile(file) {
    const editing = state.editing;
    if (!editing || editing.saving || !isGifOrVideo(file)) return;
    if (typeof window.compressGifFile !== 'function') {
      editing.error = 'Compressor failed to load.';
      render();
      return;
    }
    editing.status = 'working';
    editing.progress = 0.04;
    editing.note = isVideoFile(file) ? 'Reading clip…' : 'Reading GIF…';
    editing.error = '';
    render();
    try {
      const result = await window.compressGifFile(file, {
        maxBytes: MAX_BYTES,
        onProgress: (p, note) => {
          editing.progress = p;
          editing.note = note || '';
          const bar = document.querySelector('[data-edit-bar]');
          const label = document.querySelector('[data-edit-note]');
          if (bar) bar.style.width = Math.round(p * 100) + '%';
          if (label) label.textContent = note || '';
        },
      });
      if (state.editing !== editing) return;
      if (editing.localPreview) URL.revokeObjectURL(editing.previewUrl);
      editing.file = result.file;
      editing.previewUrl = URL.createObjectURL(result.file);
      editing.localPreview = true;
      editing.status = 'idle';
      editing.note = result.note;
      editing.progress = 1;
      if (!editing.words.length) {
        editing.words = wordsFromFilename(file.name);
      }
    } catch (error) {
      if (state.editing !== editing) return;
      editing.status = 'idle';
      editing.error = formatError(error);
    }
    render();
  }

  async function saveEdit() {
    const editing = state.editing;
    if (!editing || editing.saving) return;
    const words = editing.words.map(cleanWord).filter(isUsefulWord);
    if (words.length < MIN_WORDS) {
      editing.error = 'Add at least one word.';
      render();
      return;
    }
    editing.saving = true;
    editing.error = '';
    render();
    try {
      await ensureAccount();
      let file = editing.file;
      if (!file) {
        const response = await fetch(
          gifUrl(editing.name, editing.identifier)
        );
        if (!response.ok) throw new Error('Could not load the current GIF.');
        const blob = await response.blob();
        const type =
          blob.type && blob.type !== 'application/octet-stream'
            ? blob.type
            : 'image/gif';
        file = new File([blob], `${editing.identifier}.gif`, { type });
      }
      const description = words.join(' ');
      await qr({
        action: 'PUBLISH_QDN_RESOURCE',
        service: 'IMAGE',
        name: editing.name,
        identifier: editing.identifier,
        file,
        filename: file.name || `${editing.identifier}.gif`,
        title: description.slice(0, 80),
        description,
      });
      const patch = (row) => {
        if (row.name === editing.name && row.identifier === editing.identifier) {
          row.description = description;
        }
      };
      state.catalog.forEach(patch);
      state.items.forEach(patch);
      state.mine.forEach(patch);
      state.notice = 'GIF updated. It may take a moment to show everywhere.';
      closeEdit();
    } catch (error) {
      editing.saving = false;
      editing.error = formatError(error);
      render();
    }
  }

  async function hideSelected() {
    const item = state.selected;
    if (!item) return;
    try {
      await ensureAccount();
      const hidden = [
        ...state.moderation.hidden,
        { name: item.name, identifier: item.identifier },
      ];
      const next = { ...state.moderation, hidden, updatedAt: Date.now() };
      await publishJson(MOD_ID, next, APP_NAME);
      state.moderation = next;
      state.items = state.items.filter(
        (row) =>
          !(row.name === item.name && row.identifier === item.identifier)
      );
      state.selected = null;
      state.notice = 'Hidden from the library.';
    } catch (error) {
      state.error = formatError(error);
    }
    render();
  }

  async function blockName(name) {
    const clean = String(name || '').trim();
    if (!clean) return;
    try {
      await ensureAccount();
      const blockedNames = [
        ...new Set([...state.moderation.blockedNames, clean]),
      ];
      const next = {
        ...state.moderation,
        blockedNames,
        updatedAt: Date.now(),
      };
      await publishJson(MOD_ID, next, APP_NAME);
      state.moderation = next;
      state.blockName = '';
      state.items = state.items.filter(
        (item) => item.name.toLowerCase() !== clean.toLowerCase()
      );
      state.notice = `Blocked ${clean}.`;
    } catch (error) {
      state.error = formatError(error);
    }
    render();
  }

  async function unblockName(name) {
    try {
      await ensureAccount();
      const blockedNames = state.moderation.blockedNames.filter(
        (row) => row.toLowerCase() !== name.toLowerCase()
      );
      const next = {
        ...state.moderation,
        blockedNames,
        updatedAt: Date.now(),
      };
      await publishJson(MOD_ID, next, APP_NAME);
      state.moderation = next;
    } catch (error) {
      state.error = formatError(error);
    }
    render();
  }

  function setTab(tab) {
    state.tab = tab;
    state.error = '';
    state.notice = '';
    state.selected = null;
    if (state.editing?.localPreview && state.editing.previewUrl) {
      URL.revokeObjectURL(state.editing.previewUrl);
    }
    state.editing = null;
    render();
    if (tab === 'library') refreshLibrary();
    if (tab === 'mine' || tab === 'moderate') {
      ensureAccount()
        .then(() => {
          if (tab === 'mine') return refreshMine();
          return loadModeration().then(render);
        })
        .catch((error) => {
          state.error = formatError(error);
          render();
        });
    }
  }

  function icon(name) {
    const icons = {
      library:
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
      add: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>',
      mine: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="3.5"/><path d="M5 19c.8-3.2 3.5-5 7-5s6.2 1.8 7 5"/></svg>',
      moderate:
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l8 3v6c0 5-3.4 8.4-8 9-4.6-.6-8-4-8-9V6l8-3z"/></svg>',
      copy: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
      edit: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>',
      check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M20 6L9 17l-5-5"/></svg>',
    };
    return icons[name] || '';
  }

  function renderTabs(kind) {
    const tabs = [
      ['library', 'Library'],
      ['add', 'Add'],
      ['mine', 'Mine'],
    ];
    if (isModerator()) tabs.push(['moderate', 'Moderate']);
    return `
      <nav class="nav nav-${kind}">
        ${tabs
          .map(
            ([id, label]) =>
              `<button class="${state.tab === id ? 'active' : ''}" data-tab="${id}">${icon(id)}<span>${label}</span></button>`
          )
          .join('')}
      </nav>
    `;
  }

  function renderSearch(extraClass) {
    if (state.tab !== 'library') return '';
    return `<input class="search ${extraClass || ''}" id="search" type="search" autocomplete="off" spellcheck="false" placeholder="${
      isHub() ? 'Search words…' : 'happy, birthday, sad…'
    }" value="${escapeHtml(state.query)}" />`;
  }

  function renderMessages() {
    return `
      ${state.error ? `<p class="error">${escapeHtml(state.error)}</p>` : ''}
      ${state.notice ? `<p class="status">${escapeHtml(state.notice)}</p>` : ''}
    `;
  }

  function renderChrome(title, subtitle) {
    return `
      <header class="chrome">
        <div class="brand">
          <div class="logo">✦</div>
          <div>
            <h1>${escapeHtml(title)}</h1>
            <p class="sub">${escapeHtml(subtitle)}</p>
          </div>
        </div>
        ${renderTabs('hub')}
        ${isHub() ? renderSearch('chrome-search') : ''}
      </header>
    `;
  }

  function renderCategoryChips() {
    const categories = gifTagCounts(state.catalog, 16);
    if (!categories.length) return '';
    return `
      <div class="cat-slider">
        ${
          state.activeTag
            ? `<button type="button" class="cat-chip" data-tag="">All</button>`
            : ''
        }
        ${categories
          .map(({ tag, count }) => {
            const active = state.activeTag === tag;
            return `<button type="button" class="cat-chip${active ? ' active' : ''}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}<span>${count}</span></button>`;
          })
          .join('')}
      </div>
    `;
  }

  function bindCategoryChips(scope) {
    (scope || $app).querySelectorAll('[data-tag]').forEach((button) => {
      button.addEventListener('click', () => {
        const tag = button.dataset.tag || '';
        state.activeTag = state.activeTag === tag ? '' : tag;
        applyLibraryFilter();
      });
    });
  }

  function syncCategoryChips() {
    const host = $app.querySelector('#library-cats');
    if (!host) return;
    host.innerHTML = renderCategoryChips();
    bindCategoryChips(host);
  }

  function renderLibraryTile(item) {
    const key = `${escapeHtml(item.name)}::${escapeHtml(item.identifier)}`;
    return `
      <article class="tile">
        <div class="tile-media" data-open="${key}">
          <img class="tile-gif" alt="" src="${gifUrl(item.name, item.identifier)}" />
          ${renderAvatar(item.name)}
          <div class="tile-tools">
            <button type="button" class="tool" data-copy="${key}" aria-label="Copy embed link">${icon('copy')}</button>
            ${
              isOwner(item)
                ? `<button type="button" class="tool" data-edit="${key}" aria-label="Edit GIF">${icon('edit')}</button>`
                : ''
            }
          </div>
          ${renderHeart(item)}
        </div>
        <div class="tile-meta">
          ${renderWordChips(item.description)}
          <div class="tile-by">${escapeHtml(item.name)}</div>
        </div>
      </article>`;
  }

  function renderMasonry(items, renderTile) {
    const cols = gridColumnCount();
    const columns = Array.from({ length: cols }, () => []);
    items.forEach((item, index) => {
      columns[index % cols].push(item);
    });
    return `<div class="masonry">${columns
      .map(
        (column) =>
          `<div class="masonry-col">${column.map(renderTile).join('')}</div>`
      )
      .join('')}</div>`;
  }

  function renderLibraryResults() {
    if (state.loading && !state.catalog.length) {
      return `<p class="status">Looking on QDN…</p>`;
    }
    if (!state.items.length) {
      return state.query || state.activeTag
        ? `<p class="empty">No GIFs match those words.</p>`
        : `<p class="empty">No GIFs yet. Add one and tag it with words people would search for.</p>`;
    }
    return renderMasonry(state.items, renderLibraryTile);
  }

  function renderLibrary() {
    const copy = isHub()
      ? '<p class="page-copy">Browse GIFs people published. Search uses the words on each GIF.</p>'
      : '';
    return `
      ${renderChrome('GIFs', 'Search by the words on each GIF.')}
      <div class="main">
        ${copy}
        ${isHub() ? '' : renderSearch('mobile-search')}
        <div id="library-cats">${renderCategoryChips()}</div>
        ${renderMessages()}
        <div id="library-results">${renderLibraryResults()}</div>
      </div>
    `;
  }

  function renderItemWords(item) {
    return `
      <div class="words">
        ${item.words
          .map(
            (word, index) => `
          <label class="word">
            <input data-batch="${escapeHtml(item.id)}" data-word="${index}" type="text" maxlength="${WORD_MAX}" value="${escapeHtml(word)}" />
            <button type="button" class="word-del" data-batch="${escapeHtml(item.id)}" data-del-word="${index}" aria-label="Remove ${escapeHtml(word)}">×</button>
          </label>`
          )
          .join('')}
        ${
          item.words.length < MAX_WORDS
            ? `<label class="word word-add">
                 <input data-word-draft="${escapeHtml(item.id)}" type="text" maxlength="${WORD_MAX}" placeholder="Add a word" value="${escapeHtml(item.wordDraft)}" />
                 <button type="button" class="word-add-btn" data-add-word="${escapeHtml(item.id)}">Add</button>
               </label>`
            : ''
        }
      </div>
    `;
  }

  function renderPicker() {
    const hasItems = state.batch.length > 0;
    return `
      <div class="file-btn drop ${hasItems ? 'drop-compact' : ''}" id="drop">
        <strong>${
          hasItems
            ? 'Add more GIFs or MP4s'
            : isHub()
              ? 'Drop GIFs or MP4s here'
              : 'Choose GIFs or MP4s'
        }</strong>
        <span>${
          hasItems
            ? state.batch.length + ' / ' + BATCH_MAX + ' files'
            : 'You can add a batch. Short MP4s become GIFs. Over 2 MB is shrunk just enough to fit.'
        }</span>
        <button class="ghost" type="button" id="pick-file" ${
          state.publishing ? 'disabled' : ''
        }>Browse</button>
        <input id="file" type="file" multiple accept="image/gif,.gif,video/mp4,.mp4,video/quicktime,.mov,.m4v,video/webm,.webm" />
      </div>
    `;
  }

  function renderBatch() {
    if (!state.batch.length) return '';
    return `
      <div class="batch">
        ${state.batch
          .map((item) => {
            const status =
              item.status === 'error'
                ? escapeHtml(item.error)
                : escapeHtml(item.note || item.status);
            return `
          <div class="batch-item">
            ${
              item.previewUrl
                ? `<img class="batch-preview" alt="" src="${item.previewUrl}" />`
                : `<div class="batch-preview batch-preview-empty">GIF</div>`
            }
            <div class="grow">
              <div class="tile-desc">${escapeHtml(item.sourceName)}</div>
              ${renderItemWords(item)}
              ${
                item.status === 'working' || item.status === 'queued'
                  ? `<div class="compress">
                       <div class="compress-bar"><i data-prep-bar="${escapeHtml(item.id)}" style="width:${Math.round(item.progress * 100)}%"></i></div>
                       <p class="hint" data-prep-note="${escapeHtml(item.id)}">${status}</p>
                     </div>`
                  : `<p class="${item.status === 'error' ? 'batch-error' : 'compress-note'}">${status}</p>`
              }
            </div>
            <button class="ghost" type="button" data-drop-batch="${escapeHtml(item.id)}" ${
              item.status === 'publishing' ? 'disabled' : ''
            }>Remove</button>
          </div>`;
          })
          .join('')}
      </div>
    `;
  }

  function renderAddForm() {
    const ready = readyBatchItems().length;
    return `
      ${
        state.names.length > 1
          ? `<label>Publish as</label>
             <select id="publish-name">${state.names
               .map(
                 (name) =>
                   `<option value="${escapeHtml(name)}" ${
                     name === state.publishName ? 'selected' : ''
                   }>${escapeHtml(name)}</option>`
               )
               .join('')}</select>`
          : ''
      }
      ${
        state.batch.length
          ? `<p class="hint">Each GIF needs at least one word. A batch is one approval.</p>`
          : ''
      }
      ${renderMessages()}
      <div class="row">
        <button class="primary" id="publish" ${
          state.publishing || !ready ? 'disabled' : ''
        }>
          ${
            state.publishing
              ? 'Publishing…'
              : ready > 1
                ? 'Publish ' + ready + ' GIFs'
                : 'Publish'
          }
        </button>
      </div>
    `;
  }

  function renderAdd() {
    const subtitle = 'Add one file or a whole batch. Tag each with search words.';
    return `
      ${renderChrome('Add GIFs', subtitle)}
      <div class="main">
        ${
          isHub()
            ? '<p class="page-copy">Drop a batch of GIFs or short MP4s. Each file is prepared, then you publish them together.</p>'
            : ''
        }
        <div class="card">${renderPicker()}</div>
        ${state.batch.length ? `<div style="height:14px"></div>${renderBatch()}` : ''}
        <div style="height:14px"></div>
        <div class="card">${renderAddForm()}</div>
      </div>
    `;
  }

  function renderMine() {
    return `
      ${renderChrome('Mine', 'GIFs you published under your name.')}
      <div class="main">
        ${renderMessages()}
        ${
          state.loading
            ? `<p class="status">Loading…</p>`
            : state.mine.length
              ? `<div class="mine-list">${state.mine
                  .map(
                    (item) => `
                <div class="list-item">
                  <img alt="" src="${gifUrl(item.name, item.identifier)}" />
                  <div class="grow">
                    ${renderWordChips(item.description)}
                    <div class="tile-by">${escapeHtml(item.identifier)}</div>
                  </div>
                  <div class="list-actions">
                    <button class="ghost" data-edit="${escapeHtml(item.name)}::${escapeHtml(item.identifier)}">Edit</button>
                    <button class="danger" data-remove="${escapeHtml(item.name)}::${escapeHtml(item.identifier)}">Remove</button>
                  </div>
                </div>`
                  )
                  .join('')}</div>`
              : `<p class="empty">Nothing here yet.</p>`
        }
      </div>
    `;
  }

  function renderModerate() {
    const blocked = state.moderation.blockedNames || [];
    return `
      ${renderChrome('Moderate', 'Hide a GIF or block a name. Only the GIFs name can do this.')}
      <div class="main">
        <div class="card">
          <label>Block a name</label>
          <input id="block-name" type="text" placeholder="Name to block" value="${escapeHtml(state.blockName)}" />
          <div class="row">
            <button class="danger" id="block">Block</button>
          </div>
          <p class="hint">Their GIFs disappear from the library and from chat, once chat uses this list.</p>
        </div>
        <div style="height:14px"></div>
        ${
          blocked.length
            ? blocked
                .map(
                  (name) => `
              <div class="list-item">
                <div class="grow"><div class="tile-desc">${escapeHtml(name)}</div></div>
                <button class="ghost" data-unblock="${escapeHtml(name)}">Unblock</button>
              </div>`
                )
                .join('')
            : `<p class="empty">No blocked names.</p>`
        }
        ${renderMessages()}
      </div>
    `;
  }

  function renderEditWords() {
    const item = state.editing;
    if (!item) return '';
    return `
      <div class="words">
        ${item.words
          .map(
            (word, index) => `
          <label class="word">
            <input data-edit-word="${index}" type="text" maxlength="${WORD_MAX}" value="${escapeHtml(word)}" />
            <button type="button" class="word-del" data-edit-del="${index}" aria-label="Remove ${escapeHtml(word)}">×</button>
          </label>`
          )
          .join('')}
        ${
          item.words.length < MAX_WORDS
            ? `<label class="word word-add">
                 <input data-edit-draft type="text" maxlength="${WORD_MAX}" placeholder="Add a word" value="${escapeHtml(item.wordDraft)}" />
                 <button type="button" class="word-add-btn" data-edit-add>Add</button>
               </label>`
            : ''
        }
      </div>
    `;
  }

  function renderEditSheet() {
    const item = state.editing;
    if (!item) return '';
    const busy = item.saving || item.status === 'working';
    return `
      <div class="sheet" id="sheet">
        <div class="sheet-card">
          <img alt="" src="${item.previewUrl}" />
          <p class="who">Editing ${escapeHtml(item.identifier)}</p>
          ${renderEditWords()}
          ${
            item.status === 'working'
              ? `<div class="compress">
                   <div class="compress-bar"><i data-edit-bar style="width:${Math.round(item.progress * 100)}%"></i></div>
                   <p class="hint" data-edit-note>${escapeHtml(item.note || '')}</p>
                 </div>`
              : item.note
                ? `<p class="hint">${escapeHtml(item.note)}</p>`
                : ''
          }
          ${item.error ? `<p class="error">${escapeHtml(item.error)}</p>` : ''}
          <div class="row">
            <button class="ghost" type="button" id="replace-gif" ${busy ? 'disabled' : ''}>Replace GIF</button>
            <input id="edit-file" type="file" accept="image/gif,.gif,video/mp4,.mp4,video/quicktime,.mov,.m4v,video/webm,.webm" hidden />
          </div>
          <div class="row">
            <button class="primary" type="button" id="save-edit" ${busy ? 'disabled' : ''}>${item.saving ? 'Saving…' : 'Save'}</button>
            <button class="ghost" type="button" id="close-edit" ${item.saving ? 'disabled' : ''}>Cancel</button>
            <button class="danger" type="button" id="remove-edit" ${busy ? 'disabled' : ''}>Remove</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderSheet() {
    if (state.editing) return renderEditSheet();
    const item = state.selected;
    if (!item) return '';
    const key = `${escapeHtml(item.name)}::${escapeHtml(item.identifier)}`;
    return `
      <div class="sheet" id="sheet">
        <div class="sheet-card">
          <img alt="" src="${gifUrl(item.name, item.identifier)}" />
          <div class="sheet-who">
            ${renderAvatar(item.name)}
            <div>
              <div style="margin:0">${renderWordChips(item.description)}</div>
              <p class="who">by ${escapeHtml(item.name)}</p>
            </div>
            ${renderHeart(item)}
          </div>
          <div class="row">
            <button class="ghost" type="button" data-copy="${key}">Copy embed</button>
            ${
              isOwner(item)
                ? `<button class="ghost" type="button" data-edit="${key}">Edit</button>`
                : ''
            }
            <button class="ghost" id="close-sheet">Close</button>
            ${
              isModerator()
                ? `<button class="danger" id="hide-gif">Hide</button>
                   <button class="danger" id="block-author">Block ${escapeHtml(item.name)}</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  function captureAddFocus() {
    const el = document.activeElement;
    if (!el || !$app.contains(el)) return null;
    if (el.id === 'search') {
      return {
        type: 'search',
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
    if (el.dataset.editDraft != null || el.hasAttribute('data-edit-draft')) {
      return {
        type: 'edit-draft',
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
    if (el.dataset.editWord != null) {
      return {
        type: 'edit-word',
        index: el.dataset.editWord,
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
    if (el.dataset.wordDraft) {
      return {
        type: 'draft',
        id: el.dataset.wordDraft,
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
    if (el.dataset.batch && el.dataset.word != null) {
      return {
        type: 'word',
        id: el.dataset.batch,
        index: el.dataset.word,
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
    return null;
  }

  function restoreAddFocus(focus) {
    if (!focus) return;
    const el =
      focus.type === 'search'
        ? $app.querySelector('#search')
        : focus.type === 'edit-draft'
          ? $app.querySelector('[data-edit-draft]')
          : focus.type === 'edit-word'
            ? $app.querySelector('[data-edit-word="' + focus.index + '"]')
            : focus.type === 'draft'
              ? $app.querySelector('[data-word-draft="' + focus.id + '"]')
              : $app.querySelector(
                  '[data-batch="' + focus.id + '"][data-word="' + focus.index + '"]'
                );
    if (!el) return;
    el.focus();
    try {
      el.setSelectionRange(focus.start, focus.end);
    } catch {
      /* ignore */
    }
  }

  function render() {
    applyChrome();
    const focus = captureAddFocus();
    const body =
      state.tab === 'add'
        ? renderAdd()
        : state.tab === 'mine'
          ? renderMine()
          : state.tab === 'moderate'
            ? renderModerate()
            : renderLibrary();
    $app.innerHTML =
      `<div class="shell">${body}${renderTabs('mobile')}</div>` + renderSheet();
    bind();
    restoreAddFocus(focus);
  }

  function parseKey(value) {
    const [name, identifier] = String(value || '').split('::');
    return { name, identifier };
  }

  function bindLibraryResults(scope) {
    if (!scope) return;
    scope.querySelectorAll('[data-open]').forEach((el) => {
      el.addEventListener('click', (event) => {
        if (event.target.closest('button')) return;
        const key = parseKey(el.dataset.open);
        state.selected = findAnyItem(key.name, key.identifier);
        render();
      });
    });
    scope.querySelectorAll('[data-like]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const key = parseKey(button.dataset.like);
        const item = findAnyItem(key.name, key.identifier);
        if (item) toggleLike(item);
      });
    });
    scope.querySelectorAll('[data-copy]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const key = parseKey(button.dataset.copy);
        const item = findAnyItem(key.name, key.identifier);
        if (item) copyEmbed(item, button);
      });
    });
    scope.querySelectorAll('[data-edit]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const key = parseKey(button.dataset.edit);
        const item = findAnyItem(key.name, key.identifier);
        if (item) openEdit(item);
      });
    });
    scope.querySelectorAll('.avatar-img').forEach((img) => {
      img.addEventListener('error', () => img.classList.add('is-missing'));
    });
  }

  function bind() {
    $app.querySelectorAll('[data-tab]').forEach((button) => {
      button.addEventListener('click', () => setTab(button.dataset.tab));
    });

    const search = $app.querySelector('#search');
    if (search) {
      search.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') event.preventDefault();
      });
      search.addEventListener('input', () => {
        state.query = search.value;
        applyLibraryFilter();
      });
    }

    bindLibraryResults($app);
    bindCategoryChips($app);

    $app.querySelector('#close-sheet')?.addEventListener('click', () => {
      state.selected = null;
      render();
    });
    $app.querySelector('#sheet')?.addEventListener('click', (event) => {
      if (event.target.id !== 'sheet') return;
      if (state.editing) closeEdit();
      else {
        state.selected = null;
        render();
      }
    });
    $app.querySelector('#close-edit')?.addEventListener('click', closeEdit);
    $app.querySelector('#save-edit')?.addEventListener('click', () => {
      void saveEdit();
    });
    $app.querySelector('#remove-edit')?.addEventListener('click', () => {
      const editing = state.editing;
      if (!editing) return;
      const item = findAnyItem(editing.name, editing.identifier) || editing;
      void removeMine(item);
    });
    $app.querySelector('#replace-gif')?.addEventListener('click', () => {
      $app.querySelector('#edit-file')?.click();
    });
    $app.querySelector('#edit-file')?.addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) void replaceEditFile(file);
    });
    $app.querySelectorAll('[data-edit-word]').forEach((input) => {
      input.addEventListener('input', () => {
        if (!state.editing) return;
        state.editing.words[Number(input.dataset.editWord)] = cleanWord(
          input.value
        );
      });
      input.addEventListener('blur', () => {
        if (!state.editing) return;
        const index = Number(input.dataset.editWord);
        const word = cleanWord(input.value);
        if (!isUsefulWord(word)) {
          state.editing.words.splice(index, 1);
          render();
          return;
        }
        state.editing.words[index] = word;
        const dup = state.editing.words.findIndex(
          (value, i) => i !== index && value === word
        );
        if (dup >= 0) {
          state.editing.words.splice(index, 1);
          render();
        }
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          input.blur();
        }
      });
    });
    $app.querySelectorAll('[data-edit-del]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        if (!state.editing) return;
        state.editing.words.splice(Number(button.dataset.editDel), 1);
        render();
      });
    });
    const editDraft = $app.querySelector('[data-edit-draft]');
    if (editDraft) {
      const commitEditDraft = () => {
        if (!state.editing) return;
        if (addWordTo(state.editing, state.editing.wordDraft || editDraft.value)) {
          render();
        }
      };
      editDraft.addEventListener('input', () => {
        if (state.editing) state.editing.wordDraft = editDraft.value;
      });
      editDraft.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ',' || event.key === ' ') {
          event.preventDefault();
          commitEditDraft();
        }
      });
      $app.querySelector('[data-edit-add]')?.addEventListener('click', (event) => {
        event.preventDefault();
        commitEditDraft();
      });
    }
    $app.querySelector('#hide-gif')?.addEventListener('click', hideSelected);
    $app.querySelector('#block-author')?.addEventListener('click', () => {
      if (state.selected) blockName(state.selected.name);
    });

    const file = $app.querySelector('#file');
    const drop = $app.querySelector('#drop');
    $app.querySelector('#pick-file')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!state.publishing) file?.click();
    });
    file?.addEventListener('change', () => {
      handleChosenFiles(file.files);
      file.value = '';
    });
    drop?.addEventListener('click', (event) => {
      if (event.target.closest('button, input')) return;
      if (!state.publishing) file?.click();
    });
    if (drop) {
      ;['dragenter', 'dragover'].forEach((type) => {
        drop.addEventListener(type, (event) => {
          event.preventDefault();
          drop.classList.add('over');
        });
      });
      ;['dragleave', 'drop'].forEach((type) => {
        drop.addEventListener(type, (event) => {
          event.preventDefault();
          drop.classList.remove('over');
        });
      });
      drop.addEventListener('drop', (event) => {
        handleChosenFiles(event.dataTransfer?.files);
      });
    }
    $app.querySelectorAll('[data-word]').forEach((input) => {
      input.addEventListener('input', () => {
        const item = findBatch(input.dataset.batch);
        if (!item) return;
        item.words[Number(input.dataset.word)] = cleanWord(input.value);
      });
      input.addEventListener('blur', () => {
        const item = findBatch(input.dataset.batch);
        if (!item) return;
        const index = Number(input.dataset.word);
        const word = cleanWord(input.value);
        if (!isUsefulWord(word)) {
          item.words.splice(index, 1);
          render();
          return;
        }
        item.words[index] = word;
        const dup = item.words.findIndex((value, i) => i !== index && value === word);
        if (dup >= 0) {
          item.words.splice(index, 1);
          render();
        }
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          input.blur();
        }
      });
    });
    $app.querySelectorAll('[data-del-word]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const item = findBatch(button.dataset.batch);
        if (!item) return;
        item.words.splice(Number(button.dataset.delWord), 1);
        render();
      });
    });
    $app.querySelectorAll('[data-word-draft]').forEach((input) => {
      const commitDraft = () => {
        const item = findBatch(input.dataset.wordDraft);
        if (addWordTo(item, item?.wordDraft || input.value)) {
          render();
        }
      };
      input.addEventListener('input', () => {
        const item = findBatch(input.dataset.wordDraft);
        if (item) item.wordDraft = input.value;
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ',' || event.key === ' ') {
          event.preventDefault();
          commitDraft();
        }
      });
    });
    $app.querySelectorAll('[data-add-word]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        const item = findBatch(button.dataset.addWord);
        const draft = $app.querySelector(
          '[data-word-draft="' + button.dataset.addWord + '"]'
        );
        if (addWordTo(item, item?.wordDraft || draft?.value)) render();
      });
    });
    $app.querySelectorAll('[data-drop-batch]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        dropBatchItem(button.dataset.dropBatch);
      });
    });
    $app.querySelector('#publish-name')?.addEventListener('change', (event) => {
      state.publishName = event.target.value;
    });
    $app.querySelector('#publish')?.addEventListener('click', publishBatch);

    $app.querySelectorAll('[data-remove]').forEach((button) => {
      button.addEventListener('click', () => {
        const key = parseKey(button.dataset.remove);
        const item = state.mine.find(
          (row) =>
            row.name === key.name && row.identifier === key.identifier
        );
        if (item) removeMine(item);
      });
    });

    $app.querySelector('#block-name')?.addEventListener('input', (event) => {
      state.blockName = event.target.value;
    });
    $app.querySelector('#block')?.addEventListener('click', () =>
      blockName(state.blockName)
    );
    $app.querySelectorAll('[data-unblock]').forEach((button) => {
      button.addEventListener('click', () => unblockName(button.dataset.unblock));
    });
  }

  window.addEventListener('message', (event) => {
    if (event?.data?.action === 'THEME_CHANGED' && event.data.theme) {
      document.documentElement.dataset.theme = event.data.theme;
      state.theme = event.data.theme;
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (state.editing) {
      closeEdit();
      return;
    }
    if (state.selected) {
      state.selected = null;
      render();
    }
  });

  let resizeTimer = 0;
  let lastGridCols = gridColumnCount();
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      const next = detectLayout();
      const cols = gridColumnCount();
      if (next !== state.layout || cols !== lastGridCols) {
        state.layout = next;
        lastGridCols = cols;
        render();
      }
    }, 120);
  });

  applyChrome();
  render();
  waitForBridge().then(async () => {
    try {
      const which = await qr({ action: 'WHICH_UI' });
      state.whichUi =
        typeof which === 'string' ? which : which?.ui || which?.which || '';
    } catch {
      state.whichUi = '';
    }
    applyChrome();
    render();
    refreshLibrary();
  });
})();
