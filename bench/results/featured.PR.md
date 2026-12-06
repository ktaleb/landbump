# Upgrade react 18.3.1 → 19.3.1

`✓ install` `✓ typecheck` `✓ test 6` `✓ guard`

| Cause | Change | Files |
|---|---|---|
| `BC-2` useRef requires an argument (TypeScript) <sup>1</sup> | SearchBox now calls useRef<HTMLInputElement>(null) as the @types/react 19 types require, and the no-longer-needed MutableRefObject cast on the input's ref prop is removed. | 1 · d271350 |
| `BC-4` Global JSX namespace removed (TypeScript) <sup>1</sup> | App.tsx and SearchBox.tsx now import the JSX type from 'react' with `import type { JSX } from 'react'`, because @types/react 19 no longer declares a global JSX namespace. | 2 · ac53c51 |
| `BC-1` `ReactDOM.render` removed <sup>1</sup> | main.tsx now mounts with createRoot from 'react-dom/client', created on the first mount() call and stored in a module-level `root` (reused if mount() runs again), in place of the removed ReactDOM.render. | 1 · 9589bad |
| `BC-12` unmountComponentAtNode removed <sup>1</sup> | unmount() now calls root.unmount() on the stored root and clears it so a later mount() creates a fresh root, replacing the removed ReactDOM.unmountComponentAtNode, and the unused ReactDOM import is dropped. | 1 · 789ec72 |
| `BC-5` defaultProps removed for function components <sup>1</sup> | Badge now defaults tone to 'info' with a default parameter instead of Badge.defaultProps, which React 19 no longer applies to function components. | 1 · 919340e |
| `BC-15` String refs removed <sup>1</sup> | LegacyInput replaces its string ref with a `field` class property that a block-body ref callback sets, and focus() now calls `this.field?.focus()`. | 1 · 5a5c5a3 |

**Checked, did not apply.** BC-3 · BC-6 · BC-7 · BC-8 · BC-9 · BC-10 · BC-11 · BC-13 · BC-14 · BC-16 · BC-17 · BC-18 · BC-19 · BC-20 · BC-21 · BC-22 · BC-23 · BC-24 · BC-25 · BC-26 · BC-27 · BC-28 · BC-29 · BC-30 · BC-31 · BC-32 · BC-33

