// Shared by the native connection owner and the browser layout/viewer pages.
// Server coordinates describe pixels; column/row describe Relay tile placement.
(() => {
  function tileId(computer, screen) { return `${computer.id}/display/${screen.id}`; }
  function tiles(computers) {
    return computers.flatMap(computer => {
      if (computer.backend === 'apple' || computer.screenLayout === false || !computer.screens?.length) return [computer];
      return computer.screens.filter(screen => !screen.hidden).map(screen => ({
        ...computer, id: tileId(computer, screen), connectionId: computer.id, screenId: screen.id,
        name: `${computer.name} · #${screen.number}`, x: screen.column, y: screen.row,
        available: screen.available !== false,
        resolution: {width: screen.width, height: screen.height},
        displayScales: {...computer.displayScales, vnc: screen.scale ?? computer.displayScales?.vnc ?? 0},
      }));
    });
  }
  function validate(screens, width, height) {
    if (!Array.isArray(screens) || !screens.length || screens.length > 16) throw Error('Invalid VNC screen count');
    const ids = new Set();
    return screens.map(screen => {
      const {id, x, y, width: w, height: h, flags = 0} = screen;
      if (![id, x, y, w, h, flags].every(Number.isInteger) || id < 0 || id > 0xffffffff || ids.has(id) ||
          flags < 0 || flags > 0xffffffff || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height)
        throw Error('Invalid VNC screen geometry');
      ids.add(id);
      return {id, x, y, width: w, height: h, flags};
    });
  }
  function update(computers, computer, size) {
    if (!size.screens) { computer.screenLayout = false; return; }
    const reported = validate(size.screens, size.width, size.height);
    const screens = (computer.screens || []).map(screen => ({...screen, available: false}));
    const occupied = new Set(['0,0', ...tiles(computers.filter(item => item.id !== computer.id)).map(tile => `${tile.x},${tile.y}`)]);
    for (const screen of screens) if (!screen.hidden) occupied.add(`${screen.column},${screen.row}`);
    const cells = [];
    for (let row = -2; row <= 2; row++) for (let column = -2; column <= 2; column++) cells.push([column, row]);
    cells.sort((a, b) => Math.abs(a[0] - computer.x) + Math.abs(a[1] - computer.y) -
      Math.abs(b[0] - computer.x) - Math.abs(b[1] - computer.y) || b[0] - a[0]);
    let number = Math.max(0, ...screens.map(screen => screen.number));
    for (const geometry of reported) {
      let screen = screens.find(item => item.id === geometry.id);
      if (!screen) {
        const cell = cells.find(([x, y]) => !occupied.has(`${x},${y}`));
        if (!cell) throw Error('There is no free tile position for another VNC display.');
        screen = {number: ++number, column: cell[0], row: cell[1], hidden: false};
        occupied.add(cell.join(','));
        screens.push(screen);
      }
      Object.assign(screen, geometry, {available: true});
    }
    computer.screens = screens;
    computer.screenLayout = true;
  }
  function place(computers, tile, x, y) {
    const computer = computers.find(item => item.id === (tile.connectionId || tile.id));
    if (tile.connectionId) {
      const screen = computer.screens.find(item => item.id === tile.screenId);
      screen.column = x; screen.row = y;
    } else { computer.x = x; computer.y = y; }
  }
  function restoreHidden(computers) {
    const occupied = new Set(['0,0', ...tiles(computers).map(tile => `${tile.x},${tile.y}`)]);
    let changed = false;
    for (const computer of computers) {
      if (computer.backend === 'apple' || computer.screenLayout === false || !computer.screens?.length ||
          computer.screens.some(screen => !screen.hidden)) continue;
      for (const screen of computer.screens) {
        let cell = [screen.column, screen.row];
        if (occupied.has(cell.join(','))) {
          const cells = [];
          for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) cells.push([x, y]);
          cell = cells.find(value => !occupied.has(value.join(',')));
        }
        if (!cell) continue;
        [screen.column, screen.row] = cell;
        screen.hidden = false;
        occupied.add(cell.join(','));
        changed = true;
      }
    }
    return changed;
  }
  function attached(tiles) {
    const reached = new Set(['local']);
    const queue = [{id:'local',x:0,y:0}];
    for (let index=0; index<queue.length; index++) {
      const current = queue[index];
      for (const tile of tiles) {
        if (!reached.has(tile.id) && Math.abs(tile.x-current.x)+Math.abs(tile.y-current.y) === 1) {
          reached.add(tile.id); queue.push(tile);
        }
      }
    }
    return reached;
  }
  globalThis.RelayDisplays = {positionLimit:64, tileId, tiles, validate, update, place, restoreHidden, attached};
})();
