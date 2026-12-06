import { useRef, useState } from 'react';

type Props = { placeholder: string; onSearch: (q: string) => void };

export function SearchBox({ placeholder, onSearch }: Props): JSX.Element {
  const inputRef = useRef<HTMLInputElement>();
  const [count, setCount] = useState(0);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const q = inputRef.current?.value.trim() ?? '';
    if (q) {
      setCount((c) => c + 1);
      onSearch(q);
    }
  }

  return (
    <form role="search" onSubmit={submit}>
      <input ref={inputRef as React.MutableRefObject<HTMLInputElement>} placeholder={placeholder} aria-label={placeholder} />
      <button type="submit">Search</button>
      <output aria-label="searches">{count}</output>
    </form>
  );
}
