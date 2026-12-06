// Mock-only: plays the terminal demo line by line, then loops.
// In the real README this is a GIF recorded from a real run.
(function () {
  const LINES = [
    ['cmd', '$ npx landbump upgrade react@19'],
    ['dim', ''],
    ['head', '◆ landbump 0.1.0 · react 18.3.1 → 19.0.0 · budget $5.00'],
    ['ok', '✓ Collected 6 release notes, 1 migration guide, 1 codemod      2.1s'],
    ['ok', '✓ 9 breaking changes · 4 apply here · 23 call sites            0.4s'],
    ['dim', ''],
    ['head', '● Plan'],
    ['plan', '  1  codemod   types-react-codemod preset-19'],
    ['plan', '  2  BC-2      ReactDOM.render → createRoot          3 files'],
    ['plan', '  3  BC-5      forwardRef → ref as a prop            7 files'],
    ['plan', '  4  BC-7      act() moves to the react package      5 tests'],
    ['dim', ''],
    ['step', '▸ 1/4 codemod ........................ ✓ typecheck'],
    ['step', '▸ 2/4 BC-2 ........................... ✓ typecheck'],
    ['bad', '▸ 3/4 BC-5 ........................... ✗ typecheck  2 errors'],
    ['step', '        fixing Button.tsx:14, Input.tsx:31 ...... ✓ typecheck'],
    ['step', '▸ 4/4 BC-7 ........................... ✓ typecheck'],
    ['dim', ''],
    ['ok', '✓ install  ✓ typecheck  ✓ lint  ✓ test  312 passed'],
    ['ok', '✓ test guard  0 removed · 0 skipped · 0 assertions loosened'],
    ['land', '✓ Opened #482  Upgrade react 18.3.1 → 19.0.0'],
    ['dim', '  $1.84 · 31 turns · 6m 12s'],
  ];
  document.querySelectorAll('[data-terminal]').forEach((el) => {
    const body = el.querySelector('.term-body');
    let i = 0;
    function tick() {
      if (i === 0) body.innerHTML = '';
      if (i < LINES.length) {
        const [kind, text] = LINES[i++];
        const line = document.createElement('div');
        line.className = 'tl tl-' + kind;
        line.textContent = text || ' ';
        body.appendChild(line);
        setTimeout(tick, kind === 'cmd' ? 900 : kind === 'bad' ? 1100 : 320);
      } else {
        i = 0;
        setTimeout(tick, 4200);
      }
    }
    if (el.hasAttribute('data-static')) {
      body.innerHTML = '';
      LINES.forEach(([kind, text]) => {
        const line = document.createElement('div');
        line.className = 'tl tl-' + kind;
        line.textContent = text || ' ';
        body.appendChild(line);
      });
    } else tick();
  });
})();
