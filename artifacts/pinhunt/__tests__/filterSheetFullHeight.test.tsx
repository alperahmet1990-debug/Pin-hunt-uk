import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { FilterSheet } from '@/components/ui/FilterSheet';
import { Sheet } from '@/components/ui/Sheet';

// A notched phone: the full-height sheet must start under the status bar.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));

const SETS = ['Hidden Disney 2025', 'DLP Hidden Mickey 2026', 'Storybook Vol 1']
  .map((label, i) => ({ value: label, label, count: (i + 1) * 12 }));

const sheetStyle = () => StyleSheet.flatten(screen.getByTestId('sheet').props.style);

async function open(searchable: boolean, onSelect = jest.fn()) {
  await render(
    <FilterSheet visible title="Set" searchable={searchable} items={SETS} value="DLP Hidden Mickey 2026" onSelect={onSelect} onClose={() => {}} />,
  );
  return onSelect;
}

describe('FilterSheet height (#985)', () => {
  it('a searchable sheet opens full-height, just under the status bar', async () => {
    await open(true);
    const style = sheetStyle();
    expect(style.flex).toBe(1);
    expect(style.maxHeight).toBe('100%');
    expect(style.marginTop).toBe(47);
    // The search box takes the title's place at the top, beside Close.
    expect(screen.getByPlaceholderText('Search sets')).toBeTruthy();
    expect(screen.queryByRole('header', { name: 'Set' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('a non-searchable sheet keeps its content height', async () => {
    await open(false);
    const style = sheetStyle();
    expect(style.flex).toBeUndefined();
    expect(style.maxHeight).toBe('85%');
    expect(style.marginTop).toBeUndefined();
    expect(screen.queryByPlaceholderText('Search sets')).toBeNull();
    expect(screen.getByRole('header', { name: 'Set' })).toBeTruthy();
  });

  it('dragging the list dismisses the keyboard, a tap still selects', async () => {
    const onSelect = await open(true);
    const list = screen.getByTestId('filter-sheet-list');
    expect(list.props.keyboardDismissMode).toBe('on-drag');
    expect(list.props.keyboardShouldPersistTaps).toBe('handled');
    // The list pads its own end so the last row clears the home indicator.
    expect(StyleSheet.flatten(list.props.contentContainerStyle).paddingBottom).toBe(34);
    await fireEvent.changeText(screen.getByPlaceholderText('Search sets'), 'storybook');
    await fireEvent.press(screen.getByRole('button', { name: 'Storybook Vol 1, 36 pins' }));
    expect(onSelect).toHaveBeenCalledWith('Storybook Vol 1');
  });

  it('keeps the selected set and its count visible', async () => {
    await open(true);
    const row = screen.getByRole('button', { name: 'DLP Hidden Mickey 2026, 24 pins' });
    expect(row.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(screen.getByText('24')).toBeTruthy();
  });
});

describe('Sheet fullHeight prop (#985)', () => {
  it('is off by default', async () => {
    await render(<Sheet visible title="Options" onClose={jest.fn()}><Text>Body</Text></Sheet>);
    expect(sheetStyle().flex).toBeUndefined();
    expect(sheetStyle().maxHeight).toBe('85%');
  });
});
