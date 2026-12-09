export function matchesChoice(actual, selected, all = 'all') {
  if (selected === all) return true;
  if (selected === '__missing__') return !actual || actual === '-';
  return actual === selected;
}

export function matchesStatus(status, deliveryStatuses, selected) {
  if (selected === 'all') return true;
  if (selected === 'Inbox only') return deliveryStatuses.length === 0;
  if (selected === 'Any delivery') return deliveryStatuses.length > 0;
  if (selected === 'Received') return status === 'Received' && deliveryStatuses.length === 0;
  return deliveryStatuses.includes(selected) || (status === selected && deliveryStatuses.length === 0);
}
