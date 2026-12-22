import { directory, sortFolders, sortGallery, visible } from '../src/screens/library/model';
import type { Entry } from '../src/server/catalog';

const root: Entry = { kind: 'note', id: 'root', name: 'Meeting.md', path: 'Meeting.md' };
const note: Entry = { ...root, id: 'note', path: 'Travel/Zürich/Meeting.md', title: 'Zürich réunion' };
const guide: Entry = { kind: 'file', id: 'note', name: 'Guide.pdf', path: 'Travel/Guide.pdf' };
const sibling: Entry = { ...root, id: 'neighbor', path: 'Traveling/Meeting.md' };
const dashboard: Entry = { kind: 'note', id: 'home', name: 'Board.html', path: 'Travel/Board.html' };
const entries: Entry[] = [root, sibling, note, dashboard, guide, { kind: 'folder', id: 'other', name: 'Other', path: 'Other' }];

test('infers parents, retains empty folders, and sorts by subtree size without conflating notes and files', () => {
  const tree = directory(entries);
  expect(sortFolders(tree.root.folders, 'Most files first').map(folder => folder.name)).toEqual(['Travel', 'Traveling', 'Other']);
  expect(tree.paths.get('Travel')?.total).toBe(3);
  expect(tree.paths.get('Travel')?.documents).toEqual([dashboard, guide]);
  expect(visible([note, sibling, guide], tree.docs, 'Travel')).toEqual([note, guide]);
  expect(sortGallery([note, guide, root], 'Recently opened', [guide, root])).toEqual([guide, root, note]);
});
