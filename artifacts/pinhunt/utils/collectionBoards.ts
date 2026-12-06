/**
 * Boards tab on My Collection (UX-067, #340): the cards to show, in order.
 * "All pins" always comes first; collector boards follow in the chosen order.
 * Pure, so the counts and sort can be tested without the screen.
 */
import type { CataloguePin } from '@workspace/pin-repository';
import type { Board } from '@/types/board';
import type { BoardMosaicItem } from '@/components/BoardMosaicCard';
import { compareText } from '@/utils/collectionDerive';

export type BoardSort = 'recent' | 'name' | 'size';
export type CollectionView = 'grid' | 'list';

export const BOARD_SORT_LABELS: Record<BoardSort, string> = {
  recent: 'Recent',
  name: 'Name',
  size: 'Most pins',
};

/** Where the grid/list choice is remembered on this device. */
export const COLLECTION_VIEW_KEY = '@pinhunt_collection_view_v1';
export const ALL_PINS_BOARD_ID = '__all__';

/** user_boards.name allows 1–80 characters after trimming (migration 043). Longer never syncs. */
export const BOARD_NAME_MAX = 80;

/**
 * Why a board name can't be used, or null. An empty name just disables the
 * button. Two boards with one name are hard to tell apart in "Add to board",
 * so names are unique, ignoring case. `exceptId`: the board being renamed.
 */
export function boardNameProblem(name: string, boards: Pick<Board, 'id' | 'name'>[], exceptId?: string): string | null {
  const wanted = name.trim().toLocaleLowerCase();
  if (!wanted) return null;
  const taken = boards.find(b => b.id !== exceptId && b.name.trim().toLocaleLowerCase() === wanted);
  return taken ? `You already have a board called “${taken.name.trim()}”.` : null;
}

interface Entry { status: string }

export function buildBoardItems(
  boards: Board[],
  getBoardPins: (board: Board) => CataloguePin[],
  ownedPins: CataloguePin[],
  collection: Record<string, Entry | undefined>,
  sort: BoardSort,
  query = '',
  /** Counts for "All pins", so it agrees with the summary while pins load. */
  allCounts?: { count: number; tradeCount: number },
  /** How a search matches a pin (the screen's own search: title, set, characters…). */
  matchPin?: (pin: CataloguePin, query: string) => boolean,
): BoardMosaicItem[] {
  const isForTrade = (pin: CataloguePin) => collection[pin.id]?.status === 'for_trade';
  const q = query.trim().toLowerCase();
  const matches = (pin: CataloguePin) => (matchPin ? matchPin(pin, q) : (pin.title || '').toLowerCase().includes(q));
  const custom = boards
    .map(board => {
      const pins = getBoardPins(board);
      return { board, item: {
        id: board.id,
        title: board.name,
        pins: pins.slice(0, 4),
        count: pins.length,
        tradeCount: pins.filter(isForTrade).length,
      } as BoardMosaicItem, allPins: pins };
    })
    .filter(({ item, allPins }) => !q || item.title.toLowerCase().includes(q) || allPins.some(matches))
    .sort((a, b) => {
      if (sort === 'name') return compareText(a.item.title, b.item.title);
      if (sort === 'size') return b.item.count - a.item.count || compareText(a.item.title, b.item.title);
      // Newest board first.
      return (b.board.createdAt || '').localeCompare(a.board.createdAt || '');
    })
    .map(({ item }) => item);
  const all: BoardMosaicItem = {
    id: ALL_PINS_BOARD_ID,
    title: 'All pins',
    pins: ownedPins.slice(0, 4),
    count: allCounts?.count ?? ownedPins.length,
    tradeCount: allCounts?.tradeCount ?? ownedPins.filter(isForTrade).length,
    isAll: true,
  };
  if (!q) return [all, ...custom];
  // Searching: pins you own that match, boards or not, so a pin that isn't
  // on any board can still be found from here. Opens All pins, still searched.
  const found = ownedPins.filter(matches);
  if (found.length === 0) return custom;
  return [{ ...all, title: 'Matching pins', pins: found.slice(0, 4), count: found.length, tradeCount: found.filter(isForTrade).length }, ...custom];
}
