// Explore (探索): designers who published something; each card links to that designer's showcase page.
// Names, introductions and project titles are written by other people, so they are always inserted as text.
import { fetchJson } from './api.js';
import { authJson, authState, refreshAuth } from './auth.js';
import { $, element } from './dom.js';
import { GENRES } from './projects.js';
import { stageLabel } from './phases.js';

export function statsText(stats = {}) {
  const parts = [`${stats.projects || 0} 個公開專案`];
  if (stats.decks) parts.push(`${stats.decks} 副牌組`);
  if (stats.cards) parts.push(`${stats.cards} 張卡牌`);
  if (stats.canvases) parts.push(`${stats.canvases} 張靈感畫布`);
  return parts.join(' · ');
}

export const showcaseHref = publicId => `showcase.html?u=${encodeURIComponent(publicId)}`;
let following = new Set(), signedIn = false;

function card(item) {
  const article = element('article', 'designer-card');
  const head = element('div', 'designer-head');
  const avatar = element('span', 'designer-avatar', Array.from(item.name || '?')[0]);
  avatar.setAttribute('aria-hidden', 'true');
  const title = element('div');
  title.append(element('h3', '', item.name), element('p', 'designer-stats', statsText(item.stats)));
  head.append(avatar, title);
  article.append(head, element('p', item.bio ? 'designer-bio' : 'designer-bio is-empty', item.bio || '這位設計者還沒有寫自我介紹。'));
  if (item.featured) {
    const featured = element('p', 'designer-featured');
    const { name, genre, stage } = item.featured;
    featured.append(element('span', 'tag', '最近更新'),
      document.createTextNode(` ${name} · ${GENRES[genre] || genre} · ${stageLabel(stage, genre)}`));
    article.append(featured);
  }
  const link = element('a', 'project-workspace-link', '看展示頁');
  link.href = showcaseHref(item.handle ? `@${item.handle}` : item.public_id);
  link.setAttribute('aria-label', `看「${item.name}」的展示頁`);
  const row = element('div', 'button-row');
  row.append(link);
  if (signedIn) {
    // 需求 115: follow a designer, then filter the list to the ones you follow.
    const on = following.has(item.public_id);
    const follow = element('button', on ? 'secondary is-following collab-only' : 'secondary collab-only', on ? '✓ 已追蹤' : '＋ 追蹤');
    follow.type = 'button';
    follow.dataset.follow = item.public_id;
    follow.setAttribute('aria-pressed', String(on));
    row.append(follow);
  }
  article.append(row);
  return article;
}

export function setupDesigners() {
  let generation = 0, designers = [];

  function render() {
    const query = $('#designer-search').value.trim().toLowerCase();
    const genre = $('#designer-genre').value;
    const onlyFollowing = signedIn && $('#designer-following').checked;
    const shown = designers.filter(item => (!genre || (item.genres || []).includes(genre))
      && (!onlyFollowing || following.has(item.public_id))
      && (!query || [item.name, item.bio, item.handle, ...(item.project_names || [])].join(' ').toLowerCase().includes(query)));
    $('#designer-list').replaceChildren(...shown.map(card));
    $('#designers-status').textContent = !designers.length ? '還沒有設計者公開作品。'
      : shown.length === designers.length ? `${designers.length} 位設計者公開了作品。` : `顯示 ${shown.length} / ${designers.length} 位設計者。`;
  }

  async function load() {
    const current = ++generation;
    const list = $('#designer-list');
    $('#designers-status').textContent = '正在載入設計者展示頁…';
    list.setAttribute('aria-busy', 'true');
    try {
      if (authState().status === 'unknown') await refreshAuth();
      signedIn = authState().status === 'signed-in';
      const [data, mine] = await Promise.all([fetchJson('api/showcases'),
        signedIn ? authJson('api/following').catch(() => ({ items: [] })) : Promise.resolve({ items: [] })]);
      if (current !== generation) return;  // an older response must not overwrite a newer one
      if (!Array.isArray(data?.items)) throw new Error('展示頁資料格式有誤。');
      designers = data.items;
      following = new Set(mine.items);
      $('#designer-following-row').hidden = !signedIn;
      render();
    } catch (error) {
      if (current === generation) $('#designers-status').textContent = error.message;
    } finally {
      if (current === generation) list.setAttribute('aria-busy', 'false');
    }
  }
  $('#refresh-designers').addEventListener('click', load);
  ['#designer-search', '#designer-genre', '#designer-following'].forEach(selector => $(selector).addEventListener('input', render));
  $('#designer-list').addEventListener('click', async event => {
    const button = event.target.closest('[data-follow]');
    if (!button) return;
    const id = button.dataset.follow, on = following.has(id);
    button.disabled = true;
    try {
      await authJson(`api/following/${encodeURIComponent(id)}`, { method: on ? 'DELETE' : 'PUT' });
      if (on) following.delete(id); else following.add(id);
      render();
    } catch (error) {
      $('#designers-status').textContent = `無法追蹤：${error.message}`;
      button.disabled = false;
    }
  });
  return { show: load };
}
