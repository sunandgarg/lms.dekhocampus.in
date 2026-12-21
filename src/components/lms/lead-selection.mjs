export function matchingSelection(selected, rows) {
  const allowed = new Set(rows.map(row => row.id));
  return new Set([...selected].filter(id => allowed.has(id)));
}

export function selectMatching(rows) {
  return new Set(rows.map(row => row.id));
}

export function togglePageSelection(selected, filtered, visible) {
  const next = matchingSelection(selected, filtered);
  const allChecked = visible.length > 0 && visible.every(row => next.has(row.id));
  for (const row of visible) {
    if (allChecked) next.delete(row.id);
    else if (filtered.some(item => item.id === row.id)) next.add(row.id);
  }
  return next;
}
