// The pages test-hydrate*.html as React 18 rendered them on a server (renderToString of
// this App), hydrated as a whole, as Remix and any hydrateRoot(document, ...) do. In
// test-hydrate.html the widget's tag is the page's own, after what React rendered; in
// the others React rendered it too (as a root layout does), at the start of <body>
// (?tag=start) or in <head> (?tag=head), where it runs while the page is parsed. The
// pages hold no whitespace or comments: React would take them for nodes it did not
// render.
window.hydrationErrors = [];
var placement = new URL(document.currentScript.src).searchParams.get('tag');
var e = React.createElement;
var tag = e('script', {
  src: '/feedback/dist/feedback.iife.js',
  'data-key': 'test-key',
  'data-url': '/',
  'data-screenshot': 'off',
});
function App() {
  return e('html', { lang: 'en' },
    e('head', null, e('title', null, 'Fight card'), placement === 'head' ? tag : null),
    e('body', null, placement === 'start' ? tag : null, e('main', null, 'Picks')));
}
ReactDOM.hydrateRoot(document, e(App), {
  onRecoverableError: function (error) {
    window.hydrationErrors.push(String(error && error.message));
  },
});
