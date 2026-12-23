// 【說明】card-face.js：卡牌表單的版面。app.js 的 cardForm() 會呼叫這裡的 arrangeCardForm()。
// 新增／編輯卡牌的版面：左邊是卡面（費用、卡圖、名稱），右邊是其他欄位。
// 只搬動 app.js 已經做好的欄位，欄位名稱和送出的資料都不變。
function arrangeCardForm({ form, types, upload, notify }) {
  // 只在這張表單裡面找元素。
  const $ = selector => form.querySelector(selector);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const grid = make('div', 'cf-grid'), face = make('div', 'cf-face'), side = make('div', 'cf-side');

  // 卡面
  const cost = make('div', 'cf-cost');
  const costInput = $('#cost');
  costInput.setAttribute('aria-label', '使用費用（0–99）');
  cost.append(costInput, make('small', '', '費用'));
  const art = make('button', 'cf-art');
  art.type = 'button';
  art.setAttribute('aria-label', '上傳卡圖');
  const preview = $('#card-image-preview');
  preview.querySelector('small')?.replaceChildren('點一下上傳圖片');
  art.append(preview);
  const file = make('input');
  file.type = 'file';
  file.accept = 'image/png,image/jpeg,image/gif,image/webp';
  file.hidden = true;
  $('#name').placeholder = '卡牌名稱';
  $('#name').setAttribute('aria-label', '卡牌名稱');
  face.append(cost, art, file, $('#name'));

  const image = $('[name="image"]'), clear = $('#clear-card-image'), project = $('[name="project_id"]');
  // 清掉目前選的卡圖。
  const empty = () => {
    image.value = '';
    preview.replaceChildren(make('small', '', '點一下上傳圖片'));
    clear.hidden = true;
  };
  clear.addEventListener('click', () => setTimeout(empty));
  // 圖片屬於專案；換專案就要重新選圖。
  project.addEventListener('change', () => { if (image.value) empty(); });
  art.addEventListener('click', event => {
    if (event.target.closest('[data-pick-image]')) return;
    if (!project.value) return notify('先選「所屬專案」，才能上傳圖片。');
    file.click();
  });
  // 選好圖片後：檢查大小、上傳、把後端給的檔案編號放進隱藏欄位、顯示預覽。
  file.addEventListener('change', async () => {
    const picked = file.files[0];
    file.value = '';
    if (!picked) return;
    if (picked.size > 5 * 1024 * 1024) return notify('圖片最多 5 MB。');
    try {
      notify('正在上傳圖片…');
      const saved = await upload(project.value, picked);
      image.value = saved.id;
      const picture = make('img');
      picture.alt = '';
      picture.src = `api/projects/${encodeURIComponent(project.value)}/files/${encodeURIComponent(saved.id)}`;
      preview.replaceChildren(picture);
      clear.hidden = false;
      notify('圖片已上傳。');
    } catch (error) {
      notify(`上傳失敗：${error.message}`);
    }
  });

  // 類型：點一下就填好
  const type = $('#type'), chips = make('p', 'cf-types');
  // 標示目前選到的類型。
  const mark = () => chips.querySelectorAll('button').forEach(chip => chip.setAttribute('aria-pressed', String(chip.textContent === type.value)));
  types.forEach(name => {
    const chip = make('button', 'chip-button', name);
    chip.type = 'button';
    chip.addEventListener('click', () => { type.value = name; mark(); });
    chips.append(chip);
  });
  type.addEventListener('input', mark);

  const pair = $('.form-pair');
  side.append($('label[for="type"]'), chips, type, $('label[for="effect"]'), $('#effect'),
    $('label[for="project"]'), project);
  const imageField = $('.card-image-field');
  imageField.querySelector(':scope > span')?.remove();
  face.append(imageField);
  pair.remove();
  $('label[for="name"]').remove();
  // 其他欄位先收起來，需要時再展開
  const more = make('details', 'cf-more');
  more.append(make('summary', '', '更多設定（屬性、關鍵字）'), $('.attr-fieldset'), $('label[for="keywords"]'), $('#keywords'));
  const reason = $('#reason');
  if (reason) more.append($('label[for="reason"]'), reason);
  // 已經填過的卡，打開時直接展開
  more.open = Boolean(more.querySelector('.attr-row') || more.querySelector('#keywords').value);
  side.append(more);
  grid.append(face, side);
  form.prepend(grid);
  mark();
}
