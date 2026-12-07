import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { FilterSheet } from '@/components/ui/FilterSheet';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const SETS = ['WDW Hidden Disney Series 2026 Wave A', 'Hidden Disney 2025', 'DLP Hidden Mickey 2026']
  .map(label => ({ value: label, label }));

async function open() {
  await render(
    <FilterSheet visible title="Set" searchable items={SETS} value={null} onSelect={() => {}} onClose={() => {}} />,
  );
}

describe('FilterSheet search (forgiving)', () => {
  it('finds a set from the words collectors type', async () => {
    await open();
    fireEvent.changeText(screen.getByPlaceholderText('Search sets'), 'Wdw hidden disney 2026');
    expect(await screen.findByText('WDW Hidden Disney Series 2026 Wave A')).toBeTruthy();
    expect(screen.queryByText('Hidden Disney 2025')).toBeNull();
    expect(screen.queryByText(/No sets match/)).toBeNull();
  });

  it('says so when nothing matches', async () => {
    await open();
    fireEvent.changeText(screen.getByPlaceholderText('Search sets'), 'zzzz');
    expect(await screen.findByText('No sets match “zzzz”. Try fewer words.')).toBeTruthy();
  });
});
