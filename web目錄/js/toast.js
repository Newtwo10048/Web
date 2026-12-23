// 【說明】toast.js：畫面下方的短訊息，可以附「復原」按鈕。
// Short messages at the bottom of the page. With an action (「復原」), the message waits longer and the
// button runs the action once. One message at a time: a new one replaces the old one.
let timer = 0;

// 【說明】找到訊息框，沒有就建立一個。
function box() {
  let toast = document.querySelector('#toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.append(toast);
  }
  return toast;
}

// 【說明】收起訊息。
export function hideToast() {
  clearTimeout(timer);
  box().classList.remove('show', 'has-action');
}

// 【說明】顯示訊息。有「復原」按鈕時停留 8 秒，沒有就 3.5 秒。
export function showToast(message, { actionLabel = '復原', onAction = null } = {}) {
  const toast = box();
  toast.replaceChildren(document.createTextNode(message));
  if (onAction) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toast-action';
    button.textContent = actionLabel;
    button.addEventListener('click', () => { hideToast(); onAction(); }, { once: true });
    toast.append(button);
  }
  toast.classList.toggle('has-action', Boolean(onAction));
  toast.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(hideToast, onAction ? 8000 : 3500);
}
