// The page in test-hydrate.html as React 18 rendered it on a server (renderToString of
// this App), hydrated as a whole, as Remix and any hydrateRoot(document, ...) do. The
// widget's script tag comes first and mounts its launcher before React hydrates. The
// page itself holds no whitespace or comments: React would take them for nodes it did
// not render.
window.hydrationErrors = [];
var e = React.createElement;
function App() {
  return e('html', { lang: 'en' },
    e('head', null, e('title', null, 'Fight card')),
    e('body', null, e('main', null, 'Picks')));
}
ReactDOM.hydrateRoot(document, e(App), {
  onRecoverableError: function (error) {
    window.hydrationErrors.push(String(error && error.message));
  },
});
