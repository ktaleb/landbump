import ReactDOM from 'react-dom';
import { App } from './App';

const container = document.getElementById('root')!;

export function mount() {
  ReactDOM.render(<App />, container);
}

export function unmount() {
  ReactDOM.unmountComponentAtNode(container);
}
