const oldView = location.hash.slice(1);
const preservedViews = new Set(['auth', 'account', 'my-projects', 'overview']);
const view = oldView === 'my-listings' ? 'my-projects' : preservedViews.has(oldView) ? oldView : 'overview';
const destination = new URL('studio.html', location.href);
destination.search = location.search;
destination.hash = view;
location.replace(destination);
