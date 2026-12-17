'use strict';

// Device preview: each frame is an iframe at the device's real CSS width, scaled down to fit the stage.
const DEVICES = {
  se: { name: 'iPhone SE', width: 375, height: 667, kind: 'phone' },
  iphone: { name: 'iPhone 15', width: 393, height: 852, kind: 'phone' },
  android: { name: 'Android', width: 412, height: 915, kind: 'phone' },
  tablet: { name: 'iPad mini', width: 768, height: 1024, kind: 'tablet' },
  laptop: { name: '筆電', width: 1280, height: 800, kind: 'laptop' },
};
const COMPARE = ['iphone', 'tablet', 'laptop'];
const BEZEL = { phone: 14, tablet: 18, laptop: 10 };
const LABEL_H = 34;

const $ = selector => document.querySelector(selector);
const stage = $('#stage');
const pageSelect = $('#preview-page');
const deviceSelect = $('#preview-device');
const rotateButton = $('#preview-rotate');

const params = new URLSearchParams(location.search);
const state = {
  page: [...pageSelect.options].some(o => o.value === params.get('page')) ? params.get('page') : pageSelect.value,
  device: DEVICES[params.get('device')] ? params.get('device') : 'iphone',
  mode: params.get('mode') === 'compare' ? 'compare' : 'single',
  landscape: params.get('landscape') === '1',
};

function size(key, landscape) {
  const d = DEVICES[key];
  return landscape ? { width: d.height, height: d.width } : { width: d.width, height: d.height };
}

function buildFrame(key, landscape) {
  const d = DEVICES[key];
  const { width, height } = size(key, landscape);
  const figure = document.createElement('figure');
  figure.className = `device ${d.kind}`;
  figure.dataset.width = width;
  figure.dataset.height = height;

  const shell = document.createElement('div');
  shell.className = 'device-shell';
  shell.style.padding = BEZEL[d.kind] + 'px';

  const frame = document.createElement('iframe');
  frame.src = state.page;
  frame.title = `${d.name} 預覽：${pageSelect.selectedOptions[0].textContent}`;
  frame.width = width;
  frame.height = height;
  frame.style.width = width + 'px';
  frame.style.height = height + 'px';
  shell.append(frame);

  const caption = document.createElement('figcaption');
  caption.textContent = `${d.name} · ${width} × ${height}`;
  figure.append(shell, caption);
  return figure;
}

// Scale each device so it fits its share of the stage; never enlarge past 100%.
function fit() {
  const figures = [...stage.querySelectorAll('.device')];
  if (!figures.length) return;
  const gap = 24;
  const columns = state.mode === 'compare' && innerWidth >= 900 ? figures.length : 1;
  const style = getComputedStyle(stage);
  const innerWidth_ = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const availableWidth = (innerWidth_ - gap * (columns - 1)) / columns;
  // Fit the visible window height so the whole device is on screen without scrolling.
  const availableHeight = Math.max(320, innerHeight - stage.getBoundingClientRect().top - parseFloat(style.paddingBottom)) - LABEL_H;
  for (const figure of figures) {
    const shell = figure.querySelector('.device-shell');
    const pad = parseFloat(shell.style.padding) * 2;
    const width = Number(figure.dataset.width) + pad;
    const height = Number(figure.dataset.height) + pad;
    const scale = Math.min(1, availableWidth / width, availableHeight / height);
    shell.style.transform = `scale(${scale})`;
    // transform does not change layout size, so reserve the scaled box explicitly.
    figure.style.width = width * scale + 'px';
    figure.style.height = height * scale + LABEL_H + 'px';
    figure.querySelector('figcaption').dataset.scale = scale < 1 ? `縮放 ${Math.round(scale * 100)}%` : '實際大小';
  }
}

function render() {
  pageSelect.value = state.page;
  deviceSelect.value = state.device;
  document.querySelector(`input[name="mode"][value="${state.mode}"]`).checked = true;
  document.body.dataset.mode = state.mode;
  rotateButton.setAttribute('aria-pressed', String(state.landscape));
  rotateButton.disabled = DEVICES[state.device].kind === 'laptop';
  $('#preview-open').href = state.page;

  const keys = state.mode === 'compare' ? COMPARE : [state.device];
  const landscape = state.mode === 'single' && state.landscape && DEVICES[state.device].kind !== 'laptop';
  stage.replaceChildren(...keys.map(key => buildFrame(key, landscape)));
  fit();

  const query = new URLSearchParams({ page: state.page, device: state.device, mode: state.mode });
  if (state.landscape) query.set('landscape', '1');
  history.replaceState(null, '', `?${query}`);
}

pageSelect.addEventListener('change', () => { state.page = pageSelect.value; render(); });
deviceSelect.addEventListener('change', () => { state.device = deviceSelect.value; render(); });
$('#preview-controls').addEventListener('change', event => {
  if (event.target.name === 'mode') { state.mode = event.target.value; render(); }
});
$('#preview-controls').addEventListener('submit', event => event.preventDefault());
rotateButton.addEventListener('click', () => { state.landscape = !state.landscape; render(); });
$('#preview-reload').addEventListener('click', render);
// The previewed pages read the theme from LocalStorage when they load, so reload them after a switch.
$('#theme-toggle').addEventListener('click', () => setTimeout(render));

let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(fit, 80); });

render();
