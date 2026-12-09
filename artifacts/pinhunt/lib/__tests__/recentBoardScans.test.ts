import AsyncStorage from '@react-native-async-storage/async-storage';
import { forgetBoard, loadRecentBoards, rememberBoard } from '../recentBoardScans';

// #924: the collector's recent board scans, kept on the device.
const DAY = 24 * 60 * 60 * 1000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('recentBoardScans', () => {
  it('returns nothing without a signed-in user, and saves nothing either', async () => {
    await rememberBoard(undefined, { id: 'b1', createdAt: iso(0) });
    expect(await loadRecentBoards(undefined)).toEqual([]);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('puts the newest board first and does not list a board twice', async () => {
    await rememberBoard('u1', { id: 'b1', createdAt: iso(2000) });
    await rememberBoard('u1', { id: 'b2', createdAt: iso(1000) });
    await rememberBoard('u1', { id: 'b1', createdAt: iso(0) });
    expect((await loadRecentBoards('u1')).map((b) => b.id)).toEqual(['b1', 'b2']);
  });

  it('keeps only the 10 most recent boards', async () => {
    for (let i = 1; i <= 12; i++) await rememberBoard('u1', { id: `b${i}`, createdAt: iso(0) });
    const ids = (await loadRecentBoards('u1')).map((b) => b.id);
    expect(ids).toHaveLength(10);
    expect(ids[0]).toBe('b12');
    expect(ids).not.toContain('b1');
    expect(ids).not.toContain('b2');
  });

  it('drops boards that are 30 days old or more, because the server deletes them', async () => {
    const now = Date.now();
    await AsyncStorage.setItem('@pinhunt_board_scans_v1:u1', JSON.stringify([
      { id: 'fresh', createdAt: new Date(now - 29 * DAY).toISOString() },
      { id: 'exactly30', createdAt: new Date(now - 30 * DAY).toISOString() },
      { id: 'old', createdAt: new Date(now - 45 * DAY).toISOString() },
    ]));
    expect((await loadRecentBoards('u1', now)).map((b) => b.id)).toEqual(['fresh']);
  });

  it('ignores broken entries and broken storage', async () => {
    await AsyncStorage.setItem('@pinhunt_board_scans_v1:u1', JSON.stringify([null, { id: 3 }, { id: 'ok', createdAt: iso(0) }]));
    expect((await loadRecentBoards('u1')).map((b) => b.id)).toEqual(['ok']);
    await AsyncStorage.setItem('@pinhunt_board_scans_v1:u1', '{not json');
    expect(await loadRecentBoards('u1')).toEqual([]);
  });

  it('forgetBoard removes just that board', async () => {
    await rememberBoard('u1', { id: 'b1', createdAt: iso(0) });
    await rememberBoard('u1', { id: 'b2', createdAt: iso(0) });
    await forgetBoard('u1', 'b1');
    expect((await loadRecentBoards('u1')).map((b) => b.id)).toEqual(['b2']);
  });

  it('keeps each user’s boards apart', async () => {
    await rememberBoard('u1', { id: 'b1', createdAt: iso(0) });
    expect(await loadRecentBoards('u2')).toEqual([]);
  });
});