<sub>1 [react 19 migration guide](https://react.dev/blog/2024/04/25/react-19-upgrade-guide) · $1.50 · 24 turns · 3m 07s</sub>

<details><summary>Details — checks, test guard, every breaking change, sources</summary>

| Check | Before | After |
|---|---|---|
| install | ✓ | ✓ |
| typecheck | ✓ | ✓ |
| test | ✓ 6 passed | ✓ 6 passed |

**Test guard** passed: 0 test file(s) changed; tests 0 → 0, assertions 0 → 0, skips 0 → 0; passing 6 → 6.

Type errors after each step: 7 → 6 → 4 → 3 → 2 → 2 → 0.

| | Breaking change | Here |
|---|---|---|
| `BC-1` | `ReactDOM.render` removed — ReactDOM.render, deprecated since React 18, has been removed from react-dom. | changed: src/main.tsx:7 calls ReactDOM.render(<App />, container), and that API has been removed. |
| `BC-2` | useRef requires an argument (TypeScript) — The @types/react 19 types make the initial argument to useRef required, like createContext. All refs returned by useRef are now a single mutable RefObject type. | changed: src/SearchBox.tsx:6 calls useRef<HTMLInputElement>() with no argument, which @types/react 19 rejects. |
| `BC-3` | Ref callbacks must not implicitly return a value (TypeScript) — Ref callbacks can now return cleanup functions, so TypeScript rejects ref callbacks that return anything other than a function. | did not apply: The search found no ref callbacks with implicit returns. |
| `BC-4` | Global JSX namespace removed (TypeScript) — The global JSX namespace is no longer declared. JSX is now available as React.JSX or via `import { JSX } from 'react'`, and JSX module augmentation must be scoped to the JSX runtime module. | changed: src/App.tsx:5 and src/SearchBox.tsx:5 use the global JSX.Element return type, and @types/react 19 no longer declares that namespace. |
| `BC-5` | defaultProps removed for function components — defaultProps on function components is no longer applied. Class components still support defaultProps. | changed: src/Badge.tsx:7 sets Badge.defaultProps = { tone: 'info' } on a function component, and React 19 no longer applies it. |
| `BC-6` | propTypes checks removed — React no longer runs propTypes checks, and setting propTypes is silently ignored. | did not apply: The search found no propTypes assignments. |
| `BC-7` | react-dom/test-utils removed; act moved to react — act has moved from react-dom/test-utils to react. All other test-utils functions, such as Simulate and renderIntoDocument, have been removed and error when called. | did not apply: The search found no imports from react-dom/test-utils. |
| `BC-8` | createRoot/hydrateRoot only exported from react-dom/client — createRoot and hydrateRoot have been moved to react-dom/client and are no longer available from the react-dom entry point. | did not apply: The search found no imports of createRoot or hydrateRoot from 'react-dom'. |
| `BC-9` | Removed deprecated TypeScript types — Several deprecated types have been removed from @types/react, and others have moved to prop-types or create-react-class. | did not apply: The search found no uses of the removed deprecated types (ReactChild, VFC, ReactText, etc.). |
| `BC-10` | Errors in render are not re-thrown — Uncaught render errors are now reported to window.reportError, and errors caught by an Error Boundary go to console.error. React no longer re-throws them. | did not apply: The search found no error reporting that relies on re-thrown render errors. |
| `BC-11` | `ReactDOM.hydrate` removed — ReactDOM.hydrate has been removed in favour of hydrateRoot. | did not apply: The search found no ReactDOM.hydrate calls. |
| `BC-12` | unmountComponentAtNode removed — ReactDOM.unmountComponentAtNode has been removed. | changed: src/main.tsx:11 calls ReactDOM.unmountComponentAtNode(container), and that API has been removed. |
| `BC-13` | `ReactDOM.findDOMNode` removed — findDOMNode has been removed. | did not apply: The search found no findDOMNode calls. |
| `BC-14` | New JSX transform required — React 19 requires the modern JSX transform introduced in 2020. The classic transform produces a warning and misses features such as ref as a prop. | did not apply: The search found no classic JSX runtime configuration or pragmas. |
| `BC-15` | String refs removed — String refs in class components are no longer supported. | changed: src/LegacyInput.tsx uses a string ref (ref="field" at line 14) and reads it via this.refs.field (line 7), and string refs are no longer supported. |
| `BC-16` | ReactElement props default to unknown (TypeScript) — For an untyped ReactElement, props are now typed as unknown instead of any. | did not apply: The search found no untyped ReactElement prop access. |
| `BC-17` | useReducer type arguments changed (TypeScript) — useReducer no longer accepts the full reducer type as a type parameter. It takes either no type arguments or both the state and action types. | did not apply: The search found no useReducer calls with a full reducer type argument. |
| `BC-18` | Legacy Context (contextTypes/getChildContext) removed — Legacy context via childContextTypes, contextTypes and getChildContext has been removed. | did not apply: The search found no contextTypes, childContextTypes or getChildContext usage. |
| `BC-19` | useId output format changed — IDs generated by useId changed format in 19.1 (from `:r123:` to `«r123»`) and again in 19.2, which uses underscores instead of colons. | did not apply: The search found no tests, snapshots or selectors that depend on useId output. |
| `BC-20` | `React.createFactory` removed — createFactory has been removed. | did not apply: The search found no createFactory calls. |
| `BC-21` | react-test-renderer/shallow removed — The react-test-renderer/shallow re-export has been removed. | did not apply: The search found no imports from react-test-renderer/shallow. |
| `BC-22` | react-test-renderer uses concurrent rendering — react-test-renderer now renders with a concurrent root on web and logs a deprecation warning. | did not apply: The search found no react-test-renderer usage. |
| `BC-23` | `React.act` not available in production builds — Since 19.1, dev-only methods are no longer exported from production builds, so React.act is undefined in production. | did not apply: The search found no React.act usage in production code. |
| `BC-24` | UMD builds removed — React no longer ships UMD builds, such as umd/react.production.min.js. | did not apply: The search found no references to UMD builds. |
| `BC-25` | renderToStaticNodeStream removed — react-dom/server no longer exports renderToStaticNodeStream. | did not apply: The search found no renderToStaticNodeStream usage. |
| `BC-26` | unstable_ react-dom APIs removed — unstable_renderSubtreeIntoContainer, unstable_createEventHandle, unstable_runWithPriority and unstable_flushControlled have been removed from react-dom. | did not apply: The search found no unstable_ react-dom API calls. |
| `BC-27` | javascript: URLs in src/href throw — React DOM now replaces javascript: URLs in src and href with functions that throw errors. | did not apply: The search found no javascript: URLs in src or href. |
| `BC-28` | react-is isConcurrentMode/isAsyncMode removed — The deprecated isConcurrentMode and isAsyncMode methods have been removed from react-is. | did not apply: The search found no react-is isConcurrentMode or isAsyncMode calls. |
| `BC-29` | `errorInfo.digest` removed from onRecoverableError — The errorInfo passed to the onRecoverableError root option no longer includes digest. | did not apply: The search found no onRecoverableError handler that reads errorInfo.digest. |
| `BC-30` | Module pattern factories removed — Function components that return an object with a render method are no longer supported. | did not apply: The search found no module pattern factory components. |
| `BC-31` | `cache()` no longer caches on the client — React has removed client caching from the cache() API, so calling cache() outside Server Components no longer memoizes results. | did not apply: The search found no client-side cache() usage. |
| `BC-32` | react and react-dom versions must match — React DOM now throws an error if the react and react-dom versions do not match. | did not apply: The search found no version-mismatch hits in the code. |
| `BC-33` | HTML comments no longer supported as DOM container — Since 19.1, React DOM no longer supports an HTML comment node as a root container. | did not apply: The search found no HTML comment node used as a root container; src/main.tsx passes an element container. |

Sources read:
- [react 19 migration guide](https://react.dev/blog/2024/04/25/react-19-upgrade-guide)
- [react 19.0.0 release notes](https://github.com/react/react/releases/tag/v19.0.0)
- [react 19.3.0 release notes](https://github.com/react/react/releases/tag/v19.3.0)
- [react 19.2.0 release notes](https://github.com/react/react/releases/tag/v19.2.0)
- [react 19.1.0 release notes](https://github.com/react/react/releases/tag/v19.1.0)

</details>

<sub>landbump 0.1.0 · claude-opus-5-5 · 0 check runs · it pushes only this branch and never merges</sub>
