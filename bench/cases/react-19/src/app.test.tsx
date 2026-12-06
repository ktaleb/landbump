import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Badge } from './Badge';
import { SearchBox } from './SearchBox';
import { LegacyInput } from './LegacyInput';
import { App } from './App';

afterEach(cleanup);

describe('Badge', () => {
  it('uses the info tone when none is given', () => {
    render(<Badge text="new" />);
    expect(screen.getByText('new').className).toBe('badge badge-info');
  });
  it('uses the tone it is given', () => {
    render(<Badge text="late" tone="danger" />);
    expect(screen.getByText('late').className).toBe('badge badge-danger');
  });
});

describe('SearchBox', () => {
  it('searches for the trimmed text and counts searches', () => {
    const onSearch = vi.fn();
    render(<SearchBox placeholder="Find" onSearch={onSearch} />);
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: '  inv-42 ' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(onSearch).toHaveBeenCalledWith('inv-42');
    expect(screen.getByLabelText('searches').textContent).toBe('1');
  });
  it('ignores an empty search', () => {
    const onSearch = vi.fn();
    render(<SearchBox placeholder="Find" onSearch={onSearch} />);
    fireEvent.submit(screen.getByRole('search'));
    expect(onSearch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('searches').textContent).toBe('0');
  });
});

describe('LegacyInput', () => {
  it('focuses its field from the edit button', () => {
    render(<LegacyInput label="Note" />);
    fireEvent.click(screen.getByText('Edit note'));
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });
});

describe('App', () => {
  it('renders the page', () => {
    render(<App />);
    expect(screen.getByRole('heading').textContent).toBe('Orders 3 new');
    expect(screen.getByText('3 new').className).toBe('badge badge-info');
  });
});
