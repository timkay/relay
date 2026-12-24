// Tile placement is user-owned. Assign numbers without moving any tiles.
export function workspaceAssignments(tiles, previous = {}, limit = 99) {
  const result = {local: 1}, used = new Set([1]);
  const right = tiles.filter(tile => tile.x > 0 && tile.y === 0)
    .sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));
  for (const [index, tile] of right.entries()) {
    const number = index + 2;
    if (number <= limit) { result[tile.id] = number; used.add(number); }
  }
  const others = tiles.filter(tile => !right.includes(tile));
  for (const tile of others) {
    const number = previous[tile.id];
    if (Number.isInteger(number) && number > 1 && number <= limit && !used.has(number)) {
      result[tile.id] = number; used.add(number);
    }
  }
  for (const tile of others) {
    if (result[tile.id]) continue;
    let number = 2;
    while (used.has(number)) number++;
    if (number <= limit) { result[tile.id] = number; used.add(number); }
  }
  return result;
}
