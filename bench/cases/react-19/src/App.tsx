import { Badge } from './Badge';
import { SearchBox } from './SearchBox';
import { LegacyInput } from './LegacyInput';

export function App(): JSX.Element {
  return (
    <main>
      <h1>
        Orders <Badge text="3 new" />
      </h1>
      <SearchBox placeholder="Find an order" onSearch={() => {}} />
      <LegacyInput label="Note" />
    </main>
  );
}
