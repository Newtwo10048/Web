// Explore (探索): designers who published something; each card links to that designer's showcase page.
// Names, introductions and project titles are written by other people, so they are always inserted as text.
import { fetchJson } from './api.js';
import { $, element } from './dom.js';
import { GENRES, STAGES } from './projects.js';

export function statsText(stats = {}) {
  const parts = [`${stats.projects || 0} 個公開專案`];
  if (stats.decks) parts.push(`${stats.decks} 副牌組`);
  if (stats.cards) parts.push(`${stats.cards} 張卡牌`);
  if (stats.canvases) parts.push(`${stats.canvases} 張靈感畫布`);
  return parts.join(' · ');
}

export const showcaseHref = publicId => `showcase.html?u=${encodeURIComponent(publicId)}`;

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
      document.createTextNode(` ${name} · ${GENRES[genre] || genre} · ${STAGES[stage] || stage}`));
    article.append(featured);
  }
  const link = element('a', 'project-workspace-link', '看展示頁');
  link.href = showcaseHref(item.public_id);
  link.setAttribute('aria-label', `看「${item.name}」的展示頁`);
  article.append(link);
  return article;
}

export function setupDesigners() {
  let generation = 0;
  async function load() {
    const current = ++generation;
    const list = $('#designer-list');
    $('#designers-status').textContent = '正在載入設計者展示頁…';
    list.setAttribute('aria-busy', 'true');
    try {
      const data = await fetchJson('api/showcases');
      if (current !== generation) return;  // an older response must not overwrite a newer one
      if (!Array.isArray(data?.items)) throw new Error('展示頁資料格式有誤。');
      list.replaceChildren(...data.items.map(card));
      $('#designers-status').textContent = data.items.length ? `${data.items.length} 位設計者公開了作品。` : '還沒有設計者公開作品。';
    } catch (error) {
      if (current === generation) $('#designers-status').textContent = error.message;
    } finally {
      if (current === generation) list.setAttribute('aria-busy', 'false');
    }
  }
  $('#refresh-designers').addEventListener('click', load);
  return { show: load };
}
