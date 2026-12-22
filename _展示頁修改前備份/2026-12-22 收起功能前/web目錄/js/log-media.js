// Render image references as DOM nodes, with URLs supplied by the authorized API.
export function renderLog(text, images = []) {
  const fragment = document.createDocumentFragment();
  const pattern = /\[\[image:([A-Za-z0-9_-]{1,64})\]\]/g;
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    fragment.append(document.createTextNode(text.slice(end, match.index)));
    const file = images.find(image => image.id === match[1]);
    if (file) {
      const image = document.createElement('img');
      image.src = file.url;
      image.alt = file.name;
      image.loading = 'lazy';
      image.className = 'log-image';
      image.addEventListener('error', () => image.replaceWith(document.createTextNode('（圖片無法載入）')));
      fragment.append(image);
    } else fragment.append(document.createTextNode('（圖片未公開或已移除）'));
    end = match.index + match[0].length;
  }
  fragment.append(document.createTextNode(text.slice(end)));
  return fragment;
}
