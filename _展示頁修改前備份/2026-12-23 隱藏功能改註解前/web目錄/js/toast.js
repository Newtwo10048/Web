// Short messages at the bottom of the page. With an action (「復原」), the message waits longer and the
// button runs the action once. One message at a time: a new one replaces the old one.
let timer = 0;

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

export function hideToast() {
  clearTimeout(timer);
  box().classList.remove('show', 'has-action');
}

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
