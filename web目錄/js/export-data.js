// 【說明】export-data.js：「下載我的資料」，把自己的專案和作品存成一個 JSON 檔。
// 下載我的資料: what this account keeps on the site, saved as one JSON file by the browser.
// It only reads, through the same endpoints the pages already use; nothing is sent anywhere else.
// Attachments are listed by name here; a project's 「匯出專案 → ZIP」 includes the files themselves.
import { authJson } from './auth.js';

// 【說明】檔名用的時間，例如 20261223-1430。
const stamp = () => {
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
};

// 【說明】從現有的 API 把資料一項一項讀回來，組成一個物件。
export async function collectMyData() {
  const me = await authJson('api/auth/me');
  const { items: projects = [] } = await authJson('api/member/projects');
  const detailed = [];
  for (const project of projects) {
    const id = encodeURIComponent(project.id);
    // Promise.all：三個請求同時送出，全部回來才繼續，比一個一個等快。
    const [workspace, workflow, playtests] = await Promise.all([
      authJson(`api/projects/${id}/workspace`),
      authJson(`api/projects/${id}/workflow`),
      authJson(`api/projects/${id}/playtests`)
    ]);
    const { tasks = [], updated_at: _version, ...writing } = workspace;
    detailed.push({ ...project, gdd: writing, tasks, stage_history: workflow.history || [], playtests: playtests.items || [] });
  }
  const { items: works = [] } = await authJson('api/works');
  const mine = works.filter(work => work.is_owner);
  const strip = ({ is_owner: _owner, ...work }) => work;
  const showcase = null;  // 【停用】展示頁：原本是 let
  // 【停用】展示頁
  // try {
  //   const data = await authJson('api/showcases/me');
  //   showcase = { public_id: data.public_id, name: data.name, bio: data.bio };
  // } catch { /* no showcase yet: nothing to add */ }
  // 【停用結束】展示頁
  return {
    format: 'playground-export',
    version: 1,
    exported_at: new Date().toISOString(),
    account: { name: me.name, provider: me.provider, created_at: me.created_at },
    projects: detailed,
    works: {
      canvases: mine.filter(work => work.kind === 'canvas').map(strip),
      cards: mine.filter(work => work.kind === 'card').map(strip),
      decks: mine.filter(work => work.kind === 'deck').map(strip)
    },
    showcase
  };
}

// Returns counts for the message shown afterwards.
// 【說明】把資料變成檔案並下載。Blob 是存在瀏覽器裡的檔案內容。
export async function downloadMyData() {
  const data = await collectMyData();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `playground-${stamp()}.json`;
  document.body.append(link);
  // 做一個看不見的下載連結，用程式按下去。
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  const works = data.works.canvases.length + data.works.cards.length + data.works.decks.length;
  return { projects: data.projects.length, works, file: link.download };
}
